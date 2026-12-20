/**
 * R69-B7R Hardening & Regression Tests — BaseCampOverlay + CodexModal
 *
 * Covers:
 * 1. R102 [P1-1] (`src/ui/baseCampOverlay.ts`):
 *    - Full z-index + LCA cross-container stacking + `isElementVisible` (`hidden`, `[hidden]`,
 *      `aria-hidden="true"`, inline/computed `display:none` & `visibility:hidden|collapse`,
 *      `<html>` termination so `document.hidden` is never misread, `Set` cycle guard & depth cap)
 *    - `position: static` (non-flex/grid) z-index guard
 *    - Document-first scan with `container` fallback, 1024 `dialogs.length` cap, per-item `try/catch`,
 *      and `window === null` / `document === null` null safety
 *    - Initial open `!hasHigherVisibleDialog(false)` focus guard + close/destroy `!hasHigherVisibleDialog(true)`
 *      and `isElementVisible(target)` focus restoration checks
 * 2. R102 [P1-3] (`src/ui/codexModal.ts`):
 *    - Short idle closed-release delay (`1500ms`, cancelled on reopen) eliminating redundant cold-open
 *      canvas rebuilds on quick toggle while preserving automatic full reclamation & R65-B/R67 Frame-0 locks
 * 3. R102 [P2-5] + @mon-core [R103-4][P1] (`src/ui/codexModal.ts`):
 *    - `computeCodexSignature()` includes `getHiDpiRatio()` (DPR) + 8 previously missing fields
 *      (`clan`, `element`, `rarity`, `bondHint`, `lore`, `skills[].name/description`,
 *      `signatureAffixes[].name/summary`)
 *    - `hasHigherOpenDialog()` document-first scan + container fallback + LCA + `visibility: collapse`
 *      + `position: static` guard + `<html>` termination + 1024 cap + `window/document === null` safety
 *      + `open()` `!hasHigherOpenDialog(false)` focus guard
 *    - `destroy()` per-segment isolated `try/catch` + `finally` `destroyed = true` so throwing child
 *      stubs never leak global `window` capture `keydown`/`resize` listeners or pending rAFs/timers
 * 4. Project redline guardrails across `src/ui/baseCampOverlay.ts` and `src/ui/codexModal.ts`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import { mountCodexModal } from '../src/ui/codexModal';
import { createPreviewBaseCampView, type BaseCampView } from '../src/ui/baseCampView';
import type { CodexEntryView, CodexView } from '../src/ui/viewModel';

const WORKTREE_ROOT = path.resolve(__dirname, '..');

// =============================================================================
// Rich Fake DOM Harness (supports document/body/html, LCA, computed styles,
// canvas spies, rAF queue, timers, and hostile throwing stubs)
// =============================================================================

interface SpyCanvas2D {
  readonly ctx: CanvasRenderingContext2D;
  drawCount: number;
  reset(): void;
}

function createSpyCanvas2D(): SpyCanvas2D {
  let drawCount = 0;
  const noop = (): void => {};
  const countDraw = (): void => {
    drawCount += 1;
  };
  const fakeGrad = { addColorStop: noop };
  const ctx = {
    canvas: { width: 64, height: 64 },
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save: noop,
    restore: noop,
    translate: noop,
    rotate: noop,
    scale: noop,
    setTransform: noop,
    resetTransform: noop,
    clearRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    arcTo: noop,
    ellipse: noop,
    rect: noop,
    roundRect: noop,
    clip: noop,
    fill: countDraw,
    stroke: countDraw,
    fillRect: countDraw,
    strokeRect: countDraw,
    fillText: countDraw,
    strokeText: countDraw,
    drawImage: countDraw,
    setLineDash: noop,
    createLinearGradient: () => fakeGrad,
    createRadialGradient: () => fakeGrad,
    measureText: (txt: string) => ({ width: txt.length * 8 }),
  } as unknown as CanvasRenderingContext2D;
  return {
    ctx,
    get drawCount() {
      return drawCount;
    },
    set drawCount(v: number) {
      drawCount = v;
    },
    reset() {
      drawCount = 0;
    },
  };
}

class FakeClassList {
  private readonly set = new Set<string>();
  public add(...tokens: string[]): void {
    for (const t of tokens) {
      if (t) this.set.add(t);
    }
  }
  public remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
  }
  public toggle(token: string, force?: boolean): boolean {
    if (force === true) {
      this.set.add(token);
      return true;
    }
    if (force === false) {
      this.set.delete(token);
      return false;
    }
    if (this.set.has(token)) {
      this.set.delete(token);
      return false;
    }
    this.set.add(token);
    return true;
  }
  public contains(token: string): boolean {
    return this.set.has(token);
  }
  public syncFromString(raw: string): void {
    this.set.clear();
    for (const t of raw.split(/\s+/)) {
      if (t) this.set.add(t);
    }
  }
  public toString(): string {
    return Array.from(this.set).join(' ');
  }
}

interface FakeDocumentLike {
  readonly nodeType: number;
  hidden: boolean;
  activeElement: FakeElement | null;
  readonly documentElement: FakeElement;
  readonly body: FakeElement;
  createElement(tag: string): FakeElement;
  querySelectorAll(selector: string): FakeElement[];
  addEventListener(): void;
  removeEventListener(): void;
}

interface TimelineEntry {
  readonly kind: 'write' | 'computedStyle' | 'qsa';
  readonly detail: string;
  readonly el?: unknown;
}

let currentDoc: FakeDocumentLike | null = null;
let currentGetContextCounter: { count: number } | null = null;
let currentTimeline: TimelineEntry[] | null = null;

function setConnectedSubtree(el: FakeElement, connected: boolean): void {
  el.isConnected = connected;
  for (const child of el.children) {
    setConnectedSubtree(child, connected);
  }
}

function recordWrite(detail: string, el?: unknown): void {
  if (currentTimeline !== null) {
    currentTimeline.push({ kind: 'write', detail, el });
  }
}

function getPostWriteReads(timeline: readonly TimelineEntry[]): readonly TimelineEntry[] {
  const firstWriteIdx = timeline.findIndex((e) => e.kind === 'write');
  if (firstWriteIdx < 0) {
    return [];
  }
  return timeline
    .slice(firstWriteIdx + 1)
    .filter((e) => e.kind === 'computedStyle' || e.kind === 'qsa');
}

class FakeElement {
  public readonly nodeType = 1;
  public readonly tagName: string;
  public readonly classList = new FakeClassList();
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly children: FakeElement[] = [];
  public parentElement: FakeElement | null = null;
  public parentNode: FakeElement | FakeDocumentLike | null = null;
  public id = '';
  public type = '';
  public value = '';
  public placeholder = '';
  public title = '';
  private _hidden = false;
  public disabled = false;
  public tabIndex = 0;
  public isConnected = true;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollHeight = 200;
  public clientHeight = 200;
  public ownerDocument: FakeDocumentLike | null = null;
  public canvasSpy: SpyCanvas2D | null = null;
  private textVal = '';
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();

  constructor(tag: string, ownerDoc: FakeDocumentLike | null = currentDoc) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDoc;
  }

  public get hidden(): boolean {
    return this._hidden;
  }
  public set hidden(val: boolean) {
    recordWrite(`hidden=${String(val)}`, this);
    this._hidden = Boolean(val);
  }

  public get className(): string {
    return this.classList.toString();
  }
  public set className(val: string) {
    recordWrite(`className=${val}`, this);
    this.classList.syncFromString(val);
  }

  public get textContent(): string {
    if (this.children.length === 0) {
      return this.textVal;
    }
    return this.textVal + this.children.map((c) => c.textContent).join('');
  }
  public set textContent(val: string) {
    recordWrite(`textContent=${val}`, this);
    this.textVal = val;
    for (const c of this.children) {
      c.parentElement = null;
      c.parentNode = null;
      setConnectedSubtree(c, false);
    }
    this.children.length = 0;
  }

  public get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }

  public setAttribute(name: string, value: string): void {
    recordWrite(`setAttribute:${name}`, this);
    this.attrs.set(name, String(value));
    if (name === 'hidden') {
      this._hidden = true;
    }
  }
  public getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  public removeAttribute(name: string): void {
    recordWrite(`removeAttribute:${name}`, this);
    this.attrs.delete(name);
    if (name === 'hidden') {
      this._hidden = false;
    }
  }
  public getAttributeNames(): string[] {
    return Array.from(this.attrs.keys());
  }

  public appendChild(child: FakeElement): FakeElement {
    recordWrite('appendChild', this);
    if (child.parentElement && child.parentElement !== this) {
      child.parentElement.removeChild(child);
    } else if (child.parentElement === this) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
    }
    child.parentElement = this;
    child.parentNode = this;
    setConnectedSubtree(child, this.isConnected);
    this.children.push(child);
    return child;
  }

  public insertBefore(child: FakeElement, ref: FakeElement | null): FakeElement {
    recordWrite('insertBefore', this);
    if (child.parentElement) {
      child.parentElement.removeChild(child);
    }
    child.parentElement = this;
    child.parentNode = this;
    setConnectedSubtree(child, this.isConnected);
    const idx = ref ? this.children.indexOf(ref) : -1;
    if (idx >= 0) {
      this.children.splice(idx, 0, child);
    } else {
      this.children.push(child);
    }
    return child;
  }

  public removeChild(child: FakeElement): FakeElement {
    recordWrite('removeChild', this);
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentElement = null;
      child.parentNode = null;
      setConnectedSubtree(child, false);
    }
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    recordWrite('replaceChildren', this);
    for (const c of this.children) {
      c.parentElement = null;
      c.parentNode = null;
      setConnectedSubtree(c, false);
    }
    this.children.length = 0;
    this.textVal = '';
    for (const n of nodes) {
      this.appendChild(n);
    }
  }

  public remove(): void {
    recordWrite('remove', this);
    setConnectedSubtree(this, false);
    if (this.parentElement) {
      this.parentElement.removeChild(this);
    } else {
      this.parentNode = null;
    }
  }

  public contains(node: unknown): boolean {
    if (node === this) return true;
    for (const c of this.children) {
      if (c.contains(node)) return true;
    }
    return false;
  }

  public matches(selector: string): boolean {
    for (const rawPart of selector.split(',')) {
      const part = rawPart.trim();
      if (!part) continue;
      if (part === '[role="dialog"]') {
        if (this.attrs.get('role') === 'dialog') return true;
      } else if (part === '[hidden]') {
        if (this.hidden || this.attrs.has('hidden')) return true;
      } else if (part === 'canvas') {
        if (this.tagName === 'CANVAS') return true;
      } else if (part === 'button') {
        if (this.tagName === 'BUTTON') return true;
      } else if (part === 'button:not([disabled])') {
        if (this.tagName === 'BUTTON' && !this.disabled) return true;
      } else if (part === '[tabindex]:not([tabindex="-1"])') {
        if (this.tabIndex >= 0 && (this.tagName === 'ASIDE' || this.attrs.has('tabindex'))) {
          return true;
        }
      } else if (part === 'input:not([disabled])') {
        if (this.tagName === 'INPUT' && !this.disabled) return true;
      } else if (part === 'select:not([disabled])') {
        if (this.tagName === 'SELECT' && !this.disabled) return true;
      } else if (part === 'textarea:not([disabled])') {
        if (this.tagName === 'TEXTAREA' && !this.disabled) return true;
      } else if (part === '[href]') {
        if (this.attrs.has('href')) return true;
      } else if (part.startsWith('.')) {
        if (this.classList.contains(part.slice(1))) return true;
      } else if (part.startsWith('button[data-')) {
        const attrMatch = /^button\[data-([a-z-]+)\]$/.exec(part);
        if (attrMatch && this.tagName === 'BUTTON') {
          const camel = attrMatch[1]!.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
          if (this.dataset[camel] !== undefined) return true;
        }
      }
    }
    return false;
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    let depth = 0;
    while (cur && depth < 64) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
      depth += 1;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    if (currentTimeline !== null) {
      currentTimeline.push({ kind: 'qsa', detail: selector, el: this });
    }
    const out: FakeElement[] = [];
    const walk = (el: FakeElement): void => {
      for (const c of el.children) {
        if (c.matches(selector)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  public querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  public findByClass(cls: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(cls))[0] ?? null;
  }

  public findAllByClass(cls: string): FakeElement[] {
    return this.findAll((el) => el.classList.contains(cls));
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (el: FakeElement): void => {
      if (pred(el)) out.push(el);
      for (const c of el.children) walk(c);
    };
    walk(this);
    return out;
  }

  public countSubtreeNodes(): number {
    let count = 1;
    for (const c of this.children) count += c.countSubtreeNodes();
    return count;
  }

  public addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  public removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  public dispatch(type: string, init: Record<string, unknown> = {}): void {
    const ev = { type, target: this, ...init };
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn(ev);
    }
  }

  public click(): void {
    let cur: FakeElement | null = this;
    while (cur) {
      for (const fn of [...(cur.listeners.get('click') ?? [])]) {
        fn({ type: 'click', target: this });
      }
      cur = cur.parentElement;
    }
  }

  public focus(): void {
    if (currentDoc) {
      currentDoc.activeElement = this;
    }
  }

  public blur(): void {
    if (currentDoc && currentDoc.activeElement === this) {
      currentDoc.activeElement = null;
    }
  }

  public select(): void {}
  public scrollIntoView(): void {}

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (kind !== '2d') return null;
    if (currentGetContextCounter) {
      currentGetContextCounter.count += 1;
    }
    if (!this.canvasSpy) {
      this.canvasSpy = createSpyCanvas2D();
    }
    return this.canvasSpy.ctx;
  }
}

interface WindowListenerEntry {
  readonly type: string;
  readonly listener: (ev: unknown) => void;
  readonly capture: boolean;
}

interface SyntheticKeyEvent {
  readonly key: string;
  readonly code: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly repeat: boolean;
  readonly isComposing: boolean;
  readonly target: unknown;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  immediatePropagationStopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
  stopImmediatePropagation(): void;
}

interface InstalledEnv {
  readonly doc: FakeDocumentLike;
  readonly html: FakeElement;
  readonly body: FakeElement;
  readonly host: FakeElement;
  readonly win: Record<string, unknown>;
  readonly computedStyles: Map<unknown, Partial<CSSStyleDeclaration>>;
  readonly createdCanvases: FakeElement[];
  readonly getContextCounter: { count: number };
  readonly windowListeners: WindowListenerEntry[];
  readonly pendingRafs: Map<number, FrameRequestCallback>;
  readonly timeline: TimelineEntry[];
  emptyComputedWhenDetached: boolean;
  resetTimeline(): void;
  dispatchWindowKeyDown(init: {
    readonly key: string;
    readonly code?: string;
    readonly shiftKey?: boolean;
    readonly ctrlKey?: boolean;
    readonly metaKey?: boolean;
    readonly altKey?: boolean;
    readonly isComposing?: boolean;
    readonly repeat?: boolean;
    readonly target?: unknown;
  }): SyntheticKeyEvent;
  flushAllRafFrames(max?: number): number;
  restore(): void;
}

const DOM_KEYS = [
  'window',
  'document',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
  'requestAnimationFrame',
  'cancelAnimationFrame',
] as const;

let activeEnv: InstalledEnv | null = null;

function installEnv(): InstalledEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const createdCanvases: FakeElement[] = [];
  const getContextCounter = { count: 0 };
  const computedStyles = new Map<unknown, Partial<CSSStyleDeclaration>>();
  const windowListeners: WindowListenerEntry[] = [];
  const pendingRafs = new Map<number, FrameRequestCallback>();
  const timeline: TimelineEntry[] = [];
  let nextRafId = 1;
  let emptyComputedWhenDetached = false;

  const html = new FakeElement('html', null);
  const body = new FakeElement('body', null);
  const host = new FakeElement('div', null);
  html.appendChild(body);
  body.appendChild(host);

  const doc: FakeDocumentLike = {
    nodeType: 9,
    hidden: false,
    activeElement: null,
    documentElement: html,
    body,
    createElement(tag: string): FakeElement {
      const el = new FakeElement(tag, doc);
      if (el.tagName === 'CANVAS') {
        createdCanvases.push(el);
      }
      return el;
    },
    querySelectorAll(selector: string): FakeElement[] {
      return html.querySelectorAll(selector);
    },
    addEventListener() {},
    removeEventListener() {},
  };

  html.ownerDocument = doc;
  body.ownerDocument = doc;
  host.ownerDocument = doc;
  html.parentElement = null;
  html.parentNode = doc;

  currentDoc = doc;
  currentGetContextCounter = getContextCounter;
  currentTimeline = timeline;

  const rafStub = (cb: FrameRequestCallback): number => {
    const id = nextRafId++;
    pendingRafs.set(id, cb);
    return id;
  };
  const cancelRafStub = (id: number): void => {
    pendingRafs.delete(id);
  };

  const win: Record<string, unknown> = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search: '' },
    getComputedStyle(el: unknown): Partial<CSSStyleDeclaration> {
      timeline.push({ kind: 'computedStyle', detail: 'getComputedStyle', el });
      if (
        emptyComputedWhenDetached &&
        el !== null &&
        typeof el === 'object' &&
        (el as { readonly isConnected?: boolean }).isConnected === false
      ) {
        return { display: '', visibility: '', zIndex: '', position: '' };
      }
      return computedStyles.get(el) ?? { display: 'block', visibility: 'visible', zIndex: 'auto' };
    },
    addEventListener(
      type: string,
      listener: (ev: unknown) => void,
      options?: boolean | { readonly capture?: boolean },
    ) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      windowListeners.push({ type, listener, capture });
    },
    removeEventListener(
      type: string,
      listener: (ev: unknown) => void,
      options?: boolean | { readonly capture?: boolean },
    ) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      const idx = windowListeners.findIndex(
        (l) => l.type === type && l.listener === listener && l.capture === capture,
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
    requestAnimationFrame: rafStub,
    cancelAnimationFrame: cancelRafStub,
    matchMedia: () => ({ matches: false }),
  };

  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLCanvasElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'requestAnimationFrame', { value: rafStub, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', { value: cancelRafStub, configurable: true, writable: true });

  return {
    doc,
    html,
    body,
    host,
    win,
    computedStyles,
    createdCanvases,
    getContextCounter,
    windowListeners,
    pendingRafs,
    timeline,
    get emptyComputedWhenDetached(): boolean {
      return emptyComputedWhenDetached;
    },
    set emptyComputedWhenDetached(v: boolean) {
      emptyComputedWhenDetached = v;
    },
    resetTimeline() {
      timeline.length = 0;
    },
    dispatchWindowKeyDown(init) {
      const ev: SyntheticKeyEvent = {
        key: init.key,
        code: init.code ?? init.key,
        shiftKey: Boolean(init.shiftKey),
        ctrlKey: Boolean(init.ctrlKey),
        metaKey: Boolean(init.metaKey),
        altKey: Boolean(init.altKey),
        repeat: Boolean(init.repeat),
        isComposing: Boolean(init.isComposing),
        target: init.target !== undefined ? init.target : (doc.activeElement ?? host),
        defaultPrevented: false,
        propagationStopped: false,
        immediatePropagationStopped: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          this.propagationStopped = true;
        },
        stopImmediatePropagation() {
          this.immediatePropagationStopped = true;
        },
      };
      for (const entry of [...windowListeners]) {
        if (entry.type === 'keydown') {
          entry.listener(ev);
          if (ev.immediatePropagationStopped) break;
        }
      }
      return ev;
    },
    flushAllRafFrames(max = 30) {
      let frames = 0;
      while (pendingRafs.size > 0 && frames < max) {
        const batch = Array.from(pendingRafs.entries());
        pendingRafs.clear();
        for (const [, cb] of batch) cb(frames * 16);
        frames += 1;
      }
      return frames;
    },
    restore() {
      currentDoc = null;
      currentGetContextCounter = null;
      currentTimeline = null;
      pendingRafs.clear();
      for (const [key, desc] of saved.entries()) {
        if (desc === undefined) {
          Reflect.deleteProperty(globalThis, key);
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  };
}

function createDialogStack(
  doc: FakeDocumentLike,
  parent: FakeElement,
  zIndex: string,
  position = 'fixed',
): { readonly backdrop: FakeElement; readonly dialog: FakeElement; readonly btn: FakeElement } {
  const backdrop = doc.createElement('div');
  backdrop.style.position = position;
  backdrop.style.zIndex = zIndex;
  const dialog = doc.createElement('section');
  dialog.setAttribute('role', 'dialog');
  const btn = doc.createElement('button');
  btn.textContent = 'dialog-btn';
  dialog.appendChild(btn);
  backdrop.appendChild(dialog);
  parent.appendChild(backdrop);
  return { backdrop, dialog, btn };
}

function build84CodexView(): CodexView {
  const entries: CodexEntryView[] = CONTENT_PACK.species.map((sp, i) => ({
    speciesId: sp.id,
    name: sp.name,
    clan: sp.clan,
    element: sp.element,
    rarity: sp.rarity,
    discovered: i < 30,
    boundCount: i < 12 ? 1 : 0,
    habitatLabel: `第 ${(i % 5) + 1} 层`,
    floors: [(i % 5) + 1],
    minFloor: (i % 5) + 1,
    lore: sp.description,
    bondHint: i === 0 ? '先叠两层虚弱再行结契' : null,
    playstyleTip: i < 30 ? '稳步压制后排并衔接结契' : undefined,
    weaknessNote: i < 30 ? '惧怕高爆发速决' : undefined,
    baseStats: sp.baseStats,
    skills: [
      {
        id: `${sp.id}_sk0`,
        name: '夜影爪',
        trigger: 'active',
        description: '造成伤害并施加虚弱。',
      },
    ],
    signatureAffixes: [
      {
        id: `affix_${i}`,
        name: '幽纹初现',
        polarity: 'positive',
        summary: '攻击命中附加侵蚀。',
      },
    ],
  }));
  return {
    entries,
    boundSpeciesCount: 12,
    totalSpecies: entries.length,
    discoveredCount: 30,
    completionPct: Math.round((12 / entries.length) * 100),
    globalBonusSummary: '全员属性 +1.4%',
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. R102 [P1-1]: BaseCampOverlay z-index / LCA / visibility / static / 1024 / focus
// =============================================================================

describe('R69-B7R Fix 1 [R102 P1-1]: BaseCampOverlay z-index, LCA, visibility, static guard, 1024 cap & focus safety', () => {
  it('never deadlocks Tab/Enter/C/H behind lower-z dialogs (z=55..60) or CSS-hidden high-z dialogs (display:none, visibility:hidden|collapse, aria-hidden="true")', () => {
    const env = installEnv();
    activeEnv = env;
    const onStartRun = vi.fn();
    const onOpenCodex = vi.fn();
    const onOpenChronicle = vi.fn();
    const onUiSound = vi.fn();
    const view: BaseCampView = createPreviewBaseCampView();

    const ctrl = mountBaseCampOverlay(env.host as unknown as HTMLElement, {
      onStartRun,
      onOpenCodex,
      onOpenChronicle,
      onUiSound,
    });
    try {
      ctrl.update(view, { isPreview: false, reducedMotion: true });
      const baseCampBackdrop = env.host.findByClass('nc-basecamp-backdrop')!;
      baseCampBackdrop.style.position = 'fixed';
      baseCampBackdrop.style.zIndex = '65';

      // Mount lower-z (z=55, z=60) dialogs AFTER basecamp in DOM AND focus inside z=60!
      createDialogStack(env.doc, env.host, '55');
      const low60 = createDialogStack(env.doc, env.host, '60');
      low60.btn.focus();

      // Mount CSS-hidden high-z (z=90) dialogs covering display:none, visibility:hidden, visibility:collapse, aria-hidden="true"
      const hDispInline = createDialogStack(env.doc, env.host, '90');
      hDispInline.backdrop.style.display = 'none';
      const hDispComputed = createDialogStack(env.doc, env.host, '90');
      env.computedStyles.set(hDispComputed.backdrop, { display: 'none', visibility: 'visible', zIndex: '90', position: 'fixed' });
      const hVisHidden = createDialogStack(env.doc, env.host, '90');
      hVisHidden.dialog.style.visibility = 'hidden';
      const hVisCollapse = createDialogStack(env.doc, env.host, '90');
      env.computedStyles.set(hVisCollapse.dialog, { display: 'block', visibility: 'collapse', zIndex: '90', position: 'fixed' });
      const hAriaHidden = createDialogStack(env.doc, env.host, '90');
      hAriaHidden.backdrop.setAttribute('aria-hidden', 'true');

      // Tab, C, H, Enter MUST ALL remain responsive on BaseCamp (z=65)!
      const tabEv = env.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(tabEv.propagationStopped).toBe(true);

      const cEv = env.dispatchWindowKeyDown({ key: 'c', code: 'KeyC' });
      expect(cEv.defaultPrevented).toBe(true);
      expect(onOpenCodex).toHaveBeenCalledTimes(1);

      const hEv = env.dispatchWindowKeyDown({ key: 'h', code: 'KeyH' });
      expect(hEv.defaultPrevented).toBe(true);
      expect(onOpenChronicle).toHaveBeenCalledTimes(1);

      // Move focus to shell (non-button) so Enter triggers onStartRun
      const shell = env.host.findByClass('nc-basecamp-shell')!;
      shell.focus();
      const enterEv = env.dispatchWindowKeyDown({ key: 'Enter', code: 'Enter' });
      expect(enterEv.defaultPrevented).toBe(true);
      expect(onStartRun).toHaveBeenCalledTimes(1);
    } finally {
      ctrl.destroy();
    }
  });

  it('scans document first for external higher dialogs (z=90), resolves cross-container LCA, and enforces position:static (non-flex/grid) guard', () => {
    const env = installEnv();
    activeEnv = env;
    const onOpenCodex = vi.fn();
    const view: BaseCampView = createPreviewBaseCampView();

    // Shared app shell with z-index: 1 containing two sibling containers: hostA (BaseCamp) & hostB (external dialogs)
    const appShell = env.doc.createElement('div');
    appShell.style.position = 'relative';
    appShell.style.zIndex = '1';
    const hostA = env.doc.createElement('div');
    const hostB = env.doc.createElement('div');
    appShell.appendChild(hostA);
    appShell.appendChild(hostB);
    env.body.appendChild(appShell);

    const ctrl = mountBaseCampOverlay(hostA as unknown as HTMLElement, {
      onOpenCodex,
      onStartRun: vi.fn(),
    });
    try {
      ctrl.update(view, { isPreview: false, reducedMotion: true });
      const baseCampBackdrop = hostA.findByClass('nc-basecamp-backdrop')!;
      baseCampBackdrop.style.position = 'fixed';
      baseCampBackdrop.style.zIndex = '65';

      // 1. External lower dialog (z=55) in sibling hostB under shared appShell(z=1) -> LCA is appShell -> 55 < 65 -> BaseCamp stays responsive
      const extLow = createDialogStack(env.doc, hostB, '55');
      const cOk = env.dispatchWindowKeyDown({ key: 'c', code: 'KeyC' });
      expect(cOk.defaultPrevented).toBe(true);
      expect(onOpenCodex).toHaveBeenCalledTimes(1);
      extLow.backdrop.remove();

      // 2. External dialog wrapped in position:static; z-index:95 inside display:block parent -> bogus z=95 IGNORED -> BaseCamp stays responsive!
      const staticWrap = env.doc.createElement('div');
      staticWrap.style.position = 'static';
      staticWrap.style.zIndex = '95';
      env.computedStyles.set(hostB, { display: 'block', visibility: 'visible', zIndex: 'auto', position: 'static' });
      hostB.appendChild(staticWrap);
      const staticInner = createDialogStack(env.doc, staticWrap, '55');
      const cStaticBlock = env.dispatchWindowKeyDown({ key: 'c', code: 'KeyC' });
      expect(cStaticBlock.defaultPrevented).toBe(true);
      expect(onOpenCodex).toHaveBeenCalledTimes(2);

      // 3. Same position:static; z-index:95 wrapper inside a display:flex parent -> flex item z-index IS honored (95 > 65) -> BaseCamp yields!
      hostB.style.display = 'flex';
      env.computedStyles.set(hostB, { display: 'flex', visibility: 'visible', zIndex: 'auto', position: 'static' });
      const cStaticFlex = env.dispatchWindowKeyDown({ key: 'c', code: 'KeyC' });
      expect(cStaticFlex.defaultPrevented).toBe(false);
      expect(onOpenCodex).toHaveBeenCalledTimes(2);
      staticInner.backdrop.remove();
      staticWrap.remove();
      hostB.style.display = 'block';

      // 4. External positioned z=90 dialog in sibling hostB (even without focus!) -> document scan catches it -> BaseCamp yields!
      const extHigh = createDialogStack(env.doc, hostB, '90');
      const cBlocked = env.dispatchWindowKeyDown({ key: 'c', code: 'KeyC' });
      expect(cBlocked.defaultPrevented).toBe(false);
      expect(onOpenCodex).toHaveBeenCalledTimes(2);
      extHigh.backdrop.remove();
    } finally {
      ctrl.destroy();
    }
  });

  it('terminates visibility walk at <html> (ignores document.hidden=true), guards cycles, caps 1024 dialogs, isolates throwing items, and survives null window/document', () => {
    const env = installEnv();
    activeEnv = env;
    const onOpenCodex = vi.fn();
    const view: BaseCampView = createPreviewBaseCampView();
    const ctrl = mountBaseCampOverlay(env.host as unknown as HTMLElement, {
      onOpenCodex,
      onStartRun: vi.fn(),
    });
    try {
      ctrl.update(view, { isPreview: false, reducedMotion: true });
      const baseCampBackdrop = env.host.findByClass('nc-basecamp-backdrop')!;
      baseCampBackdrop.style.position = 'fixed';
      baseCampBackdrop.style.zIndex = '65';

      // 1. Background tab: document.hidden = true MUST NOT cause visible z=90 dialog to appear hidden!
      const codexTop = createDialogStack(env.doc, env.host, '90');
      env.doc.hidden = true;
      const evBgTab = env.dispatchWindowKeyDown({ key: 'c', code: 'KeyC' });
      expect(evBgTab.defaultPrevented).toBe(false);
      expect(onOpenCodex).not.toHaveBeenCalled();
      env.doc.hidden = false;
      codexTop.backdrop.remove();

      // 2. Cyclic parentElement chain must NOT infinite-loop
      const cyclicA = env.doc.createElement('div');
      const cyclicDlg = env.doc.createElement('section');
      cyclicDlg.setAttribute('role', 'dialog');
      cyclicA.appendChild(cyclicDlg);
      env.host.appendChild(cyclicA);
      cyclicA.parentElement = cyclicDlg;
      expect(() => env.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' })).not.toThrow();
      cyclicA.parentElement = env.host;
      cyclicA.remove();

      // 3. dialogs.length = 1_000_000 capped at 1024 & throwing item getter isolated
      let maxAccessedIndex = -1;
      const shell = env.host.findByClass('nc-basecamp-shell')!;
      const hugeList = new Proxy(
        { length: 1_000_000 },
        {
          get(target, prop) {
            if (prop === 'length') return target.length;
            const idx = Number(prop);
            if (Number.isInteger(idx)) {
              if (idx > maxAccessedIndex) maxAccessedIndex = idx;
              if (idx === 0) return shell;
              if (idx === 1) throw new Error('hostile item getter');
              return undefined;
            }
            return undefined;
          },
        },
      );
      const origDocQsa = env.doc.querySelectorAll;
      env.doc.querySelectorAll = (() => hugeList) as unknown as typeof env.doc.querySelectorAll;
      try {
        const resHuge = env.dispatchWindowKeyDown({ key: 'c', code: 'KeyC' });
        expect(resHuge.defaultPrevented).toBe(true);
        expect(maxAccessedIndex).toBeLessThan(1024);
      } finally {
        env.doc.querySelectorAll = origDocQsa;
      }

      // 4. globalThis.window = null & globalThis.document = null do NOT throw
      const origWin = globalThis.window;
      const origDoc = globalThis.document;
      try {
        Object.defineProperty(globalThis, 'window', { value: null, configurable: true, writable: true });
        Object.defineProperty(globalThis, 'document', { value: null, configurable: true, writable: true });
        expect(() => ctrl.update(view, { isPreview: false, reducedMotion: true })).not.toThrow();
      } finally {
        Object.defineProperty(globalThis, 'window', { value: origWin, configurable: true, writable: true });
        Object.defineProperty(globalThis, 'document', { value: origDoc, configurable: true, writable: true });
      }
    } finally {
      ctrl.destroy();
    }
  });

  it('guards open focus against higher dialogs (codex z=90 / chronicle z=85) and validates !hasHigherVisibleDialog(true) + isElementVisible(target) before restoring focus on close/destroy', () => {
    const env = installEnv();
    activeEnv = env;
    const view: BaseCampView = createPreviewBaseCampView();

    const openerBtn = env.doc.createElement('button');
    openerBtn.textContent = 'opener';
    env.body.appendChild(openerBtn);

    const ctrl = mountBaseCampOverlay(env.host as unknown as HTMLElement, {
      onStartRun: vi.fn(),
    });
    try {
      const baseCampBackdrop = env.host.findByClass('nc-basecamp-backdrop')!;
      baseCampBackdrop.style.position = 'fixed';
      baseCampBackdrop.style.zIndex = '65';

      // 1. Open BaseCamp while codexModal (z=90) is ALREADY open -> MUST NOT steal focus!
      const codexTop = createDialogStack(env.doc, env.body, '90');
      codexTop.btn.focus();
      ctrl.update(view, { isPreview: false, reducedMotion: true });
      expect(env.doc.activeElement).toBe(codexTop.btn);
      ctrl.update(null);
      expect(env.doc.activeElement).toBe(codexTop.btn);
      codexTop.backdrop.remove();

      // 2. Open BaseCamp normally from visible openerBtn -> focuses startBtn; close -> restores openerBtn
      openerBtn.focus();
      ctrl.update(view, { isPreview: false, reducedMotion: true });
      const startBtn = env.host.findByClass('nc-basecamp-start-btn')!;
      expect(env.doc.activeElement).toBe(startBtn);
      ctrl.update(null);
      expect(env.doc.activeElement).toBe(openerBtn);

      // 3. Close while higher dialog (chronicle z=85) is open -> MUST NOT steal focus back to openerBtn!
      openerBtn.focus();
      ctrl.update(view, { isPreview: false, reducedMotion: true });
      const chronicleTop = createDialogStack(env.doc, env.body, '85');
      chronicleTop.btn.focus();
      ctrl.update(null);
      expect(env.doc.activeElement).toBe(chronicleTop.btn);
      chronicleTop.backdrop.remove();

      // 4. Close when previouslyFocused became hidden (visibility: collapse) -> MUST NOT focus hidden openerBtn!
      openerBtn.focus();
      ctrl.update(view, { isPreview: false, reducedMotion: true });
      expect(env.doc.activeElement).toBe(startBtn);
      openerBtn.style.visibility = 'collapse';
      ctrl.update(null);
      expect(env.doc.activeElement).not.toBe(openerBtn);
      openerBtn.style.visibility = '';

      // 5. Destroy while open restores visible openerBtn; destroy while higher dialog open does NOT steal focus!
      openerBtn.focus();
      ctrl.update(view, { isPreview: false, reducedMotion: true });
      expect(env.doc.activeElement).toBe(startBtn);
      ctrl.destroy();
      expect(env.doc.activeElement).toBe(openerBtn);
    } finally {
      ctrl.destroy();
    }

    // 6. Destroy while higher dialog open must NOT restore focus over the higher dialog
    const ctrl2 = mountBaseCampOverlay(env.host as unknown as HTMLElement, {
      onStartRun: vi.fn(),
    });
    const baseCampBackdrop2 = env.host.findByClass('nc-basecamp-backdrop')!;
    baseCampBackdrop2.style.position = 'fixed';
    baseCampBackdrop2.style.zIndex = '65';
    openerBtn.focus();
    ctrl2.update(view, { isPreview: false, reducedMotion: true });
    const codexHigher = createDialogStack(env.doc, env.body, '90');
    codexHigher.btn.focus();
    ctrl2.destroy();
    expect(env.doc.activeElement).toBe(codexHigher.btn);
    codexHigher.backdrop.remove();
  });
});

// =============================================================================
// 2. R102 [P1-3]: CodexModal 1500ms Idle Closed-Release Window & Zero-Reopen-Spike
// =============================================================================

describe('R69-B7R Fix 2 [R102 P1-3]: CodexModal short idle release window avoids redundant cold rebuilds while reclaiming idle canvases', () => {
  it('keeps cached cards & canvases warm for quick close->reopen within 1500ms (0 new canvases / 0 getContext calls), then fully reclaims after 1500ms idle', () => {
    vi.useFakeTimers();
    const env = installEnv();
    activeEnv = env;
    const codexView = build84CodexView();
    const modal = mountCodexModal(env.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    const skeletonNodes = env.host.countSubtreeNodes();

    try {
      // Cold open preserves R65-B/R67/R69-B9C 24-immediate-card / 20-sync-portrait / 67-canvas Frame-0 lock (tightening 127 -> 67)
      const totalSpeciesCount = CONTENT_PACK.species.length;
      const expectedTotalCanvases = totalSpeciesCount * 3 + 3;
      modal.open(codexView);
      expect(env.host.findAllByClass('nc-codex-card')).toHaveLength(24);
      expect(env.createdCanvases).toHaveLength(67);
      env.flushAllRafFrames();
      expect(env.host.findAllByClass('nc-codex-card')).toHaveLength(totalSpeciesCount);
      expect(env.host.querySelectorAll('canvas')).toHaveLength(expectedTotalCanvases);

      const firstCardBeforeClose = env.host.findAllByClass('nc-codex-card')[0]!;
      const createdBeforeClose = env.createdCanvases.length;

      // Close and wait 500ms (short quick-toggle window < 1500ms) -> cache MUST remain warm!
      modal.close();
      vi.advanceTimersByTime(500);
      expect(env.host.querySelectorAll('canvas')).toHaveLength(expectedTotalCanvases);

      // Reopen at t=500ms -> cancels pending release timer, 0 new canvases, 0 getContext('2d'), exact same card node!
      env.getContextCounter.count = 0;
      modal.open(codexView);
      vi.advanceTimersByTime(2000);
      expect(env.host.findAllByClass('nc-codex-card')[0]).toBe(firstCardBeforeClose);
      expect(env.createdCanvases.length).toBe(createdBeforeClose);
      expect(env.getContextCounter.count).toBe(0);

      // Close and stay idle past 1500ms -> full zero-canvas & skeleton-node reclamation!
      modal.close();
      vi.advanceTimersByTime(1499);
      expect(env.host.querySelectorAll('canvas')).toHaveLength(expectedTotalCanvases);
      vi.advanceTimersByTime(1);
      expect(env.host.querySelectorAll('canvas')).toHaveLength(0);
      expect(env.host.countSubtreeNodes()).toBe(skeletonNodes);
      expect(env.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 3. R102 [P2-5] + @mon-core [R103-4][P1]: Codex Signature, Dialog Stack & Destroy Immunity
// =============================================================================

describe('R69-B7R Fix 3 [R102 P2-5 & R103-4 P1]: CodexModal signature coverage, dialog/focus guards & isolated destroy()', () => {
  it('re-renders on update() when DPR or any of the 8 previously omitted entry fields change (clan, element, rarity, bondHint, lore, skills name/desc, affixes name/summary)', () => {
    const env = installEnv();
    activeEnv = env;
    const baseView = build84CodexView();
    const modal = mountCodexModal(env.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });

    try {
      modal.open(baseView);
      const detailPane = env.host.findByClass('nc-codex-detail-pane')!;
      const mutateEntry0 = (patch: Partial<CodexEntryView>): CodexView => ({
        ...baseView,
        entries: baseView.entries.map((entry, idx) => (idx === 0 ? { ...entry, ...patch } : entry)),
      });

      // 1. DPR 1 -> 2 on identical CodexView object triggers redraw at 2x resolution
      const portrait1x = detailPane.findByClass('nc-detail-portrait-frame')!.querySelectorAll('canvas')[0]!;
      expect(portrait1x.width).toBe(96);
      env.win.devicePixelRatio = 2;
      modal.update(baseView);
      const portrait2x = detailPane.findByClass('nc-detail-portrait-frame')!.querySelectorAll('canvas')[0]!;
      expect(portrait2x.width).toBe(192);

      // 2. clan change
      const nextClan = baseView.entries[0]!.clan === 'ember' ? 'seal' : 'ember';
      modal.update(mutateEntry0({ clan: nextClan }));
      expect(detailPane.textContent).toContain(nextClan === 'seal' ? '刻印' : '残薪');

      // 3. element change
      const nextElement = baseView.entries[0]!.element === 'fire' ? 'water' : 'fire';
      modal.update(mutateEntry0({ element: nextElement }));
      expect(detailPane.textContent).toContain(nextElement === 'water' ? '五行 · 水' : '五行 · 火');

      // 4. rarity change
      modal.update(mutateEntry0({ rarity: 'boss' }));
      expect(detailPane.textContent).toContain('首领');

      // 5. bondHint change
      modal.update(mutateEntry0({ bondHint: '夜幕降临后先破盾再结契' }));
      expect(detailPane.textContent).toContain('夜幕降临后先破盾再结契');

      // 6. lore change
      modal.update(mutateEntry0({ lore: '热更新后的兽谱纪要考证文本。' }));
      expect(detailPane.textContent).toContain('热更新后的兽谱纪要考证文本。');

      // 7. skills[].name & skills[].description change
      modal.update(
        mutateEntry0({
          skills: [
            {
              id: `${baseView.entries[0]!.speciesId}_sk0`,
              name: '断夜回响斩',
              trigger: 'active',
              description: '热更新技能描述：击碎护盾并施加双层虚弱。',
            },
          ],
        }),
      );
      expect(detailPane.textContent).toContain('断夜回响斩');
      expect(detailPane.textContent).toContain('热更新技能描述：击碎护盾并施加双层虚弱。');

      // 8. signatureAffixes[].name & signatureAffixes[].summary change
      modal.update(
        mutateEntry0({
          signatureAffixes: [
            {
              id: 'affix_0',
              name: '玄烬刻痕',
              polarity: 'positive',
              summary: '热更新词条说明：回合末追加余烬伤害。',
            },
          ],
        }),
      );
      expect(detailPane.textContent).toContain('玄烬刻痕');
      expect(detailPane.textContent).toContain('热更新词条说明：回合末追加余烬伤害。');
    } finally {
      modal.destroy();
    }
  });

  it('hardens CodexModal hasHigherOpenDialog() (document-first, LCA, visibility:collapse, 1024 cap, null window/doc) and guards open() focus against higher dialogs', () => {
    const env = installEnv();
    activeEnv = env;
    const codexView = build84CodexView();

    const appShell = env.doc.createElement('div');
    appShell.style.position = 'relative';
    appShell.style.zIndex = '1';
    const hostA = env.doc.createElement('div');
    const hostB = env.doc.createElement('div');
    appShell.appendChild(hostA);
    appShell.appendChild(hostB);
    env.body.appendChild(appShell);

    const modal = mountCodexModal(hostA as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      const codexBackdrop = hostA.findByClass('nc-codex-backdrop')!;
      codexBackdrop.style.position = 'fixed';
      codexBackdrop.style.zIndex = '90';

      // 1. External z=95 dialog in sibling hostB is already open -> modal.open() MUST NOT steal focus to closeBtn!
      const higherExt = createDialogStack(env.doc, hostB, '95');
      higherExt.btn.focus();
      modal.open(codexView);
      expect(env.doc.activeElement).toBe(higherExt.btn);

      // Escape while higher external z=95 dialog is visible -> Codex yields!
      const escBlocked = env.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(escBlocked.defaultPrevented).toBe(false);
      expect(modal.isOpen()).toBe(true);

      // 2. Setting visibility: collapse on higher external dialog makes it invisible -> Codex responds to Escape!
      env.computedStyles.set(higherExt.dialog, {
        display: 'block',
        visibility: 'collapse',
        zIndex: '95',
        position: 'fixed',
      });
      const escCollapse = env.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(escCollapse.defaultPrevented).toBe(true);
      expect(modal.isOpen()).toBe(false);
      higherExt.backdrop.remove();

      // 3. Reopen with external lower dialog (z=65) under shared appShell(z=1) -> LCA is appShell -> 65 < 90 -> Codex stays responsive!
      const lowerExt = createDialogStack(env.doc, hostB, '65');
      lowerExt.btn.focus();
      modal.open(codexView);
      const closeBtn = hostA.findAll((el) => el.getAttribute('aria-label') === '关闭兽谱')[0]!;
      expect(env.doc.activeElement).toBe(closeBtn);
      lowerExt.btn.focus();
      const tabOk = env.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(tabOk.propagationStopped).toBe(true);
      lowerExt.backdrop.remove();

      // 4. Huge dialogs.length = 1_000_000 capped at 1024 & null window/document safe
      let maxIdx = -1;
      const modalEl = hostA.findByClass('nc-codex-modal')!;
      const hugeList = new Proxy(
        { length: 1_000_000 },
        {
          get(target, prop) {
            if (prop === 'length') return target.length;
            const i = Number(prop);
            if (Number.isInteger(i)) {
              if (i > maxIdx) maxIdx = i;
              if (i === 0) return modalEl;
              if (i === 1) throw new Error('bad dialog slot');
              return undefined;
            }
            return undefined;
          },
        },
      );
      const origQsa = env.doc.querySelectorAll;
      env.doc.querySelectorAll = (() => hugeList) as unknown as typeof env.doc.querySelectorAll;
      try {
        const tabHuge = env.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(tabHuge.propagationStopped).toBe(true);
        expect(maxIdx).toBeLessThan(1024);
      } finally {
        env.doc.querySelectorAll = origQsa;
      }

      const origWin = globalThis.window;
      const origDoc = globalThis.document;
      try {
        Object.defineProperty(globalThis, 'window', { value: null, configurable: true, writable: true });
        Object.defineProperty(globalThis, 'document', { value: null, configurable: true, writable: true });
        expect(() => modal.update(codexView)).not.toThrow();
      } finally {
        Object.defineProperty(globalThis, 'window', { value: origWin, configurable: true, writable: true });
        Object.defineProperty(globalThis, 'document', { value: origDoc, configurable: true, writable: true });
      }
    } finally {
      modal.destroy();
    }
  });

  it('[R103-4][P1] isolates every teardown step in destroy() so throwing child stubs never leak global window capture listeners, pending rAFs, timers, or canvases', () => {
    vi.useFakeTimers();
    const env = installEnv();
    activeEnv = env;
    const codexView = build84CodexView();
    const modal = mountCodexModal(env.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });

    modal.open(codexView);
    expect(env.pendingRafs.size).toBeGreaterThanOrEqual(1);
    expect(env.windowListeners.length).toBeGreaterThanOrEqual(2);

    const filterBar = env.host.findByClass('nc-codex-filters')!;
    const searchInput = env.host.findByClass('nc-codex-search-input')!;
    const detailPane = env.host.findByClass('nc-codex-detail-pane')!;
    const backdrop = env.host.findByClass('nc-codex-backdrop')!;

    // Sabotage multiple child DOM methods to throw, AND remove backdrop.remove() to test parentNode.removeChild fallback
    filterBar.removeEventListener = () => {
      throw new Error('filterBar removeEventListener boom');
    };
    searchInput.removeEventListener = () => {
      throw new Error('searchInput removeEventListener boom');
    };
    detailPane.replaceChildren = () => {
      throw new Error('detailPane replaceChildren boom');
    };
    const firstCanvas = env.createdCanvases[0]!;
    Object.defineProperty(firstCanvas, 'width', {
      configurable: true,
      get: () => 0,
      set() {
        throw new Error('canvas width setter boom');
      },
    });
    Object.defineProperty(backdrop, 'remove', {
      value: undefined,
      configurable: true,
      writable: true,
    });

    expect(() => modal.destroy()).not.toThrow();

    // 1. Global window keydown (capture) & resize MUST be 100% detached!
    expect(env.windowListeners).toHaveLength(0);
    // 2. All pending rAFs MUST be cancelled!
    expect(env.pendingRafs.size).toBe(0);
    // 3. Remaining canvases MUST be zeroed!
    const nonZeroRemaining = env.createdCanvases
      .slice(1)
      .filter((c) => c.width > 0 || c.height > 0);
    expect(nonZeroRemaining).toHaveLength(0);
    // 4. Backdrop MUST be hidden and detached via parentNode.removeChild fallback!
    expect(backdrop.hidden).toBe(true);
    expect(backdrop.parentElement).toBeNull();
    // 5. destroyed === true in finally: subsequent open/update/destroy are strict no-ops
    expect(modal.isOpen()).toBe(false);
    modal.open(codexView);
    expect(modal.isOpen()).toBe(false);
  });
});

// =============================================================================
// 4. R2 Audit Fixes: Zero Write->Read Timelines, Same-Z Contracts, Detached
//    destroy() Focus Restoration, Two-Pass Visibility, Dual try/catch Removal,
//    CSS-Wide Keywords, Key Pre-Filter, No Active Re-Scan, Nested LCA & R110-2
// =============================================================================

describe('R69-B7R R2 [P1-1..5 & P2-1..5]: Zero Write->Read timelines, detached destroy() focus, dual remove fallback, CSS keywords, nested LCA & isolation', () => {
  it('[P1-1][P1-2][P1-4] enforces 0 Write->getComputedStyle/QSA timelines across BaseCamp & Codex open/update/close/destroy', () => {
    const env = installEnv();
    activeEnv = env;
    const view: BaseCampView = createPreviewBaseCampView();
    const codexView = build84CodexView();

    const openerBtn = env.doc.createElement('button');
    openerBtn.textContent = 'opener';
    env.body.appendChild(openerBtn);

    // Mount a lower-z visible sibling dialog so hasHigher* actually walks computed styles
    const lowSibling = createDialogStack(env.doc, env.body, '40');

    // --- A. BaseCampOverlay timelines ---
    const bc = mountBaseCampOverlay(env.host as unknown as HTMLElement, {
      onStartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    const bcBackdrop = env.host.findByClass('nc-basecamp-backdrop')!;
    bcBackdrop.style.position = 'fixed';
    bcBackdrop.style.zIndex = '65';

    // 1. BaseCamp initial open: 0 post-write getComputedStyle/QSA
    openerBtn.focus();
    env.resetTimeline();
    bc.update(view, { isPreview: false, reducedMotion: true });
    expect(getPostWriteReads(env.timeline), 'BaseCamp initial open must have 0 Write->Read').toHaveLength(0);

    // 2. BaseCamp steady-state open update (focus on startBtn -> prevFocusKey === null): 0 reads at all!
    const startBtn = env.host.findByClass('nc-basecamp-start-btn')!;
    expect(env.doc.activeElement).toBe(startBtn);
    env.resetTimeline();
    bc.update(view, { isPreview: false, reducedMotion: true });
    expect(
      env.timeline.filter((e) => e.kind === 'computedStyle' || e.kind === 'qsa'),
      'BaseCamp steady-state open update must skip hasHigherVisibleDialog completely',
    ).toHaveLength(0);

    // 3. BaseCamp open update with prevFocusKey !== null (starter card focused): 0 Write->Read!
    const starterCard = env.host.findByClass('nc-starter-card')!;
    starterCard.focus();
    env.resetTimeline();
    bc.update(view, { isPreview: false, reducedMotion: true });
    expect(getPostWriteReads(env.timeline), 'BaseCamp open update with prevFocusKey must have 0 Write->Read').toHaveLength(0);

    // 4. BaseCamp close (update(null)): 0 post-write getComputedStyle/QSA & restores focus to openerBtn
    env.resetTimeline();
    bc.update(null);
    expect(getPostWriteReads(env.timeline), 'BaseCamp close must have 0 Write->Read').toHaveLength(0);
    expect(env.doc.activeElement).toBe(openerBtn);

    // 5. BaseCamp destroy() while open: 0 post-write getComputedStyle/QSA & restores focus to openerBtn
    bc.update(view, { isPreview: false, reducedMotion: true });
    env.resetTimeline();
    bc.destroy();
    expect(getPostWriteReads(env.timeline), 'BaseCamp destroy() must have 0 Write->Read').toHaveLength(0);
    expect(env.doc.activeElement).toBe(openerBtn);

    // --- B. CodexModal timelines ---
    const codex = mountCodexModal(env.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    const codexBackdrop = env.host.findByClass('nc-codex-backdrop')!;
    codexBackdrop.style.position = 'fixed';
    codexBackdrop.style.zIndex = '90';

    // 1. Codex initial open (127 canvases / 1000+ DOM writes): 0 post-write getComputedStyle/QSA
    openerBtn.focus();
    env.resetTimeline();
    codex.open(codexView);
    expect(getPostWriteReads(env.timeline), 'Codex cold open must have 0 Write->Read').toHaveLength(0);

    // 2. Codex steady-state re-open while open & focused inside: 0 Write->Read (and 0 reads at all!)
    env.resetTimeline();
    codex.open(codexView);
    expect(
      env.timeline.filter((e) => e.kind === 'computedStyle' || e.kind === 'qsa'),
      'Codex steady-state re-open while focused inside must trigger 0 reads',
    ).toHaveLength(0);

    // 3. Codex close(): 0 post-write getComputedStyle/QSA & restores focus
    env.resetTimeline();
    codex.close();
    expect(getPostWriteReads(env.timeline), 'Codex close() must have 0 Write->Read').toHaveLength(0);
    expect(env.doc.activeElement).toBe(openerBtn);

    // 4. Codex destroy() while open: 0 post-write getComputedStyle/QSA & restores focus
    codex.open(codexView);
    env.resetTimeline();
    codex.destroy();
    expect(getPostWriteReads(env.timeline), 'Codex destroy() must have 0 Write->Read').toHaveLength(0);
    expect(env.doc.activeElement).toBe(openerBtn);

    lowSibling.backdrop.remove();
  });

  it('[P1-1][P1-4] enforces !wasOpen(false) vs wasOpen(true) allowSameZEarlierActive contract on both CodexModal & BaseCampOverlay', () => {
    const env = installEnv();
    activeEnv = env;
    const codexView = build84CodexView();
    const view: BaseCampView = createPreviewBaseCampView();

    // 1. CodexModal: earlier same-z (z=90) dialog mounted BEFORE Codex in DOM
    const earlierCodexSameZ = createDialogStack(env.doc, env.host, '90');
    const codex = mountCodexModal(env.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      const codexBackdrop = env.host.findByClass('nc-codex-backdrop')!;
      codexBackdrop.style.position = 'fixed';
      codexBackdrop.style.zIndex = '90';
      const closeBtn = env.host.findAll((el) => el.getAttribute('aria-label') === '关闭兽谱')[0]!;

      // Initial open (!wasOpen -> allowSameZEarlierActive = false): Codex opens ON TOP and takes focus!
      earlierCodexSameZ.btn.focus();
      codex.open(codexView);
      expect(env.doc.activeElement).toBe(closeBtn);

      // Re-open while already open (wasOpen === true -> allowSameZEarlierActive = true):
      // focus moved back to earlier same-z dialog -> MUST NOT steal focus!
      earlierCodexSameZ.btn.focus();
      codex.open(codexView);
      expect(env.doc.activeElement).toBe(earlierCodexSameZ.btn);
    } finally {
      codex.destroy();
      earlierCodexSameZ.backdrop.remove();
    }

    // 2. BaseCampOverlay: earlier same-z (z=65) dialog mounted BEFORE BaseCamp in DOM
    const earlierBcSameZ = createDialogStack(env.doc, env.host, '65');
    const bc = mountBaseCampOverlay(env.host as unknown as HTMLElement, {
      onStartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    try {
      const bcBackdrop = env.host.findByClass('nc-basecamp-backdrop')!;
      bcBackdrop.style.position = 'fixed';
      bcBackdrop.style.zIndex = '65';
      const startBtn = env.host.findByClass('nc-basecamp-start-btn')!;

      // Initial open (!wasOpen -> allowSameZEarlierActive = false): BaseCamp opens ON TOP and takes focus!
      earlierBcSameZ.btn.focus();
      bc.update(view, { isPreview: false, reducedMotion: true });
      expect(env.doc.activeElement).toBe(startBtn);

      // While open, move focus into earlier same-z dialog -> keydown yields (allowSameZEarlierActive = true)!
      earlierBcSameZ.btn.focus();
      const cEv = env.dispatchWindowKeyDown({ key: 'c', code: 'KeyC' });
      expect(cEv.defaultPrevented).toBe(false);
    } finally {
      bc.destroy();
      earlierBcSameZ.backdrop.remove();
    }
  });

  it('[P1-2][P1-4] restores focus on destroy() over an open lower-z dialog when detached getComputedStyle returns empty strings', () => {
    const env = installEnv();
    activeEnv = env;
    env.emptyComputedWhenDetached = true;

    const view: BaseCampView = createPreviewBaseCampView();
    const codexView = build84CodexView();

    // 1. Codex (z=90 via CSS computed style only) destroyed over open BaseCamp (z=65 via CSS computed style)
    const lowerBaseCamp = createDialogStack(env.doc, env.body, '');
    env.computedStyles.set(lowerBaseCamp.backdrop, {
      display: 'flex',
      visibility: 'visible',
      position: 'fixed',
      zIndex: '65',
    });

    const codex = mountCodexModal(env.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    const codexBackdrop = env.host.findByClass('nc-codex-backdrop')!;
    env.computedStyles.set(codexBackdrop, {
      display: 'flex',
      visibility: 'visible',
      position: 'fixed',
      zIndex: '90',
    });
    lowerBaseCamp.btn.focus();
    codex.open(codexView);
    const closeBtn = env.host.findAll((el) => el.getAttribute('aria-label') === '关闭兽谱')[0]!;
    expect(env.doc.activeElement).toBe(closeBtn);
    codex.destroy();
    expect(
      env.doc.activeElement,
      'destroying Codex (CSS z=90) over BaseCamp (CSS z=65) must restore focus despite detached empty getComputedStyle',
    ).toBe(lowerBaseCamp.btn);
    lowerBaseCamp.backdrop.remove();

    // 2. BaseCamp (z=65 via CSS computed style only) destroyed over lower-z dialog (z=50 via CSS computed style)
    const lowerModal = createDialogStack(env.doc, env.body, '');
    env.computedStyles.set(lowerModal.backdrop, {
      display: 'flex',
      visibility: 'visible',
      position: 'fixed',
      zIndex: '50',
    });
    const bc = mountBaseCampOverlay(env.host as unknown as HTMLElement, {
      onStartRun: vi.fn(),
    });
    const bcBackdrop = env.host.findByClass('nc-basecamp-backdrop')!;
    env.computedStyles.set(bcBackdrop, {
      display: 'flex',
      visibility: 'visible',
      position: 'fixed',
      zIndex: '65',
    });
    lowerModal.btn.focus();
    bc.update(view, { isPreview: false, reducedMotion: true });
    const startBtn = env.host.findByClass('nc-basecamp-start-btn')!;
    expect(env.doc.activeElement).toBe(startBtn);
    bc.destroy();
    expect(
      env.doc.activeElement,
      'destroying BaseCamp (CSS z=65) over lower dialog (CSS z=50) must restore focus despite detached empty getComputedStyle',
    ).toBe(lowerModal.btn);
    lowerModal.backdrop.remove();
  });

  it('[P1-3][P2-2][P2-3] BaseCampOverlay uses two-pass visibility (0 getComputedStyle on parent-hidden dialogs), pre-filters unhandled/modifier/IME/editable keys, and never re-scans activeDialog', () => {
    const env = installEnv();
    activeEnv = env;
    const onOpenCodex = vi.fn();
    const view: BaseCampView = createPreviewBaseCampView();
    const bc = mountBaseCampOverlay(env.host as unknown as HTMLElement, {
      onStartRun: vi.fn(),
      onOpenCodex,
    });
    try {
      bc.update(view, { isPreview: false, reducedMotion: true });
      const bcBackdrop = env.host.findByClass('nc-basecamp-backdrop')!;
      bcBackdrop.style.position = 'fixed';
      bcBackdrop.style.zIndex = '65';

      // Parent-hidden high-z dialogs (inline display:none and aria-hidden="true")
      const parentDispNone = createDialogStack(env.doc, env.host, '95');
      parentDispNone.backdrop.style.display = 'none';
      const parentAriaHidden = createDialogStack(env.doc, env.host, '95');
      parentAriaHidden.backdrop.setAttribute('aria-hidden', 'true');

      // [P2-2] Unhandled keys, modifiers, IME, and editable input keys MUST trigger 0 QSA & 0 getComputedStyle!
      const textarea = env.doc.createElement('textarea');
      env.body.appendChild(textarea);
      env.resetTimeline();
      env.dispatchWindowKeyDown({ key: 'a', code: 'KeyA' });
      env.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      env.dispatchWindowKeyDown({ key: 'ArrowDown', code: 'ArrowDown' });
      env.dispatchWindowKeyDown({ key: 'c', code: 'KeyC', ctrlKey: true });
      env.dispatchWindowKeyDown({ key: 'h', code: 'KeyH', metaKey: true });
      env.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', altKey: true });
      env.dispatchWindowKeyDown({ key: 'c', code: 'KeyC', isComposing: true });
      env.dispatchWindowKeyDown({ key: 'Process', code: 'KeyC' });
      textarea.focus();
      env.dispatchWindowKeyDown({ key: 'c', code: 'KeyC', target: textarea });
      env.dispatchWindowKeyDown({ key: 'h', code: 'KeyH', target: textarea });
      env.dispatchWindowKeyDown({ key: 'Enter', code: 'Enter', target: textarea });
      expect(
        env.timeline.filter((e) => e.kind === 'qsa' || e.kind === 'computedStyle'),
        'unhandled/modifier/IME/editable keys must trigger 0 QSA and 0 getComputedStyle',
      ).toHaveLength(0);
      textarea.remove();

      // [P1-3] Handled key 'c' scans dialogs; two-pass isElementVisible must call getComputedStyle 0 times on parent-hidden dialogs!
      const startBtn = env.host.findByClass('nc-basecamp-start-btn')!;
      startBtn.focus();
      env.resetTimeline();
      const cEv = env.dispatchWindowKeyDown({ key: 'c', code: 'KeyC' });
      expect(cEv.defaultPrevented).toBe(true);
      expect(onOpenCodex).toHaveBeenCalledTimes(1);
      const hiddenStyledEls = env.timeline
        .filter((e) => e.kind === 'computedStyle')
        .map((e) => e.el)
        .filter(
          (el) =>
            el === parentDispNone.dialog ||
            el === parentDispNone.backdrop ||
            el === parentAriaHidden.dialog ||
            el === parentAriaHidden.backdrop,
        );
      expect(
        hiddenStyledEls,
        'two-pass isElementVisible must skip getComputedStyle on parent display:none and aria-hidden dialogs',
      ).toHaveLength(0);

      // [P2-3] Lower-z activeDialog in scan.snapshot must NOT be re-scanned in trailing activeDialog block!
      const lowActive = createDialogStack(env.doc, env.host, '50');
      lowActive.btn.focus();
      env.resetTimeline();
      const cEv2 = env.dispatchWindowKeyDown({ key: 'c', code: 'KeyC' });
      expect(cEv2.defaultPrevented).toBe(true);
      const lowDlgComputedCalls = env.timeline.filter(
        (e) => e.kind === 'computedStyle' && e.el === lowActive.dialog,
      );
      expect(
        lowDlgComputedCalls.length,
        'activeDialog already evaluated in scan.snapshot must not be re-scanned',
      ).toBe(1);

      lowActive.backdrop.remove();
      parentDispNone.backdrop.remove();
      parentAriaHidden.backdrop.remove();
    } finally {
      bc.destroy();
    }
  });

  it('[P1-5][P2-4] falls back from throwing AND no-op backdrop.remove() to parentNode.removeChild() in both modals, and isolates BaseCamp destroy() failures', () => {
    const env = installEnv();
    activeEnv = env;
    const view: BaseCampView = createPreviewBaseCampView();
    const codexView = build84CodexView();

    // 1. BaseCampOverlay: throwing remove(), no-op remove(), throwing window.removeEventListener getter,
    //    throwing clearTimeout, and throwing squadSlotsEl/loadoutSectionEl replaceChildren
    for (const mode of ['throw', 'noop'] as const) {
      const bc = mountBaseCampOverlay(env.host as unknown as HTMLElement, {
        onStartRun: vi.fn(),
      });
      bc.update(view, { isPreview: false, reducedMotion: true });
      const backdrop = env.host.findByClass('nc-basecamp-backdrop')!;
      const squadSlots = env.host.findByClass('nc-basecamp-squad-slots')!;
      const loadoutSection = env.host.findByClass('nc-basecamp-loadout-section')!;
      const rosterGrid = env.host.findByClass('nc-basecamp-roster-grid')!;
      expect(rosterGrid.children.length).toBeGreaterThan(0);

      if (mode === 'throw') {
        backdrop.remove = () => {
          throw new Error('backdrop.remove boom');
        };
      } else {
        backdrop.remove = () => {
          // Deliberate no-op stub that fails to detach parentNode!
        };
      }

      squadSlots.replaceChildren = () => {
        throw new Error('squadSlots replaceChildren boom');
      };
      loadoutSection.replaceChildren = () => {
        throw new Error('loadoutSection replaceChildren boom');
      };

      const origClearTimeout = globalThis.clearTimeout;
      const origWinRemoveDesc = Object.getOwnPropertyDescriptor(env.win, 'removeEventListener');
      if (mode === 'throw') {
        Object.defineProperty(env.win, 'removeEventListener', {
          configurable: true,
          get() {
            throw new Error('window.removeEventListener getter boom');
          },
        });
        Object.defineProperty(globalThis, 'clearTimeout', {
          configurable: true,
          writable: true,
          value: () => {
            throw new Error('clearTimeout boom');
          },
        });
      }

      try {
        expect(() => bc.destroy()).not.toThrow();
      } finally {
        Object.defineProperty(globalThis, 'clearTimeout', {
          configurable: true,
          writable: true,
          value: origClearTimeout,
        });
        if (origWinRemoveDesc) {
          Object.defineProperty(env.win, 'removeEventListener', origWinRemoveDesc);
        }
      }

      expect(backdrop.parentNode, `BaseCamp (${mode} remove) must detach via removeChild`).toBeNull();
      expect(backdrop.parentElement, `BaseCamp (${mode} remove) parentElement must be null`).toBeNull();
      expect(rosterGrid.children, 'isolated try/catch must still clear rosterGridEl').toHaveLength(0);
      expect(bc.isOpen()).toBe(false);
    }

    // 2. CodexModal: throwing remove() AND no-op remove() both fall back to parentNode.removeChild()
    for (const mode of ['throw', 'noop'] as const) {
      const codex = mountCodexModal(env.host as unknown as HTMLElement, undefined, {
        persistSkipState: false,
      });
      codex.open(codexView);
      const backdrop = env.host.findByClass('nc-codex-backdrop')!;
      if (mode === 'throw') {
        backdrop.remove = () => {
          throw new Error('codex backdrop.remove boom');
        };
      } else {
        backdrop.remove = () => {
          // Deliberate no-op stub!
        };
      }
      expect(() => codex.destroy()).not.toThrow();
      expect(backdrop.parentNode, `Codex (${mode} remove) must detach via removeChild`).toBeNull();
      expect(backdrop.parentElement, `Codex (${mode} remove) parentElement must be null`).toBeNull();
      expect(codex.isOpen()).toBe(false);
    }
  });

  it('[P2-1][P2-5] defers CSS-wide keywords (initial/unset/inherit/revert/revert-layer) to getComputedStyle in both modals and handles nested lca===dlg / lca===modal in CodexModal', () => {
    const env = installEnv();
    activeEnv = env;
    const view: BaseCampView = createPreviewBaseCampView();
    const codexView = build84CodexView();

    const keywords = ['initial', 'unset', 'inherit', 'revert', 'revert-layer'] as const;

    // 1. BaseCampOverlay CSS-wide keywords on inline position & parent inline display
    const onOpenCodex = vi.fn();
    const bc = mountBaseCampOverlay(env.host as unknown as HTMLElement, {
      onStartRun: vi.fn(),
      onOpenCodex,
    });
    try {
      bc.update(view, { isPreview: false, reducedMotion: true });
      const bcBackdrop = env.host.findByClass('nc-basecamp-backdrop')!;
      bcBackdrop.style.position = 'fixed';
      bcBackdrop.style.zIndex = '65';

      const wrapParent = env.doc.createElement('div');
      env.host.appendChild(wrapParent);
      const staticWrap = env.doc.createElement('div');
      staticWrap.style.zIndex = '99';
      wrapParent.appendChild(staticWrap);
      const innerDlg = createDialogStack(env.doc, staticWrap, '50');

      for (const kw of keywords) {
        staticWrap.style.position = kw;
        wrapParent.style.display = kw;
        env.computedStyles.set(staticWrap, { display: 'block', visibility: 'visible', position: 'static', zIndex: '99' });
        env.computedStyles.set(wrapParent, { display: 'block', visibility: 'visible', position: 'static', zIndex: 'auto' });

        // Computed static under computed block -> bogus z=99 IGNORED -> BaseCamp handles 'c'!
        const evBlock = env.dispatchWindowKeyDown({ key: 'c', code: 'KeyC' });
        expect(evBlock.defaultPrevented, `BaseCamp must ignore z=99 for position:${kw} under computed block`).toBe(true);

        // Parent computed flex (inline display is CSS-wide keyword) -> flex item z=99 HONORED -> BaseCamp yields!
        env.computedStyles.set(wrapParent, { display: 'flex', visibility: 'visible', position: 'static', zIndex: 'auto' });
        const evFlex = env.dispatchWindowKeyDown({ key: 'c', code: 'KeyC' });
        expect(evFlex.defaultPrevented, `BaseCamp must honor z=99 for position:${kw} under display:${kw} computed flex`).toBe(false);
      }

      innerDlg.backdrop.remove();
      wrapParent.remove();
    } finally {
      bc.destroy();
    }

    // 2. CodexModal CSS-wide keywords + nested lca === dlg / lca === modal + lightweight isElementVisible
    const codex = mountCodexModal(env.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      const codexBackdrop = env.host.findByClass('nc-codex-backdrop')!;
      const codexModal = env.host.findByClass('nc-codex-modal')!;
      codexBackdrop.style.position = 'fixed';
      codexBackdrop.style.zIndex = '90';
      codex.open(codexView);

      const wrapParent = env.doc.createElement('div');
      env.host.appendChild(wrapParent);
      const staticWrap = env.doc.createElement('div');
      staticWrap.style.zIndex = '99';
      wrapParent.appendChild(staticWrap);
      const innerDlg = createDialogStack(env.doc, staticWrap, '50');

      for (const kw of keywords) {
        staticWrap.style.position = kw;
        wrapParent.style.display = kw;
        env.computedStyles.set(staticWrap, { display: 'block', visibility: 'visible', position: 'static', zIndex: '99' });
        env.computedStyles.set(wrapParent, { display: 'block', visibility: 'visible', position: 'static', zIndex: 'auto' });

        const tabBlock = env.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(tabBlock.propagationStopped, `Codex must ignore z=99 for position:${kw} under computed block`).toBe(true);

        env.computedStyles.set(wrapParent, { display: 'grid', visibility: 'visible', position: 'static', zIndex: 'auto' });
        const tabGrid = env.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(tabGrid.propagationStopped, `Codex must honor z=99 for position:${kw} under display:${kw} computed grid`).toBe(false);
      }
      innerDlg.backdrop.remove();
      wrapParent.remove();

      // [P2-5](b) Nested child dialog inside modal (lca === modal):
      // - negative z-index (-1) child does NOT block Codex!
      // - visible non-negative (0) child DOES block Codex!
      // - hidden (visibility: collapse) child does NOT block Codex!
      const nestedChild = env.doc.createElement('div');
      nestedChild.setAttribute('role', 'dialog');
      nestedChild.style.position = 'relative';
      nestedChild.style.zIndex = '-1';
      codexModal.appendChild(nestedChild);
      expect(
        env.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' }).propagationStopped,
        'negative-z nested child dialog inside modal must NOT block Codex',
      ).toBe(true);

      nestedChild.style.zIndex = '0';
      expect(
        env.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' }).propagationStopped,
        'visible non-negative nested child dialog inside modal MUST block Codex',
      ).toBe(false);

      nestedChild.style.visibility = 'collapse';
      expect(
        env.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' }).propagationStopped,
        'hidden nested child dialog inside modal must NOT block Codex',
      ).toBe(true);
      nestedChild.remove();

      // [P2-5](b) Nested ancestor dialog wrapping Codex (lca === dlg):
      // - When outerDlg is visible and codexBackdrop has z=-1 -> outerDlg is above Codex -> yields!
      // - When outerDlg is hidden (visibility: collapse) -> outerDlg visibility MUST be checked -> Codex stays responsive!
      const outerDlg = env.doc.createElement('section');
      outerDlg.setAttribute('role', 'dialog');
      env.host.appendChild(outerDlg);
      outerDlg.appendChild(codexBackdrop);
      codexBackdrop.style.zIndex = '-1';
      expect(
        env.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' }).propagationStopped,
        'visible ancestor dialog over negative-z Codex MUST block Codex',
      ).toBe(false);

      outerDlg.style.visibility = 'collapse';
      expect(
        env.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' }).propagationStopped,
        'hidden ancestor dialog (lca===dlg) must check dlg visibility and NOT block Codex',
      ).toBe(true);

      // Restore codexBackdrop to host cleanly
      outerDlg.style.visibility = '';
      codexBackdrop.style.zIndex = '90';
      env.host.appendChild(codexBackdrop);
      outerDlg.remove();

      // [P2-5](a) Lightweight isElementVisible on close(): inline display:none opener triggers 0 getComputedStyle on opener/parent
      const openerWrap = env.doc.createElement('div');
      const hiddenOpener = env.doc.createElement('button');
      hiddenOpener.style.position = 'static';
      hiddenOpener.style.zIndex = '10';
      openerWrap.appendChild(hiddenOpener);
      env.body.appendChild(openerWrap);
      codex.close();
      hiddenOpener.focus();
      codex.open(codexView);
      hiddenOpener.style.display = 'none';
      env.resetTimeline();
      codex.close();
      expect(env.doc.activeElement).not.toBe(hiddenOpener);
      expect(
        env.timeline.filter((e) => e.kind === 'computedStyle' && (e.el === hiddenOpener || e.el === openerWrap)),
        'lightweight two-pass isElementVisible must not call getComputedStyle on inline-hidden opener or parent',
      ).toHaveLength(0);
      openerWrap.remove();
    } finally {
      codex.destroy();
    }
  });
});

// =============================================================================
// 5. @mon-core [R110-2][P1]: CodexModal Click Delegation Boundary Guard
// =============================================================================

describe('R69-B7R R2 [@mon-core R110-2 P1]: CodexModal findAncestorButtonWithAttr & findGridActionButton boundary verification', () => {
  it('rejects outer wrapper buttons, detached hop-0 buttons, and foreign sibling buttons across filterBar, gridContainer, and detailPane while preserving minimal parentless cross-realm stubs and legitimate children', () => {
    const env = installEnv();
    activeEnv = env;
    const codexView = build84CodexView();
    const onUiSound = vi.fn();
    const modal = mountCodexModal(env.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
      onUiSound,
    });

    try {
      modal.open(codexView);
      const filterBar = env.host.findByClass('nc-codex-filters')!;
      const gridContainer = env.host.findAll(
        (el) => el.getAttribute('role') === 'region' && el.getAttribute('aria-label') === '兽谱名录',
      )[0]!;
      const detailPane = env.host.findByClass('nc-codex-detail-pane')!;

      // --- A. filterBar (`findAncestorButtonWithAttr`) ---
      // 1. Detached hop-0 filter button -> REJECTED
      const detachedFilter = env.doc.createElement('button');
      detachedFilter.dataset.filterKind = 'floor';
      detachedFilter.dataset.filterValue = '2';
      detachedFilter.setAttribute('data-filter-kind', 'floor');
      detachedFilter.setAttribute('data-filter-value', '2');
      detachedFilter.isConnected = false;
      onUiSound.mockClear();
      filterBar.dispatch('click', { target: detachedFilter });
      expect(onUiSound, 'detached filter button must be rejected').not.toHaveBeenCalled();

      // 2. Foreign sibling filter button -> REJECTED
      const foreignWrap = env.doc.createElement('div');
      const foreignFilter = env.doc.createElement('button');
      foreignFilter.dataset.filterKind = 'floor';
      foreignFilter.dataset.filterValue = '2';
      foreignFilter.setAttribute('data-filter-kind', 'floor');
      foreignFilter.setAttribute('data-filter-value', '2');
      foreignWrap.appendChild(foreignFilter);
      env.body.appendChild(foreignWrap);
      filterBar.dispatch('click', { target: foreignFilter });
      expect(onUiSound, 'foreign sibling filter button must be rejected').not.toHaveBeenCalled();

      // 3. Outer wrapper button wrapping filterBar -> REJECTED
      const outerFilterBtn = env.doc.createElement('button');
      outerFilterBtn.dataset.filterKind = 'floor';
      outerFilterBtn.dataset.filterValue = '2';
      outerFilterBtn.setAttribute('data-filter-kind', 'floor');
      outerFilterBtn.setAttribute('data-filter-value', '2');
      const origFilterParentEl = filterBar.parentElement;
      const origFilterParentNode = filterBar.parentNode;
      filterBar.parentElement = outerFilterBtn;
      filterBar.parentNode = outerFilterBtn;
      outerFilterBtn.children.push(filterBar);
      filterBar.dispatch('click', { target: outerFilterBtn });
      expect(onUiSound, 'outer wrapper button around filterBar must be rejected').not.toHaveBeenCalled();
      outerFilterBtn.children.length = 0;
      filterBar.parentElement = origFilterParentEl;
      filterBar.parentNode = origFilterParentNode;

      // 4. Minimal parentless cross-realm stub (no parentNode/parentElement/isConnected props) -> ACCEPTED
      const crossRealmFilterStub = {
        tagName: 'BUTTON',
        dataset: { filterKind: 'floor', filterValue: '2' },
      };
      filterBar.dispatch('click', { target: crossRealmFilterStub });
      expect(onUiSound, 'minimal parentless cross-realm filter stub must still work').toHaveBeenCalledTimes(1);

      // Reset floor filter back to 'all' via legitimate nested span child inside real chip
      const allFloorChip = env.host.findAll(
        (el) => el.dataset.filterKind === 'floor' && el.dataset.filterValue === 'all',
      )[0]!;
      const innerChipSpan = env.doc.createElement('span');
      allFloorChip.appendChild(innerChipSpan);
      onUiSound.mockClear();
      filterBar.dispatch('click', { target: innerChipSpan });
      expect(onUiSound).toHaveBeenCalledTimes(1);

      // --- B. gridContainer (`findGridActionButton`) ---
      const cards = env.host.findAllByClass('nc-codex-card');
      const initialSelectedId = env.host.findByClass('nc-codex-card--selected')!.dataset.speciesId!;
      const altSpeciesId = cards[5]!.dataset.speciesId!;
      expect(altSpeciesId).not.toBe(initialSelectedId);

      // 1. Detached hop-0 card button -> REJECTED
      const detachedCard = env.doc.createElement('button');
      detachedCard.dataset.speciesId = altSpeciesId;
      detachedCard.setAttribute('data-species-id', altSpeciesId);
      detachedCard.isConnected = false;
      onUiSound.mockClear();
      gridContainer.dispatch('click', { target: detachedCard });
      expect(env.host.findByClass('nc-codex-card--selected')!.dataset.speciesId).toBe(initialSelectedId);
      expect(onUiSound).not.toHaveBeenCalled();

      // 2. Foreign sibling card button -> REJECTED
      const foreignCard = env.doc.createElement('button');
      foreignCard.dataset.speciesId = altSpeciesId;
      foreignCard.setAttribute('data-species-id', altSpeciesId);
      foreignWrap.appendChild(foreignCard);
      gridContainer.dispatch('click', { target: foreignCard });
      expect(env.host.findByClass('nc-codex-card--selected')!.dataset.speciesId).toBe(initialSelectedId);
      expect(onUiSound).not.toHaveBeenCalled();

      // 3. Outer wrapper button wrapping gridContainer -> REJECTED
      const outerGridBtn = env.doc.createElement('button');
      outerGridBtn.dataset.speciesId = altSpeciesId;
      outerGridBtn.setAttribute('data-species-id', altSpeciesId);
      const origGridParentEl = gridContainer.parentElement;
      const origGridParentNode = gridContainer.parentNode;
      gridContainer.parentElement = outerGridBtn;
      gridContainer.parentNode = outerGridBtn;
      outerGridBtn.children.push(gridContainer);
      gridContainer.dispatch('click', { target: outerGridBtn });
      expect(env.host.findByClass('nc-codex-card--selected')!.dataset.speciesId).toBe(initialSelectedId);
      expect(onUiSound).not.toHaveBeenCalled();
      outerGridBtn.children.length = 0;
      gridContainer.parentElement = origGridParentEl;
      gridContainer.parentNode = origGridParentNode;

      // 4. Cyclic parentNode chain terminates cleanly without hanging
      const cycA = env.doc.createElement('span');
      const cycB = env.doc.createElement('div');
      cycA.parentElement = cycB;
      cycA.parentNode = cycB;
      cycB.parentElement = cycA;
      cycB.parentNode = cycA;
      expect(() => gridContainer.dispatch('click', { target: cycA })).not.toThrow();

      // 5. Minimal parentless cross-realm card stub -> ACCEPTED
      gridContainer.dispatch('click', {
        target: { tagName: 'BUTTON', dataset: { speciesId: altSpeciesId } },
      });
      expect(env.host.findByClass('nc-codex-card--selected')!.dataset.speciesId).toBe(altSpeciesId);

      // --- C. detailPane (`findAncestorButtonWithAttr` for skip toggle) ---
      // Select an unbound species (index 15) so skip button is active in detailPane
      const unboundSpeciesId = codexView.entries[15]!.speciesId;
      const unboundCard = cards.find((c) => c.dataset.speciesId === unboundSpeciesId)!;
      unboundCard.click();
      expect(detailPane.textContent).not.toContain('恢复追寻此兽');

      // 1. Detached skip button -> REJECTED
      const detachedSkip = env.doc.createElement('button');
      detachedSkip.dataset.skipSpeciesId = unboundSpeciesId;
      detachedSkip.setAttribute('data-skip-species-id', unboundSpeciesId);
      detachedSkip.isConnected = false;
      detailPane.dispatch('click', { target: detachedSkip });
      expect(detailPane.textContent).not.toContain('恢复追寻此兽');

      // 2. Outer wrapper skip button wrapping detailPane -> REJECTED
      const outerDetailBtn = env.doc.createElement('button');
      outerDetailBtn.dataset.skipSpeciesId = unboundSpeciesId;
      outerDetailBtn.setAttribute('data-skip-species-id', unboundSpeciesId);
      const origDetailParentEl = detailPane.parentElement;
      const origDetailParentNode = detailPane.parentNode;
      detailPane.parentElement = outerDetailBtn;
      detailPane.parentNode = outerDetailBtn;
      outerDetailBtn.children.push(detailPane);
      detailPane.dispatch('click', { target: outerDetailBtn });
      expect(detailPane.textContent).not.toContain('恢复追寻此兽');
      outerDetailBtn.children.length = 0;
      detailPane.parentElement = origDetailParentEl;
      detailPane.parentNode = origDetailParentNode;

      // 3. Legitimate child inside real skip button inside detailPane -> ACCEPTED
      const realSkipBtn = detailPane.findByClass('nc-codex-skip-btn')!;
      const skipSpan = env.doc.createElement('span');
      realSkipBtn.appendChild(skipSpan);
      detailPane.dispatch('click', { target: skipSpan });
      expect(detailPane.textContent).toContain('恢复追寻此兽');

      foreignWrap.remove();
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 6. Hard Redline Guardrails
// =============================================================================

describe('R69-B7R Redlines: zero any, @ts-ignore, eslint-disable, innerHTML, Math.random, or new JSON.stringify', () => {
  it('passes static hygiene checks across baseCampOverlay.ts and codexModal.ts', () => {
    const targets = ['src/ui/baseCampOverlay.ts', 'src/ui/codexModal.ts'] as const;
    for (const rel of targets) {
      const src = fs.readFileSync(path.resolve(WORKTREE_ROOT, rel), 'utf8');
      expect(src, `${rel} explicit any`).not.toMatch(/:\s*any\b|\bas\s+any\b|<any>/);
      expect(src, `${rel} @ts-ignore`).not.toContain('@ts-ignore');
      expect(src, `${rel} @ts-expect-error`).not.toContain('@ts-expect-error');
      expect(src, `${rel} eslint-disable`).not.toContain('eslint-disable');
      expect(src, `${rel} innerHTML`).not.toContain('innerHTML');
      expect(src, `${rel} Math.random`).not.toContain('Math.random');
    }
    const baseCampSrc = fs.readFileSync(path.resolve(WORKTREE_ROOT, 'src/ui/baseCampOverlay.ts'), 'utf8');
    expect(baseCampSrc).not.toContain('JSON.stringify');
    const codexSrc = fs.readFileSync(path.resolve(WORKTREE_ROOT, 'src/ui/codexModal.ts'), 'utf8');
    const jsonStringifyMatches = codexSrc.match(/JSON\.stringify/g) ?? [];
    expect(jsonStringifyMatches.length).toBeLessThanOrEqual(1);
  });
});
