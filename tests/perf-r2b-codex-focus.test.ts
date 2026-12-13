import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { mountEliteTrialAndSynergyOverlay } from '../src/scenes/eliteTrialAndSynergyOverlay';
import { createRun, type RunState } from '../src/sim/index';
import { mountCodexModal } from '../src/ui/codexModal';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { CodexEntryView, CodexView } from '../src/ui/viewModel';

interface FocusCallRecord {
  readonly target: unknown;
  readonly argCount: number;
  readonly options: FocusOptions | undefined;
}

interface DomStats {
  domWrites: number;
  readonly focusCalls: FocusCallRecord[];
}

interface ListenerRecord {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

function createNoopCanvasCtx(): CanvasRenderingContext2D {
  const noop = (): void => {};
  return {
    fillStyle: '',
    strokeStyle: '',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save: noop,
    restore: noop,
    setTransform: noop,
    resetTransform: noop,
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    drawImage: noop,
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
    fillText: noop,
    strokeText: noop,
    translate: noop,
    rotate: noop,
    scale: noop,
    clip: noop,
    setLineDash: noop,
    measureText: (text: string) => ({ width: text.length * 7 }),
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
  } as unknown as CanvasRenderingContext2D;
}

class InstrumentedNode {
  public parentNode: InstrumentedNode | null = null;
  public parentElement: InstrumentedElement | null = null;
  public readonly children: InstrumentedElement[] = [];
  public isConnected: boolean | undefined = true;
  public strictContains = false;

  public contains(target: unknown): boolean {
    if (this.strictContains && !(target instanceof InstrumentedNode)) {
      throw new TypeError(
        "Failed to execute 'contains' on 'Node': parameter 1 is not of type 'Node'.",
      );
    }
    if (target === this) {
      return true;
    }
    for (const child of this.children) {
      if (child.contains(target)) {
        return true;
      }
    }
    return false;
  }
}

class InstrumentedClassList {
  private readonly tokens = new Set<string>();

  constructor(private readonly owner: InstrumentedElement) {}

  public syncFromString(raw: string): void {
    this.tokens.clear();
    for (const part of raw.split(/\s+/)) {
      if (part.length > 0) {
        this.tokens.add(part);
      }
    }
  }

  public add(...names: string[]): void {
    this.owner.recordWrite();
    for (const name of names) {
      if (name.length > 0) {
        this.tokens.add(name);
      }
    }
    this.owner.syncClassNameInternal([...this.tokens].join(' '));
  }

  public remove(...names: string[]): void {
    this.owner.recordWrite();
    for (const name of names) {
      this.tokens.delete(name);
    }
    this.owner.syncClassNameInternal([...this.tokens].join(' '));
  }

  public toggle(name: string, force?: boolean): boolean {
    this.owner.recordWrite();
    const shouldAdd = force !== undefined ? force : !this.tokens.has(name);
    if (shouldAdd) {
      this.tokens.add(name);
    } else {
      this.tokens.delete(name);
    }
    this.owner.syncClassNameInternal([...this.tokens].join(' '));
    return shouldAdd;
  }

  public contains(name: string): boolean {
    return this.tokens.has(name);
  }
}

class InstrumentedElement extends InstrumentedNode {
  public readonly tagName: string;
  public readonly attributes = new Map<string, string>();
  public readonly listeners: ListenerRecord[] = [];
  public readonly classList: InstrumentedClassList;
  public readonly dataset: Record<string, string | undefined>;
  public readonly style: Record<string, string>;
  public ownerDocument: InstrumentedDoc | null;
  public id = '';
  public type = '';
  public value = '';
  public placeholder = '';
  public tabIndex = -1;
  public isContentEditable = false;
  public scrollHeight = 0;
  public clientHeight = 0;
  public scrollTop = 0;
  public throwOnFocusOptions = false;
  public throwAlwaysOnFocus = false;
  public emptyClientRects = false;
  public focusCount = 0;
  public selectCount = 0;
  private _hidden = false;
  private _disabled = false;
  private _className = '';
  private _textContent = '';
  private _title = '';
  private _width = 0;
  private _height = 0;

  constructor(
    tagName: string,
    private readonly env: InstrumentedDomEnv,
  ) {
    super();
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = env.doc;
    this.classList = new InstrumentedClassList(this);
    if (this.tagName === 'BUTTON' || this.tagName === 'INPUT') {
      this.tabIndex = 0;
    }
    if (this.tagName === 'CANVAS') {
      this._width = 300;
      this._height = 150;
    }
    const owner = this;
    this.dataset = new Proxy<Record<string, string | undefined>>(
      {},
      {
        set(target, prop, val) {
          if (typeof prop === 'string') {
            owner.recordWrite();
            target[prop] = val === undefined ? undefined : String(val);
          }
          return true;
        },
        deleteProperty(target, prop) {
          if (typeof prop === 'string') {
            owner.recordWrite();
            delete target[prop];
          }
          return true;
        },
      },
    );
    this.style = new Proxy<Record<string, string>>(
      {},
      {
        set(target, prop, val) {
          if (typeof prop === 'string') {
            owner.recordWrite();
            target[prop] = String(val);
          }
          return true;
        },
      },
    );
  }

  public recordWrite(): void {
    this.env.stats.domWrites += 1;
  }

  public syncClassNameInternal(next: string): void {
    this._className = next;
  }

  public get hidden(): boolean {
    return this._hidden;
  }

  public set hidden(val: boolean) {
    this.recordWrite();
    this._hidden = Boolean(val);
  }

  public get disabled(): boolean {
    return this._disabled;
  }

  public set disabled(val: boolean) {
    this.recordWrite();
    this._disabled = Boolean(val);
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this.recordWrite();
    this._className = val;
    this.classList.syncFromString(val);
  }

  public get textContent(): string {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this.recordWrite();
    this._textContent = val;
    for (const child of this.children) {
      child.parentNode = null;
      child.parentElement = null;
      child.isConnected = false;
    }
    this.children.length = 0;
  }

  public get title(): string {
    return this._title;
  }

  public set title(val: string) {
    this.recordWrite();
    this._title = val;
  }

  public get width(): number {
    return this._width;
  }

  public set width(val: number) {
    this.recordWrite();
    this._width = val;
  }

  public get height(): number {
    return this._height;
  }

  public set height(val: number) {
    this.recordWrite();
    this._height = val;
  }

  public setAttribute(name: string, value: string): void {
    this.recordWrite();
    this.attributes.set(name, String(value));
    if (name === 'id') {
      this.id = String(value);
    } else if (name === 'tabindex') {
      const parsed = Number.parseInt(value, 10);
      if (Number.isFinite(parsed)) {
        this.tabIndex = parsed;
      }
    }
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public getAttributeNames(): string[] {
    return Array.from(this.attributes.keys());
  }

  public removeAttribute(name: string): void {
    this.recordWrite();
    this.attributes.delete(name);
  }

  public appendChild<T extends InstrumentedElement>(child: T): T {
    this.recordWrite();
    if (child.parentNode instanceof InstrumentedElement && child.parentNode !== this) {
      child.parentNode.removeChild(child);
    }
    const existingIdx = this.children.indexOf(child);
    if (existingIdx >= 0) {
      this.children.splice(existingIdx, 1);
    }
    child.parentNode = this;
    child.parentElement = this;
    child.isConnected = true;
    this.children.push(child);
    return child;
  }

  public removeChild<T extends InstrumentedElement>(child: T): T {
    this.recordWrite();
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
      child.isConnected = false;
    }
    return child;
  }

  public replaceChildren(...nodes: InstrumentedElement[]): void {
    this.recordWrite();
    for (const child of this.children) {
      child.parentNode = null;
      child.parentElement = null;
      child.isConnected = false;
    }
    this.children.length = 0;
    this._textContent = '';
    for (const node of nodes) {
      node.parentNode = this;
      node.parentElement = this;
      node.isConnected = true;
      this.children.push(node);
    }
  }

  public remove(): void {
    this.recordWrite();
    if (this.parentNode instanceof InstrumentedElement) {
      this.parentNode.removeChild(this);
    }
    this.isConnected = false;
  }

  public addEventListener(
    type: string,
    listener: (event: unknown) => void,
    options?: boolean | { capture?: boolean; passive?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    this.listeners.push({ type, listener, capture });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    options?: boolean | { capture?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const idx = this.listeners.findIndex(
      (entry) =>
        entry.type === type && entry.listener === listener && entry.capture === capture,
    );
    if (idx >= 0) {
      this.listeners.splice(idx, 1);
    }
  }

  public dispatchEventOnTree(type: string, target: InstrumentedElement = this): void {
    const event: {
      readonly type: string;
      readonly target: InstrumentedElement;
      currentTarget: InstrumentedElement;
      defaultPrevented: boolean;
      preventDefault(): void;
      stopPropagation(): void;
      stopImmediatePropagation(): void;
    } = {
      type,
      target,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
      stopImmediatePropagation() {},
    };
    let cur: InstrumentedElement | null = target;
    while (cur !== null) {
      event.currentTarget = cur;
      for (const entry of [...cur.listeners]) {
        if (entry.type === type) {
          entry.listener(event);
        }
      }
      cur = cur.parentElement;
    }
  }

  public click(): void {
    this.dispatchEventOnTree('click', this);
  }

  public focus(options?: FocusOptions): void {
    const argCount = arguments.length;
    this.env.stats.focusCalls.push({ target: this, argCount, options });
    if (this.throwAlwaysOnFocus) {
      throw new Error('unconditional focus failure');
    }
    if (this.throwOnFocusOptions && argCount > 0 && options !== undefined) {
      throw new TypeError('legacy focus rejects options argument');
    }
    this.focusCount += 1;
    this.env.doc.activeElement = this;
  }

  public blur(): void {
    if (this.env.doc.activeElement === this) {
      this.env.doc.activeElement = this.env.doc.body;
    }
  }

  public select(): void {
    this.selectCount += 1;
  }

  public scrollIntoView(): void {}

  public getClientRects(): readonly { readonly width: number; readonly height: number }[] {
    if (this.emptyClientRects || this._hidden) {
      return [];
    }
    let cur: InstrumentedElement | null = this.parentElement;
    while (cur !== null) {
      if (cur._hidden) {
        return [];
      }
      cur = cur.parentElement;
    }
    return [{ width: 80, height: 28 }];
  }

  public getBoundingClientRect(): DOMRect {
    return {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 120,
      bottom: 40,
      width: 120,
      height: 40,
      toJSON: () => ({}),
    };
  }

  public matches(selector: string): boolean {
    const sel = selector.trim();
    if (sel === 'button:not([disabled])') {
      return this.tagName === 'BUTTON' && !this._disabled;
    }
    if (sel === 'input:not([disabled])') {
      return this.tagName === 'INPUT' && !this._disabled;
    }
    if (sel === 'select:not([disabled])') {
      return this.tagName === 'SELECT' && !this._disabled;
    }
    if (sel === 'textarea:not([disabled])') {
      return this.tagName === 'TEXTAREA' && !this._disabled;
    }
    if (sel === '[href]') {
      return this.attributes.has('href');
    }
    if (sel === '[tabindex]:not([tabindex="-1"])') {
      return this.tabIndex >= 0;
    }
    if (sel === 'button[data-filter-kind]') {
      return this.tagName === 'BUTTON' && this.dataset.filterKind !== undefined;
    }
    if (sel === 'button[data-skip-species-id]') {
      return this.tagName === 'BUTTON' && this.dataset.skipSpeciesId !== undefined;
    }
    if (sel === 'button[data-reset-filters]') {
      return this.tagName === 'BUTTON' && this.dataset.resetFilters !== undefined;
    }
    if (sel === 'button[data-toggle-undiscovered]') {
      return this.tagName === 'BUTTON' && this.dataset.toggleUndiscovered !== undefined;
    }
    if (sel === 'button[data-species-id]') {
      return this.tagName === 'BUTTON' && this.dataset.speciesId !== undefined;
    }
    if (sel.startsWith('.')) {
      return this.classList.contains(sel.slice(1));
    }
    return this.tagName === sel.toUpperCase();
  }

  public closest(selector: string): InstrumentedElement | null {
    let cur: InstrumentedElement | null = this;
    while (cur !== null) {
      if (cur.matches(selector)) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  public querySelector(selector: string): InstrumentedElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  public querySelectorAll(selector: string): InstrumentedElement[] {
    const parts = selector.split(',').map((s) => s.trim());
    const found: InstrumentedElement[] = [];
    const walk = (node: InstrumentedElement): void => {
      for (const child of node.children) {
        if (parts.some((p) => child.matches(p))) {
          found.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (this.tagName === 'CANVAS' && kind === '2d') {
      return createNoopCanvasCtx();
    }
    return null;
  }

  public findAll(predicate: (el: InstrumentedElement) => boolean): InstrumentedElement[] {
    const out: InstrumentedElement[] = [];
    const visit = (node: InstrumentedElement): void => {
      if (predicate(node)) {
        out.push(node);
      }
      for (const child of node.children) {
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): InstrumentedElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }
}

class InstrumentedButtonElement extends InstrumentedElement {
  constructor(env: InstrumentedDomEnv) {
    super('button', env);
  }
}

class InstrumentedInputElement extends InstrumentedElement {
  constructor(env: InstrumentedDomEnv) {
    super('input', env);
  }
}

interface InstrumentedDoc {
  activeElement: unknown;
  readonly body: InstrumentedElement;
  readonly documentElement: InstrumentedElement;
  readonly defaultView: {
    readonly devicePixelRatio: number;
    addEventListener(
      type: string,
      listener: (event: unknown) => void,
      capture?: boolean | { capture?: boolean },
    ): void;
    removeEventListener(
      type: string,
      listener: (event: unknown) => void,
      capture?: boolean | { capture?: boolean },
    ): void;
  };
  createElement(tag: string): InstrumentedElement;
}

interface InstrumentedDomEnv {
  readonly host: InstrumentedElement;
  readonly body: InstrumentedElement;
  readonly documentElement: InstrumentedElement;
  readonly doc: InstrumentedDoc;
  readonly stats: DomStats;
  resetCounters(): void;
  setStrictContainsAll(strict: boolean): void;
  dispatchWindowKeyDown(init: {
    readonly key: string;
    readonly code?: string;
    readonly shiftKey?: boolean;
    readonly target?: unknown;
  }): { readonly defaultPrevented: boolean };
  restore(): void;
}

const GLOBAL_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLInputElement',
] as const;

function installInstrumentedDom(): InstrumentedDomEnv {
  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) {
    prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const stats: DomStats = {
    domWrites: 0,
    focusCalls: [],
  };
  const windowListeners: ListenerRecord[] = [];
  const createdElements: InstrumentedElement[] = [];
  let globalStrictContains = false;

  const fakeWin = {
    devicePixelRatio: 1,
    addEventListener(
      type: string,
      listener: (event: unknown) => void,
      options?: boolean | { capture?: boolean },
    ) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      windowListeners.push({ type, listener, capture });
    },
    removeEventListener(
      type: string,
      listener: (event: unknown) => void,
      options?: boolean | { capture?: boolean },
    ) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      const idx = windowListeners.findIndex(
        (entry) =>
          entry.type === type && entry.listener === listener && entry.capture === capture,
      );
      if (idx >= 0) {
        windowListeners.splice(idx, 1);
      }
    },
  };

  const env = {
    stats,
    host: null as unknown as InstrumentedElement,
    body: null as unknown as InstrumentedElement,
    documentElement: null as unknown as InstrumentedElement,
    doc: null as unknown as InstrumentedDoc,
    resetCounters() {
      stats.domWrites = 0;
      stats.focusCalls.length = 0;
    },
    setStrictContainsAll(strict: boolean) {
      globalStrictContains = strict;
      for (const el of createdElements) {
        el.strictContains = strict;
      }
    },
    dispatchWindowKeyDown(init: {
      readonly key: string;
      readonly code?: string;
      readonly shiftKey?: boolean;
      readonly target?: unknown;
    }) {
      const event = {
        key: init.key,
        code: init.code ?? init.key,
        shiftKey: Boolean(init.shiftKey),
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        isComposing: false,
        defaultPrevented: false,
        target: init.target !== undefined ? init.target : (env.doc.activeElement ?? env.body),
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
    },
    restore() {
      for (const key of GLOBAL_KEYS) {
        const desc = prevDescriptors.get(key);
        if (desc === undefined) {
          Reflect.deleteProperty(globalThis, key);
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  } as unknown as InstrumentedDomEnv & {
    host: InstrumentedElement;
    body: InstrumentedElement;
    documentElement: InstrumentedElement;
    doc: InstrumentedDoc;
  };

  const makeEl = (tag: string): InstrumentedElement => {
    const lower = tag.toLowerCase();
    const el =
      lower === 'button'
        ? new InstrumentedButtonElement(env)
        : lower === 'input'
          ? new InstrumentedInputElement(env)
          : new InstrumentedElement(tag, env);
    el.strictContains = globalStrictContains;
    createdElements.push(el);
    return el;
  };

  env.doc = {
    activeElement: null,
    body: null as unknown as InstrumentedElement,
    documentElement: null as unknown as InstrumentedElement,
    defaultView: fakeWin,
    createElement: makeEl,
  };

  env.documentElement = makeEl('html');
  env.body = makeEl('body');
  env.host = makeEl('div');
  (env.doc as { body: InstrumentedElement }).body = env.body;
  (env.doc as { documentElement: InstrumentedElement }).documentElement = env.documentElement;
  env.documentElement.appendChild(env.body);
  env.body.appendChild(env.host);
  env.doc.activeElement = env.body;

  Object.defineProperty(globalThis, 'Node', {
    value: InstrumentedNode,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Element', {
    value: InstrumentedElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: InstrumentedElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: InstrumentedButtonElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLInputElement', {
    value: InstrumentedInputElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'document', {
    value: env.doc,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: fakeWin,
    configurable: true,
    writable: true,
  });

  env.resetCounters();
  return env;
}

function makeRichCodexView(): CodexView {
  const base = createPreviewViewModelSource('dungeon').getSnapshot().codex;
  // Ensure we have bound, seen-unbound, and undiscovered entries for full section coverage
  const entries: CodexEntryView[] = base.entries.map((entry, idx) => {
    if (idx === 0) {
      return { ...entry, discovered: true, boundCount: 2 };
    }
    if (idx === 1) {
      return { ...entry, discovered: true, boundCount: 0 };
    }
    if (idx >= base.entries.length - 4) {
      return { ...entry, discovered: false, boundCount: 0 };
    }
    return entry;
  });
  return {
    ...base,
    entries,
  };
}

function makePendingTrialState(): RunState {
  const base = createRun(2025, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
    eliteTrialMode: true,
    relicSynergyMode: true,
  });
  const trialId = 'trial_r2b_focus_1';
  return {
    ...base,
    phase: 'explore',
    eliteTrialMode: true,
    pendingEliteTrialId: trialId,
    dungeon: {
      ...base.dungeon,
      eliteTrials: [
        {
          id: trialId,
          pos: { ...base.dungeon.playerPos },
          kind: 'iron_gauntlet',
          rewardKind: 'rare_relic',
          resolved: false,
        },
      ],
    },
  };
}

function assertAllFocusCallsUsePreventScroll(calls: readonly FocusCallRecord[], label: string): void {
  expect(calls.length, `${label}: expected at least 1 focus call`).toBeGreaterThan(0);
  for (let i = 0; i < calls.length; i += 1) {
    const call = calls[i]!;
    expect(call.argCount, `${label} call #${i} argCount`).toBe(1);
    expect(call.options, `${label} call #${i} options`).toEqual({ preventScroll: true });
  }
}

describe('R2-B CodexModal & EliteTrialAndSynergyOverlay preventScroll focus governance', () => {
  let activeEnv: InstrumentedDomEnv | null = null;

  afterEach(() => {
    vi.useRealTimers();
    if (activeEnv !== null) {
      activeEnv.restore();
      activeEnv = null;
    }
  });

  it('routes every codexModal focus path through { preventScroll: true } (open, search, replace, trap, arrow, close)', () => {
    activeEnv = installInstrumentedDom();
    const host = activeEnv.host as unknown as HTMLElement;
    const opener = activeEnv.doc.createElement('button');
    activeEnv.body.appendChild(opener);
    opener.focus();

    const codexView = makeRichCodexView();
    const modalCtrl = mountCodexModal(host, vi.fn(), { persistSkipState: false });
    activeEnv.resetCounters();

    // 1. Open -> focuses closeBtn with { preventScroll: true }
    modalCtrl.open(codexView);
    const closeBtn = activeEnv.host.findAll(
      (el) => el.tagName === 'BUTTON' && el.getAttribute('aria-label') === '关闭兽谱',
    )[0]!;
    const searchInput = activeEnv.host.findByClass('nc-codex-search-input')!;
    const searchClearBtn = activeEnv.host.findByClass('nc-codex-search-clear')!;
    const modalEl = activeEnv.host.findByClass('nc-codex-modal')!;
    expect(activeEnv.doc.activeElement).toBe(closeBtn);
    assertAllFocusCallsUsePreventScroll(activeEnv.stats.focusCalls, 'codex open');

    // 2. '/' shortcut -> focuses searchInput with { preventScroll: true }
    activeEnv.resetCounters();
    activeEnv.dispatchWindowKeyDown({ key: '/', code: 'Slash' });
    expect(activeEnv.doc.activeElement).toBe(searchInput);
    assertAllFocusCallsUsePreventScroll(activeEnv.stats.focusCalls, 'codex / shortcut');

    // 3. Search input + searchClearBtn click -> refocuses searchInput with { preventScroll: true }
    searchInput.value = '蚀渊';
    searchInput.dispatchEventOnTree('input', searchInput);
    searchClearBtn.focus();
    activeEnv.resetCounters();
    searchClearBtn.click();
    expect(activeEnv.doc.activeElement).toBe(searchInput);
    assertAllFocusCallsUsePreventScroll(activeEnv.stats.focusCalls, 'codex search clear click');

    // 4. Escape clears non-empty search when searchClearBtn is focused -> focuses searchInput with { preventScroll: true }
    searchInput.value = '幽鸣';
    searchInput.dispatchEventOnTree('input', searchInput);
    searchClearBtn.focus();
    activeEnv.resetCounters();
    activeEnv.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
    expect(activeEnv.doc.activeElement).toBe(searchInput);
    assertAllFocusCallsUsePreventScroll(activeEnv.stats.focusCalls, 'codex Escape search clear');

    // 5. Reset filters from empty-result state -> focuses first rendered card with { preventScroll: true }
    searchInput.value = '__no_such_species_xyz__';
    searchInput.dispatchEventOnTree('input', searchInput);
    const resetBtn = activeEnv.host.querySelector('button[data-reset-filters]')!;
    expect(resetBtn).not.toBeNull();
    resetBtn.focus();
    activeEnv.resetCounters();
    resetBtn.click();
    const firstCard = activeEnv.host.querySelector('button[data-species-id]')!;
    expect(activeEnv.doc.activeElement).toBe(firstCard);
    assertAllFocusCallsUsePreventScroll(activeEnv.stats.focusCalls, 'codex reset filters');

    // 6. Toggle undiscovered section -> focuses replacement toggle with { preventScroll: true }
    const toggleBtn = activeEnv.host.querySelector('button[data-toggle-undiscovered]')!;
    expect(toggleBtn).not.toBeNull();
    toggleBtn.focus();
    activeEnv.resetCounters();
    toggleBtn.click();
    const replacementToggle = activeEnv.host.querySelector('button[data-toggle-undiscovered]')!;
    expect(replacementToggle).not.toBeNull();
    expect(activeEnv.doc.activeElement).toBe(replacementToggle);
    assertAllFocusCallsUsePreventScroll(activeEnv.stats.focusCalls, 'codex toggle undiscovered');
    // Expand back so all cards exist
    replacementToggle.click();

    // 7. ArrowRight card navigation -> focuses nextCard with { preventScroll: true }
    const cardsBeforeArrow = activeEnv.host.querySelectorAll('button[data-species-id]');
    expect(cardsBeforeArrow.length).toBeGreaterThan(1);
    cardsBeforeArrow[0]!.click();
    cardsBeforeArrow[0]!.focus();
    activeEnv.resetCounters();
    activeEnv.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
    expect(activeEnv.doc.activeElement).toBe(cardsBeforeArrow[1]);
    assertAllFocusCallsUsePreventScroll(activeEnv.stats.focusCalls, 'codex ArrowRight');

    // 8. Live update() while a grid card is focused and replaced -> refocuses card with { preventScroll: true }
    const focusedCardSpeciesId = cardsBeforeArrow[1]!.dataset.speciesId!;
    const mutatedEntries = codexView.entries.map((e) =>
      e.speciesId === focusedCardSpeciesId
        ? { ...e, boundCount: e.boundCount + 1, discovered: true }
        : e,
    );
    // Simulate browser detaching focused button during grid rebuild
    const mutatedCodex: CodexView = {
      ...codexView,
      boundSpeciesCount: codexView.boundSpeciesCount + 1,
      entries: mutatedEntries,
    };
    activeEnv.resetCounters();
    modalCtrl.update(mutatedCodex);
    const rebuiltCard = activeEnv.host
      .querySelectorAll('button[data-species-id]')
      .find((el) => el.dataset.speciesId === focusedCardSpeciesId)!;
    expect(rebuiltCard).not.toBeNull();
    expect(activeEnv.doc.activeElement).toBe(rebuiltCard);
    assertAllFocusCallsUsePreventScroll(activeEnv.stats.focusCalls, 'codex live card refocus');

    // 9. Detail skip toggle: replacement skip button focus + fallback closeBtn focus
    const unboundEntry = mutatedCodex.entries.find((e) => e.boundCount <= 0 && e.discovered)!;
    const unboundCard = activeEnv.host
      .querySelectorAll('button[data-species-id]')
      .find((el) => el.dataset.speciesId === unboundEntry.speciesId)!;
    unboundCard.click();
    const skipBtn = activeEnv.host.querySelector('button[data-skip-species-id]')!;
    expect(skipBtn).not.toBeNull();
    skipBtn.focus();
    activeEnv.resetCounters();
    skipBtn.click();
    const replacementSkipBtn = activeEnv.host.querySelector('button[data-skip-species-id]')!;
    expect(replacementSkipBtn).not.toBeNull();
    expect(activeEnv.doc.activeElement).toBe(replacementSkipBtn);
    assertAllFocusCallsUsePreventScroll(activeEnv.stats.focusCalls, 'codex skip replacement');

    // Switch status filter to 'skipped' and un-skip the sole skipped species -> falls back to closeBtn
    const skippedFilterBtn = activeEnv.host
      .querySelectorAll('button[data-filter-kind]')
      .find((el) => el.dataset.filterKind === 'status' && el.dataset.filterValue === 'skipped')!;
    skippedFilterBtn.click();
    const unskipBtn = activeEnv.host.querySelector('button[data-skip-species-id]')!;
    expect(unskipBtn).not.toBeNull();
    unskipBtn.focus();
    activeEnv.resetCounters();
    unskipBtn.click();
    expect(activeEnv.doc.activeElement).toBe(closeBtn);
    assertAllFocusCallsUsePreventScroll(activeEnv.stats.focusCalls, 'codex unskip fallback closeBtn');

    // Reset back to all filters
    const allStatusBtn = activeEnv.host
      .querySelectorAll('button[data-filter-kind]')
      .find((el) => el.dataset.filterKind === 'status' && el.dataset.filterValue === 'all')!;
    allStatusBtn.click();

    // 10. Tab & Shift+Tab focus trap -> first / last / modal fallback all use { preventScroll: true }
    const focusables = modalEl
      .querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )
      .filter((el) => !el.hidden && el.getClientRects().length > 0);
    expect(focusables.length).toBeGreaterThan(1);
    const firstFocusable = focusables[0]!;
    const lastFocusable = focusables[focusables.length - 1]!;

    firstFocusable.focus();
    activeEnv.resetCounters();
    activeEnv.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
    expect(activeEnv.doc.activeElement).toBe(lastFocusable);
    assertAllFocusCallsUsePreventScroll(activeEnv.stats.focusCalls, 'codex Shift+Tab wrap');

    activeEnv.resetCounters();
    activeEnv.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
    expect(activeEnv.doc.activeElement).toBe(firstFocusable);
    assertAllFocusCallsUsePreventScroll(activeEnv.stats.focusCalls, 'codex Tab wrap');

    // Zero focusables -> Tab focuses modal itself with { preventScroll: true }
    for (const f of focusables) {
      f.emptyClientRects = true;
    }
    activeEnv.resetCounters();
    activeEnv.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
    expect(activeEnv.doc.activeElement).toBe(modalEl);
    assertAllFocusCallsUsePreventScroll(activeEnv.stats.focusCalls, 'codex Tab zero-focusables modal');
    for (const f of focusables) {
      f.emptyClientRects = false;
    }

    // 11. Close -> restores opener with { preventScroll: true }
    closeBtn.focus();
    activeEnv.resetCounters();
    modalCtrl.close();
    expect(activeEnv.doc.activeElement).toBe(opener);
    assertAllFocusCallsUsePreventScroll(activeEnv.stats.focusCalls, 'codex close restore');

    modalCtrl.destroy();
  });

  it('handles non-HTMLElement opener stubs, legacy focus(options) fallback, strict contains(), and never steals external focus or focuses document.body', () => {
    activeEnv = installInstrumentedDom();
    activeEnv.setStrictContainsAll(true);
    const host = activeEnv.host as unknown as HTMLElement;
    const codexView = makeRichCodexView();
    const outsideBtn = activeEnv.doc.createElement('button');
    activeEnv.body.appendChild(outsideBtn);

    // 1. Non-HTMLElement duck-typed focusable stub (e.g. SVGElement / cross-realm / minimal stub)
    const nonHtmlFocusCalls: Array<{ readonly argCount: number; readonly options: FocusOptions | undefined }> = [];
    const nonHtmlOpener = {
      isConnected: true,
      parentNode: null as unknown,
      focus(options?: FocusOptions) {
        nonHtmlFocusCalls.push({ argCount: arguments.length, options });
        activeEnv!.doc.activeElement = nonHtmlOpener;
      },
    };
    expect(nonHtmlOpener instanceof HTMLElement).toBe(false);

    const modalCtrl = mountCodexModal(host, vi.fn(), { persistSkipState: false });
    activeEnv.doc.activeElement = nonHtmlOpener;
    modalCtrl.open(codexView);

    // Strict contains() must never throw when non-Node stub is active during Tab / Arrow / Escape / update
    activeEnv.doc.activeElement = nonHtmlOpener;
    expect(() => activeEnv!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' })).not.toThrow();
    activeEnv.doc.activeElement = nonHtmlOpener;
    expect(() =>
      activeEnv!.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' }),
    ).not.toThrow();
    activeEnv.doc.activeElement = nonHtmlOpener;
    expect(() =>
      modalCtrl.update({ ...codexView, discoveredCount: codexView.discoveredCount + 1 }),
    ).not.toThrow();

    // Move focus back inside modal then close -> restores nonHtmlOpener with { preventScroll: true }
    const closeBtn = activeEnv.host.findAll(
      (el) => el.tagName === 'BUTTON' && el.getAttribute('aria-label') === '关闭兽谱',
    )[0]!;
    closeBtn.focus();
    nonHtmlFocusCalls.length = 0;
    modalCtrl.close();
    expect(nonHtmlFocusCalls).toHaveLength(1);
    expect(nonHtmlFocusCalls[0]).toEqual({ argCount: 1, options: { preventScroll: true } });
    expect(activeEnv.doc.activeElement).toBe(nonHtmlOpener);

    // 2. External focus moved outside modal before close() -> MUST NOT steal external focus
    const opener = activeEnv.doc.createElement('button');
    activeEnv.body.appendChild(opener);
    opener.focus();
    modalCtrl.open(codexView);
    outsideBtn.focus();
    activeEnv.resetCounters();
    modalCtrl.close();
    expect(activeEnv.stats.focusCalls).toHaveLength(0);
    expect(activeEnv.doc.activeElement).toBe(outsideBtn);

    // 3. Opened while activeElement is document.body -> close() NEVER calls document.body.focus()
    activeEnv.doc.activeElement = activeEnv.body;
    modalCtrl.open(codexView);
    closeBtn.focus();
    activeEnv.resetCounters();
    modalCtrl.close();
    expect(
      activeEnv.stats.focusCalls.some((c) => c.target === activeEnv!.body),
      'must never fall back to document.body.focus()',
    ).toBe(false);
    expect(activeEnv.stats.focusCalls).toHaveLength(0);

    // 4. Disconnected opener (isConnected === false) -> skipped cleanly on close
    const detachedOpener = activeEnv.doc.createElement('button');
    activeEnv.body.appendChild(detachedOpener);
    detachedOpener.focus();
    modalCtrl.open(codexView);
    detachedOpener.remove();
    expect(detachedOpener.isConnected).toBe(false);
    closeBtn.focus();
    activeEnv.resetCounters();
    modalCtrl.close();
    expect(activeEnv.stats.focusCalls).toHaveLength(0);

    // 5. Legacy focus(options) throws TypeError -> gracefully falls back to no-arg focus()
    const legacyOpener = activeEnv.doc.createElement('button');
    legacyOpener.throwOnFocusOptions = true;
    activeEnv.body.appendChild(legacyOpener);
    activeEnv.doc.activeElement = legacyOpener;
    modalCtrl.open(codexView);
    closeBtn.focus();
    activeEnv.resetCounters();
    expect(() => modalCtrl.close()).not.toThrow();
    expect(activeEnv.doc.activeElement).toBe(legacyOpener);
    expect(activeEnv.stats.focusCalls).toHaveLength(2);
    expect(activeEnv.stats.focusCalls[0]!.options).toEqual({ preventScroll: true });
    expect(activeEnv.stats.focusCalls[1]!.argCount).toBe(0);

    // 6. Unconditional focus() throw -> swallowed without crashing
    const brokenOpener = activeEnv.doc.createElement('button');
    brokenOpener.throwAlwaysOnFocus = true;
    activeEnv.body.appendChild(brokenOpener);
    activeEnv.doc.activeElement = brokenOpener;
    modalCtrl.open(codexView);
    closeBtn.focus();
    expect(() => modalCtrl.close()).not.toThrow();

    // 7. Closed-state destroy() -> 0 focus calls, does not steal external focus
    outsideBtn.focus();
    activeEnv.resetCounters();
    modalCtrl.destroy();
    expect(activeEnv.stats.focusCalls).toHaveLength(0);
    expect(activeEnv.doc.activeElement).toBe(outsideBtn);

    // 8. Open-state destroy() while focus is inside modal -> restores opener with { preventScroll: true }
    const modalCtrl2 = mountCodexModal(host, vi.fn(), { persistSkipState: false });
    opener.focus();
    modalCtrl2.open(codexView);
    activeEnv.resetCounters();
    modalCtrl2.destroy();
    expect(activeEnv.doc.activeElement).toBe(opener);
    assertAllFocusCallsUsePreventScroll(activeEnv.stats.focusCalls, 'codex open destroy restore');

    // 9. Open-state destroy() when focus moved externally -> MUST NOT steal external focus
    const modalCtrl3 = mountCodexModal(host, vi.fn(), { persistSkipState: false });
    opener.focus();
    modalCtrl3.open(codexView);
    outsideBtn.focus();
    activeEnv.resetCounters();
    modalCtrl3.destroy();
    expect(activeEnv.stats.focusCalls).toHaveLength(0);
    expect(activeEnv.doc.activeElement).toBe(outsideBtn);

    // 10. [Audit Finding 7 + SSR HTMLElement P1] '/' shortcut in real SSR environment where BOTH
    // document and HTMLElement are undefined must not throw, and non-searchInput editable stubs must be respected
    const modalCtrl4 = mountCodexModal(host, vi.fn(), { persistSkipState: false });
    modalCtrl4.open(codexView);
    const searchInput4 = activeEnv.host.findByClass('nc-codex-search-input')!;
    const savedDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const savedHtmlElDesc = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
    activeEnv.resetCounters();
    try {
      Reflect.deleteProperty(globalThis, 'document');
      Reflect.deleteProperty(globalThis, 'HTMLElement');
      const res = activeEnv.dispatchWindowKeyDown({
        key: '/',
        code: 'Slash',
        target: activeEnv.body,
      });
      expect(res.defaultPrevented).toBe(true);
      expect(activeEnv.stats.focusCalls).toHaveLength(1);
      expect(activeEnv.stats.focusCalls[0]!.target).toBe(searchInput4);
      expect(activeEnv.stats.focusCalls[0]!.options).toEqual({ preventScroll: true });

      activeEnv.resetCounters();
      const resEditable = activeEnv.dispatchWindowKeyDown({
        key: '/',
        code: 'Slash',
        target: searchInput4,
      });
      expect(resEditable.defaultPrevented).toBe(false);
      expect(activeEnv.stats.focusCalls).toHaveLength(0);

      // Non-searchInput duck-typed editable stubs (e.g. cross-realm / headless textarea or contentEditable)
      activeEnv.resetCounters();
      const resTextarea = activeEnv.dispatchWindowKeyDown({
        key: '/',
        code: 'Slash',
        target: { tagName: 'TEXTAREA' },
      });
      expect(resTextarea.defaultPrevented).toBe(false);
      expect(activeEnv.stats.focusCalls).toHaveLength(0);

      activeEnv.resetCounters();
      const resContentEditable = activeEnv.dispatchWindowKeyDown({
        key: '/',
        code: 'Slash',
        target: { tagName: 'DIV', isContentEditable: true },
      });
      expect(resContentEditable.defaultPrevented).toBe(false);
      expect(activeEnv.stats.focusCalls).toHaveLength(0);
    } finally {
      if (savedDocDesc !== undefined) {
        Object.defineProperty(globalThis, 'document', savedDocDesc);
      }
      if (savedHtmlElDesc !== undefined) {
        Object.defineProperty(globalThis, 'HTMLElement', savedHtmlElDesc);
      }
      modalCtrl4.destroy();
    }
  });

  it('produces 0 focus calls and 0 DOM writes on closed-state update() and identical open-state update()', () => {
    activeEnv = installInstrumentedDom();
    const host = activeEnv.host as unknown as HTMLElement;
    const codexView = makeRichCodexView();
    const outsideBtn = activeEnv.doc.createElement('button');
    activeEnv.body.appendChild(outsideBtn);

    const modalCtrl = mountCodexModal(host, vi.fn(), { persistSkipState: false });
    activeEnv.resetCounters();

    // Repeated closed-state updates (before ever opening)
    for (let i = 0; i < 8; i += 1) {
      modalCtrl.update({ ...codexView, discoveredCount: codexView.discoveredCount + i });
    }
    expect(activeEnv.stats.focusCalls).toHaveLength(0);
    expect(activeEnv.stats.domWrites).toBe(0);

    // Open once, then repeated identical open-state updates -> 0 focus calls & 0 DOM writes
    modalCtrl.open(codexView);
    activeEnv.resetCounters();
    for (let i = 0; i < 8; i += 1) {
      modalCtrl.update(codexView);
    }
    expect(activeEnv.stats.focusCalls).toHaveLength(0);
    expect(activeEnv.stats.domWrites).toBe(0);

    // Open-state update with changed snapshot while focus is external -> does NOT steal external focus
    outsideBtn.focus();
    activeEnv.resetCounters();
    modalCtrl.update({ ...codexView, completionPct: codexView.completionPct + 1 });
    expect(activeEnv.stats.focusCalls).toHaveLength(0);
    expect(activeEnv.doc.activeElement).toBe(outsideBtn);

    // Close and flush deferred release, then repeated closed-state updates -> 0 focus & 0 DOM writes
    modalCtrl.close();
    modalCtrl.releaseClosedCache?.();
    activeEnv.resetCounters();
    for (let i = 0; i < 8; i += 1) {
      modalCtrl.update({ ...codexView, discoveredCount: codexView.discoveredCount + 20 + i });
    }
    expect(activeEnv.stats.focusCalls).toHaveLength(0);
    expect(activeEnv.stats.domWrites).toBe(0);

    modalCtrl.destroy();
  });

  it('routes eliteTrialAndSynergyOverlay focus through { preventScroll: true } with fallback, non-Node guard, and non-stealing close/destroy', () => {
    activeEnv = installInstrumentedDom();
    activeEnv.setStrictContainsAll(true);
    const host = activeEnv.host as unknown as HTMLElement;
    const pendingState = makePendingTrialState();
    const closedState: RunState = { ...pendingState, pendingEliteTrialId: undefined };

    const opener = activeEnv.doc.createElement('button');
    const outsideBtn = activeEnv.doc.createElement('button');
    activeEnv.body.appendChild(opener);
    activeEnv.body.appendChild(outsideBtn);

    const overlay = mountEliteTrialAndSynergyOverlay(host, {
      onChooseEliteTrial: vi.fn(),
    });

    // 1. Closed-state updates -> 0 focus calls and 0 DOM writes
    activeEnv.resetCounters();
    for (let i = 0; i < 6; i += 1) {
      overlay.update(closedState, CONTENT_PACK, false);
    }
    expect(activeEnv.stats.focusCalls).toHaveLength(0);
    expect(activeEnv.stats.domWrites).toBe(0);

    // 2. Open pending trial -> focuses acceptBtn with { preventScroll: true }
    opener.focus();
    activeEnv.resetCounters();
    overlay.update(pendingState, CONTENT_PACK, false);
    const acceptBtn = activeEnv.host.findByClass('nc-elite-trial-accept')!;
    const leaveBtn = activeEnv.host.findByClass('nc-elite-trial-leave')!;
    expect(activeEnv.doc.activeElement).toBe(acceptBtn);
    assertAllFocusCallsUsePreventScroll(activeEnv.stats.focusCalls, 'eliteTrialOverlay open');

    // 3. Repeated identical open update -> 0 focus calls & 0 DOM writes
    activeEnv.resetCounters();
    overlay.update(pendingState, CONTENT_PACK, false);
    expect(activeEnv.stats.focusCalls).toHaveLength(0);
    expect(activeEnv.stats.domWrites).toBe(0);

    // 4. Tab / Shift+Tab cycling -> uses { preventScroll: true }
    activeEnv.resetCounters();
    activeEnv.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
    expect(activeEnv.doc.activeElement).toBe(leaveBtn);
    assertAllFocusCallsUsePreventScroll(activeEnv.stats.focusCalls, 'eliteTrialOverlay Tab');

    activeEnv.resetCounters();
    activeEnv.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
    expect(activeEnv.doc.activeElement).toBe(acceptBtn);
    assertAllFocusCallsUsePreventScroll(activeEnv.stats.focusCalls, 'eliteTrialOverlay Shift+Tab');

    // 5. Close -> restores opener with { preventScroll: true }
    activeEnv.resetCounters();
    overlay.update(closedState, CONTENT_PACK, false);
    expect(activeEnv.doc.activeElement).toBe(opener);
    assertAllFocusCallsUsePreventScroll(activeEnv.stats.focusCalls, 'eliteTrialOverlay close restore');

    // 6. Non-HTMLElement opener stub + throwing focus(options) fallback
    const legacyCalls: Array<{ readonly argCount: number; readonly options: FocusOptions | undefined }> = [];
    const legacyStub = {
      isConnected: true,
      parentNode: null as unknown,
      focus(options?: FocusOptions) {
        legacyCalls.push({ argCount: arguments.length, options });
        if (arguments.length > 0 && options !== undefined) {
          throw new TypeError('legacy options rejected');
        }
        activeEnv!.doc.activeElement = legacyStub;
      },
    };
    activeEnv.doc.activeElement = legacyStub;
    overlay.update(pendingState, CONTENT_PACK, false);
    legacyCalls.length = 0;
    expect(() => overlay.update(closedState, CONTENT_PACK, false)).not.toThrow();
    expect(legacyCalls).toHaveLength(2);
    expect(legacyCalls[0]).toEqual({ argCount: 1, options: { preventScroll: true } });
    expect(legacyCalls[1]).toEqual({ argCount: 0, options: undefined });
    expect(activeEnv.doc.activeElement).toBe(legacyStub);

    // 7. External focus moved outside before close -> MUST NOT steal external focus
    opener.focus();
    overlay.update(pendingState, CONTENT_PACK, false);
    outsideBtn.focus();
    activeEnv.resetCounters();
    overlay.update(closedState, CONTENT_PACK, false);
    expect(activeEnv.stats.focusCalls).toHaveLength(0);
    expect(activeEnv.doc.activeElement).toBe(outsideBtn);

    // 8. Opened from document.body -> NEVER calls document.body.focus() on close
    activeEnv.doc.activeElement = activeEnv.body;
    overlay.update(pendingState, CONTENT_PACK, false);
    activeEnv.resetCounters();
    overlay.update(closedState, CONTENT_PACK, false);
    expect(activeEnv.stats.focusCalls).toHaveLength(0);

    // 9. Closed-state destroy() -> 0 focus calls
    outsideBtn.focus();
    activeEnv.resetCounters();
    overlay.destroy();
    expect(activeEnv.stats.focusCalls).toHaveLength(0);
    expect(activeEnv.doc.activeElement).toBe(outsideBtn);

    // 10. Open-state destroy() while focus is inside -> restores opener with { preventScroll: true }
    const overlay2 = mountEliteTrialAndSynergyOverlay(host, {
      onChooseEliteTrial: vi.fn(),
    });
    opener.focus();
    overlay2.update(pendingState, CONTENT_PACK, false);
    activeEnv.resetCounters();
    overlay2.destroy();
    expect(activeEnv.doc.activeElement).toBe(opener);
    assertAllFocusCallsUsePreventScroll(activeEnv.stats.focusCalls, 'eliteTrialOverlay open destroy');

    // 11. Open-state destroy() while focus moved externally -> MUST NOT steal external focus
    const overlay3 = mountEliteTrialAndSynergyOverlay(host, {
      onChooseEliteTrial: vi.fn(),
    });
    opener.focus();
    overlay3.update(pendingState, CONTENT_PACK, false);
    outsideBtn.focus();
    activeEnv.resetCounters();
    overlay3.destroy();
    expect(activeEnv.stats.focusCalls).toHaveLength(0);
    expect(activeEnv.doc.activeElement).toBe(outsideBtn);
  });

  it('passes static scan: all .focus() calls route exclusively via focusElementSafely and meet hygiene redlines', () => {
    const ownedFiles = [
      'src/ui/codexModal.ts',
      'src/scenes/eliteTrialAndSynergyOverlay.ts',
    ];
    const allCheckedFiles = [...ownedFiles, 'tests/perf-r2b-codex-focus.test.ts'];

    const explicitAnyRegex = new RegExp(
      [':\\s*an', 'y\\b|\\bas\\s+an', 'y\\b|<an', 'y>'].join(''),
    );
    const suppressionsRegex = new RegExp(
      [
        ['@ts', '-ignore'].join(''),
        ['@ts', '-expect-error'].join(''),
        ['eslint', '-disable'].join(''),
      ].join('|'),
    );

    for (const relPath of allCheckedFiles) {
      const src = readFileSync(resolve(process.cwd(), relPath), 'utf8');
      expect(src, `${relPath} zero explicit any`).not.toMatch(explicitAnyRegex);
      expect(src, `${relPath} zero lint/ts suppression`).not.toMatch(suppressionsRegex);
      expect(findForbiddenTerm(src), `${relPath} zero forbidden term`).toBeNull();
    }

    for (const relPath of ownedFiles) {
      const src = readFileSync(resolve(process.cwd(), relPath), 'utf8');
      const focusMatches = src.match(/\.focus(?:\?\.)?\(/g) ?? [];
      expect(
        focusMatches,
        `${relPath} must route every .focus() strictly via focusElementSafely (exact 2 internal calls)`,
      ).toHaveLength(2);
      const helperMatch = /function focusElementSafely\([\s\S]*?\n\}/.exec(src);
      expect(helperMatch, `${relPath} must define focusElementSafely`).not.toBeNull();
      const helperBody = helperMatch![0];
      expect(helperBody, `${relPath} focusElementSafely uses FOCUS_NO_SCROLL_OPTIONS`).toContain(
        '.focus(FOCUS_NO_SCROLL_OPTIONS)',
      );
      expect(helperBody, `${relPath} focusElementSafely keeps no-arg fallback`).toContain(
        '.focus()',
      );
      const outsideHelper = src.replace(helperBody, '');
      expect(
        outsideHelper.match(/\.focus(?:\?\.)?\(/g) ?? [],
        `${relPath} must have zero .focus() calls outside focusElementSafely`,
      ).toHaveLength(0);
      expect(src, `${relPath} must define FOCUS_NO_SCROLL_OPTIONS`).toContain(
        'FOCUS_NO_SCROLL_OPTIONS',
      );
      expect(src, `${relPath} must pass preventScroll: true`).toContain('preventScroll: true');
      expect(src, `${relPath} must define isFocusableLike`).toContain('function isFocusableLike');
      expect(src, `${relPath} must define isNodeInside`).toContain('function isNodeInside');
      expect(src, `${relPath} must never fall back to document.body.focus`).not.toContain(
        'document.body.focus',
      );
    }

    const codexSrc = readFileSync(resolve(process.cwd(), 'src/ui/codexModal.ts'), 'utf8');
    expect(codexSrc, 'codexModal must not call unguarded modal.contains(').not.toContain(
      'modal.contains(',
    );
    expect(codexSrc, 'codexModal must not call unguarded gridContainer.contains(').not.toContain(
      'gridContainer.contains(',
    );
    expect(codexSrc, 'codexModal must not call unguarded detailPane.contains(').not.toContain(
      'detailPane.contains(',
    );
    expect(codexSrc, 'codexModal must not call unguarded filterBar.contains(').not.toContain(
      'filterBar.contains(',
    );
  });
});
