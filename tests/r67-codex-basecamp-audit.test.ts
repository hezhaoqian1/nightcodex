/**
 * R67 Batch B Strict Audit Regression Suite (Findings #7, #8 & c510d672 P1):
 * 1. [Finding #7] Codex lazy emblem <canvas> mount on deferred cards (255 -> 127 Frame-0 canvases,
 *    preserving r65-b's 0x0 portraitCanvas contract), detail-pane memoization across filter/search
 *    updates, and stub-DOM-safe instanceof guards without global Node/Element/HTMLElement/HTMLButtonElement.
 * 2. [Finding #8] BaseCamp clan-scoped roster summary & availability tab title/aria-label hints
 *    (preserving r28's global tab textContent contract & 0 steady-frame writes), plus colorblind-safe
 *    non-color category prefixes on Harvest Unlock Notices (✦ 首发· / ❖ 遗物· / ◈ 难度· / ◎ 共鸣·)
 *    with `data-unlock-kind`.
 * 3. [Audit c510d672 P1] `formatConciseUnlockDetail` preserves post-colon payload & always appends `…`
 *    when truncating while keeping full untruncated tooltip in `pill.title`.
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
  formatUnlockNoticeTitle,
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
// Minimal Headless DOM Harness (supports optional global constructor omission
// and optional insertBefore omission for strict stub-DOM testing)
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

interface CanvasSpy {
  drawCount: number;
  reset(): void;
}

function createNoopCtx(spy: CanvasSpy): CanvasRenderingContext2D {
  const noop = (): void => {};
  const drawOp = (): void => {
    spy.drawCount += 1;
  };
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
        if (
          prop === 'fillRect' ||
          prop === 'strokeRect' ||
          prop === 'drawImage' ||
          prop === 'fill' ||
          prop === 'stroke' ||
          prop === 'fillText' ||
          prop === 'strokeText'
        ) {
          return drawOp;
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

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;

class FakeElement {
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
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string>;
  public readonly dataset: Record<string, string | undefined>;
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  public canvasSpy: CanvasSpy | null = null;
  public writeCount = 0;
  public readonly writeOps: string[] = [];
  public replaceChildrenCount = 0;

  private readonly _styleStore: Record<string, string> = {};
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
      this.className = tokens.join(' ');
      return want;
    },
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    this.style = new Proxy(this._styleStore, {
      set: (target, prop, val): boolean => {
        const key = String(prop);
        const strVal = String(val);
        this.writeCount += 1;
        this.writeOps.push(`style.${key}=${strVal}`);
        target[key] = strVal;
        return true;
      },
      get: (target, prop): unknown => target[String(prop)],
    });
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

  public get parentElement(): FakeElement | null {
    return this.parentNode;
  }

  public get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur === activeHost) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public resetWrites(): void {
    this.writeCount = 0;
    this.writeOps.length = 0;
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this.writeCount += 1;
    this.writeOps.push(`className=${val}`);
    this._className = val;
  }

  public get hidden(): boolean {
    return this._hidden;
  }

  public set hidden(val: boolean) {
    this.writeCount += 1;
    this.writeOps.push(`hidden=${val}`);
    this._hidden = Boolean(val);
  }

  public get disabled(): boolean {
    return this._disabled;
  }

  public set disabled(val: boolean) {
    this.writeCount += 1;
    this.writeOps.push(`disabled=${val}`);
    this._disabled = Boolean(val);
  }

  public get title(): string {
    return this._title;
  }

  public set title(val: string) {
    this.writeCount += 1;
    this.writeOps.push(`title=${val}`);
    this._title = val;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this.writeCount += 1;
    this.writeOps.push(`textContent=${val}`);
    this._textContent = val;
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children.length = 0;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public insertBefore<T extends FakeElement>(newNode: T, refNode: FakeElement | null): T {
    if (newNode.parentNode !== null) {
      newNode.parentNode.removeChild(newNode);
    }
    newNode.parentNode = this;
    if (refNode === null) {
      this.children.push(newNode);
      return newNode;
    }
    const idx = this.children.indexOf(refNode);
    if (idx >= 0) {
      this.children.splice(idx, 0, newNode);
    } else {
      this.children.push(newNode);
    }
    return newNode;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    this.replaceChildrenCount += 1;
    for (const child of [...this.children]) {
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
    this.writeCount += 1;
    this.writeOps.push(`attr:${name}=${val}`);
    this.attributes.set(name, String(val));
    if (name === 'id') this.id = String(val);
    if (name === 'tabindex') this.tabIndex = Number.parseInt(val, 10);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public getAttributeNames(): string[] {
    return Array.from(this.attributes.keys());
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
    return this.children.some((c) => c.contains(target));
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

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const parts = selector.split(',').map((s) => s.trim());
    const found: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const child of node.children) {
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
      target: this as FakeElement,
      currentTarget: this as FakeElement,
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
    let cur: FakeElement | null = this;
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
      if (this.canvasSpy === null) {
        const spy: CanvasSpy = {
          drawCount: 0,
          reset() {
            this.drawCount = 0;
          },
        };
        this.canvasSpy = spy;
      }
      return createNoopCtx(this.canvasSpy);
    }
    return null;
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

interface InstalledEnv {
  readonly host: FakeElement;
  readonly doc: { activeElement: FakeElement | null };
  readonly win: { devicePixelRatio: number };
  readonly createdCanvases: FakeElement[];
  readonly pendingRafs: Map<number, FrameRequestCallback>;
  readonly flushOneRafFrame: () => number;
  readonly flushAllRafFrames: (maxFrames?: number) => number;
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

let activeEnv: InstalledEnv | null = null;

function installFakeEnv(options?: {
  readonly omitDomConstructors?: boolean;
  readonly omitInsertBefore?: boolean;
}): InstalledEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const host = new FakeElement('div');
  activeHost = host;
  const createdCanvases: FakeElement[] = [];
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

  const flushOneRafFrame = (): number => {
    const entries = Array.from(pendingRafs.entries());
    pendingRafs.clear();
    for (const [, cb] of entries) {
      cb(16);
    }
    return entries.length;
  };

  const flushAllRafFrames = (maxFrames = 64): number => {
    let frames = 0;
    while (pendingRafs.size > 0 && frames < maxFrames) {
      flushOneRafFrame();
      frames += 1;
    }
    return frames;
  };

  const fakeDoc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      const el = new FakeElement(tag);
      if (options?.omitInsertBefore) {
        Object.defineProperty(el, 'insertBefore', {
          value: undefined,
          configurable: true,
          writable: true,
        });
      }
      if (el.tagName === 'CANVAS') {
        createdCanvases.push(el);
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
    Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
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
    win: fakeWin,
    createdCanvases,
    pendingRafs,
    flushOneRafFrame,
    flushAllRafFrames,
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

function buildFull84CodexView(): CodexView {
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
    signatureAffixes: [],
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

// =============================================================================
// Part 1: Finding #7 — Codex Lazy Emblem Canvas Mount, Detail Memoization & Stub-DOM Guards
// =============================================================================

describe('[R67-Finding #7] Codex lazy emblem <canvas> mount, detail-pane memoization & stub-DOM guards', () => {
  it('lazily mounts emblem <canvas> nodes on deferred cards (255 -> 127 Frame-0 canvases), preserves DOM order with and without insertBefore, and cleans up cleanly', () => {
    for (const omitInsertBefore of [false, true]) {
      vi.useFakeTimers();
      activeEnv = installFakeEnv({ omitInsertBefore });
      const codexView = buildFull84CodexView();
      const total = codexView.entries.length;
      expect(total).toBe(CONTENT_PACK.species.length);

      const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
        persistSkipState: false,
      });
      try {
        modal.open(codexView);
        const cards = activeEnv.host.findAllByClass('nc-codex-card');
        // R69-B9C caps cold Frame-0 DOM build to 24 immediate cards (<= 24, remaining 60 hydrate via rAF).
        expect(cards).toHaveLength(24);

        // Frame 0: first 20 sync cards have 3 painted canvases each; 4 immediate deferred cards have ONLY
        // their 0x0 portraitCanvas placeholder (r65-b contract) and 0 emblem canvases!
        // Total Frame-0 canvases = 20*3 + 4*1 + 3(detail) = 67 (down from 127 / 255!)
        const frame0Canvases = activeEnv.host.querySelectorAll('canvas');
        expect(frame0Canvases).toHaveLength(20 * 3 + (cards.length - 20) + 3);
        expect(activeEnv.createdCanvases).toHaveLength(67);

        for (let i = 0; i < 20; i += 1) {
          const metaCanvases = cards[i]!.findByClass('nc-codex-card-meta')!.querySelectorAll('canvas');
          expect(metaCanvases).toHaveLength(2);
          expect(metaCanvases.every((c) => c.width > 0 && c.height > 0)).toBe(true);
        }
        for (let i = 20; i < cards.length; i += 1) {
          const stageCanvas = cards[i]!.findByClass('nc-codex-card-stage')!.querySelectorAll('canvas')[0];
          expect(stageCanvas).toBeDefined();
          expect(stageCanvas!.width).toBe(0);
          expect(stageCanvas!.height).toBe(0);
          expect(stageCanvas!.style.width).toBe('64px');
          const metaCanvases = cards[i]!.findByClass('nc-codex-card-meta')!.querySelectorAll('canvas');
          expect(metaCanvases).toHaveLength(0);
        }

        // Selecting a deferred immediate card (index 22) BEFORE rAF reaches it lazily mounts & paints all 3 canvases in [CANVAS, SPAN] order
        const deferredCard = cards[22]!;
        deferredCard.click();
        const deferredEmblemTags = deferredCard.findAllByClass('nc-emblem-tag');
        expect(deferredEmblemTags).toHaveLength(2);
        for (const tag of deferredEmblemTags) {
          expect(tag.children).toHaveLength(2);
          expect(tag.children[0]!.tagName).toBe('CANVAS');
          expect(tag.children[0]!.width).toBeGreaterThan(0);
          expect(tag.children[1]!.tagName).toBe('SPAN');
        }

        // Flushing all rAF frames hydrates all 84 cards & paints all remaining emblem canvases -> full 255 canvases
        activeEnv.flushAllRafFrames();
        const hydratedCards = activeEnv.host.findAllByClass('nc-codex-card');
        expect(hydratedCards).toHaveLength(total);
        const allCanvases = activeEnv.host.querySelectorAll('canvas');
        expect(allCanvases).toHaveLength(total * 3 + 3);
        expect(allCanvases.every((c) => c.width > 0 && c.height > 0)).toBe(true);
        for (const card of hydratedCards) {
          for (const tag of card.findAllByClass('nc-emblem-tag')) {
            expect(tag.children).toHaveLength(2);
            expect(tag.children[0]!.tagName).toBe('CANVAS');
            expect(tag.children[1]!.tagName).toBe('SPAN');
          }
        }

        // Close + idle release zeroes & detaches every allocated canvas
        modal.close();
        vi.runOnlyPendingTimers();
        expect(activeEnv.host.querySelectorAll('canvas')).toHaveLength(0);
        expect(activeEnv.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);
      } finally {
        modal.destroy();
      }
      activeEnv.restore();
      activeEnv = null;
    }
  });

  it('memoizes renderDetailPanel() across filter & search updates when selectedEntry signature is unchanged, and invalidates on selection/skip/data/DPR/release changes', () => {
    vi.useFakeTimers();
    activeEnv = installFakeEnv();
    const codexView = buildFull84CodexView();
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });

    try {
      modal.open(codexView);
      const detailPane = activeEnv.host.findByClass('nc-codex-detail-pane')!;
      const initialPortrait = detailPane.findByClass('nc-detail-portrait-frame')!.querySelectorAll('canvas')[0]!;
      const initialDetailDraws = initialPortrait.canvasSpy!.drawCount;
      const initialReplaceCount = detailPane.replaceChildrenCount;
      detailPane.scrollTop = 120;

      // 1. Toggle Floor 1 filter (card 0 is on Floor 1 -> remains selected!) -> detail pane MUST NOT rebuild!
      const floor1Chip = activeEnv.host.findAll(
        (el) => el.dataset.filterKind === 'floor' && el.dataset.filterValue === '1',
      )[0]!;
      floor1Chip.click();

      expect(detailPane.replaceChildrenCount).toBe(initialReplaceCount);
      expect(detailPane.findByClass('nc-detail-portrait-frame')!.querySelectorAll('canvas')[0]).toBe(
        initialPortrait,
      );
      expect(initialPortrait.canvasSpy!.drawCount).toBe(initialDetailDraws);
      expect(detailPane.scrollTop).toBe(120);

      // 2. Type search query still matching selected card 0 -> detail pane STILL skips rebuild!
      const searchInput = activeEnv.host.findByClass('nc-codex-search-input')!;
      searchInput.value = codexView.entries[0]!.name.slice(0, 1);
      searchInput.dispatch('input');
      expect(detailPane.replaceChildrenCount).toBe(initialReplaceCount);
      expect(detailPane.findByClass('nc-detail-portrait-frame')!.querySelectorAll('canvas')[0]).toBe(
        initialPortrait,
      );
      expect(initialPortrait.canvasSpy!.drawCount).toBe(initialDetailDraws);

      // 3. Clear search & select an unbound entry (index 15), then toggle skip -> detail pane MUST rebuild!
      searchInput.value = '';
      searchInput.dispatch('input');
      const allFloorChip = activeEnv.host.findAll(
        (el) => el.dataset.filterKind === 'floor' && el.dataset.filterValue === 'all',
      )[0]!;
      allFloorChip.click();

      const cards = activeEnv.host.findAllByClass('nc-codex-card');
      const unboundCard = cards.find((c) => c.dataset.speciesId === codexView.entries[15]!.speciesId)!;
      unboundCard.click();
      const replaceAfterSelect = detailPane.replaceChildrenCount;
      expect(replaceAfterSelect).toBeGreaterThan(initialReplaceCount);

      const skipBtn = detailPane.findByClass('nc-codex-skip-btn')!;
      skipBtn.click();
      expect(detailPane.replaceChildrenCount).toBeGreaterThan(replaceAfterSelect);
      expect(detailPane.textContent).toContain('恢复追寻此兽');

      // 4. Snapshot mutation on selected entry (boundCount 0 -> 1) -> detail pane MUST rebuild!
      const replaceBeforeMutate = detailPane.replaceChildrenCount;
      const updatedCodex: CodexView = {
        ...codexView,
        boundSpeciesCount: codexView.boundSpeciesCount + 1,
        entries: codexView.entries.map((entry, idx) =>
          idx === 15 ? { ...entry, boundCount: 1, discovered: true } : entry,
        ),
      };
      modal.update(updatedCodex);
      expect(detailPane.replaceChildrenCount).toBeGreaterThan(replaceBeforeMutate);
      expect(detailPane.textContent).toContain('✓ 已结契 ×1');

      // 4b. DPR change (1 -> 2) on same selected entry -> detail pane MUST rebuild at 2x resolution!
      const replaceBeforeDpr = detailPane.replaceChildrenCount;
      activeEnv.win.devicePixelRatio = 2;
      floor1Chip.click();
      allFloorChip.click();
      expect(detailPane.replaceChildrenCount).toBeGreaterThan(replaceBeforeDpr);
      const hiDpiPortrait = detailPane.findByClass('nc-detail-portrait-frame')!.querySelectorAll('canvas')[0]!;
      expect(hiDpiPortrait.width).toBe(192);

      // 5. Close -> releaseClosedResources -> reopen -> detail signature reset so detail pane rebuilds with 3 canvases!
      modal.close();
      vi.runOnlyPendingTimers();
      expect(detailPane.children).toHaveLength(0);

      modal.open(updatedCodex);
      expect(detailPane.children.length).toBeGreaterThan(0);
      expect(detailPane.querySelectorAll('canvas')).toHaveLength(3);
      expect(detailPane.querySelectorAll('canvas').every((c) => c.width > 0)).toBe(true);
    } finally {
      modal.destroy();
    }
  });

  it('survives minimal stub DOM with global Node/Element/HTMLElement/HTMLButtonElement all undefined', () => {
    activeEnv = installFakeEnv({ omitDomConstructors: true });
    expect(typeof (globalThis as Record<string, unknown>).Node).toBe('undefined');
    expect(typeof (globalThis as Record<string, unknown>).Element).toBe('undefined');
    expect(typeof (globalThis as Record<string, unknown>).HTMLElement).toBe('undefined');
    expect(typeof (globalThis as Record<string, unknown>).HTMLButtonElement).toBe('undefined');

    const onClose = vi.fn();
    const codexView = buildFull84CodexView();
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, onClose, {
      persistSkipState: false,
    });

    try {
      expect(() => modal.open(codexView)).not.toThrow();
      expect(modal.isOpen()).toBe(true);

      // Filter chip click
      const floor2Chip = activeEnv.host.findAll(
        (el) => el.dataset.filterKind === 'floor' && el.dataset.filterValue === '2',
      )[0]!;
      expect(() => floor2Chip.click()).not.toThrow();
      expect(floor2Chip.getAttribute('aria-pressed')).toBe('true');

      // Card selection click
      const cards = activeEnv.host.findAllByClass('nc-codex-card');
      expect(cards.length).toBeGreaterThanOrEqual(2);
      const targetId = cards[1]!.dataset.speciesId!;
      expect(() => cards[1]!.click()).not.toThrow();
      expect(activeEnv.host.findByClass('nc-codex-card--selected')?.dataset.speciesId).toBe(targetId);

      // Collapse undiscovered toggle click
      const toggleUndisc = activeEnv.host.findByClass('nc-codex-section-toggle');
      if (toggleUndisc) {
        expect(() => toggleUndisc.click()).not.toThrow();
      }

      // Skip button click on an unbound species
      const allFloor = activeEnv.host.findAll(
        (el) => el.dataset.filterKind === 'floor' && el.dataset.filterValue === 'all',
      )[0]!;
      allFloor.click();
      const unboundCard = activeEnv.host
        .findAllByClass('nc-codex-card')
        .find((c) => c.dataset.speciesId === codexView.entries[15]!.speciesId)!;
      unboundCard.click();
      const skipBtn = activeEnv.host.findByClass('nc-codex-skip-btn')!;
      expect(() => skipBtn.click()).not.toThrow();

      // Empty filter reset button click
      const searchInput = activeEnv.host.findByClass('nc-codex-search-input')!;
      searchInput.value = '绝无此兽XYZ';
      searchInput.dispatch('input');
      const resetBtn = activeEnv.host.findByClass('nc-codex-empty-reset')!;
      expect(() => resetBtn.click()).not.toThrow();

      // Keyboard navigation: '/', ArrowRight, Tab, Escape (clear search -> close)
      activeEnv.doc.activeElement = activeEnv.host.findAllByClass('nc-codex-card')[0]!;
      expect(() => activeEnv!.dispatchWindowKeyDown({ key: 'ArrowRight' })).not.toThrow();
      expect(() => activeEnv!.dispatchWindowKeyDown({ key: 'Tab' })).not.toThrow();
      expect(() => activeEnv!.dispatchWindowKeyDown({ key: '/' })).not.toThrow();
      expect(activeEnv.doc.activeElement).toBe(searchInput);

      searchInput.value = '蚀渊';
      searchInput.dispatch('input');
      expect(() => activeEnv!.dispatchWindowKeyDown({ key: 'Escape' })).not.toThrow();
      expect(searchInput.value).toBe('');
      expect(modal.isOpen()).toBe(true);

      expect(() => activeEnv!.dispatchWindowKeyDown({ key: 'Escape' })).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// Part 2: Finding #8 — Clan-Scoped Roster Summary & Colorblind-Safe Unlock Prefixes
// =============================================================================

describe('[R67-Finding #8] BaseCamp clan-scoped roster summary & colorblind-safe harvest unlock prefixes', () => {
  it('updates rosterSummaryEl & availability tab hints for clan filter while preserving global tab textContent and 0 steady-frame writes', () => {
    const env = installFakeEnv();
    activeEnv = env;
    const view = createPreviewBaseCampView();
    const ctrl = mountBaseCampOverlay(env.host as unknown as HTMLElement, {
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
    });

    try {
      ctrl.update(view, { isPreview: false, reducedMotion: true });

      const rosterSummaryEl = env.host.findByClass('nc-basecamp-roster-summary')!;
      const findChip = (kind: string, value: string): FakeElement =>
        env.host.findAll(
          (el) => el.dataset.filterKind === kind && el.dataset.filterValue === value,
        )[0]!;

      const allBtn = findChip('availability', 'all');
      const unlockedBtn = findChip('availability', 'unlocked');
      const lockedBtn = findChip('availability', 'locked');
      const corrodeBtn = findChip('clan', 'corrode');
      const allClanBtn = findChip('clan', 'all');

      // 1. Default clanFilter === 'all'
      expect(rosterSummaryEl.textContent).toBe(
        `已解锁 ${view.unlockedCount}/${view.starters.length} · 未解锁 ${view.lockedCount}`,
      );
      expect(allBtn.textContent).toBe(`全部 (${view.starters.length})`);
      expect(unlockedBtn.textContent).toBe(`可选 (${view.unlockedCount})`);
      expect(lockedBtn.textContent).toBe(`未解锁 (${view.lockedCount})`);
      expect(unlockedBtn.title).toContain(String(view.unlockedCount));
      expect(unlockedBtn.getAttribute('aria-label')).toBe(unlockedBtn.title);

      // 2. Click clan filter 'corrode' (蚀渊): summary & tab hints become clan-scoped + global,
      // while tab textContent keeps exact r28 global contract!
      corrodeBtn.click();
      const corrodeStarters = view.starters.filter((s) => s.clan === 'corrode');
      const corrodeUnlocked = corrodeStarters.filter((s) => s.state !== 'locked').length;
      const corrodeLocked = corrodeStarters.filter((s) => s.state === 'locked').length;

      expect(unlockedBtn.textContent).toBe(`可选 (${view.unlockedCount})`);
      expect(lockedBtn.textContent).toBe(`未解锁 (${view.lockedCount})`);
      expect(rosterSummaryEl.textContent).toBe(
        `蚀渊：可选 ${corrodeUnlocked}/${corrodeStarters.length} · 未解锁 ${corrodeLocked}（全局 ${view.unlockedCount}/${view.starters.length}）`,
      );
      expect(allBtn.title).toContain('蚀渊');
      expect(allBtn.title).toContain(String(corrodeStarters.length));
      expect(allBtn.title).toContain(String(view.starters.length));
      expect(allBtn.getAttribute('aria-label')).toBe(allBtn.title);
      expect(unlockedBtn.title).toContain('蚀渊');
      expect(unlockedBtn.title).toContain(String(corrodeUnlocked));
      expect(unlockedBtn.title).toContain(String(view.unlockedCount));
      expect(unlockedBtn.getAttribute('aria-label')).toBe(unlockedBtn.title);
      expect(lockedBtn.title).toContain('蚀渊');
      expect(lockedBtn.title).toContain(String(corrodeLocked));
      expect(lockedBtn.title).toContain(String(view.lockedCount));
      expect(lockedBtn.getAttribute('aria-label')).toBe(lockedBtn.title);

      // 3. Steady-frame update() under active clan filter performs 0 redundant DOM writes
      const tracked = [rosterSummaryEl, allBtn, unlockedBtn, lockedBtn, corrodeBtn, allClanBtn];
      for (const el of tracked) el.resetWrites();
      ctrl.update(view, { isPreview: false, reducedMotion: true });
      for (const el of tracked) {
        expect(el.writeCount, `Steady-frame writes: ${el.writeOps.join(', ')}`).toBe(0);
      }

      // 4. Reset clan filter back to 'all' -> summary & hints revert immediately
      allClanBtn.click();
      expect(rosterSummaryEl.textContent).toBe(
        `已解锁 ${view.unlockedCount}/${view.starters.length} · 未解锁 ${view.lockedCount}`,
      );
      expect(unlockedBtn.title).not.toContain('蚀渊');
      expect(unlockedBtn.getAttribute('aria-label')).toBe(unlockedBtn.title);
    } finally {
      ctrl.destroy();
    }
  });

  it('applies distinct non-color category prefixes in formatUnlockNoticeTitle() and baseCampOverlay renderHarvest() with data-unlock-kind', () => {
    // 1. Direct unit tests for formatUnlockNoticeTitle (all kinds + no double-prefixing)
    expect(formatUnlockNoticeTitle('starter_species', '碑印兽')).toBe('✦ 首发·碑印兽');
    expect(formatUnlockNoticeTitle('starting_relic', '夜巡竹灯')).toBe('❖ 遗物·夜巡竹灯');
    expect(formatUnlockNoticeTitle('difficulty', '灰烬深夜')).toBe('◈ 难度·灰烬深夜');
    expect(formatUnlockNoticeTitle('custom', '夜行里程碑')).toBe('✦ 夜行里程碑');
    expect(formatUnlockNoticeTitle('starter_species', '✦ 首发·碑印兽')).toBe('✦ 首发·碑印兽');
    expect(formatUnlockNoticeTitle('starting_relic', '❖ 遗物·夜巡竹灯')).toBe('❖ 遗物·夜巡竹灯');
    expect(formatUnlockNoticeTitle('difficulty', '◈ 难度·灰烬深夜')).toBe('◈ 难度·灰烬深夜');
    expect(formatUnlockNoticeTitle('starter_species', '✦ 碑印兽')).toBe('✦ 碑印兽');

    // 2. Preview & buildLiveBaseCampView integration (starter_species + starting_relic + difficulty)
    const preview = createPreviewBaseCampView();
    expect(preview.lastRun?.unlockNotices[0]?.title).toBe('✦ 首发·碑印兽');
    expect(preview.lastRun?.unlockNotices[1]?.title).toBe('❖ 遗物·夜巡竹灯');

    const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
    const metaWithDifficulty: MetaProgress = {
      ...baseMeta,
      runsAttempted: 2,
      runsCompleted: 1,
      bestFloor: 5,
      lastRunSummary: {
        outcome: 'victory',
        floorReached: 5,
        maxFloors: 5,
        battlesWon: 12,
        newlyPactedSpeciesIds: [],
        difficultyId: 'standard',
        deathCause: null,
      },
      lastRunUnlocks: [
        {
          id: 'starter_seal_stele',
          kind: 'starter_species',
          title: '碑印兽',
          detail: '刻印族·土·普通：开场 22 点厚盾与回合末续盾。',
          speciesId: 'seal_stele',
        },
        {
          id: 'relic_start_night_lantern',
          kind: 'starting_relic',
          title: '夜巡竹灯',
          detail: '开局遗物（普通·行夜）：探索视野 +1、撤退敌意增幅减半。',
          relicId: 'relic_night_lantern',
        },
        {
          id: 'difficulty_ashen',
          kind: 'difficulty',
          title: '灰烬深夜',
          detail: '深夜试炼档：敌强 +12%、敌方初始护盾 +3。',
          difficultyId: 'ashen',
        },
      ],
    };
    const liveView = buildLiveBaseCampView({ content: CONTENT_PACK, meta: metaWithDifficulty });
    expect(liveView.lastRun?.unlockNotices.map((n) => n.title)).toEqual([
      '✦ 首发·碑印兽',
      '❖ 遗物·夜巡竹灯',
      '◈ 难度·灰烬深夜',
    ]);

    // 3. Overlay renders resonance notice with ◎ 共鸣· (no double-prefix) + data-unlock-kind on every pill
    activeEnv = installFakeEnv();
    const customLastRun: BaseCampLastRunView = {
      ...preview.lastRun!,
      unlockNotices: [
        ...liveView.lastRun!.unlockNotices,
        {
          id: 'res_unprefixed',
          kind: 'resonance',
          title: '兽谱共鸣进阶',
          detail: '下局全员开局气血、攻击与防御永久提升 +1.5%',
        },
        {
          id: 'res_already_prefixed',
          kind: 'resonance',
          title: '◎ 共鸣·满谱共鸣',
          detail: '全谱共鸣达到 +10%',
        },
      ],
    };
    const customView: BaseCampView = { ...preview, lastRun: customLastRun };
    const ctrl = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onStartRun: vi.fn(),
    });
    try {
      ctrl.update(customView, { isPreview: false, reducedMotion: true });
      const pills = activeEnv.host.findAllByClass('nc-basecamp-unlock-pill');
      expect(pills).toHaveLength(5);
      expect(pills.map((p) => p.dataset.unlockKind)).toEqual([
        'starter',
        'milestone',
        'milestone',
        'resonance',
        'resonance',
      ]);
      expect(pills[3]!.findByClass('nc-basecamp-unlock-title')!.textContent).toBe('◎ 共鸣·兽谱共鸣进阶');
      expect(pills[4]!.findByClass('nc-basecamp-unlock-title')!.textContent).toBe('◎ 共鸣·满谱共鸣');
      expect(pills[3]!.title).toContain('◎ 共鸣·兽谱共鸣进阶');
    } finally {
      ctrl.destroy();
    }
  });
});

// =============================================================================
// Part 3: Audit c510d672 [P1] — formatConciseUnlockDetail Payload & Ellipsis
// =============================================================================

describe('[Audit c510d672 P1] formatConciseUnlockDetail preserves post-colon payload & always appends … when truncated', () => {
  it('keeps actual unlocked beast/relic payload after ： instead of slicing before ： and marks every truncation with …', () => {
    // 1. Exact audit repro: never slice before `：` and discard the beast name
    const beastDetail = '新增可首发夜兽：幽鸣·檐鸣兽（高速先手）';
    const conciseBeast = formatConciseUnlockDetail(beastDetail);
    expect(conciseBeast).toContain('幽鸣·檐鸣兽');
    expect(conciseBeast).not.toBe('新增可首发夜兽');
    expect(conciseBeast.length).toBeLessThanOrEqual(18);

    // 2. Long post-colon payload: keeps payload & appends `…`
    const starterDetail = '刻印族·土·普通：开场 22 点厚盾与回合末续盾，补齐四族开局防线选择。';
    const conciseStarter = formatConciseUnlockDetail(starterDetail);
    expect(conciseStarter).toContain('开场 22 点厚盾');
    expect(conciseStarter.endsWith('…')).toBe(true);
    expect(conciseStarter.length).toBeLessThanOrEqual(18);

    const relicDetail = '开局遗物（普通·行夜）：探索视野 +1、撤退敌意增幅减半，入战初始敌意 +5。';
    const conciseRelic = formatConciseUnlockDetail(relicDetail);
    expect(conciseRelic).toContain('探索视野 +1');
    expect(conciseRelic.endsWith('…')).toBe(true);
    expect(conciseRelic.length).toBeLessThanOrEqual(18);

    // 3. Comma-separated clause without colon (> 18 chars): never silently drops trailing clauses without `…`
    const commaDetail = '探索视野 +1，撤退敌意增幅减半，入战初始敌意 +5';
    const conciseComma = formatConciseUnlockDetail(commaDetail);
    expect(conciseComma.endsWith('…')).toBe(true);
    expect(conciseComma.length).toBeLessThanOrEqual(18);

    // 4. Short string <= 18 chars returns untouched with no ellipsis
    expect(formatConciseUnlockDetail('已永久生效')).toBe('已永久生效');
    expect(formatConciseUnlockDetail(null)).toBe('');

    // 5. End-to-end overlay pill shows concise payload while preserving full untruncated `pill.title`
    activeEnv = installFakeEnv();
    const preview = createPreviewBaseCampView();
    const viewWithColonNotice: BaseCampView = {
      ...preview,
      lastRun: {
        ...preview.lastRun!,
        unlockNotices: [
          {
            id: 'u_beast',
            kind: 'starter',
            title: '✦ 首发·檐鸣兽',
            detail: beastDetail,
            speciesId: 'echo_eave',
          },
          {
            id: 'u_comma',
            kind: 'milestone',
            title: '❖ 遗物·夜巡竹灯',
            detail: commaDetail,
          },
        ],
      },
    };
    const ctrl = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onStartRun: vi.fn(),
    });
    try {
      ctrl.update(viewWithColonNotice, { isPreview: false, reducedMotion: true });
      const pills = activeEnv.host.findAllByClass('nc-basecamp-unlock-pill');
      expect(pills).toHaveLength(2);
      expect(pills[0]!.findByClass('nc-basecamp-unlock-detail')!.textContent).toContain('幽鸣·檐鸣兽');
      expect(pills[0]!.title).toBe(`✦ 首发·檐鸣兽：${beastDetail}`);
      expect(pills[1]!.findByClass('nc-basecamp-unlock-detail')!.textContent.endsWith('…')).toBe(true);
      expect(pills[1]!.title).toBe(`❖ 遗物·夜巡竹灯：${commaDetail}`);
    } finally {
      ctrl.destroy();
    }
  });
});

// =============================================================================
// Part 4: Redlines & Originality Hygiene Guardrails
// =============================================================================

describe('[R67-Batch-B] Redlines: zero forbidden terms, slang, any/@ts-ignore/eslint-disable', () => {
  it('enforces cleanliness across codexModal.ts, baseCampView.ts, and baseCampOverlay.ts', () => {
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

    // Verify no bare `instanceof` remains in codexModal.ts outside guarded `typeof X === 'function' && ... instanceof X`
    const codexSrc = fs.readFileSync(path.resolve(WORKTREE_ROOT, 'src/ui/codexModal.ts'), 'utf8');
    const bareInstanceofLines = codexSrc
      .split('\n')
      .map((line, idx) => ({ line, num: idx + 1 }))
      .filter(({ line }) => line.includes('instanceof'))
      .filter(({ line }) => !/typeof\s+(?:Node|Element|HTMLElement|HTMLButtonElement)\s*===\s*'function'/.test(line));
    // Note: helper functions may put `if (typeof Ctor === 'function')` on the preceding line;
    // verify there are strictly <= 4 `instanceof` occurrences total (only inside the 4 type-guard helpers!).
    const totalInstanceofCount = codexSrc.match(/\binstanceof\b/g)?.length ?? 0;
    expect(totalInstanceofCount).toBeLessThanOrEqual(4);
    expect(totalInstanceofCount).toBeGreaterThanOrEqual(4);
    expect(bareInstanceofLines.length).toBeLessThanOrEqual(4);

    // Check newly introduced copy strings against slang / English stat abbrevs / forbidden terms
    const sampleCopy = [
      formatUnlockNoticeTitle('starter_species', '碑印兽'),
      formatUnlockNoticeTitle('starting_relic', '夜巡竹灯'),
      formatUnlockNoticeTitle('difficulty', '灰烬深夜'),
      formatConciseUnlockDetail('新增可首发夜兽：幽鸣·檐鸣兽（高速先手）'),
      '蚀渊：可选 2/6 · 未解锁 4（全局 6/30）',
      '可选夜兽：当前蚀渊可选 2 种（全局 6 种）',
    ];
    for (const s of sampleCopy) {
      expect(findForbiddenTerm(s)).toBeNull();
      expect(s).not.toMatch(SLANG_RE);
      expect(s).not.toMatch(ENG_STAT_RE);
    }
  });
});
