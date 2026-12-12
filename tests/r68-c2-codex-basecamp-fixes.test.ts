/**
 * R68-C2 Regression Suite:
 * 1. [@mon-core R88-1][P2] codexModal.ts stub-DOM guards: missing `detailPane.children`
 *    and missing `.focus` on card refocus, search clear, and Tab / Shift+Tab focus trap.
 * 2. [Audit 1c48302e #3][P2] formatConciseUnlockDetail() clause-boundary colon guard:
 *    never strip mid-sentence upside clauses before `：` / `:` when prefix has clause delimiters.
 * 3. [Live 16781 Visual Shard 2][P1] BaseCamp 上局归来 unlock pill adaptive detail budget:
 *    avoid premature 18-char ellipsis truncation when only 1-2 unlock pills occupy the strip,
 *    while preserving default maxChars=18 and compact 3+ pill horizontal budget.
 * 4. [Live 16781 Visual Shard 2][P1] BaseCamp locked starter `差：` semantic accuracy:
 *    show exact remaining count (`差：还缺 N（需...）`) when `0 < current < target` & `target > 1`,
 *    eliminating contradiction with `current/target` while preserving `差：` prefix and `0/target` copy.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { createDefaultMetaProgress, type MetaProgress } from '../src/save/storage';
import {
  formatConciseUnlockDetail,
  mountBaseCampOverlay,
} from '../src/ui/baseCampOverlay';
import {
  buildLiveBaseCampView,
  createPreviewBaseCampView,
  type BaseCampLastRunView,
  type BaseCampView,
} from '../src/ui/baseCampView';
import { mountCodexModal } from '../src/ui/codexModal';
import type { CodexEntryView, CodexView } from '../src/ui/viewModel';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;

// =============================================================================
// Minimal Headless Stub-DOM Harness (supports omitting `.children` & `.focus`)
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

function createNoopCtx(): CanvasRenderingContext2D {
  const noop = (): void => {};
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
        if (prop === 'measureText') {
          return (text: string) => ({ width: text.length * 7 });
        }
        return noop;
      },
      set(target, prop, value) {
        (target as Record<PropertyKey, unknown>)[prop] = value;
        return true;
      },
    },
  ) as unknown as CanvasRenderingContext2D;
}

function camelToDataAttr(key: string): string {
  return `data-${key.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`;
}

let activeHost: StubElement | null = null;
let activeDoc: { activeElement: StubElement | null } | null = null;

class StubElement {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollHeight = 0;
  public clientHeight = 0;
  public isContentEditable = false;
  public value = '';
  public placeholder = '';
  public parentNode: StubElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined>;
  public readonly attributes = new Map<string, string>();
  public readonly _nodes: StubElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  private _className = '';
  private _hidden = false;
  private _disabled = false;
  private _title = '';
  private _textContent = '';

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
      const tokens = this._className.split(/\s+/).filter(Boolean);
      const has = tokens.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) tokens.push(token);
      if (!want && has) tokens.splice(tokens.indexOf(token), 1);
      this._className = tokens.join(' ');
      return want;
    },
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    const rawDataset: Record<string, string | undefined> = {};
    this.dataset = new Proxy(rawDataset, {
      set: (target, prop, val): boolean => {
        if (typeof prop === 'string') {
          target[prop] = val === undefined ? undefined : String(val);
          if (val === undefined) {
            this.attributes.delete(camelToDataAttr(prop));
          } else {
            this.attributes.set(camelToDataAttr(prop), String(val));
          }
        }
        return true;
      },
      deleteProperty: (target, prop): boolean => {
        if (typeof prop === 'string') {
          delete target[prop];
          this.attributes.delete(camelToDataAttr(prop));
        }
        return true;
      },
    });
  }

  public get children(): StubElement[] {
    return this._nodes;
  }

  public get parentElement(): StubElement | null {
    return this.parentNode;
  }

  public get isConnected(): boolean {
    let cur: StubElement | null = this;
    while (cur !== null) {
      if (cur === activeHost) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this._className = val;
  }

  public get hidden(): boolean {
    return this._hidden;
  }

  public set hidden(val: boolean) {
    this._hidden = Boolean(val);
  }

  public get disabled(): boolean {
    return this._disabled;
  }

  public set disabled(val: boolean) {
    this._disabled = Boolean(val);
  }

  public get title(): string {
    return this._title;
  }

  public set title(val: string) {
    this._title = val;
  }

  public get textContent(): string {
    if (this._nodes.length === 0) return this._textContent;
    return this._textContent + this._nodes.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._textContent = val;
    for (const child of this._nodes) {
      child.parentNode = null;
    }
    this._nodes.length = 0;
  }

  public appendChild<T extends StubElement>(child: T): T {
    if (child.parentNode !== null) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this._nodes.push(child);
    return child;
  }

  public insertBefore<T extends StubElement>(newNode: T, refNode: StubElement | null): T {
    if (newNode.parentNode !== null) {
      newNode.parentNode.removeChild(newNode);
    }
    newNode.parentNode = this;
    if (refNode === null) {
      this._nodes.push(newNode);
      return newNode;
    }
    const idx = this._nodes.indexOf(refNode);
    if (idx >= 0) {
      this._nodes.splice(idx, 0, newNode);
    } else {
      this._nodes.push(newNode);
    }
    return newNode;
  }

  public removeChild(child: StubElement): void {
    const idx = this._nodes.indexOf(child);
    if (idx >= 0) {
      this._nodes.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: StubElement[]): void {
    for (const child of [...this._nodes]) {
      this.removeChild(child);
    }
    this._textContent = '';
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public setAttribute(name: string, val: string): void {
    this.attributes.set(name, String(val));
    if (name === 'id') this.id = String(val);
    if (name === 'tabindex') this.tabIndex = Number.parseInt(val, 10);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === 'tabindex') this.tabIndex = -1;
  }

  public getClientRects(): readonly { readonly width: number; readonly height: number }[] {
    return this._hidden ? [] : [{ width: 60, height: 24 }];
  }

  public getBoundingClientRect(): {
    readonly top: number;
    readonly bottom: number;
    readonly left: number;
    readonly right: number;
    readonly width: number;
    readonly height: number;
  } {
    return { top: 0, bottom: 24, left: 0, right: 60, width: 60, height: 24 };
  }

  public scrollIntoView(): void {}
  public select(): void {}

  public focus(): void {
    if (activeDoc) activeDoc.activeElement = this;
  }

  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) {
      activeDoc.activeElement = null;
    }
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this._nodes.some((c) => c.contains(target));
  }

  public matches(selector: string): boolean {
    const sel = selector.trim();
    if (sel === 'button:not([disabled])') return this.tagName === 'BUTTON' && !this._disabled;
    if (sel === 'input:not([disabled])') return this.tagName === 'INPUT' && !this._disabled;
    if (sel === '[tabindex]:not([tabindex="-1"])') return this.tabIndex >= 0;
    if (sel === '[role="dialog"]') return this.getAttribute('role') === 'dialog';
    if (sel === '[hidden]') return this._hidden === true;
    const tagAttr = /^([a-z0-9-]+)\[([a-z0-9-]+)\]$/i.exec(sel);
    if (tagAttr) {
      return (
        this.tagName === tagAttr[1]!.toUpperCase() &&
        this.attributes.has(tagAttr[2]!)
      );
    }
    if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
    return this.tagName === sel.toUpperCase();
  }

  public closest(selector: string): StubElement | null {
    let cur: StubElement | null = this;
    while (cur !== null) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelector(selector: string): StubElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  public querySelectorAll(selector: string): StubElement[] {
    const parts = selector.split(',').map((s) => s.trim());
    const found: StubElement[] = [];
    const walk = (node: StubElement): void => {
      for (const child of node._nodes) {
        if (parts.some((p) => child.matches(p))) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  public addEventListener(
    type: string,
    listener: (event: unknown) => void,
    options?: boolean | { capture?: boolean; passive?: boolean },
  ): void {
    const capture =
      typeof options === 'object' && options !== null ? Boolean(options.capture) : Boolean(options);
    this.listeners.push({ type, listener, capture });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    options?: boolean | { capture?: boolean; passive?: boolean },
  ): void {
    const capture =
      typeof options === 'object' && options !== null ? Boolean(options.capture) : Boolean(options);
    const idx = this.listeners.findIndex(
      (entry) => entry.type === type && entry.listener === listener && entry.capture === capture,
    );
    if (idx >= 0) {
      this.listeners.splice(idx, 1);
    }
  }

  public dispatch(type: string, extra: Record<string, unknown> = {}): void {
    let stopped = false;
    const event = {
      type,
      target: this as StubElement,
      currentTarget: this as StubElement,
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
    let cur: StubElement | null = this;
    while (cur !== null) {
      event.currentTarget = cur;
      for (const entry of [...cur.listeners]) {
        if (entry.type === type) {
          entry.listener(event);
          if (stopped) return;
        }
      }
      cur = cur.parentNode;
    }
  }

  public click(): void {
    if (this.tagName === 'BUTTON' && this._disabled) return;
    this.dispatch('click');
  }

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (this.tagName === 'CANVAS' && kind === '2d') {
      return createNoopCtx();
    }
    return null;
  }

  public findAll(pred: (el: StubElement) => boolean): StubElement[] {
    const out: StubElement[] = [];
    const visit = (node: StubElement): void => {
      if (pred(node)) out.push(node);
      for (const child of node._nodes) visit(child);
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): StubElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }

  public findAllByClass(token: string): StubElement[] {
    return this.findAll((el) => el.classList.contains(token));
  }
}

interface InstalledStubEnv {
  readonly host: StubElement;
  readonly doc: { activeElement: StubElement | null };
  readonly dispatchWindowKeyDown: (init: {
    readonly key: string;
    readonly code?: string;
    readonly shiftKey?: boolean;
    readonly repeat?: boolean;
    readonly target?: unknown;
  }) => { readonly defaultPrevented: boolean };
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

let activeEnv: InstalledStubEnv | null = null;

function installStubEnv(options?: {
  readonly omitChildren?: boolean;
  readonly omitFocus?: boolean;
  readonly omitDomConstructors?: boolean;
}): InstalledStubEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const host = new StubElement('div');
  activeHost = host;
  const windowListeners: ListenerEntry[] = [];
  const pendingRafs = new Map<number, FrameRequestCallback>();
  let nextRafId = 1;

  const requestAnimationFrameStub = (cb: FrameRequestCallback): number => {
    const id = nextRafId;
    nextRafId += 1;
    pendingRafs.set(id, cb);
    return id;
  };
  const cancelAnimationFrameStub = (id: number): void => {
    pendingRafs.delete(id);
  };

  const fakeDoc = {
    activeElement: null as StubElement | null,
    createElement(tag: string): StubElement {
      const el = new StubElement(tag);
      if (options?.omitChildren) {
        Object.defineProperty(el, 'children', {
          value: undefined,
          configurable: true,
          writable: true,
        });
      }
      if (options?.omitFocus) {
        Object.defineProperty(el, 'focus', {
          value: undefined,
          configurable: true,
          writable: true,
        });
      }
      return el;
    },
  };
  activeDoc = fakeDoc;

  const fakeWin = {
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 720,
    requestAnimationFrame: requestAnimationFrameStub,
    cancelAnimationFrame: cancelAnimationFrameStub,
    addEventListener(type: string, listener: (event: unknown) => void, capture?: boolean) {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture?: boolean) {
      const cap = Boolean(capture);
      const idx = windowListeners.findIndex(
        (entry) => entry.type === type && entry.listener === listener && entry.capture === cap,
      );
      if (idx >= 0) {
        windowListeners.splice(idx, 1);
      }
    },
  };

  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    value: requestAnimationFrameStub,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    value: cancelAnimationFrameStub,
    configurable: true,
    writable: true,
  });

  if (options?.omitDomConstructors) {
    Reflect.deleteProperty(globalThis, 'Node');
    Reflect.deleteProperty(globalThis, 'Element');
    Reflect.deleteProperty(globalThis, 'HTMLElement');
    Reflect.deleteProperty(globalThis, 'HTMLButtonElement');
  } else {
    Object.defineProperty(globalThis, 'Node', { value: StubElement, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'Element', { value: StubElement, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'HTMLElement', { value: StubElement, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'HTMLButtonElement', { value: StubElement, configurable: true, writable: true });
  }

  const dispatchWindowKeyDown = (init: {
    readonly key: string;
    readonly code?: string;
    readonly shiftKey?: boolean;
    readonly repeat?: boolean;
    readonly target?: unknown;
  }): { readonly defaultPrevented: boolean } => {
    const event = {
      key: init.key,
      code: init.code ?? init.key,
      shiftKey: Boolean(init.shiftKey),
      repeat: Boolean(init.repeat),
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      isComposing: false,
      target: init.target ?? fakeDoc.activeElement ?? host,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
      stopImmediatePropagation() {},
    };
    for (const entry of [...windowListeners]) {
      if (entry.type === 'keydown') {
        entry.listener(event);
      }
    }
    return { defaultPrevented: event.defaultPrevented };
  };

  return {
    host,
    doc: fakeDoc,
    dispatchWindowKeyDown,
    restore() {
      activeHost = null;
      activeDoc = null;
      pendingRafs.clear();
      for (const [key, desc] of saved.entries()) {
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  activeEnv?.restore();
  activeEnv = null;
});

function buildSampleCodexView(): CodexView {
  const entries: CodexEntryView[] = CONTENT_PACK.species.slice(0, 8).map((sp, i) => ({
    speciesId: sp.id,
    name: sp.name,
    clan: sp.clan,
    element: sp.element,
    rarity: sp.rarity,
    discovered: i < 4,
    boundCount: i < 2 ? 1 : 0,
    habitatLabel: `第 ${(i % 2) + 1} 层`,
    floors: [(i % 2) + 1],
    minFloor: (i % 2) + 1,
    lore: sp.description,
    bondHint: null,
    baseStats: sp.baseStats,
    skills: [
      {
        id: `${sp.id}_sk0`,
        name: '夜影爪',
        trigger: 'active',
        description: '造成伤害并施加虚弱。',
      },
    ],
    signatureAffixes: [],
  }));
  return {
    entries,
    boundSpeciesCount: 2,
    totalSpecies: entries.length,
    discoveredCount: 4,
    completionPct: 25,
    globalBonusSummary: '全员属性 +2.5%',
  };
}

function makeMetaWithBoundSpecies(boundIds: readonly string[]): MetaProgress {
  const base = createDefaultMetaProgress(CONTENT_PACK);
  const entries = { ...base.codex.entries };
  for (const id of boundIds) {
    entries[id] = {
      speciesId: id,
      seenCount: 2,
      pactedCount: 1,
      discoveredAffixes: [],
    };
  }
  const pactedSpeciesCount = Object.values(entries).filter((e) => e.pactedCount > 0).length;
  const totalSpeciesCount = CONTENT_PACK.species.length;
  const globalBonusBp = Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / totalSpeciesCount));
  return {
    ...base,
    codex: {
      entries,
      pactedSpeciesCount,
      totalSpeciesCount,
      globalBonusBp,
    },
    bestFloor: 3,
    runsAttempted: 4,
    runsCompleted: 1,
  };
}

// =============================================================================
// Fix 1 (@mon-core [R88-1][P2]): codexModal.ts stub-DOM guards
// =============================================================================

describe('[R68-C2 Fix 1] codexModal stub-DOM guards for missing .children and .focus', () => {
  it('does not throw when detailPane.children is undefined and detail memoization re-checks the same entry', () => {
    activeEnv = installStubEnv({ omitChildren: true, omitDomConstructors: true });
    const codexView = buildSampleCodexView();
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });

    try {
      const detailPane = activeEnv.host.findByClass('nc-codex-detail-pane')!;
      expect((detailPane as unknown as { children: unknown }).children).toBeUndefined();

      expect(() => modal.open(codexView)).not.toThrow();

      // Re-open with a changed non-selected entry so codexChanged===true while selected entry 0 is identical,
      // hitting `nextDetailSig === lastDetailRenderSignature && detailPane.children.length > 0` (line 1226)
      const mutatedOtherEntry: CodexView = {
        ...codexView,
        discoveredCount: codexView.discoveredCount + 1,
        entries: codexView.entries.map((entry, idx) =>
          idx === codexView.entries.length - 1 ? { ...entry, discovered: true } : entry,
        ),
      };
      expect(() => modal.open(mutatedOtherEntry)).not.toThrow();

      // Also click a filter that keeps entry 0 selected -> hits renderDetailPanel(entry0) again
      const floor1Chip = activeEnv.host.findAll(
        (el) => el.dataset.filterKind === 'floor' && el.dataset.filterValue === '1',
      )[0]!;
      expect(() => floor1Chip.click()).not.toThrow();
      expect(detailPane._nodes.length).toBeGreaterThan(0);
    } finally {
      modal.destroy();
    }
  });

  it('does not throw on card refocus (line 2147) when card.focus is undefined', () => {
    activeEnv = installStubEnv({ omitFocus: true, omitDomConstructors: true });
    const codexView = buildSampleCodexView();
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });

    try {
      modal.open(codexView);
      const firstCard = activeEnv.host.findAllByClass('nc-codex-card')[0]!;
      expect((firstCard as unknown as { focus: unknown }).focus).toBeUndefined();
      activeEnv.doc.activeElement = firstCard;

      const floor1Chip = activeEnv.host.findAll(
        (el) => el.dataset.filterKind === 'floor' && el.dataset.filterValue === '1',
      )[0]!;
      expect(() => floor1Chip.click()).not.toThrow();
    } finally {
      modal.destroy();
    }
  });

  it('does not throw on search clear (line 2222) when searchInput.focus is undefined', () => {
    activeEnv = installStubEnv({ omitFocus: true, omitDomConstructors: true });
    const codexView = buildSampleCodexView();
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });

    try {
      modal.open(codexView);
      const searchInput = activeEnv.host.findByClass('nc-codex-search-input')!;
      const searchClearBtn = activeEnv.host.findByClass('nc-codex-search-clear')!;
      expect((searchInput as unknown as { focus: unknown }).focus).toBeUndefined();

      activeEnv.doc.activeElement = searchInput;
      searchInput.value = codexView.entries[0]!.name.slice(0, 1);
      searchInput.dispatch('input');
      expect(() => searchClearBtn.click()).not.toThrow();
      expect(searchInput.value).toBe('');
    } finally {
      modal.destroy();
    }
  });

  it('does not throw on Shift+Tab focus trap wrap (line 2583) when last.focus is undefined', () => {
    activeEnv = installStubEnv({ omitFocus: true, omitDomConstructors: true });
    const codexView = buildSampleCodexView();
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });

    try {
      modal.open(codexView);
      activeEnv.doc.activeElement = null;
      expect(() => {
        const res = activeEnv!.dispatchWindowKeyDown({ key: 'Tab', shiftKey: true });
        expect(res.defaultPrevented).toBe(true);
      }).not.toThrow();
    } finally {
      modal.destroy();
    }
  });

  it('does not throw on Tab focus trap wrap (line 2592) when first.focus is undefined', () => {
    activeEnv = installStubEnv({ omitFocus: true, omitDomConstructors: true });
    const codexView = buildSampleCodexView();
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });

    try {
      modal.open(codexView);
      activeEnv.doc.activeElement = null;
      expect(() => {
        const res = activeEnv!.dispatchWindowKeyDown({ key: 'Tab', shiftKey: false });
        expect(res.defaultPrevented).toBe(true);
      }).not.toThrow();
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// Fix 2 (Audit 1c48302e #3 [P2]): formatConciseUnlockDetail clause-boundary colon guard
// =============================================================================

describe('[R68-C2 Fix 2] formatConciseUnlockDetail clause-boundary colon guard', () => {
  it('preserves the pre-colon upside clause and appends ellipsis when a colon follows clause delimiters', () => {
    const cases = [
      {
        input: '生命上限 +15%，代价：每战初损失 5% 气血',
        mustKeep: '生命上限 +15%',
      },
      {
        input: '全队攻防 +10%；副作用：撤退敌意增幅翻倍',
        mustKeep: '全队攻防 +10%',
      },
      {
        input: '开场获盾 15。注意：每层首战敌意提升',
        mustKeep: '开场获盾 15',
      },
      {
        input: '攻防 +8% / 代价：气血上限降低 10%',
        mustKeep: '攻防 +8%',
      },
      {
        input: '气血 +15%,代价:每回合损耗五点护盾',
        mustKeep: '气血 +15%',
      },
      {
        input: '攻防 +10%;注意:入战初始敌意提升',
        mustKeep: '攻防 +10%',
      },
      {
        input: '探索视野 +1、撤退敌意增幅减半、代价：入战敌意 +5',
        mustKeep: '探索视野 +1',
      },
      {
        input: '首击护盾 +12｜代价：每层初始敌意 +4',
        mustKeep: '首击护盾 +12',
      },
    ] as const;

    for (const { input, mustKeep } of cases) {
      const result = formatConciseUnlockDetail(input);
      expect(result, `Must preserve upside clause for "${input}"`).toContain(mustKeep);
      expect(result.endsWith('…'), `Must append ellipsis for "${input}"`).toBe(true);
      expect(result.length).toBeLessThanOrEqual(18);
    }
  });

  it('still strips normal pre-colon category tags without clause delimiters', () => {
    expect(formatConciseUnlockDetail('新增可首发夜兽：幽鸣·檐鸣兽（高速先手）')).toBe(
      '幽鸣·檐鸣兽（高速先手）',
    );
    expect(
      formatConciseUnlockDetail('刻印族·土·普通：开场 22 点厚盾与回合末续盾，稳守前排', 25),
    ).toBe('开场 22 点厚盾与回合末续盾，稳守前排');
    expect(
      formatConciseUnlockDetail(
        '开局遗物（普通·行夜）：探索视野 +1、撤退敌意增幅减半，入战敌意 +5',
        25,
      ),
    ).toBe('探索视野 +1、撤退敌意增幅减半，入战敌意 +5');
  });
});

// =============================================================================
// Fix 3 (Live 16781 Visual Shard 2 [P1]): BaseCamp unlock pill adaptive budget
// =============================================================================

describe('[R68-C2 Fix 3] BaseCamp harvest unlock pill adaptive detail budget', () => {
  it('shows concise 19-25 char details unclipped for 2 pills (and up to 32 chars for 1 pill) while keeping 3+ pills compact and default maxChars=18', () => {
    // Default direct call still uses 18-char ceiling
    const direct = formatConciseUnlockDetail('刻印族·土·普通：开场 22 点厚盾与回合末续盾，稳守前排');
    expect(direct.length).toBeLessThanOrEqual(18);
    expect(direct.endsWith('…')).toBe(true);

    activeEnv = installStubEnv();
    const preview = createPreviewBaseCampView();
    const ctrl = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onStartRun: vi.fn(),
    });

    try {
      // 1. Live preview (2 unlock pills): neither pill prematurely truncates with ellipsis
      ctrl.update(preview, { isPreview: false, reducedMotion: true });
      const unlockStrip = activeEnv.host.findByClass('nc-basecamp-unlock-strip')!;
      expect(unlockStrip.dataset.unlockCount).toBe('2');
      const previewPills = activeEnv.host.findAllByClass('nc-basecamp-unlock-pill');
      expect(previewPills).toHaveLength(2);
      const pill0Detail = previewPills[0]!.findByClass('nc-basecamp-unlock-detail')!.textContent;
      const pill1Detail = previewPills[1]!.findByClass('nc-basecamp-unlock-detail')!.textContent;
      expect(pill0Detail).toContain('开场 22 点厚盾与回合末续盾');
      expect(pill0Detail.endsWith('…')).toBe(false);
      expect(pill1Detail).toContain('探索视野 +1、撤退敌意增幅减半');
      expect(pill1Detail.endsWith('…')).toBe(false);

      // 2. 2 custom pills with 20-char and 25-char post-colon effects render completely unclipped
      const twoCustomNotices: BaseCampLastRunView = {
        ...preview.lastRun!,
        unlockNotices: [
          {
            id: 'u_pair_1',
            kind: 'starter',
            title: '✦ 首发·碑印兽',
            detail: '刻印族·土·普通：开场 22 点厚盾与回合末续盾，稳守前排',
            speciesId: 'seal_stele',
          },
          {
            id: 'u_pair_2',
            kind: 'starter',
            title: '✦ 首发·锈蚀兽',
            detail: '蚀渊族·金·罕见：开场 12 点护盾与重盾拆解，专克前排高护盾守卫。',
            speciesId: 'corrode_rust',
          },
        ],
      };
      ctrl.update({ ...preview, lastRun: twoCustomNotices }, { isPreview: false, reducedMotion: true });
      const pairPills = activeEnv.host.findAllByClass('nc-basecamp-unlock-pill');
      expect(pairPills).toHaveLength(2);
      expect(pairPills[0]!.findByClass('nc-basecamp-unlock-detail')!.textContent).toBe(
        '开场 22 点厚盾与回合末续盾，稳守前排',
      );
      expect(pairPills[1]!.findByClass('nc-basecamp-unlock-detail')!.textContent).toBe(
        '开场 12 点护盾与重盾拆解，专克前排高护盾守卫。',
      );

      // 3. Single pill gets expanded 32-char budget so full 27-char effect displays unclipped
      const singleNotice: BaseCampLastRunView = {
        ...preview.lastRun!,
        unlockNotices: [
          {
            id: 'u_single',
            kind: 'starter',
            title: '✦ 首发·碑印兽',
            detail: '刻印族·土·普通：开场 22 点厚盾与回合末续盾，补齐四族开局防线选择。',
            speciesId: 'seal_stele',
          },
        ],
      };
      ctrl.update({ ...preview, lastRun: singleNotice }, { isPreview: false, reducedMotion: true });
      expect(unlockStrip.dataset.unlockCount).toBe('1');
      const singlePills = activeEnv.host.findAllByClass('nc-basecamp-unlock-pill');
      expect(singlePills).toHaveLength(1);
      expect(singlePills[0]!.findByClass('nc-basecamp-unlock-detail')!.textContent).toBe(
        '开场 22 点厚盾与回合末续盾，补齐四族开局防线选择。',
      );
      const css = fs.readFileSync(path.resolve(WORKTREE_ROOT, 'src/ui/styles.css'), 'utf8');
      expect(css).toMatch(/\.nc-basecamp-unlock-strip\[data-unlock-count="1"\]\s+\.nc-basecamp-unlock-pill\s*\{[^}]*max-width:\s*580px/);
      expect(css).toMatch(/\.nc-basecamp-unlock-strip\[data-unlock-count="2"\]\s+\.nc-basecamp-unlock-pill\s*\{[^}]*max-width:\s*480px/);

      // 4. 3+ pills stay compact at <= 18 chars so horizontal ribbon fits cleanly
      const threeNotices: BaseCampLastRunView = {
        ...preview.lastRun!,
        unlockNotices: [
          ...twoCustomNotices.unlockNotices,
          {
            id: 'u_third',
            kind: 'milestone',
            title: '◈ 难度·渊夜试炼',
            detail: '高阶难度档：敌强 +25%、敌方初始护盾 +6、每层起始敌意 +10。',
          },
        ],
      };
      ctrl.update({ ...preview, lastRun: threeNotices }, { isPreview: false, reducedMotion: true });
      const triplePills = activeEnv.host.findAllByClass('nc-basecamp-unlock-pill');
      expect(triplePills).toHaveLength(3);
      for (const pill of triplePills) {
        expect(pill.findByClass('nc-basecamp-unlock-detail')!.textContent.length).toBeLessThanOrEqual(
          18,
        );
      }
    } finally {
      ctrl.destroy();
    }
  });
});

// =============================================================================
// Fix 4 (Live 16781 Visual Shard 2 [P1]): BaseCamp locked starter `差：` clarity
// =============================================================================

describe('[R68-C2 Fix 4] BaseCamp locked starter condition remaining-count accuracy', () => {
  it('shows exact remaining count alongside condition when 0 < current < target without contradicting x/y', () => {
    const preview = createPreviewBaseCampView();

    // echo_well: 1/3 -> remaining 2
    const echoWell = preview.starters.find((s) => s.speciesId === 'echo_well');
    expect(echoWell).toBeDefined();
    expect(echoWell!.state).toBe('locked');
    expect(echoWell!.unlockProgressLabel).toBe('1/3');
    expect(echoWell!.unlockConditionLabel.startsWith('差：')).toBe(true);
    expect(echoWell!.unlockConditionLabel).toContain('还缺 2');
    expect(echoWell!.unlockConditionLabel).toContain('幽鸣族入谱 3 种夜兽');
    expect(echoWell!.unlockConditionLabel).not.toBe('差：幽鸣族入谱 3 种夜兽');

    // corrode_abyss: 3/6 -> remaining 3
    const corrodeAbyss = preview.starters.find((s) => s.speciesId === 'corrode_abyss');
    expect(corrodeAbyss).toBeDefined();
    expect(corrodeAbyss!.state).toBe('locked');
    expect(corrodeAbyss!.unlockProgressLabel).toBe('3/6');
    expect(corrodeAbyss!.unlockConditionLabel.startsWith('差：')).toBe(true);
    expect(corrodeAbyss!.unlockConditionLabel).toContain('还缺 3');
    expect(corrodeAbyss!.unlockConditionLabel).toContain('蚀渊族入谱 6 种夜兽');

    // corrode_ash: 6/26 -> remaining 20
    const corrodeAsh = preview.starters.find((s) => s.speciesId === 'corrode_ash');
    expect(corrodeAsh).toBeDefined();
    expect(corrodeAsh!.state).toBe('locked');
    expect(corrodeAsh!.unlockProgressLabel).toBe('6/26');
    expect(corrodeAsh!.unlockConditionLabel).toContain('还缺 20');
    expect(corrodeAsh!.unlockConditionLabel).toContain('兽谱累计入谱 26 种夜兽');

    // Render into overlay and verify locked card face text matches
    activeEnv = installStubEnv();
    const ctrl = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onStartRun: vi.fn(),
    });
    try {
      ctrl.update(preview, { isPreview: false, reducedMotion: true });
      const echoWellCard = activeEnv.host
        .findAllByClass('nc-starter-card--locked')
        .find((c) => c.dataset.speciesId === 'echo_well')!;
      expect(echoWellCard.findByClass('nc-starter-lock-text')!.textContent).toBe(
        echoWell!.unlockConditionLabel,
      );
      expect(echoWellCard.findByClass('nc-starter-lock-progress')!.textContent).toBe('1/3');
    } finally {
      ctrl.destroy();
    }
  });

  it('keeps concise `差：<conditionLabel>` when current === 0 and preserves unlocked labels', () => {
    // Only echo_eave, corrode_moss, ember_candle bound (0 seal bound -> seal_vermilion is 0/3)
    const meta = makeMetaWithBoundSpecies(['echo_eave', 'corrode_moss', 'ember_candle']);
    const view: BaseCampView = buildLiveBaseCampView({ content: CONTENT_PACK, meta });

    const sealVermilion = view.starters.find((s) => s.speciesId === 'seal_vermilion');
    expect(sealVermilion).toBeDefined();
    expect(sealVermilion!.state).toBe('locked');
    expect(sealVermilion!.unlockProgressLabel).toBe('0/3');
    expect(sealVermilion!.unlockConditionLabel).toBe('差：刻印族入谱 3 种夜兽');

    // seal_stele requires 4 total bound and has 3/4 -> remaining 1
    const sealStele = view.starters.find((s) => s.speciesId === 'seal_stele');
    expect(sealStele).toBeDefined();
    expect(sealStele!.state).toBe('locked');
    expect(sealStele!.unlockProgressLabel).toBe('3/4');
    expect(sealStele!.unlockConditionLabel).toBe('差：还缺 1（需兽谱累计入谱 4 种夜兽）');

    // Default-unlocked starter preserves canonical default label
    const echoEave = view.starters.find((s) => s.speciesId === 'echo_eave');
    expect(echoEave).toBeDefined();
    expect(echoEave!.state).toBe('selected');
    expect(echoEave!.unlockConditionLabel).toBe('据点初随 · 默认可出战');

    // Rule-unlocked starter preserves canonical unlocked label
    const preview = createPreviewBaseCampView();
    const unlockedByRule = preview.starters.find(
      (s) => s.state !== 'locked' && s.unlockConditionLabel === '已达标解锁 · 可编入阵容',
    );
    expect(unlockedByRule).toBeDefined();

    // Fractional / corrupted numeric progress floors consistently with x/y display (0.5/3 -> 0/3 concise; 1.2/3 -> 1/3 还缺 2)
    const fracZeroMeta = {
      ...meta,
      bestFloorReached: 0.5,
      totalPactsSucceeded: 0.5,
      runsCompleted: 0.5,
    };
    const fracZeroView = buildLiveBaseCampView({ content: CONTENT_PACK, meta: fracZeroMeta });
    for (const st of fracZeroView.starters) {
      if (st.state === 'locked' && st.unlockProgressLabel?.startsWith('0/')) {
        expect(st.unlockConditionLabel).not.toContain('还缺');
        expect(st.unlockConditionLabel.startsWith('差：')).toBe(true);
      }
    }
    const fracPartialMeta = {
      ...meta,
      bestFloorReached: 1.7,
      totalPactsSucceeded: 1.7,
      runsCompleted: 1.7,
    };
    const fracPartialView = buildLiveBaseCampView({ content: CONTENT_PACK, meta: fracPartialMeta });
    for (const st of fracPartialView.starters) {
      if (st.state === 'locked' && st.unlockProgressLabel) {
        const m = /^(\d+)\/(\d+)$/.exec(st.unlockProgressLabel);
        if (m) {
          const cur = Number(m[1]);
          const tgt = Number(m[2]);
          if (tgt > 1 && cur > 0 && cur < tgt) {
            expect(st.unlockConditionLabel).toContain(`差：还缺 ${tgt - cur}（需`);
          }
        }
      }
    }
  });

  it('passes originality, slang, and TypeScript hygiene checks across all modified files', () => {
    const ownedFiles = [
      'src/ui/codexModal.ts',
      'src/ui/baseCampView.ts',
      'src/ui/baseCampOverlay.ts',
    ] as const;

    for (const rel of ownedFiles) {
      const src = fs.readFileSync(path.resolve(WORKTREE_ROOT, rel), 'utf8');
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
      expect(src, `Modern slang in ${rel}`).not.toMatch(SLANG_RE);
      expect(src, `@ts-ignore in ${rel}`).not.toContain('@ts-ignore');
      expect(src, `eslint-disable in ${rel}`).not.toContain('eslint-disable');
      expect(src, `explicit any in ${rel}`).not.toMatch(/:\s*any\b|\bas\s+any\b/);
    }

    const preview = createPreviewBaseCampView();
    for (const starter of preview.starters) {
      expect(findForbiddenTerm(starter.unlockConditionLabel)).toBeNull();
      expect(starter.unlockConditionLabel).not.toMatch(SLANG_RE);
      expect(starter.unlockConditionLabel).not.toMatch(ENG_STAT_RE);
    }
    for (const notice of preview.lastRun?.unlockNotices ?? []) {
      expect(findForbiddenTerm(notice.detail)).toBeNull();
      expect(notice.detail).not.toMatch(SLANG_RE);
      expect(notice.detail).not.toMatch(ENG_STAT_RE);
    }
  });
});
