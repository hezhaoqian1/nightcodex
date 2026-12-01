import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const drawCreatureSpy = vi.fn();
const drawClanEmblemSpy = vi.fn();
const drawElementEmblemSpy = vi.fn();

vi.mock('../src/render/creatures', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/creatures')>();
  return {
    ...actual,
    drawCreature: (...args: Parameters<typeof actual.drawCreature>) => {
      drawCreatureSpy(...args);
      return actual.drawCreature(...args);
    },
  };
});

vi.mock('../src/render/emblems', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/emblems')>();
  return {
    ...actual,
    drawClanEmblem: (...args: Parameters<typeof actual.drawClanEmblem>) => {
      drawClanEmblemSpy(...args);
      return actual.drawClanEmblem(...args);
    },
    drawElementEmblem: (...args: Parameters<typeof actual.drawElementEmblem>) => {
      drawElementEmblemSpy(...args);
      return actual.drawElementEmblem(...args);
    },
  };
});

import { CONTENT_PACK } from '../src/data/content-pack';
import {
  SANCTUARY_DEFAULT_STARTER_SPECIES_IDS,
  SANCTUARY_UNLOCK_RULES,
  findForbiddenTerm,
} from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import { createDefaultMetaProgress, type MetaProgress } from '../src/save/storage';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import { buildLiveBaseCampView, createPreviewBaseCampView } from '../src/ui/baseCampView';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountPactReplaceModal, type PactReplaceRequest } from '../src/ui/pactReplaceModal';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type { SettlementView } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM + Canvas2D Harness (tracks DPR, canvases, focus, events)
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

function createNoopCanvasCtx(): CanvasRenderingContext2D {
  const noop = () => {};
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
        if (prop in target) {
          return (target as Record<PropertyKey, unknown>)[prop];
        }
        if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
          return () => ({ addColorStop: noop });
        }
        if (prop === 'measureText') {
          return (text: string) => ({ width: text.length * 7 });
        }
        if (prop === 'getTransform') {
          return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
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

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public value = '';
  public placeholder = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollHeight = 200;
  public clientHeight = 200;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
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
      this.className.split(/\s+/).filter(Boolean).includes(token),
    toggle: (token: string, force?: boolean): boolean => {
      const tokens = this.className.split(/\s+/).filter(Boolean);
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
    if (this.tagName === 'CANVAS') {
      this.width = 300;
      this.height = 150;
    }
  }

  public get textContent(): string {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(value: string) {
    this._textContent = value;
    for (const child of this.children) {
      child.parentNode = null;
    }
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

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children.length = 0;
    this._textContent = '';
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  public remove(): void {
    if (this.parentNode !== null) {
      this.parentNode.removeChild(this);
    }
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'tabindex') {
      this.tabIndex = Number.parseInt(value, 10);
    }
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public getAttributeNames(): string[] {
    return Array.from(this.attributes.keys());
  }

  public addEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture?: boolean,
  ): void {
    this.listeners.push({ type, listener, capture: Boolean(capture) });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture?: boolean,
  ): void {
    const cap = Boolean(capture);
    const idx = this.listeners.findIndex(
      (entry) => entry.type === type && entry.listener === listener && entry.capture === cap,
    );
    if (idx >= 0) {
      this.listeners.splice(idx, 1);
    }
  }

  public click(): void {
    const event = {
      type: 'click',
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
    };
    for (const entry of [...this.listeners]) {
      if (entry.type === 'click') {
        entry.listener(event);
      }
    }
  }

  public focus(): void {
    if (activeDoc) {
      activeDoc.activeElement = this;
    }
  }

  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) {
      activeDoc.activeElement = null;
    }
  }

  public select(): void {}
  public scrollIntoView(): void {}
  public getClientRects(): readonly object[] {
    return this.hidden || this.closest('[hidden]') !== null ? [] : [{}];
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  public matches(selector: string): boolean {
    const sel = selector.trim();
    if (sel === '[role="dialog"]') return this.getAttribute('role') === 'dialog';
    if (sel === '[hidden]') return this.hidden === true;
    if (sel === 'button:not([disabled])') return this.tagName === 'BUTTON' && !this.disabled;
    if (sel === 'input:not([disabled])') return this.tagName === 'INPUT' && !this.disabled;
    if (sel === 'select:not([disabled])') return this.tagName === 'SELECT' && !this.disabled;
    if (sel === 'textarea:not([disabled])') return this.tagName === 'TEXTAREA' && !this.disabled;
    if (sel === 'a[href]') return this.tagName === 'A' && this.attributes.has('href');
    if (sel === '[tabindex]:not([tabindex="-1"])') return this.tabIndex >= 0;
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

  public querySelectorAll(selector: string): FakeElement[] {
    const parts = selector.split(',').map((s) => s.trim());
    const found: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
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

  public findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (predicate(node)) out.push(node);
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

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (this.tagName === 'CANVAS' && kind === '2d') {
      return createNoopCanvasCtx();
    }
    return null;
  }
}

interface InstalledEnv {
  readonly host: FakeElement;
  readonly doc: { activeElement: FakeElement | null; createElement: (tag: string) => FakeElement };
  readonly win: {
    innerWidth: number;
    innerHeight: number;
    devicePixelRatio: number;
    addEventListener: (type: string, listener: (event: unknown) => void, capture?: boolean) => void;
    removeEventListener: (type: string, listener: (event: unknown) => void, capture?: boolean) => void;
  };
  readonly createdCanvases: FakeElement[];
  readonly windowListeners: ListenerEntry[];
  readonly dispatchWindowKeyDown: (partial: Partial<KeyboardEvent>) => {
    readonly defaultPrevented: boolean;
    readonly propagationStopped: boolean;
    readonly immediatePropagationStopped: boolean;
  };
  readonly restore: () => void;
}

const DOM_GLOBALS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'requestAnimationFrame',
  'cancelAnimationFrame',
] as const;

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;
let activeEnv: InstalledEnv | null = null;

function installFakeDom(initialDpr = 1): InstalledEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const host = new FakeElement('div');
  activeHost = host;
  const createdCanvases: FakeElement[] = [];
  const windowListeners: ListenerEntry[] = [];

  const doc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      const el = new FakeElement(tag);
      if (el.tagName === 'CANVAS') {
        createdCanvases.push(el);
      }
      return el;
    },
  };
  activeDoc = doc;

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: initialDpr,
    addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      const cap = Boolean(capture);
      const idx = windowListeners.findIndex(
        (entry) => entry.type === type && entry.listener === listener && entry.capture === cap,
      );
      if (idx >= 0) {
        windowListeners.splice(idx, 1);
      }
    },
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    value: (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    value: () => {},
    configurable: true,
    writable: true,
  });

  return {
    host,
    doc,
    win,
    createdCanvases,
    windowListeners,
    dispatchWindowKeyDown(partial: Partial<KeyboardEvent>) {
      let prevented = Boolean(partial.defaultPrevented);
      let stopped = false;
      let immediateStopped = false;
      const ev = {
        key: partial.key ?? '',
        code: partial.code ?? '',
        shiftKey: Boolean(partial.shiftKey),
        ctrlKey: Boolean(partial.ctrlKey),
        metaKey: Boolean(partial.metaKey),
        altKey: Boolean(partial.altKey),
        repeat: Boolean(partial.repeat),
        isComposing: Boolean(partial.isComposing),
        target: partial.target ?? null,
        get defaultPrevented() {
          return prevented;
        },
        preventDefault() {
          prevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
        stopImmediatePropagation() {
          immediateStopped = true;
          stopped = true;
        },
      };
      for (const entry of [...windowListeners]) {
        if (immediateStopped) {
          break;
        }
        if (entry.type === 'keydown') {
          entry.listener(ev);
        }
      }
      return {
        defaultPrevented: prevented,
        propagationStopped: stopped,
        immediatePropagationStopped: immediateStopped,
      };
    },
    restore() {
      activeHost = null;
      activeDoc = null;
      for (const key of DOM_GLOBALS) {
        const desc = saved.get(key);
        if (desc === undefined) {
          Reflect.deleteProperty(globalThis, key);
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  };
}

function makeMetaWithBound(boundIds: readonly string[], overrides?: Partial<MetaProgress>): MetaProgress {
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
    ...overrides,
  };
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = Number.parseInt(clean, 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

function linearize(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relLuminance([r, g, b]: [number, number, number]): number {
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

function contrastRatio(rgbA: [number, number, number], rgbB: [number, number, number]): number {
  const l1 = relLuminance(rgbA);
  const l2 = relLuminance(rgbB);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function simulateProtanopia([r, g, b]: [number, number, number]): [number, number, number] {
  return [
    Math.min(255, Math.max(0, Math.round(0.56667 * r + 0.43333 * g))),
    Math.min(255, Math.max(0, Math.round(0.55833 * r + 0.44167 * g))),
    Math.min(255, Math.max(0, Math.round(0.24167 * g + 0.75833 * b))),
  ];
}

function simulateDeuteranopia([r, g, b]: [number, number, number]): [number, number, number] {
  return [
    Math.min(255, Math.max(0, Math.round(0.625 * r + 0.375 * g))),
    Math.min(255, Math.max(0, Math.round(0.7 * r + 0.3 * g))),
    Math.min(255, Math.max(0, Math.round(0.3 * g + 0.7 * b))),
  ];
}

afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
  drawCreatureSpy.mockClear();
  drawClanEmblemSpy.mockClear();
  drawElementEmblemSpy.mockClear();
  vi.useRealTimers();
});

// =============================================================================
// 1. Base Camp Offscreen Canvas Cleanup & HiDPI `dpr` Key
// =============================================================================

describe('R45-C Item 1: Base Camp offscreen-canvas cleanup & HiDPI dpr key', () => {
  it('detaches unused cached squad portraits from old detached slot subtrees and prunes unused squad emblem canvases on renderSquad', () => {
    activeEnv = installFakeDom(1);
    const meta = makeMetaWithBound(
      ['echo_eave', 'corrode_moss', 'ember_candle', 'seal_stele'],
      { selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'] },
    );

    const view3 = buildLiveBaseCampView({
      content: CONTENT_PACK,
      meta: { ...meta, selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'] },
    });
    const view2 = buildLiveBaseCampView({
      content: CONTENT_PACK,
      meta: { ...meta, selectedStarterIds: ['echo_eave', 'corrode_moss'] },
    });

    const ctrl = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
    });

    ctrl.update(view3, { isPreview: false, reducedMotion: true });

    const emberSlot = activeEnv.host
      .findAllByClass('nc-basecamp-slot--filled')
      .find((s) => s.dataset.speciesId === 'ember_candle')!;
    const emberPortrait = emberSlot.findByClass('nc-basecamp-slot-portrait')!;
    const emberClanCanvas = emberSlot
      .findByClass('nc-basecamp-pill-clan')!
      .findByClass('nc-basecamp-mini-emblem')!;
    const emberElCanvas = emberSlot
      .findByClass('nc-basecamp-pill-el')!
      .findByClass('nc-basecamp-mini-emblem')!;

    expect(emberPortrait.parentNode).not.toBeNull();
    expect(emberPortrait.width).toBe(44);
    expect(emberClanCanvas.width).toBe(14);
    expect(emberElCanvas.width).toBe(14);

    // Shrink squad from 3 -> 2 (`ember_candle` removed)
    ctrl.update(view2, { isPreview: false, reducedMotion: true });

    // Unused squad portrait MUST be detached from old slotEl DOM subtree (zero DOM leak!)
    expect(emberPortrait.parentNode).toBeNull();
    // Unused squad emblems MUST be detached AND zeroed (backing store freed!)
    expect(emberClanCanvas.parentNode).toBeNull();
    expect(emberClanCanvas.width).toBe(0);
    expect(emberClanCanvas.height).toBe(0);
    expect(emberElCanvas.parentNode).toBeNull();
    expect(emberElCanvas.width).toBe(0);
    expect(emberElCanvas.height).toBe(0);

    // Remaining 2 active squad members stay connected with valid 44x44 portraits
    const remainingSlots = activeEnv.host.findAllByClass('nc-basecamp-slot--filled');
    expect(remainingSlots).toHaveLength(2);
    for (const slot of remainingSlots) {
      const portrait = slot.findByClass('nc-basecamp-slot-portrait')!;
      expect(portrait.isConnected).toBe(true);
      expect(portrait.width).toBe(44);
    }

    ctrl.destroy();
  });

  it('invalidates squad, roster, and harvest signatures when window.devicePixelRatio changes, zeroes stale-DPR canvases, and redraws roster & harvest in place without rebuilding DOM cards or re-firing reveal callbacks', () => {
    activeEnv = installFakeDom(1);
    const onCardReveal = vi.fn();
    const onUnlockHighlight = vi.fn();
    const view = createPreviewBaseCampView();

    const ctrl = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
      onCardReveal,
      onUnlockHighlight,
    });

    // Initial render at DPR = 1
    ctrl.update(view, { isPreview: false, reducedMotion: true });

    const squadPortraits1x = activeEnv.host.findAllByClass('nc-basecamp-slot-portrait');
    const squadEmblems1x = activeEnv.host.findAllByClass('nc-basecamp-mini-emblem');
    const rosterCards1x = activeEnv.host.findAllByClass('nc-starter-card');
    const rosterPortraits1x = rosterCards1x.map((c) => c.findByClass('nc-starter-portrait')!);
    const harvestCards1x = activeEnv.host.findAllByClass('nc-basecamp-harvest-card');
    const harvestPortraits1x = harvestCards1x.map((c) => c.findByClass('nc-basecamp-harvest-portrait')!);

    const expectedStarterPoolCount = new Set<string>([
      ...SANCTUARY_DEFAULT_STARTER_SPECIES_IDS,
      ...SANCTUARY_UNLOCK_RULES.flatMap((rule) =>
        rule.reward.kind === 'starter_species' ? [rule.reward.speciesId] : [],
      ),
    ]).size;

    expect(squadPortraits1x).toHaveLength(3);
    expect(squadEmblems1x).toHaveLength(6);
    expect(rosterCards1x).toHaveLength(expectedStarterPoolCount);
    expect(harvestCards1x.length).toBeGreaterThan(0);

    for (const c of squadPortraits1x) expect(c.width).toBe(44);
    for (const c of squadEmblems1x) expect(c.width).toBe(14);
    for (const c of rosterPortraits1x) expect(c.width).toBe(48);
    for (const c of harvestPortraits1x) expect(c.width).toBe(36);

    const revealsBeforeDprChange = onCardReveal.mock.calls.length;
    const highlightsBeforeDprChange = onUnlockHighlight.mock.calls.length;
    expect(revealsBeforeDprChange).toBe(harvestCards1x.length);

    // Switch DPR 1 -> 2 and call update() with the EXACT SAME view snapshot!
    activeEnv.win.devicePixelRatio = 2;
    ctrl.update(view, { isPreview: false, reducedMotion: true });

    // 1. Old 1x squad portrait & emblem canvases MUST be detached AND zeroed
    for (const oldCanvas of [...squadPortraits1x, ...squadEmblems1x]) {
      expect(oldCanvas.parentNode).toBeNull();
      expect(oldCanvas.width).toBe(0);
      expect(oldCanvas.height).toBe(0);
    }

    // 2. New 2x squad portrait & emblem canvases are mounted at 2x resolution
    const squadPortraits2x = activeEnv.host.findAllByClass('nc-basecamp-slot-portrait');
    const squadEmblems2x = activeEnv.host.findAllByClass('nc-basecamp-mini-emblem');
    expect(squadPortraits2x).toHaveLength(3);
    expect(squadEmblems2x).toHaveLength(6);
    for (const c of squadPortraits2x) {
      expect(c.width).toBe(88);
      expect(c.height).toBe(88);
    }
    for (const c of squadEmblems2x) {
      expect(c.width).toBe(28);
      expect(c.height).toBe(28);
    }

    // 3. Roster cards keep the EXACT SAME DOM nodes while portraits redraw in place to 96x96
    const rosterCards2x = activeEnv.host.findAllByClass('nc-starter-card');
    expect(rosterCards2x).toEqual(rosterCards1x);
    for (const c of rosterPortraits1x) {
      expect(c.width).toBe(96);
      expect(c.height).toBe(96);
    }

    // 4. Harvest cards keep the EXACT SAME DOM nodes, redraw portraits to 72x72, and do NOT re-fire callbacks
    const harvestCards2x = activeEnv.host.findAllByClass('nc-basecamp-harvest-card');
    expect(harvestCards2x).toEqual(harvestCards1x);
    for (const c of harvestPortraits1x) {
      expect(c.width).toBe(72);
      expect(c.height).toBe(72);
    }
    expect(onCardReveal).toHaveBeenCalledTimes(revealsBeforeDprChange);
    expect(onUnlockHighlight).toHaveBeenCalledTimes(highlightsBeforeDprChange);

    // 5. Filter to 'unlocked', change DPR 2 -> 1 -> filtered-out locked cards zero stale 2x backing stores,
    //    and switching back to 'all' redraws them at 48x48 on the SAME DOM card nodes
    const unlockedFilterBtn = activeEnv.host.findAll(
      (el) => el.dataset.filterKind === 'availability' && el.dataset.filterValue === 'unlocked',
    )[0]!;
    const allFilterBtn = activeEnv.host.findAll(
      (el) => el.dataset.filterKind === 'availability' && el.dataset.filterValue === 'all',
    )[0]!;
    const lockedCardSample = rosterCards1x.find((c) => c.dataset.starterState === 'locked')!;
    const lockedPortraitSample = lockedCardSample.findByClass('nc-starter-portrait')!;

    unlockedFilterBtn.click();
    activeEnv.win.devicePixelRatio = 1;
    ctrl.update(view, { isPreview: false, reducedMotion: true });

    expect(lockedPortraitSample.width).toBe(0);
    expect(lockedPortraitSample.height).toBe(0);

    allFilterBtn.click();
    const rosterCardsAfterFilter = activeEnv.host.findAllByClass('nc-starter-card');
    expect(rosterCardsAfterFilter).toContain(lockedCardSample);
    expect(lockedPortraitSample.width).toBe(48);
    expect(lockedPortraitSample.height).toBe(48);

    ctrl.destroy();
  });
});

// =============================================================================
// 2. Base Camp Atomic `onSwapStarter` & `.nc-basecamp-synergy` Nowrap Tokens
// =============================================================================

describe('R45-C Item 2: Atomic onSwapStarter & .nc-basecamp-synergy nowrap clan tokens', () => {
  it('invokes atomic onSwapStarter(removeId, addId) once when 3/3 full, and falls back to 2x onToggleStarter when omitted', () => {
    activeEnv = installFakeDom(1);
    const meta = makeMetaWithBound(
      ['echo_eave', 'corrode_moss', 'ember_candle', 'corrode_salt', 'corrode_rust', 'seal_stele'],
      { selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'] },
    );
    const fullView = buildLiveBaseCampView({ content: CONTENT_PACK, meta });

    // 1. Atomic onSwapStarter provided alongside onToggleStarter
    const onSwapStarter = vi.fn();
    const onToggleStarter = vi.fn();
    const ctrl1 = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onToggleStarter,
      onSwapStarter,
    });
    ctrl1.update(fullView, { isPreview: false, reducedMotion: true });

    const steleCard1 = activeEnv.host.findAll(
      (el) => el.classList.contains('nc-starter-card') && el.dataset.speciesId === 'seal_stele',
    )[0]!;
    expect(steleCard1.dataset.starterState).toBe('unlocked');
    expect(steleCard1.disabled).toBe(false);
    steleCard1.click();

    expect(onSwapStarter).toHaveBeenCalledTimes(1);
    expect(onSwapStarter).toHaveBeenCalledWith('ember_candle', 'seal_stele');
    expect(onToggleStarter).not.toHaveBeenCalled();

    // Clicking an already-selected card still uses onToggleStarter (not onSwapStarter)
    const emberCard1 = activeEnv.host.findAll(
      (el) => el.classList.contains('nc-starter-card') && el.dataset.speciesId === 'ember_candle',
    )[0]!;
    emberCard1.click();
    expect(onToggleStarter).toHaveBeenCalledTimes(1);
    expect(onToggleStarter).toHaveBeenCalledWith('ember_candle');
    expect(onSwapStarter).toHaveBeenCalledTimes(1);
    ctrl1.destroy();

    // 2. Atomic onSwapStarter provided WITHOUT onToggleStarter -> quick-swap card still enabled
    const swapOnly = vi.fn();
    const ctrl2 = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onSwapStarter: swapOnly,
    });
    ctrl2.update(fullView, { isPreview: false, reducedMotion: true });
    const steleCard2 = activeEnv.host.findAll(
      (el) => el.classList.contains('nc-starter-card') && el.dataset.speciesId === 'seal_stele',
    )[0]!;
    expect(steleCard2.disabled).toBe(false);
    steleCard2.click();
    expect(swapOnly).toHaveBeenCalledTimes(1);
    expect(swapOnly).toHaveBeenCalledWith('ember_candle', 'seal_stele');
    ctrl2.destroy();

    // 3. Fallback when onSwapStarter is omitted -> calls onToggleStarter twice (remove then add)
    const fallbackToggle = vi.fn();
    const ctrl3 = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onToggleStarter: fallbackToggle,
    });
    ctrl3.update(fullView, { isPreview: false, reducedMotion: true });
    const steleCard3 = activeEnv.host.findAll(
      (el) => el.classList.contains('nc-starter-card') && el.dataset.speciesId === 'seal_stele',
    )[0]!;
    steleCard3.click();
    expect(fallbackToggle).toHaveBeenCalledTimes(2);
    expect(fallbackToggle).toHaveBeenNthCalledWith(1, 'ember_candle');
    expect(fallbackToggle).toHaveBeenNthCalledWith(2, 'seal_stele');
    ctrl3.destroy();
  });

  it('wraps element/clan tokens in .nc-nowrap-token spans inside .nc-basecamp-synergy while preserving exact textContent & title', () => {
    activeEnv = installFakeDom(1);
    const meta = makeMetaWithBound(
      ['echo_eave', 'corrode_moss', 'ember_candle', 'corrode_salt', 'corrode_rust', 'seal_stele'],
      { selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'] },
    );

    const ctrl = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onToggleStarter: vi.fn(),
    });

    // 3-clan squad: 幽鸣 / 蚀渊 / 残薪
    const threeClanView = buildLiveBaseCampView({ content: CONTENT_PACK, meta });
    ctrl.update(threeClanView, { isPreview: false, reducedMotion: true });

    const synergyEl = activeEnv.host.findByClass('nc-basecamp-synergy')!;
    const expectedText = '五行覆盖：金 / 木 / 火（3/5） · 族系：幽鸣 / 蚀渊 / 残薪';
    expect(synergyEl.textContent).toBe(expectedText);
    expect(synergyEl.title).toBe(expectedText);

    const nowrapTokens = synergyEl.findAllByClass('nc-nowrap-token');
    expect(nowrapTokens.length).toBeGreaterThanOrEqual(4);
    const tokenTexts = nowrapTokens.map((t) => t.textContent);
    expect(tokenTexts).toContain('五行覆盖：金 / 木 / 火（3/5）');
    expect(tokenTexts).toContain('族系：幽鸣');
    expect(tokenTexts).toContain('蚀渊');
    expect(tokenTexts).toContain('残薪');

    // Same-clan resonance squad: includes 同族结契加成 token + 刻印 clan token
    const pairedView = buildLiveBaseCampView({
      content: CONTENT_PACK,
      meta: { ...meta, selectedStarterIds: ['corrode_moss', 'corrode_rust', 'seal_stele'] },
    });
    ctrl.update(pairedView, { isPreview: false, reducedMotion: true });

    const expectedPairedText = '五行覆盖：木 / 金 / 土（3/5） · 族系：蚀渊 / 刻印 · 同族结契加成（蚀渊族×2）';
    expect(synergyEl.textContent).toBe(expectedPairedText);
    expect(synergyEl.title).toBe(expectedPairedText);
    const pairedTokens = synergyEl.findAllByClass('nc-nowrap-token').map((t) => t.textContent);
    expect(pairedTokens).toContain('刻印');
    expect(pairedTokens).toContain('同族结契加成（蚀渊族×2）');

    // Verify CSS contract for .nc-nowrap-token without putting white-space: nowrap on .nc-basecamp-synergy
    const css = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');
    const nowrapRule = /\.nc-nowrap-token\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(nowrapRule).toMatch(/white-space:\s*nowrap/);
    expect(nowrapRule).toMatch(/display:\s*inline-block/);
    const synergyRule = /\.nc-basecamp-synergy\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(synergyRule).not.toMatch(/white-space:\s*nowrap/);

    ctrl.destroy();
  });
});

// =============================================================================
// 3. Settlement Card #3 Inline (+0.7%) Delta Polish
// =============================================================================

describe('R45-C Item 3: Settlement Card #3 inline (+0.7%) delta polish', () => {
  it('compacts long prose nextRunBonusLabel containing a percentage to concise headline 共鸣 +3.8% (+0.7%) while preserving full prose in title/aria-label and keeping short labels verbatim', () => {
    activeEnv = installFakeDom(1);
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const overlay = mountSettlementOverlay(activeEnv.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });

    const baseSettlement: SettlementView = {
      outcome: 'victory',
      floorReached: 5,
      maxFloor: 5,
      turnsElapsed: 84,
      battlesWon: 7,
      pactsSucceeded: 3,
      pactsAttempted: 4,
      relicsCollected: 3,
      codexBoundCount: 18,
      previousCodexBoundCount: 15,
      codexTotalSpecies: 48,
      nextRunBonusPct: 3.8,
      nextRunBonusLabel: '下局全员气血/攻/防 +3.8%',
      runBonusDeltaLabel: '+0.7%',
      newlyBoundSpecies: ['檐鸣兽'],
      newlyBoundBeasts: [
        { speciesId: 'echo_eave', name: '檐鸣兽', clan: 'echo', element: 'metal' },
      ],
    };

    // 1. Long prose + delta -> concise single-line headline with inline chip + full prose in title/aria-label
    overlay.update(baseSettlement, codex, false, { reducedMotion: true });
    const powerVal = activeEnv.host.findByClass('nc-settlement-metric-val--amber')!;
    const deltaChip = powerVal.findByClass('nc-settlement-delta-chip')!;

    expect(powerVal.textContent).toBe('共鸣 +3.8% (+0.7%)');
    expect(deltaChip.parentNode).toBe(powerVal);
    expect(deltaChip.textContent).toBe('(+0.7%)');
    expect(powerVal.title).toContain('下局全员气血/攻/防 +3.8%');
    expect(powerVal.title).toContain('+0.7%');
    expect(powerVal.getAttribute('aria-label')).toContain('下局全员气血/攻/防 +3.8%');

    // 2. Long prose without delta -> concise headline, 0 delta chips, full prose in title/aria-label
    overlay.update({ ...baseSettlement, runBonusDeltaLabel: null }, codex, false, {
      reducedMotion: true,
    });
    expect(powerVal.textContent).toBe('共鸣 +3.8%');
    expect(powerVal.findByClass('nc-settlement-delta-chip')).toBeNull();
    expect(powerVal.title).toContain('下局全员气血/攻/防 +3.8%');
    expect(powerVal.getAttribute('aria-label')).toContain('下局全员气血/攻/防 +3.8%');

    // 3. Short label (<= 12 chars) preserved verbatim (backwards-compatible with R19/R20 tests)
    overlay.update(
      { ...baseSettlement, nextRunBonusLabel: '下局全员气血 +12%', runBonusDeltaLabel: '+2%' },
      codex,
      false,
      { reducedMotion: true },
    );
    expect(powerVal.textContent).toBe('共鸣 下局全员气血 +12% (+2%)');

    overlay.destroy();
  });
});

// =============================================================================
// 4. Non-Wrapping Tab stopImmediatePropagation in codexModal & pactReplaceModal
// =============================================================================

describe('R45-C Item 4: Non-wrapping Tab stopImmediatePropagation in codexModal & pactReplaceModal', () => {
  it('calls stopPropagation & stopImmediatePropagation without preventDefault on non-wrapping Tab and Shift+Tab in codexModal', () => {
    activeEnv = installFakeDom(1);
    const snap = createPreviewViewModelSource('dungeon').getSnapshot();
    const codex = mountCodexModal(activeEnv.host as unknown as HTMLElement);
    codex.open(snap.codex);

    const downstreamSpy = vi.fn();
    window.addEventListener('keydown', downstreamSpy, true);

    const modalEl = activeEnv.host.findByClass('nc-codex-modal')!;
    const focusables = modalEl.querySelectorAll(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
    ).filter((el) => !el.hidden && el.closest('[hidden]') === null);
    expect(focusables.length).toBeGreaterThanOrEqual(3);

    // Focus a middle element (neither first nor last)
    const middleEl = focusables[1]!;
    middleEl.focus();

    const fwd = activeEnv.dispatchWindowKeyDown({ key: 'Tab', shiftKey: false });
    expect(fwd.defaultPrevented).toBe(false);
    expect(fwd.propagationStopped).toBe(true);
    expect(fwd.immediatePropagationStopped).toBe(true);
    expect(downstreamSpy).not.toHaveBeenCalled();

    const back = activeEnv.dispatchWindowKeyDown({ key: 'Tab', shiftKey: true });
    expect(back.defaultPrevented).toBe(false);
    expect(back.propagationStopped).toBe(true);
    expect(back.immediatePropagationStopped).toBe(true);
    expect(downstreamSpy).not.toHaveBeenCalled();

    window.removeEventListener('keydown', downstreamSpy, true);
    codex.destroy();
  });

  it('calls stopPropagation & stopImmediatePropagation without preventDefault on non-wrapping Tab and Shift+Tab in pactReplaceModal', () => {
    activeEnv = installFakeDom(1);
    const snap = createPreviewViewModelSource('battle').getSnapshot();
    const modal = mountPactReplaceModal(activeEnv.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel: vi.fn(),
    });

    const req: PactReplaceRequest = {
      targetIndex: 0,
      targetName: '苔蚀兽',
      targetSpeciesId: 'corrode_moss',
      targetClan: 'corrode',
      targetElement: 'wood',
      chancePct: 72,
      recommendedSlotIndex: 2,
      slots: snap.party.slice(0, 3).map((unit, idx) => ({
        slotIndex: idx,
        unit,
        isLivingActive: idx === 0,
        isRecommended: idx === 2,
      })),
    };

    modal.open(req);

    const downstreamSpy = vi.fn();
    window.addEventListener('keydown', downstreamSpy, true);

    const card = activeEnv.host.findByClass('nc-pact-replace-card')!;
    const focusables = card.querySelectorAll('button:not([disabled])');
    // slot 1, slot 2, codexOnlyBtn ([0]), cancelBtn -> 4 focusables
    expect(focusables).toHaveLength(4);

    const middleBtn = focusables[1]!;
    middleBtn.focus();

    const fwd = activeEnv.dispatchWindowKeyDown({ code: 'Tab', key: 'Tab', shiftKey: false });
    expect(fwd.defaultPrevented).toBe(false);
    expect(fwd.propagationStopped).toBe(true);
    expect(fwd.immediatePropagationStopped).toBe(true);
    expect(downstreamSpy).not.toHaveBeenCalled();

    const back = activeEnv.dispatchWindowKeyDown({ code: 'Tab', key: 'Tab', shiftKey: true });
    expect(back.defaultPrevented).toBe(false);
    expect(back.propagationStopped).toBe(true);
    expect(back.immediatePropagationStopped).toBe(true);
    expect(downstreamSpy).not.toHaveBeenCalled();

    window.removeEventListener('keydown', downstreamSpy, true);
    modal.destroy();
  });
});

// =============================================================================
// 5. Vault Modal CSS Styling, Media Query Ordering & Redlines
// =============================================================================

describe('R45-C Item 5: .nc-vault-* CSS styling, focus contrast & stylesheet redlines', () => {
  const REQUIRED_VAULT_CLASSES = [
    '.nc-vault-backdrop',
    '.nc-vault-card',
    '.nc-vault-eyebrow',
    '.nc-vault-title',
    '.nc-vault-subtitle',
    '.nc-vault-meta',
    '.nc-vault-options',
    '.nc-vault-option',
    '.nc-vault-option--plunder',
    '.nc-vault-option--skim',
    '.nc-vault-option-head',
    '.nc-vault-option-key',
    '.nc-vault-option-tag',
    '.nc-vault-option-name',
    '.nc-vault-upside',
    '.nc-vault-downside',
    '.nc-vault-cta',
    '.nc-vault-leave-btn',
  ] as const;

  it('defines all 18 .nc-vault-* classes with z-index 56, zero backdrop-filter blur, 2-col responsive grid, plunder/skim accents, compositor-only transitions, and WCAG focus ring', () => {
    const rawCss = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');
    const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');

    for (const cls of REQUIRED_VAULT_CLASSES) {
      expect(css, `Missing Vault selector ${cls}`).toContain(cls);
    }

    // Scoped box-sizing, hidden, and base typography include .nc-vault-backdrop
    expect(css).toMatch(/\.nc-vault-backdrop\s*,\s*\.nc-vault-backdrop\s*\*/);
    expect(css).toContain('.nc-vault-backdrop [hidden]');

    // .nc-vault-backdrop: z-index: 56, opaque indigo veil rgba(8, 12, 22, 0.90), NO backdrop-filter blur
    const backdropRule = /\.nc-vault-backdrop\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(backdropRule).toMatch(/z-index:\s*56\b/);
    expect(backdropRule).toMatch(/background:\s*rgba\(\s*8\s*,\s*12\s*,\s*22\s*,\s*0?\.90?\s*\)/);
    expect(backdropRule).not.toMatch(/backdrop-filter/i);

    // 2-column grid + <=760px 1-column stack
    const optionsRule = /\.nc-vault-options\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(optionsRule).toMatch(/grid-template-columns:\s*repeat\(\s*2\s*,\s*minmax\(\s*0\s*,\s*1fr\s*\)\s*\)/);
    expect(css).toMatch(/@media\s*\(\s*max-width:\s*760px\s*\)[\s\S]*?\.nc-vault-options\s*\{[^}]*grid-template-columns:\s*(?:minmax\(\s*0\s*,\s*1fr\s*\)|1fr)/);

    // Plunder warm amber/ochre + dashed coral risk box; Skim calm jade/teal
    const plunderRule = /\.nc-vault-option--plunder\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(plunderRule).toContain('var(--nc-amber-primary)');
    const downsideRule = /\.nc-vault-downside\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(downsideRule).toMatch(/border:\s*1px\s+dashed\s+var\(--nc-danger-coral\)/);
    const skimRule = /\.nc-vault-option--skim\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(skimRule).toContain('var(--nc-ally-teal)');

    // Focus-visible ring uses 2px solid var(--nc-amber-bright) with >= 4.5:1 Normal & >= 3.0:1 Protanopia/Deuteranopia
    expect(css).toMatch(/\.nc-vault-option:focus-visible[\s\S]*?outline:\s*2px\s+solid\s+var\(--nc-amber-bright\)/);
    const focusRgb = hexToRgb(PALETTE.amberBright);
    const panelRgb = hexToRgb(PALETTE.bgPanel);
    expect(contrastRatio(focusRgb, panelRgb)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(simulateProtanopia(focusRgb), simulateProtanopia(panelRgb))).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio(simulateDeuteranopia(focusRgb), simulateDeuteranopia(panelRgb))).toBeGreaterThanOrEqual(3.0);

    // Compositor-only transitions on .nc-vault-option and .nc-vault-leave-btn
    const optionRule = /\.nc-vault-option\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    const optionTransition = /transition:\s*([^;]+);/.exec(optionRule)?.[1] ?? '';
    expect(optionTransition.length).toBeGreaterThan(0);
    expect(optionTransition).not.toMatch(/\b(all|border-color|background-color|box-shadow|color|padding|height|width)\b/i);

    const leaveRule = /\.nc-vault-leave-btn\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    const leaveTransition = /transition:\s*([^;]+);/.exec(leaveRule)?.[1] ?? '';
    expect(leaveTransition.length).toBeGreaterThan(0);
    expect(leaveTransition).not.toMatch(/\b(all|border-color|background-color|box-shadow|color|padding|height|width)\b/i);

    // [P1-2] Browser UA <p> margins MUST be reset inside Vault flex containers
    for (const pCls of ['.nc-vault-meta', '.nc-vault-upside', '.nc-vault-downside']) {
      const pRule = new RegExp(`\\${pCls}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
      expect(pRule, `${pCls} must reset default <p> margin to 0`).toMatch(/\bmargin:\s*0\b/);
    }

    // CRITICAL media query order invariant (explore-floor-telemetry.test.ts:1053)
    const lastH780 = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660 = css.indexOf('@media (max-height: 660px)');
    expect(lastH780).toBeGreaterThan(-1);
    expect(firstH660).toBeGreaterThan(lastH780);
  });

  it('[P2-1][P2-5] cascades compact 1024x640 .nc-vault-* overrides AFTER @media (max-height: 780px) and uses canonical Vault header comment', () => {
    const rawCss = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');
    const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');

    // [P2-5] Vault CSS section header comment matches canonical copy (◆ 藏器宝库 · 破印夺珍 / 慎启偏匣)
    expect(rawCss).toContain('◆ 藏器宝库 · 破印夺珍 / 慎启偏匣');
    expect(rawCss).not.toContain('秘藏库抉择');
    expect(rawCss).not.toContain('轻手浅取');

    // CRITICAL guardrail: lastIndexOf('@media (max-height: 780px)') < indexOf('@media (max-height: 660px)')
    const lastH780 = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660 = css.indexOf('@media (max-height: 660px)');
    expect(lastH780).toBeGreaterThan(-1);
    expect(firstH660).toBeGreaterThan(lastH780);

    // [P2-1] Compact 1024x640 .nc-vault-* overrides MUST cascade AFTER @media (max-height: 780px)
    //        (inside the post-780px @media (max-width: 1240px), (max-height: 680px) block)
    const media1240Regex =
      /@media\s*\(\s*max-width:\s*1240px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)\s*\{([\s\S]*?)\n\}/g;
    const pre780Blocks: string[] = [];
    const post780Blocks: string[] = [];
    for (const match of css.matchAll(media1240Regex)) {
      const idx = match.index ?? -1;
      const body = match[1] ?? '';
      if (idx < lastH780) {
        pre780Blocks.push(body);
      } else {
        post780Blocks.push(body);
      }
    }
    for (const preBody of pre780Blocks) {
      expect(preBody, 'Pre-780px 1240/680 media block must NOT contain .nc-vault-* overrides').not.toContain(
        '.nc-vault-',
      );
    }
    const post780Combined = post780Blocks.join('\n');
    for (const compactSel of [
      '.nc-vault-backdrop',
      '.nc-vault-card',
      '.nc-vault-options',
      '.nc-vault-option',
      '.nc-vault-leave-btn',
    ]) {
      expect(
        post780Combined,
        `Post-780px 1240/680 media block must define compact ${compactSel}`,
      ).toContain(compactSel);
    }
  });

  it('enforces >= 12px font floor, defined --nc-* vars, zero pure white/black hex, zero Math-random, zero shadow-blur, zero forbidden terms, and zero raw emojis across all owned files', () => {
    const css = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const match of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(match[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }
    const definedVars = new Set(Array.from(css.matchAll(/(--nc-[a-z0-9-]+)\s*:/gi), (m) => m[1]));
    for (const match of css.matchAll(/var\(\s*(--nc-[a-z0-9-]+)\s*[,)]/gi)) {
      expect(definedVars.has(match[1]!), `Undefined CSS var ${match[1]}`).toBe(true);
    }

    const ownedFiles = [
      'src/ui/baseCampOverlay.ts',
      'src/ui/settlementOverlay.ts',
      'src/ui/codexModal.ts',
      'src/ui/pactReplaceModal.ts',
      'src/ui/styles.css',
      'tests/r45-basecamp-hidpi-settlement-and-vault-css.test.ts',
    ];
    for (const rel of ownedFiles) {
      const src = fs.readFileSync(path.resolve(rel), 'utf8');
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
      expect(src, `Pure white/black hex in ${rel}`).not.toMatch(/#(?:fff|ffffff|000|000000)\b/i);
      expect(src, `Forbidden RNG in ${rel}`).not.toContain('Math.' + 'random');
      expect(src, `Forbidden canvas blur in ${rel}`).not.toContain('shadow' + 'Blur');
      expect(src, `Forbidden star/warning glyph in ${rel}`).not.toMatch(/[\u2605\u26A0]/);
    }
  });
});
