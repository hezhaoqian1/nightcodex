/**
 * Track B Verification Suite:
 * 1. [P0 Live Bug] Bounded BaseCamp harvest card reveal schedule (`computeBaseCampHarvestSchedule`)
 *    + click-to-skip-reveal (`.nc-basecamp-harvest-cards` & `.nc-basecamp-harvest-skip`)
 *    fixing the 26-card / 17-unlock-pill 6.98s timeout stall.
 * 2. [M3-2] First-Return Base Camp contextual guidance strip (`resolveBaseCampOnboardingGuide`
 *    & `.nc-basecamp-first-guide`) with dismiss lifecycle & zero veteran/preview bloat.
 * 3. Copy, hygiene, listener cleanup, and CSS redline enforcement.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { createDefaultMetaProgress, type MetaProgress } from '../src/save/storage';
import {
  computeBaseCampHarvestSchedule,
  mountBaseCampOverlay,
  resolveBaseCampOnboardingGuide,
  resolveVisibleSelectedStarterIds,
} from '../src/ui/baseCampOverlay';
import {
  buildBaseCampView,
  buildLiveBaseCampView,
  createPreviewBaseCampView,
  type BaseCampLastRunView,
  type BaseCampStarterOptionView,
  type BaseCampUnlockNoticeView,
  type BaseCampView,
} from '../src/ui/baseCampView';
import type { NewlyBoundBeastView } from '../src/ui/viewModel';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const FALSE_OPTION_B_HP_RE = /(?:压低敌兽血量|血量压低|压低血量)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(WORKTREE_ROOT, relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label} contains forbidden term`).toBeNull();
  expect(text, `${label} contains modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label} contains false Option B HP claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
  expect(text, `${label} contains English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label} contains Western star ★`).not.toContain('★');
}

// =============================================================================
// Minimal Headless DOM & Canvas2D Harness (tracks listeners & canvases)
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

function createNoopCanvasCtx(onDraw?: () => void): CanvasRenderingContext2D {
  const noop = (): void => {};
  const drawOp = (): void => {
    onDraw?.();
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
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string>;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  public canvasDrawCount = 0;
  public writeCount = 0;
  public readonly writeOps: string[] = [];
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
      set: (target, prop, value): boolean => {
        const key = String(prop);
        const strVal = String(value);
        this.writeCount += 1;
        this.writeOps.push(`style.${key}=${strVal}`);
        target[key] = strVal;
        return true;
      },
      get: (target, prop): unknown => target[String(prop)],
    });
    if (this.tagName === 'CANVAS') {
      this.width = 300;
      this.height = 150;
    }
  }

  public resetWrites(): void {
    this.writeCount = 0;
    this.writeOps.length = 0;
  }

  public get className(): string {
    return this._className;
  }

  public set className(value: string) {
    this.writeCount += 1;
    this.writeOps.push(`className=${value}`);
    this._className = value;
  }

  public get hidden(): boolean {
    return this._hidden;
  }

  public set hidden(value: boolean) {
    this.writeCount += 1;
    this.writeOps.push(`hidden=${value}`);
    this._hidden = Boolean(value);
  }

  public get disabled(): boolean {
    return this._disabled;
  }

  public set disabled(value: boolean) {
    this.writeCount += 1;
    this.writeOps.push(`disabled=${value}`);
    this._disabled = Boolean(value);
  }

  public get title(): string {
    return this._title;
  }

  public set title(value: string) {
    this.writeCount += 1;
    this.writeOps.push(`title=${value}`);
    this._title = value;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(value: string) {
    this.writeCount += 1;
    this.writeOps.push(`textContent=${value}`);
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

  public setAttribute(name: string, value: string): void {
    this.writeCount += 1;
    this.writeOps.push(`attr:${name}=${value}`);
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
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

  public dispatchClickRaw(): void {
    const event = {
      type: 'click',
      target: this as FakeElement,
      currentTarget: this as FakeElement,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
    };
    let cur: FakeElement | null = this;
    while (cur !== null) {
      for (const entry of [...cur.listeners]) {
        if (entry.type === 'click') {
          event.currentTarget = cur;
          entry.listener(event);
        }
      }
      cur = cur.parentNode;
    }
  }

  public click(): void {
    if (this.tagName === 'BUTTON' && this.disabled) {
      return;
    }
    this.dispatchClickRaw();
  }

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
    if (sel === '[role="dialog"]') return this.getAttribute('role') === 'dialog';
    if (sel === '[hidden]') return this.hidden === true;
    if (sel === 'button:not([disabled])') return this.tagName === 'BUTTON' && !this.disabled;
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
        if (parts.some((p) => child.matches(p))) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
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

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (this.tagName === 'CANVAS' && kind === '2d') {
      return createNoopCanvasCtx(() => {
        this.canvasDrawCount += 1;
      });
    }
    return null;
  }
}

interface InstalledEnv {
  readonly container: FakeElement;
  readonly doc: { activeElement: FakeElement | null };
  readonly win: { devicePixelRatio: number };
  readonly createdCanvases: FakeElement[];
  readonly windowListeners: ListenerEntry[];
  readonly pendingRafs: Map<number, FrameRequestCallback>;
  readonly flushOneRafFrame: () => number;
  readonly flushAllRafFrames: (maxFrames?: number) => number;
  readonly dispatchWindowKeyDown: (init: {
    readonly key: string;
    readonly code?: string;
    readonly repeat?: boolean;
    readonly target?: unknown;
  }) => { readonly defaultPrevented: boolean };
  readonly restore: () => void;
}

const DOM_KEYS = [
  'document',
  'window',
  'HTMLElement',
  'HTMLButtonElement',
  'requestAnimationFrame',
  'cancelAnimationFrame',
] as const;

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;
let activeEnv: InstalledEnv | null = null;

function installFakeDom(options?: { readonly omitRaf?: boolean }): InstalledEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const container = new FakeElement('div');
  activeHost = container;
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
      if (el.tagName === 'CANVAS') {
        createdCanvases.push(el);
      }
      return el;
    },
  };
  activeDoc = fakeDoc;

  const fakeWin: Record<string, unknown> & { devicePixelRatio: number } = {
    devicePixelRatio: 1,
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
  if (!options?.omitRaf) {
    fakeWin.requestAnimationFrame = requestAnimationFrameStub;
    fakeWin.cancelAnimationFrame = cancelAnimationFrameStub;
  }

  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  if (options?.omitRaf) {
    Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
    Reflect.deleteProperty(globalThis, 'cancelAnimationFrame');
  } else {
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
  }

  const dispatchWindowKeyDown = (init: {
    readonly key: string;
    readonly code?: string;
    readonly repeat?: boolean;
    readonly target?: unknown;
  }): { readonly defaultPrevented: boolean } => {
    const event = {
      key: init.key,
      code: init.code ?? init.key,
      repeat: Boolean(init.repeat),
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      isComposing: false,
      target: init.target ?? fakeDoc.activeElement,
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
    container,
    doc: fakeDoc,
    win: fakeWin,
    createdCanvases,
    windowListeners,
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
  if (activeEnv !== null) {
    activeEnv.restore();
    activeEnv = null;
  }
});

// =============================================================================
// Helpers for Constructing Large-Harvest & Early-Run BaseCampView Snapshots
// =============================================================================

function makeLargeHarvestView(cardCount: number, unlockCount: number): BaseCampView {
  const beasts: NewlyBoundBeastView[] = [];
  for (let i = 0; i < cardCount; i += 1) {
    const sp = CONTENT_PACK.species[i % CONTENT_PACK.species.length]!;
    beasts.push({
      speciesId: i < CONTENT_PACK.species.length ? sp.id : `${sp.id}_${i}`,
      name: sp.name,
      clan: sp.clan,
      element: sp.element,
    });
  }
  const unlockNotices: BaseCampUnlockNoticeView[] = [];
  for (let i = 0; i < unlockCount; i += 1) {
    unlockNotices.push({
      id: `unlock_${i}`,
      kind: i % 2 === 0 ? 'starter' : 'milestone',
      title: `✦ 解锁条目 ${i + 1}`,
      detail: `第 ${i + 1} 项归灯收获已永久生效`,
      speciesId: beasts[i % beasts.length]?.speciesId,
    });
  }
  const lastRun: BaseCampLastRunView = {
    outcome: 'victory',
    floorReached: 5,
    maxFloor: 5,
    battlesWon: 28,
    relicsCollected: 7,
    newlyBoundBeasts: beasts,
    codexBoundBefore: 3,
    codexBoundAfter: Math.min(CONTENT_PACK.species.length, 3 + cardCount),
    codexTotal: CONTENT_PACK.species.length,
    bonusPctAfter: 3.4,
    bonusDeltaLabel: '+3.1%',
    unlockNotices,
  };
  const meta: MetaProgress = {
    ...createDefaultMetaProgress(CONTENT_PACK),
    runsAttempted: 1,
    runsCompleted: 1,
    bestFloor: 5,
  };
  return buildBaseCampView({
    content: CONTENT_PACK,
    meta,
    lastRun,
  });
}

function makeEarlyRunView(overrides: {
  readonly runsAttempted: number;
  readonly lastRun: BaseCampLastRunView | null;
  readonly selectedStarterIds?: readonly string[];
  readonly boundSpeciesIds?: readonly string[];
  readonly unlockedStarterIds?: readonly string[];
}): BaseCampView {
  const entries: Record<string, MetaProgress['codex']['entries'][string]> = {};
  for (const id of overrides.boundSpeciesIds ?? []) {
    entries[id] = {
      speciesId: id,
      seenCount: 2,
      pactedCount: 1,
      discoveredAffixes: [],
    };
  }
  const boundCount = Object.keys(entries).length;
  const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
  const unlockedStarterIds = Array.from(
    new Set([
      ...(baseMeta.unlockedStarterIds ?? []),
      ...(overrides.boundSpeciesIds ?? []),
      ...(overrides.unlockedStarterIds ?? []),
    ]),
  );
  const meta: MetaProgress = {
    ...baseMeta,
    runsAttempted: overrides.runsAttempted,
    bestFloor: overrides.runsAttempted > 0 ? 2 : 0,
    unlockedStarterIds,
    codex: {
      entries,
      pactedSpeciesCount: boundCount,
      totalSpeciesCount: CONTENT_PACK.species.length,
      globalBonusBp: Math.floor((boundCount * 1000) / CONTENT_PACK.species.length),
    },
  };
  return buildBaseCampView({
    content: CONTENT_PACK,
    meta,
    selectedStarterIds: overrides.selectedStarterIds,
    lastRun: overrides.lastRun,
  });
}

// =============================================================================
// 1. P0 Bug Fix: computeBaseCampHarvestSchedule Pure Timing Contract
// =============================================================================

describe('[P0 Bug] computeBaseCampHarvestSchedule bounds large harvests <= 1600ms flip / <= 1820ms ding while preserving <= 6 legacy stagger', () => {
  it('handles 0, negative, NaN, Infinity, and fractional inputs safely', () => {
    for (const bad of [0, -1, -99, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0.7]) {
      const sched = computeBaseCampHarvestSchedule(bad);
      expect(sched.cardDelaysMs).toEqual([]);
      expect(sched.totalFlipMs).toBe(0);
      expect(sched.unlockDingDelayMs).toBe(220);
    }
  });

  it('preserves exact legacy 260ms stagger for 1..6 cards', () => {
    const s1 = computeBaseCampHarvestSchedule(1);
    expect(s1.cardDelaysMs).toEqual([260]);
    expect(s1.totalFlipMs).toBe(260);
    expect(s1.unlockDingDelayMs).toBe(480);

    const s2 = computeBaseCampHarvestSchedule(2);
    expect(s2.cardDelaysMs).toEqual([260, 520]);
    expect(s2.totalFlipMs).toBe(520);
    expect(s2.unlockDingDelayMs).toBe(740);

    const s6 = computeBaseCampHarvestSchedule(6);
    expect(s6.cardDelaysMs).toEqual([260, 520, 780, 1040, 1300, 1560]);
    expect(s6.totalFlipMs).toBe(1560);
    expect(s6.unlockDingDelayMs).toBe(1780);
  });

  it('compresses 7, 26, 60, and 108 cards monotonically into <= 1600ms flip and 1820ms unlock ding', () => {
    for (const count of [7, 26, 60, 108]) {
      const sched = computeBaseCampHarvestSchedule(count);
      expect(sched.cardDelaysMs).toHaveLength(count);
      expect(sched.totalFlipMs).toBe(1600);
      expect(sched.unlockDingDelayMs).toBe(1820);
      expect(sched.cardDelaysMs[0]!).toBeGreaterThanOrEqual(1);
      expect(sched.cardDelaysMs[count - 1]!).toBe(1600);
      for (let i = 1; i < count; i += 1) {
        expect(sched.cardDelaysMs[i]!).toBeGreaterThanOrEqual(sched.cardDelaysMs[i - 1]!);
      }
    }
  });

  it('[R1 P1-1] caps oversized cardCount <= 1024 to prevent OOM/hang while keeping monotonic <= 1600ms flip and 1820ms ding', () => {
    for (const huge of [1025, 1e9, Number.MAX_SAFE_INTEGER]) {
      const sched = computeBaseCampHarvestSchedule(huge);
      expect(sched.cardDelaysMs.length).toBeLessThanOrEqual(1024);
      expect(sched.cardDelaysMs.length).toBe(1024);
      expect(sched.totalFlipMs).toBe(1600);
      expect(sched.unlockDingDelayMs).toBe(1820);
      expect(sched.cardDelaysMs[0]!).toBeGreaterThanOrEqual(1);
      expect(sched.cardDelaysMs[sched.cardDelaysMs.length - 1]!).toBe(1600);
      for (let i = 1; i < sched.cardDelaysMs.length; i += 1) {
        expect(sched.cardDelaysMs[i]!).toBeGreaterThanOrEqual(sched.cardDelaysMs[i - 1]!);
      }
    }
  });
});

// =============================================================================
// 2. P0 Bug Fix: 26-Card + 17-Unlock Full Overlay Reveal & Click-to-Skip
// =============================================================================

describe('[P0 Bug] BaseCamp overlay completes 26-card + 17-unlock reveal within 1820ms and supports click-to-skip without duplicate callbacks', () => {
  it('reveals all 26 cards by 1600ms and highlights all 17 unlock pills by 1820ms with exact callback counts', () => {
    vi.useFakeTimers();
    activeEnv = installFakeDom();

    const onCardReveal = vi.fn();
    const onUnlockHighlight = vi.fn();
    const view = makeLargeHarvestView(26, 17);

    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onCardReveal,
      onUnlockHighlight,
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
    });

    try {
      ctrl.update(view, { isPreview: false, reducedMotion: false });

      const cards = activeEnv.container.findAllByClass('nc-basecamp-harvest-card');
      const pills = activeEnv.container.findAllByClass('nc-basecamp-unlock-pill');
      const skipBtn = activeEnv.container.findByClass('nc-basecamp-harvest-skip')!;
      const cardsRow = activeEnv.container.findByClass('nc-basecamp-harvest-cards')!;

      expect(cards).toHaveLength(26);
      expect(pills).toHaveLength(17);
      expect(skipBtn).not.toBeNull();
      expect(skipBtn.hidden).toBe(false);
      expect(cardsRow.classList.contains('nc-basecamp-harvest-cards--revealing')).toBe(true);
      expect(cards.every((c) => c.classList.contains('nc-basecamp-harvest-card--sealed'))).toBe(true);
      expect(pills.every((p) => !p.classList.contains('nc-basecamp-unlock-pill--ding'))).toBe(true);

      // At t = 1600ms: all 26 cards revealed in order, ding still 220ms away
      vi.advanceTimersByTime(1600);
      expect(cards.every((c) => c.classList.contains('nc-basecamp-harvest-card--revealed'))).toBe(true);
      expect(cards.every((c) => !c.classList.contains('nc-basecamp-harvest-card--sealed'))).toBe(true);
      expect(onCardReveal).toHaveBeenCalledTimes(26);
      for (let i = 0; i < 26; i += 1) {
        expect(onCardReveal).toHaveBeenNthCalledWith(i + 1, i, view.lastRun!.newlyBoundBeasts[i]!.speciesId);
      }
      expect(onUnlockHighlight).not.toHaveBeenCalled();
      expect(skipBtn.hidden).toBe(false);

      // At t = 1820ms (+220ms): all 17 unlock pills get --ding and skip button hides
      vi.advanceTimersByTime(220);
      expect(pills.every((p) => p.classList.contains('nc-basecamp-unlock-pill--ding'))).toBe(true);
      expect(onUnlockHighlight).toHaveBeenCalledTimes(1);
      expect(onUnlockHighlight).toHaveBeenCalledWith(17);
      expect(skipBtn.hidden).toBe(true);
      expect(cardsRow.classList.contains('nc-basecamp-harvest-cards--revealing')).toBe(false);

      // No stray timers remain
      vi.advanceTimersByTime(10000);
      expect(onCardReveal).toHaveBeenCalledTimes(26);
      expect(onUnlockHighlight).toHaveBeenCalledTimes(1);
    } finally {
      ctrl.destroy();
    }
  });

  it('click-to-skip on harvestCardsRow mid-animation reveals ONLY remaining sealed cards in order + triggers ding once', () => {
    vi.useFakeTimers();
    activeEnv = installFakeDom();

    const onCardReveal = vi.fn();
    const onUnlockHighlight = vi.fn();
    const view = makeLargeHarvestView(26, 17);

    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onCardReveal,
      onUnlockHighlight,
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
    });

    try {
      ctrl.update(view, { isPreview: false, reducedMotion: false });
      const cards = activeEnv.container.findAllByClass('nc-basecamp-harvest-card');
      const pills = activeEnv.container.findAllByClass('nc-basecamp-unlock-pill');
      const skipBtn = activeEnv.container.findByClass('nc-basecamp-harvest-skip')!;
      const cardsRow = activeEnv.container.findByClass('nc-basecamp-harvest-cards')!;

      // Advance halfway (~500ms): some cards already revealed, majority still sealed
      vi.advanceTimersByTime(500);
      const revealedMidway = onCardReveal.mock.calls.length;
      expect(revealedMidway).toBeGreaterThan(0);
      expect(revealedMidway).toBeLessThan(26);
      expect(onUnlockHighlight).not.toHaveBeenCalled();

      // Click harvestCardsRow to flush remaining reveal immediately
      cardsRow.click();

      expect(cards.every((c) => c.classList.contains('nc-basecamp-harvest-card--revealed'))).toBe(true);
      expect(cards.every((c) => !c.classList.contains('nc-basecamp-harvest-card--sealed'))).toBe(true);
      expect(pills.every((p) => p.classList.contains('nc-basecamp-unlock-pill--ding'))).toBe(true);
      expect(onCardReveal).toHaveBeenCalledTimes(26);
      // Every index 0..25 fired exactly once in ascending order
      const revealedIndices = onCardReveal.mock.calls.map((c) => c[0] as number);
      expect(revealedIndices).toEqual(Array.from({ length: 26 }, (_, i) => i));
      expect(onUnlockHighlight).toHaveBeenCalledTimes(1);
      expect(onUnlockHighlight).toHaveBeenCalledWith(17);
      expect(skipBtn.hidden).toBe(true);
      expect(cardsRow.classList.contains('nc-basecamp-harvest-cards--revealing')).toBe(false);

      // Subsequent clicks and timer ticks must NEVER double-fire callbacks
      cardsRow.click();
      vi.advanceTimersByTime(5000);
      expect(onCardReveal).toHaveBeenCalledTimes(26);
      expect(onUnlockHighlight).toHaveBeenCalledTimes(1);
    } finally {
      ctrl.destroy();
    }
  });

  it('click-to-skip on .nc-basecamp-harvest-skip button flushes remaining reveal cleanly and destroy() leaks zero listeners or canvases', () => {
    vi.useFakeTimers();
    activeEnv = installFakeDom();

    const onCardReveal = vi.fn();
    const onUnlockHighlight = vi.fn();
    const view = makeLargeHarvestView(26, 17);

    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onCardReveal,
      onUnlockHighlight,
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
    });

    const skipBtn = activeEnv.container.findByClass('nc-basecamp-harvest-skip')!;
    const cardsRow = activeEnv.container.findByClass('nc-basecamp-harvest-cards')!;
    const dismissBtn = activeEnv.container.findByClass('nc-basecamp-first-guide-dismiss')!;

    try {
      ctrl.update(view, { isPreview: false, reducedMotion: false });

      vi.advanceTimersByTime(250);
      expect(onCardReveal.mock.calls.length).toBeGreaterThan(0);
      expect(onCardReveal.mock.calls.length).toBeLessThan(26);

      skipBtn.click();
      expect(onCardReveal).toHaveBeenCalledTimes(26);
      expect(onUnlockHighlight).toHaveBeenCalledTimes(1);
      expect(skipBtn.hidden).toBe(true);
    } finally {
      ctrl.destroy();
    }

    expect(activeEnv.windowListeners).toHaveLength(0);
    expect(cardsRow.listeners).toHaveLength(0);
    expect(skipBtn.listeners).toHaveLength(0);
    expect(dismissBtn.listeners).toHaveLength(0);
    expect(activeEnv.pendingRafs.size).toBe(0);
    expect(
      activeEnv.createdCanvases.filter((c) => c.width > 0 || c.height > 0),
      'destroy() must zero every canvas backing store',
    ).toHaveLength(0);
  });

  it('[F-01] caps 1030-card harvest DOM to <= 48 cards + "+982 种新录" overflow chip, bounds Frame-0 canvas draws <= 12 with cancellable rAF batching, coalesces timers, and writes 0 redundant tagEl text', () => {
    vi.useFakeTimers();
    activeEnv = installFakeDom();
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');

    const onCardReveal = vi.fn();
    const onUnlockHighlight = vi.fn();
    const view = makeLargeHarvestView(1030, 2);

    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onCardReveal,
      onUnlockHighlight,
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
    });

    try {
      setTimeoutSpy.mockClear();
      ctrl.update(view, { isPreview: false, reducedMotion: false });

      const cards = activeEnv.container.findAllByClass('nc-basecamp-harvest-card');
      const harvestPortraits = activeEnv.container.findAllByClass('nc-basecamp-harvest-portrait');
      const harvestTags = activeEnv.container.findAllByClass('nc-basecamp-harvest-tag');
      const overflowChip = activeEnv.container.findByClass('nc-basecamp-harvest-overflow');
      const skipBtn = activeEnv.container.findByClass('nc-basecamp-harvest-skip')!;

      // 1. Bounded DOM cards & canvases (48 max) + truthful overflow pill
      expect(cards.length).toBe(48);
      expect(harvestPortraits.length).toBe(48);
      expect(overflowChip).not.toBeNull();
      expect(overflowChip!.textContent).toBe('+982 种新录');

      // 2. Frame-0 synchronous harvest drawCreature calls strictly <= 12; remaining 36 deferred via rAF
      const drawnFrame0 = harvestPortraits.filter((c) => c.canvasDrawCount > 0);
      expect(drawnFrame0.length).toBeLessThanOrEqual(12);
      expect(drawnFrame0.length).toBe(12);
      for (let i = 12; i < harvestPortraits.length; i += 1) {
        expect(harvestPortraits[i]!.canvasDrawCount).toBe(0);
        expect(harvestPortraits[i]!.width).toBe(0);
        expect(harvestPortraits[i]!.height).toBe(0);
        expect(harvestPortraits[i]!.style.width).toBe('36px');
        expect(harvestPortraits[i]!.style.height).toBe('36px');
      }
      expect(activeEnv.pendingRafs.size).toBeGreaterThanOrEqual(1);

      // 3. Advancing 1 rAF draws next batch of <= 12 portraits; flushing all draws all 48
      activeEnv.flushOneRafFrame();
      const drawnFrame1 = harvestPortraits.filter((c) => c.canvasDrawCount > 0);
      expect(drawnFrame1.length - drawnFrame0.length).toBeGreaterThan(0);
      expect(drawnFrame1.length - drawnFrame0.length).toBeLessThanOrEqual(12);
      activeEnv.flushAllRafFrames();
      expect(harvestPortraits.every((c) => c.canvasDrawCount > 0 && c.width > 0)).toBe(true);

      // 4. Coalesced timer fanout strictly bounded (<= 48 setTimeout calls, no 1026-timer storm)
      expect(setTimeoutSpy.mock.calls.length).toBeLessThanOrEqual(48);

      // 5. Zero redundant tagEl.textContent writes during reveal
      for (const tag of harvestTags) {
        tag.resetWrites();
      }

      vi.advanceTimersByTime(1600);
      expect(cards.every((c) => c.classList.contains('nc-basecamp-harvest-card--revealed'))).toBe(true);
      expect(onCardReveal).toHaveBeenCalledTimes(48);
      expect(onCardReveal.mock.calls.map((c) => c[0] as number)).toEqual(
        Array.from({ length: 48 }, (_, i) => i),
      );
      for (const tag of harvestTags) {
        expect(tag.writeCount, `redundant tagEl writes: ${tag.writeOps.join(', ')}`).toBe(0);
      }

      vi.advanceTimersByTime(220);
      expect(onUnlockHighlight).toHaveBeenCalledTimes(1);
      expect(onUnlockHighlight).toHaveBeenCalledWith(2);
      expect(skipBtn.hidden).toBe(true);

      // 6. DPR change also batches harvest portrait redraws (<= 12 on Frame 0, rest via rAF)
      for (const p of harvestPortraits) {
        p.canvasDrawCount = 0;
      }
      activeEnv.win.devicePixelRatio = 2;
      ctrl.update(view, { isPreview: false, reducedMotion: false });
      const redrawnFrame0 = harvestPortraits.filter((c) => c.canvasDrawCount > 0);
      expect(redrawnFrame0.length).toBeLessThanOrEqual(12);
      expect(redrawnFrame0.length).toBe(12);
      expect(activeEnv.pendingRafs.size).toBeGreaterThanOrEqual(1);

      // 7. Closing via update(null) cancels pending rAF and zeroes every harvest canvas
      ctrl.update(null);
      expect(activeEnv.pendingRafs.size).toBe(0);
      expect(
        activeEnv.createdCanvases.filter((c) => c.width > 0 || c.height > 0),
        'update(null) must zero every canvas backing store',
      ).toHaveLength(0);
    } finally {
      ctrl.destroy();
    }
    expect(activeEnv.pendingRafs.size).toBe(0);
    expect(activeEnv.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);
  });

  it('[#9] caps 1000-unlock harvest strip to <= 24 pills + "+976 项解锁" overflow chip, bounds DOM nodes, and fires onUnlockHighlight once with total count', () => {
    vi.useFakeTimers();
    activeEnv = installFakeDom();

    const onCardReveal = vi.fn();
    const onUnlockHighlight = vi.fn();
    const view1000 = makeLargeHarvestView(10, 1000);

    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onCardReveal,
      onUnlockHighlight,
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
    });

    try {
      ctrl.update(view1000, { isPreview: false, reducedMotion: false });

      const unlockStrip = activeEnv.container.findByClass('nc-basecamp-unlock-strip')!;
      const pills = unlockStrip.findAllByClass('nc-basecamp-unlock-pill');
      const overflowChip = unlockStrip.findByClass('nc-basecamp-harvest-overflow');
      const totalUnlockDomNodes = unlockStrip.findAll(() => true).length;

      // 1. Strictly bounded rendered pills (<= 24) + truthful overflow chip (+976 项解锁) + bounded DOM subtree
      expect(pills.length).toBeLessThanOrEqual(24);
      expect(pills.length).toBe(24);
      expect(overflowChip).not.toBeNull();
      expect(overflowChip!.textContent).toBe('+976 项解锁');
      expect(overflowChip!.classList.contains('nc-basecamp-unlock-overflow')).toBe(true);
      assertCleanPlayerCopy(overflowChip!.textContent, 'unlock overflow chip text');
      assertCleanPlayerCopy(overflowChip!.title, 'unlock overflow chip title');
      expect(unlockStrip.children).toHaveLength(25);
      expect(totalUnlockDomNodes).toBeLessThanOrEqual(80);
      expect(pills.every((p) => !p.classList.contains('nc-basecamp-unlock-pill--ding'))).toBe(true);

      // 2. Cards flip by 1600ms, ding fires once at 1820ms with exact total unlock count (1000)
      vi.advanceTimersByTime(1600);
      expect(onCardReveal).toHaveBeenCalledTimes(10);
      expect(onUnlockHighlight).not.toHaveBeenCalled();

      vi.advanceTimersByTime(220);
      expect(unlockStrip.classList.contains('nc-basecamp-unlock-strip--ding')).toBe(true);
      expect(pills.every((p) => p.classList.contains('nc-basecamp-unlock-pill--ding'))).toBe(true);
      expect(onUnlockHighlight).toHaveBeenCalledTimes(1);
      expect(onUnlockHighlight).toHaveBeenCalledWith(1000);

      // 3. Repeated identical update() does not duplicate pills or callbacks
      ctrl.update(view1000, { isPreview: false, reducedMotion: false });
      expect(unlockStrip.findAllByClass('nc-basecamp-unlock-pill')).toHaveLength(24);
      expect(onUnlockHighlight).toHaveBeenCalledTimes(1);

      // 4. Changing total count beyond cap (1000 -> 1001) updates overflow chip & callback cleanly
      onUnlockHighlight.mockClear();
      const view1001 = makeLargeHarvestView(10, 1001);
      ctrl.update(view1001, { isPreview: false, reducedMotion: true });
      expect(unlockStrip.findAllByClass('nc-basecamp-unlock-pill')).toHaveLength(24);
      expect(unlockStrip.findByClass('nc-basecamp-harvest-overflow')?.textContent).toBe('+977 项解锁');
      expect(onUnlockHighlight).toHaveBeenCalledTimes(1);
      expect(onUnlockHighlight).toHaveBeenCalledWith(1001);

      // 5. Exact boundary check: 24 unlocks -> 24 pills & 0 overflow chip; 25 unlocks -> 24 pills & "+1 项解锁"
      onUnlockHighlight.mockClear();
      ctrl.update(makeLargeHarvestView(2, 24), { isPreview: false, reducedMotion: true });
      expect(unlockStrip.findAllByClass('nc-basecamp-unlock-pill')).toHaveLength(24);
      expect(unlockStrip.findByClass('nc-basecamp-harvest-overflow')).toBeNull();
      expect(onUnlockHighlight).toHaveBeenCalledTimes(1);
      expect(onUnlockHighlight).toHaveBeenCalledWith(24);

      onUnlockHighlight.mockClear();
      ctrl.update(makeLargeHarvestView(2, 25), { isPreview: false, reducedMotion: true });
      expect(unlockStrip.findAllByClass('nc-basecamp-unlock-pill')).toHaveLength(24);
      expect(unlockStrip.findByClass('nc-basecamp-harvest-overflow')?.textContent).toBe('+1 项解锁');
      expect(onUnlockHighlight).toHaveBeenCalledTimes(1);
      expect(onUnlockHighlight).toHaveBeenCalledWith(25);
    } finally {
      ctrl.destroy();
    }
  });

  it('[F-01/F-06] handles rAF-unavailable fallback, isPreview large harvest, and destroy() mid-flip timer/rAF/canvas cleanup', () => {
    // 1. rAF unavailable -> draws all rendered harvest cards (<= 48) synchronously without crashing
    activeEnv = installFakeDom({ omitRaf: true });
    const view26 = makeLargeHarvestView(26, 4);
    const syncCtrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onCardReveal: vi.fn(),
      onUnlockHighlight: vi.fn(),
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
    });
    try {
      syncCtrl.update(view26, { isPreview: true, reducedMotion: false });
      const portraits = activeEnv.container.findAllByClass('nc-basecamp-harvest-portrait');
      expect(portraits).toHaveLength(26);
      expect(portraits.every((p) => p.canvasDrawCount > 0 && p.width > 0)).toBe(true);
    } finally {
      syncCtrl.destroy();
    }
    expect(activeEnv.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);
    activeEnv.restore();
    activeEnv = null;

    // 2. isPreview: true with large harvest (26 cards + 17 unlocks) reveals immediately with bounded Frame-0 draws & zero timers
    vi.useFakeTimers();
    activeEnv = installFakeDom();
    const onPreviewReveal = vi.fn();
    const onPreviewUnlock = vi.fn();
    const previewView = makeLargeHarvestView(26, 17);
    const previewCtrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onCardReveal: onPreviewReveal,
      onUnlockHighlight: onPreviewUnlock,
    });
    try {
      previewCtrl.update(previewView, { isPreview: true, reducedMotion: false });
      const cards = activeEnv.container.findAllByClass('nc-basecamp-harvest-card');
      const portraits = activeEnv.container.findAllByClass('nc-basecamp-harvest-portrait');
      const skipBtn = activeEnv.container.findByClass('nc-basecamp-harvest-skip')!;
      expect(cards).toHaveLength(26);
      expect(cards.every((c) => c.classList.contains('nc-basecamp-harvest-card--revealed'))).toBe(true);
      expect(onPreviewReveal).toHaveBeenCalledTimes(26);
      expect(onPreviewUnlock).toHaveBeenCalledTimes(1);
      expect(skipBtn.hidden).toBe(true);
      expect(portraits.filter((p) => p.canvasDrawCount > 0).length).toBeLessThanOrEqual(12);
      activeEnv.flushAllRafFrames();
      expect(portraits.every((p) => p.canvasDrawCount > 0)).toBe(true);
      vi.advanceTimersByTime(5000);
      expect(onPreviewReveal).toHaveBeenCalledTimes(26);
      expect(onPreviewUnlock).toHaveBeenCalledTimes(1);
    } finally {
      previewCtrl.destroy();
    }
    activeEnv.restore();
    activeEnv = null;

    // 3. destroy() mid-flip cancels ALL pending timers & rAFs and zeroes every canvas
    activeEnv = installFakeDom();
    const onMidReveal = vi.fn();
    const onMidUnlock = vi.fn();
    const midCtrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onCardReveal: onMidReveal,
      onUnlockHighlight: onMidUnlock,
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
    });
    let midDestroyed = false;
    try {
      midCtrl.update(previewView, { isPreview: false, reducedMotion: false });
      vi.advanceTimersByTime(300);
      const countBeforeDestroy = onMidReveal.mock.calls.length;
      expect(countBeforeDestroy).toBeGreaterThan(0);
      expect(countBeforeDestroy).toBeLessThan(26);
      expect(onMidUnlock).not.toHaveBeenCalled();
      expect(activeEnv.pendingRafs.size).toBeGreaterThanOrEqual(1);

      midCtrl.destroy();
      midDestroyed = true;
      expect(activeEnv.pendingRafs.size).toBe(0);
      expect(activeEnv.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);

      vi.advanceTimersByTime(10000);
      expect(onMidReveal).toHaveBeenCalledTimes(countBeforeDestroy);
      expect(onMidUnlock).not.toHaveBeenCalled();
    } finally {
      if (!midDestroyed) {
        midCtrl.destroy();
      }
    }
  });

  it('[F-04/F-06] handles 0 cards + N unlocks without flashing skip button, and N cards + 0 unlocks cleanly', () => {
    vi.useFakeTimers();
    activeEnv = installFakeDom();

    const onCardReveal = vi.fn();
    const onUnlockHighlight = vi.fn();
    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onCardReveal,
      onUnlockHighlight,
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
    });

    try {
      // Case A: 0 cards + 3 unlocks -> skip button MUST stay hidden (never flash '跳过翻牌')
      const zeroCardsView = makeLargeHarvestView(0, 3);
      ctrl.update(zeroCardsView, { isPreview: false, reducedMotion: false });
      const skipBtn = activeEnv.container.findByClass('nc-basecamp-harvest-skip')!;
      const cardsRow = activeEnv.container.findByClass('nc-basecamp-harvest-cards')!;
      const pills = activeEnv.container.findAllByClass('nc-basecamp-unlock-pill');

      expect(cardsRow.hidden).toBe(true);
      expect(pills).toHaveLength(3);
      expect(skipBtn.hidden).toBe(true);
      expect(skipBtn.disabled).toBe(true);
      expect(cardsRow.classList.contains('nc-basecamp-harvest-cards--revealing')).toBe(false);

      vi.advanceTimersByTime(220);
      expect(onCardReveal).not.toHaveBeenCalled();
      expect(onUnlockHighlight).toHaveBeenCalledTimes(1);
      expect(onUnlockHighlight).toHaveBeenCalledWith(3);
      expect(pills.every((p) => p.classList.contains('nc-basecamp-unlock-pill--ding'))).toBe(true);
      expect(skipBtn.hidden).toBe(true);

      // Case B: 10 cards + 0 unlocks -> skip button visible during flip, hides immediately at 1600ms, ding never fires
      onCardReveal.mockClear();
      onUnlockHighlight.mockClear();
      const zeroUnlocksView = makeLargeHarvestView(10, 0);
      ctrl.update(zeroUnlocksView, { isPreview: false, reducedMotion: false });
      const tenCards = activeEnv.container.findAllByClass('nc-basecamp-harvest-card');
      expect(tenCards).toHaveLength(10);
      expect(skipBtn.hidden).toBe(false);

      vi.advanceTimersByTime(1600);
      expect(tenCards.every((c) => c.classList.contains('nc-basecamp-harvest-card--revealed'))).toBe(true);
      expect(onCardReveal).toHaveBeenCalledTimes(10);
      expect(onUnlockHighlight).not.toHaveBeenCalled();
      expect(skipBtn.hidden).toBe(true);
      expect(skipBtn.disabled).toBe(true);
    } finally {
      ctrl.destroy();
    }
  });

  it('[F-05] restores modal focus to startBtn (or shell when startBtn is disabled) when skip/dismiss buttons click or auto-hide', () => {
    vi.useFakeTimers();
    activeEnv = installFakeDom();

    const view = makeLargeHarvestView(10, 2);
    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onCardReveal: vi.fn(),
      onUnlockHighlight: vi.fn(),
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
    });

    try {
      ctrl.update(view, { isPreview: false, reducedMotion: false });
      const shell = activeEnv.container.findByClass('nc-basecamp-shell')!;
      const startBtn = activeEnv.container.findByClass('nc-basecamp-start-btn')!;
      const skipBtn = activeEnv.container.findByClass('nc-basecamp-harvest-skip')!;
      const dismissBtn = activeEnv.container.findByClass('nc-basecamp-first-guide-dismiss')!;

      // 1. Focus harvestSkipBtn -> click it -> focus moves to startBtn (never null/body)
      expect(skipBtn.hidden).toBe(false);
      skipBtn.focus();
      expect(activeEnv.doc.activeElement).toBe(skipBtn);
      skipBtn.click();
      expect(skipBtn.hidden).toBe(true);
      expect(activeEnv.doc.activeElement).toBe(startBtn);

      // 2. Focus firstGuideDismissBtn -> click it -> focus moves to startBtn
      expect(dismissBtn.disabled).toBe(false);
      dismissBtn.focus();
      expect(activeEnv.doc.activeElement).toBe(dismissBtn);
      dismissBtn.click();
      expect(activeEnv.doc.activeElement).toBe(startBtn);

      // 3. Focus harvestSkipBtn -> let animation auto-finish at 1820ms -> focus moves to startBtn
      ctrl.update(null);
      ctrl.update(view, { isPreview: false, reducedMotion: false });
      skipBtn.focus();
      expect(activeEnv.doc.activeElement).toBe(skipBtn);
      vi.advanceTimersByTime(1820);
      expect(skipBtn.hidden).toBe(true);
      expect(activeEnv.doc.activeElement).toBe(startBtn);

      // 4. When startBtn is disabled (empty squad), focus falls back to shell on skip & dismiss
      ctrl.update(null);
      const emptySquadView: BaseCampView = { ...view, selectedStarterIds: [] };
      ctrl.update(emptySquadView, { isPreview: false, reducedMotion: false });
      expect(startBtn.disabled).toBe(true);

      skipBtn.focus();
      skipBtn.click();
      expect(activeEnv.doc.activeElement).toBe(shell);

      dismissBtn.focus();
      dismissBtn.click();
      expect(activeEnv.doc.activeElement).toBe(shell);
    } finally {
      ctrl.destroy();
    }
  });

  it('[R1 P2-1][Audit #8/#9(4)] performs zero redundant DOM writes across header, summary, CTAs, filter chips, harvest skip, and first-guide on unchanged update() and intermediate reveal ticks', () => {
    vi.useFakeTimers();
    activeEnv = installFakeDom();

    const view = makeLargeHarvestView(26, 17);
    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onCardReveal: vi.fn(),
      onUnlockHighlight: vi.fn(),
      onToggleStarter: vi.fn(),
      onResetDefaultSquad: vi.fn(),
      onStartRun: vi.fn(),
      onOpenCodex: vi.fn(),
      onOpenChronicle: vi.fn(),
    });

    try {
      // 1. Repeated unchanged update() in reducedMotion: true must do 0 writes on EVERY static/header/filter/CTA/guide node
      ctrl.update(view, { isPreview: false, reducedMotion: true });
      const backdrop = activeEnv.container.findByClass('nc-basecamp-backdrop')!;
      const harvestSection = activeEnv.container.findByClass('nc-basecamp-harvest')!;
      const careerPillEl = activeEnv.container.findByClass('nc-basecamp-career-pill')!;
      const resonanceTextEl = activeEnv.container.findByClass('nc-basecamp-resonance-text')!;
      const resonanceTrack = activeEnv.container.findByClass('nc-basecamp-resonance-track')!;
      const resonanceFill = activeEnv.container.findByClass('nc-basecamp-resonance-fill')!;
      const chronicleBtn = activeEnv.container.findByClass('nc-basecamp-chronicle-btn')!;
      const codexBtn = activeEnv.container.findByClass('nc-basecamp-codex-btn')!;
      const startBtn = activeEnv.container.findByClass('nc-basecamp-start-btn')!;
      const resetBtn = activeEnv.container.findByClass('nc-basecamp-reset-btn')!;
      const rosterSummaryEl = activeEnv.container.findByClass('nc-basecamp-roster-summary')!;
      const filterChips = activeEnv.container.findAllByClass('nc-filter-chip');
      const skipBtn = activeEnv.container.findByClass('nc-basecamp-harvest-skip')!;
      const cardsRow = activeEnv.container.findByClass('nc-basecamp-harvest-cards')!;
      const guideEl = activeEnv.container.findByClass('nc-basecamp-first-guide')!;
      const guideTextEl = activeEnv.container.findByClass('nc-basecamp-first-guide-text')!;
      const dismissBtn = activeEnv.container.findByClass('nc-basecamp-first-guide-dismiss')!;

      expect(filterChips.length).toBe(8); // 3 availability buttons + 5 clan filter chips

      const instrumentedNodes: ReadonlyArray<readonly [string, FakeElement]> = [
        ['backdrop', backdrop],
        ['harvestSection', harvestSection],
        ['careerPillEl', careerPillEl],
        ['resonanceTextEl', resonanceTextEl],
        ['resonanceTrack', resonanceTrack],
        ['resonanceFill', resonanceFill],
        ['chronicleBtn', chronicleBtn],
        ['codexBtn', codexBtn],
        ['startBtn', startBtn],
        ['resetBtn', resetBtn],
        ['rosterSummaryEl', rosterSummaryEl],
        ['skipBtn', skipBtn],
        ['cardsRow', cardsRow],
        ['guideEl', guideEl],
        ['guideTextEl', guideTextEl],
        ['dismissBtn', dismissBtn],
        ...filterChips.map(
          (chip) =>
            [`filterChip(${chip.dataset.filterKind}:${chip.dataset.filterValue})`, chip] as const,
        ),
      ];
      for (const [, el] of instrumentedNodes) {
        el.resetWrites();
      }

      ctrl.update(view, { isPreview: false, reducedMotion: true });
      ctrl.update(view, { isPreview: false, reducedMotion: true });

      for (const [label, el] of instrumentedNodes) {
        expect(el.writeCount, `${label} writes: ${el.writeOps.join(', ')}`).toBe(0);
      }

      // 2. Live reveal intermediate ticks (pending stays true) must do 0 writes on skipBtn & cardsRow
      ctrl.update(null);
      ctrl.update(view, { isPreview: false, reducedMotion: false });
      expect(skipBtn.hidden).toBe(false);
      skipBtn.resetWrites();
      cardsRow.resetWrites();

      // Advance through all 26 card flips (ding still pending -> pending remains true throughout!)
      vi.advanceTimersByTime(1600);
      expect(skipBtn.writeCount, `intermediate tick skipBtn writes: ${skipBtn.writeOps.join(', ')}`).toBe(0);
      expect(cardsRow.writeCount, `intermediate tick cardsRow writes: ${cardsRow.writeOps.join(', ')}`).toBe(0);

      // Final ding tick transitions pending true -> false exactly once
      vi.advanceTimersByTime(220);
      expect(skipBtn.hidden).toBe(true);
      expect(skipBtn.disabled).toBe(true);
      expect(skipBtn.writeCount).toBe(2); // hidden=true, disabled=true
      expect(cardsRow.writeCount).toBe(2); // className remove revealing, title=''

      // 3. Repeated idempotent update() with lastRun: null must do 0 DOM writes & 0 replaceChildren on harvest containers
      const unlockStripEl = activeEnv.container.findByClass('nc-basecamp-unlock-strip')!;
      const noHarvestView = makeEarlyRunView({ runsAttempted: 0, lastRun: null });
      ctrl.update(noHarvestView, { isPreview: false, reducedMotion: true });
      const cardsReplaceSpy = vi.spyOn(cardsRow, 'replaceChildren');
      const unlockReplaceSpy = vi.spyOn(unlockStripEl, 'replaceChildren');
      harvestSection.resetWrites();
      cardsRow.resetWrites();
      unlockStripEl.resetWrites();
      skipBtn.resetWrites();

      ctrl.update(noHarvestView, { isPreview: false, reducedMotion: true });
      ctrl.update(noHarvestView, { isPreview: false, reducedMotion: true });

      expect(harvestSection.writeCount, `lastRun:null harvestSection writes: ${harvestSection.writeOps.join(', ')}`).toBe(0);
      expect(cardsRow.writeCount, `lastRun:null cardsRow writes: ${cardsRow.writeOps.join(', ')}`).toBe(0);
      expect(unlockStripEl.writeCount, `lastRun:null unlockStripEl writes: ${unlockStripEl.writeOps.join(', ')}`).toBe(0);
      expect(skipBtn.writeCount, `lastRun:null skipBtn writes: ${skipBtn.writeOps.join(', ')}`).toBe(0);
      expect(cardsReplaceSpy).toHaveBeenCalledTimes(0);
      expect(unlockReplaceSpy).toHaveBeenCalledTimes(0);
      cardsReplaceSpy.mockRestore();
      unlockReplaceSpy.mockRestore();
    } finally {
      ctrl.destroy();
    }
  });

  it('[R1 P2-2] handles reducedMotion toggling true mid-flip and update(null)+reopen mid-flip cleanly without duplicate or stale callbacks', () => {
    vi.useFakeTimers();
    activeEnv = installFakeDom();

    const onCardReveal = vi.fn();
    const onUnlockHighlight = vi.fn();
    const view = makeLargeHarvestView(26, 17);

    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onCardReveal,
      onUnlockHighlight,
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
    });

    try {
      // (b) reducedMotion toggles true mid-flip -> finishes remaining cards & ding once without duplicates
      ctrl.update(view, { isPreview: false, reducedMotion: false });
      const skipBtn = activeEnv.container.findByClass('nc-basecamp-harvest-skip')!;
      vi.advanceTimersByTime(500);
      const midCount = onCardReveal.mock.calls.length;
      expect(midCount).toBeGreaterThan(0);
      expect(midCount).toBeLessThan(26);
      expect(onUnlockHighlight).not.toHaveBeenCalled();

      ctrl.update(view, { isPreview: false, reducedMotion: true });
      const cards = activeEnv.container.findAllByClass('nc-basecamp-harvest-card');
      const pills = activeEnv.container.findAllByClass('nc-basecamp-unlock-pill');
      expect(cards.every((c) => c.classList.contains('nc-basecamp-harvest-card--revealed'))).toBe(true);
      expect(pills.every((p) => p.classList.contains('nc-basecamp-unlock-pill--ding'))).toBe(true);
      expect(onCardReveal).toHaveBeenCalledTimes(26);
      expect(onCardReveal.mock.calls.map((c) => c[0] as number)).toEqual(
        Array.from({ length: 26 }, (_, i) => i),
      );
      expect(onUnlockHighlight).toHaveBeenCalledTimes(1);
      expect(onUnlockHighlight).toHaveBeenCalledWith(17);
      expect(skipBtn.hidden).toBe(true);

      // No duplicate callbacks on subsequent timers or repeated reducedMotion update()
      vi.advanceTimersByTime(5000);
      ctrl.update(view, { isPreview: false, reducedMotion: true });
      expect(onCardReveal).toHaveBeenCalledTimes(26);
      expect(onUnlockHighlight).toHaveBeenCalledTimes(1);

      // (c) update(null) mid-flip + reopen cleanly restarts without stale timer fire
      ctrl.update(null);
      onCardReveal.mockClear();
      onUnlockHighlight.mockClear();

      ctrl.update(view, { isPreview: false, reducedMotion: false });
      vi.advanceTimersByTime(400);
      expect(onCardReveal.mock.calls.length).toBeGreaterThan(0);
      expect(onCardReveal.mock.calls.length).toBeLessThan(26);

      ctrl.update(null);
      onCardReveal.mockClear();
      onUnlockHighlight.mockClear();

      // Stale timers from aborted flip must NEVER fire while closed
      vi.advanceTimersByTime(5000);
      expect(onCardReveal).not.toHaveBeenCalled();
      expect(onUnlockHighlight).not.toHaveBeenCalled();

      // Reopen cleanly starts fresh reveal from 0..25 + ding
      ctrl.update(view, { isPreview: false, reducedMotion: false });
      const reopenedCards = activeEnv.container.findAllByClass('nc-basecamp-harvest-card');
      expect(reopenedCards.every((c) => c.classList.contains('nc-basecamp-harvest-card--sealed'))).toBe(true);
      expect(skipBtn.hidden).toBe(false);

      vi.advanceTimersByTime(1820);
      expect(reopenedCards.every((c) => c.classList.contains('nc-basecamp-harvest-card--revealed'))).toBe(true);
      expect(onCardReveal).toHaveBeenCalledTimes(26);
      expect(onCardReveal.mock.calls.map((c) => c[0] as number)).toEqual(
        Array.from({ length: 26 }, (_, i) => i),
      );
      expect(onUnlockHighlight).toHaveBeenCalledTimes(1);
      expect(onUnlockHighlight).toHaveBeenCalledWith(17);
      expect(skipBtn.hidden).toBe(true);
    } finally {
      ctrl.destroy();
    }
  });
});

// =============================================================================
// 3. M3-2: First-Return Base Camp Contextual Guidance Strip
// =============================================================================

describe('[M3-2] resolveBaseCampOnboardingGuide & .nc-basecamp-first-guide contextual guidance', () => {
  it('resolves accurate, clean contextual copy for every onboarding state and returns null for veterans', () => {
    // 1. Fresh pre-Run 1 visit (runsAttempted = 0, lastRun = null)
    const freshView = makeEarlyRunView({ runsAttempted: 0, lastRun: null });
    const freshCopy = resolveBaseCampOnboardingGuide(freshView);
    expect(freshCopy).toBe(
      '出征前可调整 [1][2][3] 首发阵容（[1] 号位为开场主战）；整备完毕按 [Enter] 提灯进入第 1 层。',
    );
    assertCleanPlayerCopy(freshCopy!, 'fresh 0-run guide');

    // 2. First return with 0 newly bound beasts (and codexBoundCount = 0, default squad has corrode_moss in slot 2)
    const zeroPactLastRun: BaseCampLastRunView = {
      outcome: 'defeat',
      floorReached: 1,
      maxFloor: 5,
      battlesWon: 2,
      relicsCollected: 0,
      newlyBoundBeasts: [],
      codexBoundBefore: 0,
      codexBoundAfter: 0,
      codexTotal: CONTENT_PACK.species.length,
      bonusPctAfter: 0,
      bonusDeltaLabel: null,
      unlockNotices: [],
    };
    const zeroPactView = makeEarlyRunView({ runsAttempted: 1, lastRun: zeroPactLastRun });
    const zeroPactCopy = resolveBaseCampOnboardingGuide(zeroPactView);
    expect(zeroPactCopy).toContain('初归灯台');
    expect(zeroPactCopy).toContain('下局切 [2] 苔蚀兽叠虚弱再按 [P] 结契');
    expect(zeroPactCopy).not.toContain('兽谱共鸣已永久生效');
    assertCleanPlayerCopy(zeroPactCopy!, 'first-return 0-pact guide');

    // 2b. [F-04 / #8] corrode_moss promoted to Lead Slot [1], placed in Slot [3], swapped out of squad, and Run 2 zero-bound return ("再归灯台")
    const mossSlot1View = makeEarlyRunView({
      runsAttempted: 1,
      lastRun: zeroPactLastRun,
      selectedStarterIds: ['corrode_moss', 'echo_eave', 'ember_candle'],
    });
    const mossSlot1Copy = resolveBaseCampOnboardingGuide(mossSlot1View)!;
    expect(mossSlot1Copy).toContain('初归灯台');
    expect(mossSlot1Copy).toContain('下局由 [1] 苔蚀兽直接叠虚弱再按 [P] 结契');
    expect(mossSlot1Copy).not.toContain('切 [1]');
    expect(mossSlot1Copy).not.toContain('[2] 苔蚀兽');
    assertCleanPlayerCopy(mossSlot1Copy, 'moss slot 1 guide');

    const mossSlot3View = makeEarlyRunView({
      runsAttempted: 1,
      lastRun: zeroPactLastRun,
      selectedStarterIds: ['echo_eave', 'ember_candle', 'corrode_moss'],
    });
    const mossSlot3Copy = resolveBaseCampOnboardingGuide(mossSlot3View)!;
    expect(mossSlot3Copy).toContain('初归灯台');
    expect(mossSlot3Copy).toContain('下局切 [3] 苔蚀兽叠虚弱再按 [P] 结契');
    expect(mossSlot3Copy).not.toContain('[1] 苔蚀兽');
    expect(mossSlot3Copy).not.toContain('[2] 苔蚀兽');
    assertCleanPlayerCopy(mossSlot3Copy, 'moss slot 3 guide');

    const noMossView = makeEarlyRunView({
      runsAttempted: 1,
      lastRun: zeroPactLastRun,
      selectedStarterIds: ['echo_eave', 'ember_candle'],
    });
    const noMossCopy = resolveBaseCampOnboardingGuide(noMossView)!;
    expect(noMossCopy).toContain('下局先叠虚弱再按 [P] 结契');
    expect(noMossCopy).not.toContain('苔蚀兽');
    assertCleanPlayerCopy(noMossCopy, 'no moss neutral guide');

    const run2ZeroPactView = makeEarlyRunView({
      runsAttempted: 2,
      lastRun: {
        ...zeroPactLastRun,
        newlyBoundBeasts: [null as unknown as NewlyBoundBeastView, undefined as unknown as NewlyBoundBeastView],
      },
      boundSpeciesIds: ['echo_eave'],
    });
    const run2ZeroPactCopy = resolveBaseCampOnboardingGuide(run2ZeroPactView)!;
    expect(run2ZeroPactCopy).toContain('再归灯台');
    expect(run2ZeroPactCopy).not.toContain('初归灯台');
    assertCleanPlayerCopy(run2ZeroPactCopy, 'run2 zero-pact sparse array guide');

    // 2c. [F-04] runsAttempted = 1/2 with codexBoundCount = 0 and null lastRun must NOT falsely claim "兽谱共鸣已永久生效"
    const run2NoCodexView = makeEarlyRunView({ runsAttempted: 2, lastRun: null });
    const run2NoCodexCopy = resolveBaseCampOnboardingGuide(run2NoCodexView)!;
    expect(run2NoCodexCopy).toContain('再归灯台');
    expect(run2NoCodexCopy).not.toContain('初归灯台');
    expect(run2NoCodexCopy).not.toContain('兽谱共鸣已永久生效');
    expect(run2NoCodexCopy).toContain('[P]');
    assertCleanPlayerCopy(run2NoCodexCopy, 'run2 zero-codex honest guide');

    // 3. First return with a newly unlocked starter (`seal_stele`, unselected)
    const unlockedStarterLastRun: BaseCampLastRunView = {
      outcome: 'defeat',
      floorReached: 2,
      maxFloor: 5,
      battlesWon: 5,
      relicsCollected: 1,
      newlyBoundBeasts: [{ speciesId: 'seal_stele', name: '碑印兽', clan: 'seal', element: 'earth' }],
      codexBoundBefore: 0,
      codexBoundAfter: 1,
      codexTotal: CONTENT_PACK.species.length,
      bonusPctAfter: 0.1,
      bonusDeltaLabel: '+0.1%',
      unlockNotices: [
        {
          id: 'starter_seal_stele',
          kind: 'starter',
          title: '✦ 碑印兽',
          detail: '已解锁可编入阵容',
          speciesId: 'seal_stele',
        },
      ],
    };
    const unlockedView = makeEarlyRunView({
      runsAttempted: 1,
      lastRun: unlockedStarterLastRun,
      boundSpeciesIds: ['seal_stele'],
    });
    const unlockedCopy = resolveBaseCampOnboardingGuide(unlockedView);
    expect(unlockedCopy).toBe(
      '✦ 新首发已解锁：点击右侧带「✦ 新解锁」标记的夜兽即可换入左侧 [1][2][3] 出征阵容，点「设为主战」定为开场主战。',
    );
    assertCleanPlayerCopy(unlockedCopy!, 'just-unlocked starter guide');

    // 4. First/second return where codex grew (or newly unlocked starter is already selected)
    const codexGrewView = makeEarlyRunView({
      runsAttempted: 2,
      lastRun: unlockedStarterLastRun,
      boundSpeciesIds: ['seal_stele'],
      selectedStarterIds: ['seal_stele', 'corrode_moss', 'ember_candle'],
    });
    const codexGrewCopy = resolveBaseCampOnboardingGuide(codexGrewView);
    expect(codexGrewCopy).toBe(
      '兽谱共鸣已永久生效（下局全员受益）！右侧可查看新夜兽解锁进度或点击换阵，整备就绪后按 [Enter] 再潜第 1 层。',
    );
    assertCleanPlayerCopy(codexGrewCopy!, 'codex-grew guide');

    // 5. Veteran (runsAttempted >= 3) returns null
    const veteranView = makeEarlyRunView({
      runsAttempted: 3,
      lastRun: unlockedStarterLastRun,
      boundSpeciesIds: ['seal_stele'],
    });
    expect(resolveBaseCampOnboardingGuide(veteranView)).toBeNull();
    expect(resolveBaseCampOnboardingGuide(createPreviewBaseCampView())).toBeNull();
  });

  it('[R1 P1-2 / F-02] guards null/undefined/array/primitive view, non-finite runsAttempted, malformed starters, sparse harvest/unlock arrays in BOTH resolveBaseCampOnboardingGuide and ctrl.update()', () => {
    expect(resolveBaseCampOnboardingGuide(null as unknown as BaseCampView)).toBeNull();
    expect(resolveBaseCampOnboardingGuide(undefined as unknown as BaseCampView)).toBeNull();
    expect(resolveBaseCampOnboardingGuide([] as unknown as BaseCampView)).toBeNull();
    expect(resolveBaseCampOnboardingGuide('bad' as unknown as BaseCampView)).toBeNull();
    expect(resolveBaseCampOnboardingGuide(42 as unknown as BaseCampView)).toBeNull();

    const base = makeEarlyRunView({ runsAttempted: 0, lastRun: null });
    for (const runs of [Number.NaN, -1, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const guide = resolveBaseCampOnboardingGuide({
        ...base,
        runsAttempted: runs,
        lastRun: undefined as unknown as BaseCampLastRunView | null,
      });
      expect(guide).toBe(
        '出征前可调整 [1][2][3] 首发阵容（[1] 号位为开场主战）；整备完毕按 [Enter] 提灯进入第 1 层。',
      );
    }

    // Sparse starters array containing null + a malformed locked starter flagged unlockedJustNow: true
    // MUST NOT advertise "✦ 新首发已解锁" and MUST NOT claim resonance when codexBoundCount = 0!
    const lockedSample = base.starters.find((s) => s.state === 'locked')!;
    const malformedStarterView: BaseCampView = {
      ...base,
      runsAttempted: 1,
      lastRun: undefined as unknown as BaseCampLastRunView | null,
      selectedStarterIds: null as unknown as readonly string[],
      starters: [
        null as unknown as BaseCampView['starters'][number],
        { ...lockedSample, state: 'locked', unlockedJustNow: true },
      ],
    };
    const fallbackGuide = resolveBaseCampOnboardingGuide(malformedStarterView)!;
    expect(fallbackGuide).toContain('初归灯台');
    expect(fallbackGuide).not.toContain('新首发已解锁');
    expect(fallbackGuide).not.toContain('兽谱共鸣已永久生效');
    expect(fallbackGuide).toContain('下局先叠虚弱再按 [P] 结契');
    assertCleanPlayerCopy(fallbackGuide, 'malformedStarterView honest guide');

    // Feed all malformed/sparse snapshots directly into ctrl.update(...) -> ZERO TypeError throws!
    activeEnv = installFakeDom();
    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
      onCardReveal: vi.fn(),
      onUnlockHighlight: vi.fn(),
    });
    try {
      expect(() => ctrl.update(undefined as unknown as BaseCampView)).not.toThrow();
      expect(ctrl.isOpen()).toBe(false);
      expect(() => ctrl.update([] as unknown as BaseCampView)).not.toThrow();
      expect(ctrl.isOpen()).toBe(false);
      expect(() => ctrl.update('bad' as unknown as BaseCampView)).not.toThrow();
      expect(ctrl.isOpen()).toBe(false);

      expect(() => ctrl.update(malformedStarterView, { isPreview: false, reducedMotion: true })).not.toThrow();
      expect(ctrl.isOpen()).toBe(true);

      const validBeast: NewlyBoundBeastView = {
        speciesId: 'seal_stele',
        name: '碑印兽',
        clan: 'seal',
        element: 'earth',
      };
      const sparseHarvestView: BaseCampView = {
        ...base,
        runsAttempted: 1,
        codexBoundCount: 1,
        lastRun: {
          outcome: 'victory',
          floorReached: 3,
          maxFloor: 5,
          battlesWon: 9,
          relicsCollected: 2,
          newlyBoundBeasts: [
            null as unknown as NewlyBoundBeastView,
            undefined as unknown as NewlyBoundBeastView,
            validBeast,
          ],
          codexBoundBefore: 0,
          codexBoundAfter: 1,
          codexTotal: CONTENT_PACK.species.length,
          bonusPctAfter: 0.2,
          bonusDeltaLabel: 123 as unknown as string,
          unlockNotices: [
            null as unknown as BaseCampUnlockNoticeView,
            {
              id: 'u_sparse',
              kind: 'starter',
              title: '✦ 碑印兽',
              detail: 456 as unknown as string,
              speciesId: 'seal_stele',
            },
          ],
        },
      };
      expect(() => ctrl.update(sparseHarvestView, { isPreview: false, reducedMotion: true })).not.toThrow();
      expect(activeEnv.container.findAllByClass('nc-basecamp-harvest-card')).toHaveLength(1);
      expect(activeEnv.container.findAllByClass('nc-basecamp-unlock-pill')).toHaveLength(1);
      // Sparse newlyBoundBeasts with 1 valid beast + codexBoundCount = 1 is NOT zero-newly-bound
      const sparseGuide = resolveBaseCampOnboardingGuide(sparseHarvestView);
      expect(sparseGuide).toContain('兽谱共鸣已永久生效');

      // Non-array starters/selectedStarterIds/newlyBoundBeasts/unlockNotices + NaN/Infinity metrics
      const extremeMalformedView: BaseCampView = {
        ...base,
        runsAttempted: Number.NaN,
        codexBoundCount: Number.POSITIVE_INFINITY,
        codexTotalSpecies: Number.NaN,
        globalBonusPct: Number.NaN,
        globalBonusSummary: null as unknown as string,
        maxPartySize: Number.NaN,
        starters: null as unknown as BaseCampView['starters'],
        selectedStarterIds: 'not-an-array' as unknown as readonly string[],
        startingRelicOptions: [null as unknown as NonNullable<BaseCampView['startingRelicOptions']>[number]],
        difficultyOptions: [null as unknown as NonNullable<BaseCampView['difficultyOptions']>[number]],
        lastRun: {
          outcome: 'defeat',
          floorReached: Number.NaN,
          maxFloor: Number.POSITIVE_INFINITY,
          battlesWon: Number.NaN,
          relicsCollected: Number.NaN,
          newlyBoundBeasts: null as unknown as readonly NewlyBoundBeastView[],
          codexBoundBefore: Number.NaN,
          codexBoundAfter: Number.NaN,
          codexTotal: Number.NaN,
          bonusPctAfter: Number.NaN,
          bonusDeltaLabel: null,
          unlockNotices: null as unknown as readonly BaseCampUnlockNoticeView[],
        },
      };
      expect(() => ctrl.update(extremeMalformedView, { isPreview: false, reducedMotion: true })).not.toThrow();
      expect(ctrl.isOpen()).toBe(true);

      // Malformed view closes cleanly and releases canvases
      expect(() => ctrl.update(undefined as unknown as BaseCampView)).not.toThrow();
      expect(ctrl.isOpen()).toBe(false);
      expect(activeEnv.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);
    } finally {
      ctrl.destroy();
    }
  });

  it('[R1 P2-2] keeps firstGuideDismissBtn disabled whenever hidden and ignores programmatic clicks while closed or hidden', () => {
    activeEnv = installFakeDom();
    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
    });

    try {
      const guideEl = activeEnv.container.findByClass('nc-basecamp-first-guide')!;
      const dismissBtn = activeEnv.container.findByClass('nc-basecamp-first-guide-dismiss')!;

      // Immediately after mount (closed & hidden): button must be disabled
      expect(guideEl.hidden).toBe(true);
      expect(dismissBtn.disabled).toBe(true);

      // Programmatic click while closed must NOT suppress guide on next open
      dismissBtn.dispatchClickRaw();

      const run1View = makeEarlyRunView({ runsAttempted: 1, lastRun: null });
      ctrl.update(run1View, { isPreview: false, reducedMotion: true });
      expect(guideEl.hidden).toBe(false);
      expect(dismissBtn.disabled).toBe(false);

      // Preview mode hides guide & disables dismiss button; raw click while hidden must NOT dismiss
      ctrl.update(run1View, { isPreview: true, reducedMotion: true });
      expect(guideEl.hidden).toBe(true);
      expect(dismissBtn.disabled).toBe(true);
      dismissBtn.dispatchClickRaw();

      // Returning to live mode still shows guide cleanly
      ctrl.update(run1View, { isPreview: false, reducedMotion: true });
      expect(guideEl.hidden).toBe(false);
      expect(dismissBtn.disabled).toBe(false);

      // Legitimate click while open & visible hides guide and disables dismiss button
      dismissBtn.click();
      expect(guideEl.hidden).toBe(true);
      expect(dismissBtn.disabled).toBe(true);

      // Closing via update(null) keeps button disabled
      ctrl.update(null);
      expect(guideEl.hidden).toBe(true);
      expect(dismissBtn.disabled).toBe(true);
    } finally {
      ctrl.destroy();
    }

    const dismissBtnAfterDestroy = activeEnv.container.findByClass('nc-basecamp-first-guide-dismiss');
    expect(dismissBtnAfterDestroy).toBeNull();
  });

  it('renders .nc-basecamp-first-guide for early runs, hides on preview/veteran/dismiss, and resets dismiss cleanly on close & destroy', () => {
    activeEnv = installFakeDom();
    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
    });

    try {
      const guideEl = activeEnv.container.findByClass('nc-basecamp-first-guide')!;
      const guideTextEl = activeEnv.container.findByClass('nc-basecamp-first-guide-text')!;
      const dismissBtn = activeEnv.container.findByClass('nc-basecamp-first-guide-dismiss')!;

      expect(guideEl).not.toBeNull();
      expect(guideEl.hidden).toBe(true);

      // Early Run 1 return -> visible with expected text
      const run1View = makeEarlyRunView({
        runsAttempted: 1,
        lastRun: {
          outcome: 'defeat',
          floorReached: 1,
          maxFloor: 5,
          battlesWon: 1,
          relicsCollected: 0,
          newlyBoundBeasts: [],
          codexBoundBefore: 0,
          codexBoundAfter: 0,
          codexTotal: CONTENT_PACK.species.length,
          bonusPctAfter: 0,
          bonusDeltaLabel: null,
          unlockNotices: [],
        },
      });
      ctrl.update(run1View, { isPreview: false, reducedMotion: true });
      expect(guideEl.hidden).toBe(false);
      expect(guideTextEl.textContent).toContain('初归灯台');
      expect(dismissBtn.textContent).toBe('知道了');

      // Preview mode hides the guide even when runsAttempted <= 2
      ctrl.update(run1View, { isPreview: true, reducedMotion: true });
      expect(guideEl.hidden).toBe(true);

      // Live mode shows it again; clicking [知道了] dismisses it and keeps it hidden across updates
      ctrl.update(run1View, { isPreview: false, reducedMotion: true });
      expect(guideEl.hidden).toBe(false);
      dismissBtn.click();
      expect(guideEl.hidden).toBe(true);

      ctrl.update({ ...run1View, selectedStarterIds: ['echo_eave', 'corrode_moss'] }, {
        isPreview: false,
        reducedMotion: true,
      });
      expect(guideEl.hidden).toBe(true);

      // Closing Base Camp (update(null)) resets dismiss state for next return (e.g. Run 2)
      ctrl.update(null);
      const run2ZeroCodex = buildLiveBaseCampView({
        content: CONTENT_PACK,
        meta: {
          ...createDefaultMetaProgress(CONTENT_PACK),
          runsAttempted: 2,
          bestFloor: 2,
        },
      });
      ctrl.update(run2ZeroCodex, { isPreview: false, reducedMotion: true });
      expect(guideEl.hidden).toBe(false);
      expect(guideTextEl.textContent).toContain('再归灯台');
      expect(guideTextEl.textContent).not.toContain('兽谱共鸣已永久生效');

      // When codexBoundCount > 0 on Run 2 return, truthfully confirms permanent Codex resonance
      const run2WithCodex = makeEarlyRunView({
        runsAttempted: 2,
        lastRun: null,
        boundSpeciesIds: ['seal_stele'],
        selectedStarterIds: ['seal_stele', 'corrode_moss', 'ember_candle'],
      });
      ctrl.update(run2WithCodex, { isPreview: false, reducedMotion: true });
      expect(guideEl.hidden).toBe(false);
      expect(guideTextEl.textContent).toContain('兽谱共鸣已永久生效');

      // Veteran (runsAttempted = 3) automatically hides the guide
      const vetView = makeEarlyRunView({ runsAttempted: 3, lastRun: null });
      ctrl.update(vetView, { isPreview: false, reducedMotion: true });
      expect(guideEl.hidden).toBe(true);
    } finally {
      ctrl.destroy();
    }

    // Post-destroy cleanup verification
    expect(activeEnv.container.findByClass('nc-basecamp-first-guide')).toBeNull();
    expect(activeEnv.windowListeners).toHaveLength(0);
    expect(activeEnv.pendingRafs.size).toBe(0);
    expect(activeEnv.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);
  });

  it('[Audit #7][P1] keeps squad, onboarding guide, roster hints, quick-swap, startBtn, and Enter strictly synced on stale, empty-live, duplicated, and >maxParty selectedStarterIds', () => {
    activeEnv = installFakeDom();
    const onStartRun = vi.fn();
    const onSwapStarter = vi.fn();
    const onToggleStarter = vi.fn();

    const base = makeEarlyRunView({
      runsAttempted: 1,
      lastRun: {
        outcome: 'defeat',
        floorReached: 1,
        maxFloor: 5,
        battlesWon: 1,
        relicsCollected: 0,
        newlyBoundBeasts: [],
        codexBoundBefore: 0,
        codexBoundAfter: 0,
        codexTotal: CONTENT_PACK.species.length,
        bonusPctAfter: 0,
        bonusDeltaLabel: null,
        unlockNotices: [],
      },
      unlockedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle', 'echo_knell', 'seal_stele'],
    });
    const echoStarter = base.starters.find((s) => s.speciesId === 'echo_eave')!;
    const mossStarter = base.starters.find((s) => s.speciesId === 'corrode_moss')!;
    const emberStarter = base.starters.find((s) => s.speciesId === 'ember_candle')!;
    const knellStarter = base.starters.find((s) => s.speciesId === 'echo_knell')!;
    const steleStarter = base.starters.find((s) => s.speciesId === 'seal_stele')!;

    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onStartRun,
      onSwapStarter,
      onToggleStarter,
    });

    try {
      // (a) Stale removed ID at slot 0: live starters = [echo_eave, corrode_moss, ember_candle]
      const staleLeadView: BaseCampView = {
        ...base,
        maxPartySize: 3,
        selectedStarterIds: ['stale_removed_id', 'corrode_moss', 'ember_candle'],
        starters: [
          { ...echoStarter, state: 'unlocked', selectedSlotNumber: null },
          { ...mossStarter, state: 'selected', selectedSlotNumber: 2 },
          { ...emberStarter, state: 'selected', selectedSlotNumber: 3 },
        ],
        unlockedCount: 3,
        lockedCount: 0,
      };

      const staleLeadGuide = resolveBaseCampOnboardingGuide(staleLeadView);
      expect(staleLeadGuide).toContain('由 [1] 苔蚀兽直接叠虚弱');
      expect(staleLeadGuide).not.toContain('切 [2]');

      ctrl.update(staleLeadView, { isPreview: false, reducedMotion: true });
      const squadCountEl = activeEnv.container.findByClass('nc-basecamp-squad-count')!;
      const filledSlots = activeEnv.container.findAllByClass('nc-basecamp-slot--filled');
      const emptySlots = activeEnv.container.findAllByClass('nc-basecamp-slot--empty');
      const guideTextEl = activeEnv.container.findByClass('nc-basecamp-first-guide-text')!;
      const startBtn = activeEnv.container.findByClass('nc-basecamp-start-btn')!;

      expect(squadCountEl.textContent).toBe('2/3');
      expect(filledSlots).toHaveLength(2);
      expect(filledSlots[0]!.dataset.speciesId).toBe('corrode_moss');
      expect(filledSlots[0]!.textContent).toContain('苔蚀兽');
      expect(filledSlots[1]!.dataset.speciesId).toBe('ember_candle');
      expect(emptySlots).toHaveLength(1);
      expect(guideTextEl.textContent).toContain('由 [1] 苔蚀兽直接叠虚弱');
      expect(guideTextEl.textContent).not.toContain('切 [2]');

      const echoCardA = activeEnv.container
        .findAllByClass('nc-starter-card')
        .find((c) => c.dataset.speciesId === 'echo_eave')!;
      expect(echoCardA.textContent).toContain('点击入队');
      expect(echoCardA.textContent).not.toContain('点击替换 [3]');
      expect(echoCardA.dataset.quickSwap).toBeUndefined();

      const mossCardA = activeEnv.container
        .findAllByClass('nc-starter-card')
        .find((c) => c.dataset.speciesId === 'corrode_moss')!;
      expect(mossCardA.findByClass('nc-starter-badge')!.textContent).toBe('[1] 主战');

      onStartRun.mockClear();
      startBtn.click();
      expect(onStartRun).toHaveBeenCalledTimes(1);
      expect(onStartRun).toHaveBeenCalledWith(['corrode_moss', 'ember_candle']);

      onStartRun.mockClear();
      activeEnv.doc.activeElement = null;
      activeEnv.dispatchWindowKeyDown({ key: 'Enter', code: 'Enter' });
      expect(onStartRun).toHaveBeenCalledTimes(1);
      expect(onStartRun).toHaveBeenCalledWith(['corrode_moss', 'ember_candle']);

      // (b) Only stale ID -> 0 visible squad members: startBtn disabled and click/Enter MUST NOT invoke onStartRun
      const staleOnlyView: BaseCampView = {
        ...base,
        maxPartySize: 3,
        selectedStarterIds: ['stale_removed_id'],
        starters: [
          { ...echoStarter, state: 'unlocked', selectedSlotNumber: null },
          { ...mossStarter, state: 'unlocked', selectedSlotNumber: null },
          { ...emberStarter, state: 'unlocked', selectedSlotNumber: null },
        ],
        unlockedCount: 3,
        lockedCount: 0,
      };
      ctrl.update(staleOnlyView, { isPreview: false, reducedMotion: true });
      expect(squadCountEl.textContent).toBe('0/3');
      expect(activeEnv.container.findAllByClass('nc-basecamp-slot--filled')).toHaveLength(0);
      expect(startBtn.disabled).toBe(true);
      expect(startBtn.textContent).toBe('请先编入至少 1 只夜兽');

      onStartRun.mockClear();
      startBtn.click();
      startBtn.dispatchClickRaw();
      activeEnv.doc.activeElement = null;
      activeEnv.dispatchWindowKeyDown({ key: 'Enter', code: 'Enter' });
      expect(onStartRun).not.toHaveBeenCalled();

      // (c) Overflow > maxPartySize (4 live IDs when maxPartySize = 3): roster & onCardClick operate on visible slot [3] ('ember_candle'), NOT 'extra_4th'
      const extra4thStarter = {
        ...steleStarter,
        speciesId: 'extra_4th',
        name: '幽外四号',
        state: 'unlocked' as const,
        selectedSlotNumber: null,
      };
      const overflowView: BaseCampView = {
        ...base,
        maxPartySize: 3,
        selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle', 'extra_4th'],
        starters: [
          { ...echoStarter, state: 'selected', selectedSlotNumber: 1 },
          { ...mossStarter, state: 'selected', selectedSlotNumber: 2 },
          { ...emberStarter, state: 'selected', selectedSlotNumber: 3 },
          extra4thStarter,
          { ...knellStarter, state: 'unlocked', selectedSlotNumber: null },
        ],
        unlockedCount: 5,
        lockedCount: 0,
      };
      ctrl.update(overflowView, { isPreview: false, reducedMotion: true });
      expect(squadCountEl.textContent).toBe('3/3');
      const overflowSlots = activeEnv.container.findAllByClass('nc-basecamp-slot--filled');
      expect(overflowSlots.map((s) => s.dataset.speciesId)).toEqual([
        'echo_eave',
        'corrode_moss',
        'ember_candle',
      ]);

      const knellCardC = activeEnv.container
        .findAllByClass('nc-starter-card')
        .find((c) => c.dataset.speciesId === 'echo_knell')!;
      expect(knellCardC.textContent).toContain('点击替换 [3] 烛烬兽');
      expect(knellCardC.textContent).not.toContain('点击替换 [4]');
      expect(knellCardC.textContent).not.toContain('幽外四号');

      onSwapStarter.mockClear();
      onToggleStarter.mockClear();
      knellCardC.click();
      expect(onSwapStarter).toHaveBeenCalledTimes(1);
      expect(onSwapStarter).toHaveBeenCalledWith('ember_candle', 'echo_knell');
      expect(onToggleStarter).not.toHaveBeenCalled();

      onStartRun.mockClear();
      startBtn.click();
      expect(onStartRun).toHaveBeenCalledWith(['echo_eave', 'corrode_moss', 'ember_candle']);

      // Deduplicated IDs: ['corrode_moss', 'corrode_moss', 'ember_candle'] -> 2/3 (slot [3] empty, not quick-swap)
      const dedupView: BaseCampView = {
        ...base,
        maxPartySize: 3,
        selectedStarterIds: ['corrode_moss', 'corrode_moss', 'ember_candle'],
        starters: [
          { ...echoStarter, state: 'unlocked', selectedSlotNumber: null },
          { ...mossStarter, state: 'selected', selectedSlotNumber: 1 },
          { ...emberStarter, state: 'selected', selectedSlotNumber: 3 },
        ],
        unlockedCount: 3,
        lockedCount: 0,
      };
      ctrl.update(dedupView, { isPreview: false, reducedMotion: true });
      expect(squadCountEl.textContent).toBe('2/3');
      const echoCardDedup = activeEnv.container
        .findAllByClass('nc-starter-card')
        .find((c) => c.dataset.speciesId === 'echo_eave')!;
      expect(echoCardDedup.textContent).toContain('点击入队');
      expect(echoCardDedup.textContent).not.toContain('点击替换');
      onStartRun.mockClear();
      startBtn.click();
      expect(onStartRun).toHaveBeenCalledWith(['corrode_moss', 'ember_candle']);
    } finally {
      ctrl.destroy();
    }

    // Verify fallback toggle-only path on overflow > maxPartySize also swaps visible slot [3] ('ember_candle'), never 'extra_4th'
    const extra4thToggleStarter = {
      ...steleStarter,
      speciesId: 'extra_4th',
      name: '幽外四号',
      state: 'unlocked' as const,
      selectedSlotNumber: null,
    };
    const toggleOnlyCalls: string[] = [];
    const ctrlToggleOnly = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onToggleStarter: (id) => toggleOnlyCalls.push(id),
    });
    try {
      const overflowToggleView: BaseCampView = {
        ...base,
        maxPartySize: 3,
        selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle', 'extra_4th'],
        starters: [
          { ...echoStarter, state: 'selected', selectedSlotNumber: 1 },
          { ...mossStarter, state: 'selected', selectedSlotNumber: 2 },
          { ...emberStarter, state: 'selected', selectedSlotNumber: 3 },
          extra4thToggleStarter,
          { ...knellStarter, state: 'unlocked', selectedSlotNumber: null },
        ],
        unlockedCount: 5,
        lockedCount: 0,
      };
      ctrlToggleOnly.update(overflowToggleView, { isPreview: false, reducedMotion: true });
      const knellCard = activeEnv.container
        .findAllByClass('nc-starter-card')
        .find((c) => c.dataset.speciesId === 'echo_knell')!;
      knellCard.click();
      expect(toggleOnlyCalls).toEqual(['ember_candle', 'echo_knell']);
    } finally {
      ctrlToggleOnly.destroy();
    }

    // (d) R2 audit regressions: sparse/non-array callers to resolveVisibleSelectedStarterIds,
    // maxPartySize < 3 honored across squad/quick-swap/startBtn, and unlockedJustNow aligned with visibleSelectedIds
    expect(() =>
      resolveVisibleSelectedStarterIds(
        { selectedStarterIds: ['echo_eave', 'corrode_moss'], maxPartySize: 3 },
        [
          null as unknown as BaseCampStarterOptionView,
          undefined as unknown as BaseCampStarterOptionView,
          { ...echoStarter, state: 'selected', selectedSlotNumber: 1 },
        ],
      ),
    ).not.toThrow();
    expect(
      resolveVisibleSelectedStarterIds(
        { selectedStarterIds: ['echo_eave', 'corrode_moss'], maxPartySize: 3 },
        [
          null as unknown as BaseCampStarterOptionView,
          undefined as unknown as BaseCampStarterOptionView,
          { ...echoStarter, state: 'selected', selectedSlotNumber: 1 },
        ],
      ),
    ).toEqual(['echo_eave']);
    expect(
      resolveVisibleSelectedStarterIds(
        { selectedStarterIds: ['echo_eave'], maxPartySize: 3 },
        'not-an-array' as unknown as readonly BaseCampStarterOptionView[],
      ),
    ).toEqual([]);

    // maxPartySize: 2 must actually cap at 2 (not clamp up to 3)
    expect(
      resolveVisibleSelectedStarterIds({
        ...base,
        maxPartySize: 2,
        selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
      }),
    ).toEqual(['echo_eave', 'corrode_moss']);

    const cap2SwapCalls: Array<[string, string]> = [];
    const cap2StartCalls: Array<readonly string[]> = [];
    const ctrlCap2 = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onSwapStarter: (rem, add) => cap2SwapCalls.push([rem, add]),
      onStartRun: (ids) => cap2StartCalls.push(ids),
    });
    try {
      const cap2View: BaseCampView = {
        ...base,
        maxPartySize: 2,
        selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
        starters: [
          { ...echoStarter, state: 'selected', selectedSlotNumber: 1 },
          { ...mossStarter, state: 'selected', selectedSlotNumber: 2 },
          { ...emberStarter, state: 'unlocked', selectedSlotNumber: null },
        ],
        unlockedCount: 3,
        lockedCount: 0,
      };
      ctrlCap2.update(cap2View, { isPreview: false, reducedMotion: true });
      const cap2SquadCount = activeEnv.container.findByClass('nc-basecamp-squad-count')!;
      expect(cap2SquadCount.textContent).toBe('2/2');
      const emberCardCap2 = activeEnv.container
        .findAllByClass('nc-starter-card')
        .find((c) => c.dataset.speciesId === 'ember_candle')!;
      expect(emberCardCap2.textContent).toContain('点击替换 [2] 苔蚀兽');
      emberCardCap2.click();
      expect(cap2SwapCalls).toEqual([['corrode_moss', 'ember_candle']]);
      activeEnv.container.findByClass('nc-basecamp-start-btn')!.click();
      expect(cap2StartCalls).toEqual([['echo_eave', 'corrode_moss']]);
    } finally {
      ctrlCap2.destroy();
    }

    // unlockedJustNow onboarding guide must respect canonical visibleSelectedIds (not stale raw starter.state)
    const alreadySelectedStaleStateGuide = resolveBaseCampOnboardingGuide({
      ...base,
      runsAttempted: 1,
      codexBoundCount: 3,
      selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
      starters: [
        { ...echoStarter, state: 'selected', selectedSlotNumber: 1 },
        { ...mossStarter, state: 'selected', selectedSlotNumber: 2 },
        // Raw state says 'unlocked' + unlockedJustNow: true, but ember_candle IS ALREADY selected in visible slot [3]
        { ...emberStarter, state: 'unlocked', selectedSlotNumber: null, unlockedJustNow: true },
      ],
    });
    expect(alreadySelectedStaleStateGuide).not.toContain('新首发已解锁');

    const unselectedStaleSelectedStateGuide = resolveBaseCampOnboardingGuide({
      ...base,
      runsAttempted: 1,
      codexBoundCount: 3,
      selectedStarterIds: ['echo_eave', 'corrode_moss'],
      starters: [
        { ...echoStarter, state: 'selected', selectedSlotNumber: 1 },
        { ...mossStarter, state: 'selected', selectedSlotNumber: 2 },
        // Raw state says 'selected', but ember_candle is NOT in visibleSelectedIds and unlockedJustNow is true
        { ...emberStarter, state: 'selected', selectedSlotNumber: 3, unlockedJustNow: true },
      ],
    });
    expect(unselectedStaleSelectedStateGuide).toContain('新首发已解锁');
  });

  it('[616788b4 P1-1] excludes state===locked undiscovered starters from visible squad, quick-swap hints, portraits, and onStartRun', () => {
    activeEnv = installFakeDom();
    const onStartRun = vi.fn();
    const onSwapStarter = vi.fn();
    const onToggleStarter = vi.fn();

    const base = makeEarlyRunView({
      runsAttempted: 1,
      lastRun: {
        outcome: 'defeat',
        floorReached: 1,
        maxFloor: 5,
        battlesWon: 1,
        relicsCollected: 0,
        newlyBoundBeasts: [],
        codexBoundBefore: 0,
        codexBoundAfter: 0,
        codexTotal: CONTENT_PACK.species.length,
        bonusPctAfter: 0,
        bonusDeltaLabel: null,
        unlockNotices: [],
      },
      unlockedStarterIds: ['echo_eave', 'corrode_moss', 'echo_knell'],
    });
    const echoStarter = base.starters.find((s) => s.speciesId === 'echo_eave')!;
    const mossStarter = base.starters.find((s) => s.speciesId === 'corrode_moss')!;
    const knellStarter = base.starters.find((s) => s.speciesId === 'echo_knell')!;
    const lockedStarter = base.starters.find((s) => s.speciesId === 'seal_stele')!;
    expect(lockedStarter.name.length).toBeGreaterThan(0);
    expect(lockedStarter.name).not.toBe('未知之兽');

    const lockedUndiscoveredOption: BaseCampStarterOptionView = {
      ...lockedStarter,
      state: 'locked',
      discovered: false,
      selectedSlotNumber: null,
    };

    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onStartRun,
      onSwapStarter,
      onToggleStarter,
    });

    try {
      // (a) Locked undiscovered starter present in 3rd slot of selectedStarterIds
      const lockedThirdView: BaseCampView = {
        ...base,
        maxPartySize: 3,
        selectedStarterIds: ['echo_eave', 'corrode_moss', lockedUndiscoveredOption.speciesId],
        starters: [
          { ...echoStarter, state: 'selected', selectedSlotNumber: 1 },
          { ...mossStarter, state: 'selected', selectedSlotNumber: 2 },
          { ...knellStarter, state: 'unlocked', selectedSlotNumber: null },
          lockedUndiscoveredOption,
        ],
        unlockedCount: 3,
        lockedCount: 1,
      };

      expect(resolveVisibleSelectedStarterIds(lockedThirdView)).toEqual([
        'echo_eave',
        'corrode_moss',
      ]);
      expect(resolveVisibleSelectedStarterIds(lockedThirdView, lockedThirdView.starters)).toEqual([
        'echo_eave',
        'corrode_moss',
      ]);

      // Onboarding guide also treats locked lead slot as absent so moss becomes slot [1]
      const lockedLeadGuide = resolveBaseCampOnboardingGuide({
        ...lockedThirdView,
        selectedStarterIds: [lockedUndiscoveredOption.speciesId, 'corrode_moss'],
      });
      expect(lockedLeadGuide).toContain('由 [1] 苔蚀兽直接叠虚弱');
      expect(lockedLeadGuide).not.toContain('切 [2]');

      ctrl.update(lockedThirdView, { isPreview: false, reducedMotion: true });

      const squadCountEl = activeEnv.container.findByClass('nc-basecamp-squad-count')!;
      const squadSlotsEl = activeEnv.container.findByClass('nc-basecamp-squad-slots')!;
      const startBtn = activeEnv.container.findByClass('nc-basecamp-start-btn')!;

      expect(squadCountEl.textContent).toBe('2/3');
      const filledSlotsA = squadSlotsEl.findAllByClass('nc-basecamp-slot--filled');
      const emptySlotsA = squadSlotsEl.findAllByClass('nc-basecamp-slot--empty');
      const squadPortraitsA = squadSlotsEl.findAllByClass('nc-basecamp-slot-portrait');
      expect(filledSlotsA.map((s) => s.dataset.speciesId)).toEqual(['echo_eave', 'corrode_moss']);
      expect(emptySlotsA).toHaveLength(1);
      expect(squadPortraitsA).toHaveLength(2);
      expect(squadSlotsEl.textContent).not.toContain(lockedStarter.name);
      expect(squadSlotsEl.textContent).not.toContain(lockedStarter.speciesId);

      // Right roster: unlocked card says 点击入队 (NOT 点击替换 [3] <undiscovered name>)
      const knellCardA = activeEnv.container
        .findAllByClass('nc-starter-card')
        .find((c) => c.dataset.speciesId === 'echo_knell')!;
      expect(knellCardA.findByClass('nc-starter-action-hint')!.textContent).toBe('点击入队');
      expect(knellCardA.textContent).not.toContain('点击替换');
      expect(knellCardA.textContent).not.toContain(lockedStarter.name);
      expect(knellCardA.title).not.toContain(lockedStarter.name);
      expect(knellCardA.getAttribute('aria-label') ?? '').not.toContain(lockedStarter.name);
      expect(knellCardA.dataset.quickSwap).toBeUndefined();

      // Locked undiscovered card masks species name; zero spoiler anywhere in the overlay DOM
      const lockedCardA = activeEnv.container
        .findAllByClass('nc-starter-card')
        .find((c) => c.dataset.speciesId === lockedStarter.speciesId)!;
      expect(lockedCardA.dataset.starterState).toBe('locked');
      expect(lockedCardA.findByClass('nc-starter-name')!.textContent).toBe('未知之兽');
      expect(activeEnv.container.textContent).not.toContain(lockedStarter.name);

      // Clicking unlocked card toggles add (never quick-swaps the locked species)
      onSwapStarter.mockClear();
      onToggleStarter.mockClear();
      knellCardA.click();
      expect(onToggleStarter).toHaveBeenCalledTimes(1);
      expect(onToggleStarter).toHaveBeenCalledWith('echo_knell');
      expect(onSwapStarter).not.toHaveBeenCalled();

      // Clicking startBtn and pressing Enter pass ONLY unlocked selected species
      expect(startBtn.disabled).toBe(false);
      onStartRun.mockClear();
      startBtn.click();
      expect(onStartRun).toHaveBeenCalledTimes(1);
      expect(onStartRun).toHaveBeenCalledWith(['echo_eave', 'corrode_moss']);

      onStartRun.mockClear();
      activeEnv.doc.activeElement = null;
      activeEnv.dispatchWindowKeyDown({ key: 'Enter', code: 'Enter' });
      expect(onStartRun).toHaveBeenCalledTimes(1);
      expect(onStartRun).toHaveBeenCalledWith(['echo_eave', 'corrode_moss']);

      // (b) Locked undiscovered starter as SOLE entry in selectedStarterIds -> 0/3 & startBtn disabled
      const lockedSoleView: BaseCampView = {
        ...base,
        maxPartySize: 3,
        selectedStarterIds: [lockedUndiscoveredOption.speciesId],
        starters: [
          { ...echoStarter, state: 'unlocked', selectedSlotNumber: null },
          { ...mossStarter, state: 'unlocked', selectedSlotNumber: null },
          { ...knellStarter, state: 'unlocked', selectedSlotNumber: null },
          lockedUndiscoveredOption,
        ],
        unlockedCount: 3,
        lockedCount: 1,
      };

      expect(resolveVisibleSelectedStarterIds(lockedSoleView)).toEqual([]);

      ctrl.update(lockedSoleView, { isPreview: false, reducedMotion: true });
      expect(squadCountEl.textContent).toBe('0/3');
      expect(squadSlotsEl.findAllByClass('nc-basecamp-slot--filled')).toHaveLength(0);
      expect(squadSlotsEl.findAllByClass('nc-basecamp-slot--empty')).toHaveLength(3);
      expect(squadSlotsEl.findAllByClass('nc-basecamp-slot-portrait')).toHaveLength(0);
      expect(activeEnv.container.findByClass('nc-basecamp-synergy')!.textContent).toBe(
        '当前阵容为空 · 至少编入 1 只夜兽方可出征',
      );
      expect(activeEnv.container.textContent).not.toContain(lockedStarter.name);

      const knellCardB = activeEnv.container
        .findAllByClass('nc-starter-card')
        .find((c) => c.dataset.speciesId === 'echo_knell')!;
      expect(knellCardB.findByClass('nc-starter-action-hint')!.textContent).toBe('点击入队');
      expect(knellCardB.textContent).not.toContain(lockedStarter.name);

      expect(startBtn.disabled).toBe(true);
      expect(startBtn.textContent).toBe('请先编入至少 1 只夜兽');

      onStartRun.mockClear();
      startBtn.click();
      startBtn.dispatchClickRaw();
      activeEnv.doc.activeElement = null;
      activeEnv.dispatchWindowKeyDown({ key: 'Enter', code: 'Enter' });
      expect(onStartRun).not.toHaveBeenCalled();
    } finally {
      ctrl.destroy();
    }
  });

  it('[82b3e6db P2-1] upper-caps view.maxPartySize to MAX_BASE_CAMP_PARTY_SLOTS (3) across squad slots, visibleSelectedIds & quick-swap (prevents 1e7 DOM DoS/OOM)', () => {
    activeEnv = installFakeDom();
    const onSwapStarter = vi.fn();
    const onToggleStarter = vi.fn();

    const base = makeEarlyRunView({
      runsAttempted: 1,
      lastRun: null,
      unlockedStarterIds: ['echo_eave', 'corrode_moss', 'echo_knell', 'ember_candle'],
    });
    const echoStarter = base.starters.find((s) => s.speciesId === 'echo_eave')!;
    const mossStarter = base.starters.find((s) => s.speciesId === 'corrode_moss')!;
    const knellStarter = base.starters.find((s) => s.speciesId === 'echo_knell')!;
    const emberStarter = base.starters.find((s) => s.speciesId === 'ember_candle')!;
    const fourStarters: BaseCampStarterOptionView[] = [
      { ...echoStarter, state: 'selected', selectedSlotNumber: 1 },
      { ...mossStarter, state: 'selected', selectedSlotNumber: 2 },
      { ...knellStarter, state: 'selected', selectedSlotNumber: 3 },
      { ...emberStarter, state: 'unlocked', selectedSlotNumber: null },
    ];

    // resolveVisibleSelectedStarterIds must cap extreme maxPartySize to 3 and normalize [0, -1, NaN, Infinity]
    expect(
      resolveVisibleSelectedStarterIds({
        ...base,
        maxPartySize: 1e7,
        selectedStarterIds: ['echo_eave', 'corrode_moss', 'echo_knell', 'ember_candle'],
        starters: fourStarters,
      }),
    ).toEqual(['echo_eave', 'corrode_moss', 'echo_knell']);
    for (const lowerBound of [0, -1]) {
      expect(
        resolveVisibleSelectedStarterIds({
          ...base,
          maxPartySize: lowerBound,
          selectedStarterIds: ['echo_eave', 'corrode_moss', 'echo_knell', 'ember_candle'],
          starters: fourStarters,
        }),
        `maxPartySize=${String(lowerBound)} must clamp to minimum 1`,
      ).toEqual(['echo_eave']);
    }
    for (const nonFinite of [Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(
        resolveVisibleSelectedStarterIds({
          ...base,
          maxPartySize: nonFinite,
          selectedStarterIds: ['echo_eave', 'corrode_moss', 'echo_knell', 'ember_candle'],
          starters: fourStarters,
        }),
        `maxPartySize=${String(nonFinite)} must fall back to MAX_BASE_CAMP_PARTY_SLOTS (3)`,
      ).toEqual(['echo_eave', 'corrode_moss', 'echo_knell']);
    }

    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onSwapStarter,
      onToggleStarter,
    });

    try {
      // First check moderate overflow (maxPartySize: 12) so any missing cap fails fast without OOM
      ctrl.update(
        {
          ...base,
          maxPartySize: 12,
          selectedStarterIds: ['echo_eave', 'corrode_moss', 'echo_knell', 'ember_candle'],
          starters: fourStarters,
          unlockedCount: 4,
          lockedCount: 0,
        },
        { isPreview: false, reducedMotion: true },
      );

      const squadCountEl = activeEnv.container.findByClass('nc-basecamp-squad-count')!;
      const squadSlotsEl = activeEnv.container.findByClass('nc-basecamp-squad-slots')!;
      expect(squadSlotsEl.findAllByClass('nc-basecamp-slot')).toHaveLength(3);
      expect(squadSlotsEl.findAllByClass('nc-basecamp-slot--filled')).toHaveLength(3);
      expect(squadSlotsEl.findAllByClass('nc-basecamp-slot--empty')).toHaveLength(0);
      expect(squadCountEl.textContent).toBe('3/3');

      const emberCard12 = activeEnv.container
        .findAllByClass('nc-starter-card')
        .find((c) => c.dataset.speciesId === 'ember_candle')!;
      expect(emberCard12.dataset.quickSwap).toBe('true');
      emberCard12.click();
      expect(onSwapStarter).toHaveBeenCalledTimes(1);
      expect(onSwapStarter).toHaveBeenCalledWith('echo_knell', 'ember_candle');
      expect(onToggleStarter).not.toHaveBeenCalled();

      // Lower bound maxPartySize: 2 BEFORE 1e7 so 1e7 genuinely misses BOTH lastSquadSignature & lastRosterSignature
      ctrl.update(
        {
          ...base,
          maxPartySize: 2,
          selectedStarterIds: ['echo_eave', 'corrode_moss', 'echo_knell'],
          starters: fourStarters,
          unlockedCount: 4,
          lockedCount: 0,
        },
        { isPreview: false, reducedMotion: true },
      );
      expect(squadSlotsEl.findAllByClass('nc-basecamp-slot')).toHaveLength(2);
      expect(squadCountEl.textContent).toBe('2/2');
      const emberCard2 = activeEnv.container
        .findAllByClass('nc-starter-card')
        .find((c) => c.dataset.speciesId === 'ember_candle')!;
      expect(emberCard2.findByClass('nc-starter-action-hint')!.textContent).toContain('[2]');

      // Extreme DoS/OOM boundary: maxPartySize: 1e7 misses both signatures and runs full renderSquad/renderRoster with <= 3 slots
      onSwapStarter.mockClear();
      const startedAt = Date.now();
      ctrl.update(
        {
          ...base,
          maxPartySize: 1e7,
          selectedStarterIds: ['echo_eave', 'corrode_moss', 'echo_knell', 'ember_candle'],
          starters: fourStarters,
          unlockedCount: 4,
          lockedCount: 0,
        },
        { isPreview: false, reducedMotion: true },
      );
      const elapsedMs = Date.now() - startedAt;
      expect(elapsedMs).toBeLessThan(1000);
      expect(squadSlotsEl.findAllByClass('nc-basecamp-slot')).toHaveLength(3);
      expect(squadSlotsEl.findAllByClass('nc-basecamp-slot--filled')).toHaveLength(3);
      expect(squadCountEl.textContent).toBe('3/3');

      const emberCardHuge = activeEnv.container
        .findAllByClass('nc-starter-card')
        .find((c) => c.dataset.speciesId === 'ember_candle')!;
      expect(emberCardHuge.dataset.quickSwap).toBe('true');
      expect(emberCardHuge.findByClass('nc-starter-action-hint')!.textContent).toContain('[3]');
      emberCardHuge.click();
      expect(onSwapStarter).toHaveBeenCalledTimes(1);
      expect(onSwapStarter).toHaveBeenCalledWith('echo_knell', 'ember_candle');
    } finally {
      ctrl.destroy();
    }
  });

  it('[82b3e6db P2-1 / 697f262e P1-1] deduplicates duplicate speciesId in view.starters canonically across squad, roster, portrait & click handlers ([unlocked, locked], [locked, unlocked], [unlockedA, unlockedB])', () => {
    activeEnv = installFakeDom();
    const onSwapStarter = vi.fn();
    const onToggleStarter = vi.fn();
    const base = makeEarlyRunView({
      runsAttempted: 1,
      lastRun: null,
      unlockedStarterIds: ['echo_eave', 'corrode_moss', 'echo_knell', 'ember_candle'],
    });
    const echoStarter = base.starters.find((s) => s.speciesId === 'echo_eave')!;
    const mossStarter = base.starters.find((s) => s.speciesId === 'corrode_moss')!;
    const knellStarter = base.starters.find((s) => s.speciesId === 'echo_knell')!;
    const emberStarter = base.starters.find((s) => s.speciesId === 'ember_candle')!;

    const unlockedEcho: BaseCampStarterOptionView = {
      ...echoStarter,
      state: 'selected',
      selectedSlotNumber: 1,
      name: '檐影真名',
      roleLabel: '高速主战',
      maxHp: 68,
    };
    const lockedDupEcho: BaseCampStarterOptionView = {
      ...echoStarter,
      state: 'locked',
      discovered: false,
      selectedSlotNumber: null,
      name: '锁定污染副本',
      roleLabel: '锁定伪装',
      maxHp: 1,
    };

    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onSwapStarter,
      onToggleStarter,
    });

    try {
      const container = activeEnv.container;
      const squadSlotsEl = container.findByClass('nc-basecamp-squad-slots')!;
      const rosterGridEl = container.findByClass('nc-basecamp-roster-grid')!;
      const rosterSummaryEl = container.findByClass('nc-basecamp-roster-summary')!;
      const findAvailTab = (val: 'all' | 'unlocked' | 'locked') =>
        container
          .findAllByClass('nc-filter-chip')
          .find((c) => c.dataset.filterKind === 'availability' && c.dataset.filterValue === val)!;

      // (a) [unlocked, locked] duplicate order: trailing locked entry must NOT overwrite squad, render a duplicate locked card, zero portrait, or dispose click handler
      ctrl.update(
        {
          ...base,
          maxPartySize: 3,
          selectedStarterIds: ['echo_eave', 'corrode_moss', 'echo_knell'],
          starters: [
            unlockedEcho,
            { ...mossStarter, state: 'selected', selectedSlotNumber: 2 },
            { ...knellStarter, state: 'selected', selectedSlotNumber: 3 },
            { ...emberStarter, state: 'unlocked', selectedSlotNumber: null },
            lockedDupEcho,
          ],
          unlockedCount: 4,
          lockedCount: 1,
        },
        { isPreview: false, reducedMotion: true },
      );

      const slot1 = squadSlotsEl.findAllByClass('nc-basecamp-slot--filled')[0]!;
      expect(slot1.dataset.speciesId).toBe('echo_eave');
      expect(slot1.textContent).toContain('檐影真名');
      expect(slot1.textContent).toContain('高速主战');
      expect(slot1.textContent).toContain('血 68');
      expect(slot1.textContent).not.toContain('锁定污染副本');
      expect(slot1.textContent).not.toContain('锁定伪装');

      const echoRosterCardsA = rosterGridEl
        .findAllByClass('nc-starter-card')
        .filter((c) => c.dataset.speciesId === 'echo_eave');
      expect(echoRosterCardsA).toHaveLength(1);
      expect(echoRosterCardsA[0]!.dataset.starterState).toBe('selected');
      expect(echoRosterCardsA[0]!.textContent).toContain('檐影真名');
      expect(echoRosterCardsA[0]!.textContent).not.toContain('锁定污染副本');
      const echoPortraitA = echoRosterCardsA[0]!.findByClass('nc-starter-portrait')!;
      expect(echoPortraitA.width).toBeGreaterThan(0);
      expect(echoPortraitA.height).toBeGreaterThan(0);
      onToggleStarter.mockClear();
      echoRosterCardsA[0]!.click();
      expect(onToggleStarter).toHaveBeenCalledTimes(1);
      expect(onToggleStarter).toHaveBeenCalledWith('echo_eave');

      // [9bb137f8 P2-5] Tab chip counts & summary stay reconciled to deduplicated starters (4 + 0 === 4)
      expect(findAvailTab('all').textContent).toBe('全部 (4)');
      expect(findAvailTab('unlocked').textContent).toBe('可选 (4)');
      expect(findAvailTab('locked').textContent).toBe('未解锁 (0)');
      expect(rosterSummaryEl.textContent).toBe('已解锁 4/4 · 未解锁 0');

      // Updating ONLY the unlocked entry while keeping the trailing locked duplicate must invalidate computeSquadSignature & repaint
      const upgradedEcho: BaseCampStarterOptionView = {
        ...unlockedEcho,
        name: '檐影进阶',
        maxHp: 77,
      };
      ctrl.update(
        {
          ...base,
          maxPartySize: 3,
          selectedStarterIds: ['echo_eave', 'corrode_moss', 'echo_knell'],
          starters: [
            upgradedEcho,
            { ...mossStarter, state: 'selected', selectedSlotNumber: 2 },
            { ...knellStarter, state: 'selected', selectedSlotNumber: 3 },
            { ...emberStarter, state: 'unlocked', selectedSlotNumber: null },
            lockedDupEcho,
          ],
          unlockedCount: 4,
          lockedCount: 1,
        },
        { isPreview: false, reducedMotion: true },
      );
      const updatedSlot1 = squadSlotsEl.findAllByClass('nc-basecamp-slot--filled')[0]!;
      expect(updatedSlot1.textContent).toContain('檐影进阶');
      expect(updatedSlot1.textContent).toContain('血 77');
      expect(updatedSlot1.textContent).not.toContain('锁定污染副本');

      const echoRosterCardsA2 = rosterGridEl
        .findAllByClass('nc-starter-card')
        .filter((c) => c.dataset.speciesId === 'echo_eave');
      expect(echoRosterCardsA2).toHaveLength(1);
      expect(echoRosterCardsA2[0]!.textContent).toContain('檐影进阶');
      const echoPortraitA2 = echoRosterCardsA2[0]!.findByClass('nc-starter-portrait')!;
      expect(echoPortraitA2.width).toBeGreaterThan(0);
      expect(echoPortraitA2.height).toBeGreaterThan(0);
      onToggleStarter.mockClear();
      echoRosterCardsA2[0]!.click();
      expect(onToggleStarter).toHaveBeenCalledTimes(1);
      expect(onToggleStarter).toHaveBeenCalledWith('echo_eave');

      // (b) [locked, unlocked] order when echo_eave is in last squad slot [3]: squad tray, quick-swap hint & single interactive roster card all use unlocked entry
      ctrl.update(
        {
          ...base,
          maxPartySize: 3,
          selectedStarterIds: ['corrode_moss', 'echo_knell', 'echo_eave'],
          starters: [
            lockedDupEcho,
            { ...mossStarter, state: 'selected', selectedSlotNumber: 1 },
            { ...knellStarter, state: 'selected', selectedSlotNumber: 2 },
            { ...upgradedEcho, selectedSlotNumber: 3 },
            { ...emberStarter, state: 'unlocked', selectedSlotNumber: null },
          ],
          unlockedCount: 4,
          lockedCount: 1,
        },
        { isPreview: false, reducedMotion: true },
      );
      const slot3 = squadSlotsEl.findAllByClass('nc-basecamp-slot--filled')[2]!;
      expect(slot3.dataset.speciesId).toBe('echo_eave');
      expect(slot3.textContent).toContain('檐影进阶');
      expect(slot3.textContent).not.toContain('锁定污染副本');
      const emberCard = rosterGridEl
        .findAllByClass('nc-starter-card')
        .find((c) => c.dataset.speciesId === 'ember_candle')!;
      expect(emberCard.findByClass('nc-starter-action-hint')!.textContent).toContain('檐影进阶');
      expect(emberCard.textContent).not.toContain('锁定污染副本');

      const echoRosterCardsB = rosterGridEl
        .findAllByClass('nc-starter-card')
        .filter((c) => c.dataset.speciesId === 'echo_eave');
      expect(echoRosterCardsB).toHaveLength(1);
      expect(echoRosterCardsB[0]!.dataset.starterState).toBe('selected');
      expect(echoRosterCardsB[0]!.textContent).toContain('檐影进阶');
      expect(echoRosterCardsB[0]!.textContent).not.toContain('锁定污染副本');
      const echoPortraitB = echoRosterCardsB[0]!.findByClass('nc-starter-portrait')!;
      expect(echoPortraitB.width).toBeGreaterThan(0);
      expect(echoPortraitB.height).toBeGreaterThan(0);
      onToggleStarter.mockClear();
      echoRosterCardsB[0]!.click();
      expect(onToggleStarter).toHaveBeenCalledTimes(1);
      expect(onToggleStarter).toHaveBeenCalledWith('echo_eave');

      // [9bb137f8 P2-5] [locked, unlocked] duplicate order also reconciles tab chip counts & summary to 4/4 & 0
      expect(findAvailTab('all').textContent).toBe('全部 (4)');
      expect(findAvailTab('unlocked').textContent).toBe('可选 (4)');
      expect(findAvailTab('locked').textContent).toBe('未解锁 (0)');
      expect(rosterSummaryEl.textContent).toBe('已解锁 4/4 · 未解锁 0');

      // (c) [unlockedA('甲'), ..., unlockedB('乙')] order: first non-locked wins consistently across squad slot [3], quick-swap hint & single roster card
      const unlockedEchoA: BaseCampStarterOptionView = {
        ...echoStarter,
        state: 'selected',
        selectedSlotNumber: 3,
        name: '甲',
        roleLabel: '先手主战',
        maxHp: 71,
      };
      const unlockedEchoB: BaseCampStarterOptionView = {
        ...echoStarter,
        state: 'selected',
        selectedSlotNumber: 3,
        name: '乙',
        roleLabel: '后发副本',
        maxHp: 55,
      };
      ctrl.update(
        {
          ...base,
          maxPartySize: 3,
          selectedStarterIds: ['corrode_moss', 'echo_knell', 'echo_eave'],
          starters: [
            unlockedEchoA,
            { ...mossStarter, state: 'selected', selectedSlotNumber: 1 },
            { ...knellStarter, state: 'selected', selectedSlotNumber: 2 },
            { ...emberStarter, state: 'unlocked', selectedSlotNumber: null },
            unlockedEchoB,
          ],
          unlockedCount: 4,
          lockedCount: 0,
        },
        { isPreview: false, reducedMotion: true },
      );

      const slot3C = squadSlotsEl.findAllByClass('nc-basecamp-slot--filled')[2]!;
      expect(slot3C.dataset.speciesId).toBe('echo_eave');
      expect(slot3C.textContent).toContain('甲');
      expect(slot3C.textContent).toContain('血 71');
      expect(slot3C.textContent).not.toContain('乙');

      const emberCardC = rosterGridEl
        .findAllByClass('nc-starter-card')
        .find((c) => c.dataset.speciesId === 'ember_candle')!;
      expect(emberCardC.findByClass('nc-starter-action-hint')!.textContent).toContain('甲');
      expect(emberCardC.findByClass('nc-starter-action-hint')!.textContent).not.toContain('乙');

      const echoRosterCardsC = rosterGridEl
        .findAllByClass('nc-starter-card')
        .filter((c) => c.dataset.speciesId === 'echo_eave');
      expect(echoRosterCardsC).toHaveLength(1);
      expect(echoRosterCardsC[0]!.textContent).toContain('甲');
      expect(echoRosterCardsC[0]!.textContent).not.toContain('乙');
      const echoPortraitC = echoRosterCardsC[0]!.findByClass('nc-starter-portrait')!;
      expect(echoPortraitC.width).toBeGreaterThan(0);
      expect(echoPortraitC.height).toBeGreaterThan(0);
      onToggleStarter.mockClear();
      echoRosterCardsC[0]!.click();
      expect(onToggleStarter).toHaveBeenCalledTimes(1);
      expect(onToggleStarter).toHaveBeenCalledWith('echo_eave');
    } finally {
      ctrl.destroy();
    }
  });

  it('[9bb137f8 P2-5] reconciles tab chip counts & summary when duplicate starters collapse while preserving caller counts on non-duplicate partial fixtures', () => {
    activeEnv = installFakeDom();
    const base = makeEarlyRunView({
      runsAttempted: 1,
      lastRun: null,
      unlockedStarterIds: ['echo_eave', 'corrode_moss', 'echo_knell', 'ember_candle'],
    });
    const echoStarter = base.starters.find((s) => s.speciesId === 'echo_eave')!;
    const mossStarter = base.starters.find((s) => s.speciesId === 'corrode_moss')!;
    const knellStarter = base.starters.find((s) => s.speciesId === 'echo_knell')!;
    const emberStarter = base.starters.find((s) => s.speciesId === 'ember_candle')!;
    const lockedOther = base.starters.find((s) => s.state === 'locked')!;

    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {});
    try {
      const container = activeEnv.container;
      const rosterSummaryEl = container.findByClass('nc-basecamp-roster-summary')!;
      const findAvailTab = (val: 'all' | 'unlocked' | 'locked') =>
        container
          .findAllByClass('nc-filter-chip')
          .find((c) => c.dataset.filterKind === 'availability' && c.dataset.filterValue === val)!;

      // 1. Duplicate [unlocked, lockedDup] + 1 distinct real locked starter (raw unlocked=4, locked=2 -> reconciled 4/5 & locked=1)
      ctrl.update(
        {
          ...base,
          selectedStarterIds: ['echo_eave', 'corrode_moss', 'echo_knell'],
          starters: [
            { ...echoStarter, state: 'selected', selectedSlotNumber: 1 },
            { ...mossStarter, state: 'selected', selectedSlotNumber: 2 },
            { ...knellStarter, state: 'selected', selectedSlotNumber: 3 },
            { ...emberStarter, state: 'unlocked', selectedSlotNumber: null },
            { ...echoStarter, state: 'locked', selectedSlotNumber: null },
            lockedOther,
          ],
          unlockedCount: 4,
          lockedCount: 2,
        },
        { isPreview: false, reducedMotion: true },
      );
      expect(findAvailTab('all').textContent).toBe('全部 (5)');
      expect(findAvailTab('unlocked').textContent).toBe('可选 (4)');
      expect(findAvailTab('locked').textContent).toBe('未解锁 (1)');
      expect(rosterSummaryEl.textContent).toBe('已解锁 4/5 · 未解锁 1');

      // 2. Duplicate [unlockedA, unlockedB] with raw unlocked=5, locked=0 -> reconciled to 4/4 & locked=0
      ctrl.update(
        {
          ...base,
          selectedStarterIds: ['echo_eave', 'corrode_moss', 'echo_knell'],
          starters: [
            { ...echoStarter, state: 'selected', selectedSlotNumber: 1 },
            { ...mossStarter, state: 'selected', selectedSlotNumber: 2 },
            { ...knellStarter, state: 'selected', selectedSlotNumber: 3 },
            { ...emberStarter, state: 'unlocked', selectedSlotNumber: null },
            { ...echoStarter, state: 'unlocked', selectedSlotNumber: null },
          ],
          unlockedCount: 5,
          lockedCount: 0,
        },
        { isPreview: false, reducedMotion: true },
      );
      expect(findAvailTab('all').textContent).toBe('全部 (4)');
      expect(findAvailTab('unlocked').textContent).toBe('可选 (4)');
      expect(findAvailTab('locked').textContent).toBe('未解锁 (0)');
      expect(rosterSummaryEl.textContent).toBe('已解锁 4/4 · 未解锁 0');

      // 3. Partial mock fixture WITHOUT duplicate speciesId: preserves caller-supplied unlockedCount / lockedCount verbatim
      ctrl.update(
        {
          ...base,
          selectedStarterIds: ['echo_eave', 'corrode_moss'],
          starters: [
            { ...echoStarter, state: 'selected', selectedSlotNumber: 1 },
            { ...mossStarter, state: 'selected', selectedSlotNumber: 2 },
          ],
          unlockedCount: 5,
          lockedCount: 7,
        },
        { isPreview: false, reducedMotion: true },
      );
      expect(findAvailTab('all').textContent).toBe('全部 (2)');
      expect(findAvailTab('unlocked').textContent).toBe('可选 (5)');
      expect(findAvailTab('locked').textContent).toBe('未解锁 (7)');
      expect(rosterSummaryEl.textContent).toBe('已解锁 5/2 · 未解锁 7');
    } finally {
      ctrl.destroy();
    }
  });
});

// =============================================================================
// 4. Static Source & CSS Redline Guardrails
// =============================================================================

describe('Track B Redlines: zero forbidden terms/slang/Math.random and strict styles.css invariants', () => {
  it('[F-03][Audit #9(1)] parses actual styles.css rules (incl. compact <= 6px horizontal scrollbars) and proves dual-visible harvest+guide fits BOTH 1280x720 and 1024x640 with zero overflow', () => {
    const css = stripCssComments(readWorkspaceFile('src/ui/styles.css'));

    interface CssRuleEntry {
      readonly selector: string;
      readonly body: string;
    }

    function parseFlatRules(blockCss: string): CssRuleEntry[] {
      const out: CssRuleEntry[] = [];
      let i = 0;
      while (i < blockCss.length) {
        while (i < blockCss.length && /\s/.test(blockCss[i]!)) i += 1;
        if (i >= blockCss.length) break;
        const braceOpen = blockCss.indexOf('{', i);
        if (braceOpen < 0) break;
        const header = blockCss.slice(i, braceOpen).trim();
        let depth = 1;
        let j = braceOpen + 1;
        while (j < blockCss.length && depth > 0) {
          if (blockCss[j] === '{') depth += 1;
          else if (blockCss[j] === '}') depth -= 1;
          j += 1;
        }
        const body = blockCss.slice(braceOpen + 1, j - 1);
        if (!header.startsWith('@')) {
          for (const sel of header.split(',')) {
            const norm = sel.trim().replace(/\s+/g, ' ');
            if (norm.length > 0) {
              out.push({ selector: norm, body });
            }
          }
        }
        i = j;
      }
      return out;
    }

    function extractAllMediaBodies(source: string, headerPattern: RegExp): string[] {
      const re = new RegExp(
        headerPattern.source,
        headerPattern.flags.includes('g') ? headerPattern.flags : `${headerPattern.flags}g`,
      );
      const bodies: string[] = [];
      let m: RegExpExecArray | null;
      while ((m = re.exec(source)) !== null) {
        const open = source.indexOf('{', m.index);
        if (open < 0) continue;
        let depth = 0;
        for (let k = open; k < source.length; k += 1) {
          if (source[k] === '{') depth += 1;
          else if (source[k] === '}') {
            depth -= 1;
            if (depth === 0) {
              bodies.push(source.slice(open + 1, k));
              break;
            }
          }
        }
      }
      return bodies;
    }

    // Parse :root font-size CSS custom properties directly from styles.css
    const baseRules = parseFlatRules(css);
    const rootVars = new Map<string, number>();
    for (const r of baseRules) {
      if (r.selector === ':root') {
        for (const m of r.body.matchAll(/(--nc-[a-z0-9-]+)\s*:\s*(\d+(?:\.\d+)?)px/gi)) {
          rootVars.set(m[1]!, Number.parseFloat(m[2]!));
        }
      }
    }

    function resolveDeclMap(rulesList: readonly CssRuleEntry[], selectorsByPriority: readonly string[]): Map<string, string> {
      const decls = new Map<string, string>();
      for (const targetSel of selectorsByPriority) {
        const normTarget = targetSel.trim().replace(/\s+/g, ' ');
        for (const rule of rulesList) {
          if (rule.selector !== normTarget) continue;
          for (const rawDecl of rule.body.split(';')) {
            const colon = rawDecl.indexOf(':');
            if (colon < 0) continue;
            const prop = rawDecl.slice(0, colon).trim().toLowerCase();
            const val = rawDecl.slice(colon + 1).replace(/!important/gi, '').trim();
            if (prop.length > 0 && val.length > 0) {
              if (prop === 'padding') {
                decls.delete('padding-top');
                decls.delete('padding-bottom');
              } else if (prop === 'gap') {
                decls.delete('row-gap');
              } else if (prop === 'border') {
                decls.delete('border-top');
                decls.delete('border-bottom');
              }
              decls.set(prop, val);
            }
          }
        }
      }
      return decls;
    }

    function parsePx(raw: string | undefined, fallback = 0): number {
      if (!raw) return fallback;
      const trimmed = raw.trim();
      if (/^0+(?:\.0+)?(?:\s|$)/.test(trimmed)) return 0;
      const varMatch = /^var\(\s*(--nc-[a-z0-9-]+)\s*\)$/i.exec(trimmed);
      if (varMatch) {
        return rootVars.get(varMatch[1]!) ?? fallback;
      }
      const m = /(-?\d+(?:\.\d+)?)px/i.exec(trimmed);
      return m ? Number.parseFloat(m[1]!) : fallback;
    }

    function parseVerticalPadding(decls: Map<string, string>): { readonly top: number; readonly bottom: number } {
      let top = 0;
      let bottom = 0;
      const shorthand = decls.get('padding');
      if (shorthand) {
        const parts = shorthand.split(/\s+/).map((p) => parsePx(p, 0));
        if (parts.length === 1) {
          top = parts[0]!;
          bottom = parts[0]!;
        } else if (parts.length === 2) {
          top = parts[0]!;
          bottom = parts[0]!;
        } else if (parts.length === 3) {
          top = parts[0]!;
          bottom = parts[2]!;
        } else if (parts.length >= 4) {
          top = parts[0]!;
          bottom = parts[2]!;
        }
      }
      if (decls.has('padding-top')) top = parsePx(decls.get('padding-top'), top);
      if (decls.has('padding-bottom')) bottom = parsePx(decls.get('padding-bottom'), bottom);
      return { top, bottom };
    }

    function parseRowGap(decls: Map<string, string>): number {
      if (decls.has('row-gap')) return parsePx(decls.get('row-gap'), 0);
      const gap = decls.get('gap');
      if (!gap) return 0;
      const first = gap.split(/\s+/)[0];
      return parsePx(first, 0);
    }

    function parseVerticalBorder(decls: Map<string, string>): { readonly top: number; readonly bottom: number } {
      const all = decls.has('border') ? parsePx(decls.get('border'), 0) : 0;
      const top = decls.has('border-top') ? parsePx(decls.get('border-top'), 0) : all;
      const bottom = decls.has('border-bottom') ? parsePx(decls.get('border-bottom'), 0) : all;
      return { top, bottom };
    }

    function parseLineHeight(decls: Map<string, string>, fallback = 1.4): number {
      const raw = decls.get('line-height');
      if (!raw) return fallback;
      const n = Number.parseFloat(raw);
      return Number.isFinite(n) ? n : fallback;
    }

    // 1. Verify .nc-basecamp-harvest-head pins min-height: 20px (0px skip-hide shift)
    const harvestHeadBase = resolveDeclMap(baseRules, ['.nc-basecamp-harvest-head']);
    expect(parsePx(harvestHeadBase.get('min-height'))).toBe(20);

    // 2. Verify compact horizontal scrollbar rules (scrollbar-width: thin + ::-webkit-scrollbar height <= 6px)
    //    on BOTH .nc-basecamp-harvest-cards and .nc-basecamp-unlock-strip
    const harvestCardsBase = resolveDeclMap(baseRules, ['.nc-basecamp-harvest-cards']);
    const unlockStripBase = resolveDeclMap(baseRules, ['.nc-basecamp-unlock-strip']);
    expect(harvestCardsBase.get('scrollbar-width')).toBe('thin');
    expect(unlockStripBase.get('scrollbar-width')).toBe('thin');

    const harvestCardsScrollbar = resolveDeclMap(baseRules, ['.nc-basecamp-harvest-cards::-webkit-scrollbar']);
    const unlockStripScrollbar = resolveDeclMap(baseRules, ['.nc-basecamp-unlock-strip::-webkit-scrollbar']);
    const harvestScrollbarH = parsePx(harvestCardsScrollbar.get('height'), 0);
    const unlockScrollbarH = parsePx(unlockStripScrollbar.get('height'), 0);
    expect(harvestScrollbarH, 'Missing compact ::-webkit-scrollbar height on .nc-basecamp-harvest-cards').toBeGreaterThan(0);
    expect(harvestScrollbarH).toBeLessThanOrEqual(6);
    expect(unlockScrollbarH, 'Missing compact ::-webkit-scrollbar height on .nc-basecamp-unlock-strip').toBeGreaterThan(0);
    expect(unlockScrollbarH).toBeLessThanOrEqual(6);

    // 3. Extract active responsive media blocks in exact CSS cascade order
    const mq780Bodies = extractAllMediaBodies(css, /@media\s*\(\s*max-width:\s*1600px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/);
    expect(mq780Bodies.length).toBeGreaterThan(0);
    const mq680Bodies = extractAllMediaBodies(css, /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/);
    expect(mq680Bodies.length).toBeGreaterThan(0);
    const mq660Bodies = extractAllMediaBodies(css, /@media\s*\(\s*max-height:\s*660px\s*\)/);
    expect(mq660Bodies.length).toBeGreaterThan(0);

    const rules720 = [...baseRules, ...mq780Bodies.flatMap(parseFlatRules)];
    const rules640 = [
      ...rules720,
      ...mq680Bodies.flatMap(parseFlatRules),
      ...mq660Bodies.flatMap(parseFlatRules),
    ];

    const DUAL_PREFIX =
      '.nc-basecamp-harvest:not([hidden]) ~ .nc-basecamp-first-guide:not([hidden]) ~ .nc-basecamp-body';

    function computeDualVisibleBudget(
      viewportH: number,
      rules: readonly CssRuleEntry[],
    ): {
      readonly shellInnerH: number;
      readonly headerH: number;
      readonly harvestH: number;
      readonly firstGuideH: number;
      readonly bodyAvailableH: number;
      readonly dualChipsCapPx: number;
      readonly squadTotalH: number;
      readonly headroomPx: number;
    } {
      // Shell height
      const backdropPad = parseVerticalPadding(resolveDeclMap(rules, ['.nc-basecamp-backdrop']));
      const shellDecls = resolveDeclMap(rules, ['.nc-basecamp-shell']);
      const shellBorder = parseVerticalBorder(shellDecls);
      const rawShellH = shellDecls.get('height') ?? '100%';
      const minCapMatch = /min\(\s*(\d+)px\s*,\s*100%\s*\)/.exec(rawShellH);
      const availOuter = viewportH - backdropPad.top - backdropPad.bottom;
      const shellOuterH = minCapMatch
        ? Math.min(Number.parseInt(minCapMatch[1]!, 10), availOuter)
        : availOuter;
      const shellInnerH = shellOuterH - shellBorder.top - shellBorder.bottom;

      // Header height (parsed from padding + border + tallest child)
      const headerDecls = resolveDeclMap(rules, ['.nc-basecamp-header']);
      const headerPad = parseVerticalPadding(headerDecls);
      const headerBorder = parseVerticalBorder(headerDecls);
      const titleDecls = resolveDeclMap(rules, ['.nc-basecamp-title']);
      const titleH = Math.ceil(parsePx(titleDecls.get('font-size'), 16) * parseLineHeight(titleDecls, 1.25));
      const codexBtnH = parsePx(resolveDeclMap(rules, ['.nc-basecamp-codex-btn']).get('min-height'), 32);
      const resTextDecls = resolveDeclMap(rules, ['.nc-basecamp-resonance-text']);
      const resTrackH = parsePx(resolveDeclMap(rules, ['.nc-basecamp-resonance-track']).get('height'), 7);
      const resGap = parseRowGap(resolveDeclMap(rules, ['.nc-basecamp-resonance']));
      const resH = Math.ceil(parsePx(resTextDecls.get('font-size'), 12) * 1.4) + resGap + resTrackH;
      const headerH = headerPad.top + headerPad.bottom + headerBorder.top + headerBorder.bottom + Math.max(titleH, codexBtnH, resH);

      // Harvest strip height (parsed from padding + border + 2 gaps + head + cards + unlock + BOTH horizontal scrollbars!)
      const harvestDecls = resolveDeclMap(rules, ['.nc-basecamp-harvest']);
      const harvestPad = parseVerticalPadding(harvestDecls);
      const harvestBorder = parseVerticalBorder(harvestDecls);
      const harvestGap = parseRowGap(harvestDecls);
      const headMinH = parsePx(resolveDeclMap(rules, ['.nc-basecamp-harvest-head']).get('min-height'), 20);
      const cardDecls = resolveDeclMap(rules, ['.nc-basecamp-harvest-card']);
      const cardPad = parseVerticalPadding(cardDecls);
      const cardBorder = parseVerticalBorder(cardDecls);
      const harvestPortraitH = parsePx(resolveDeclMap(rules, ['.nc-basecamp-harvest-portrait']).get('height'), 36);
      const hNameDecls = resolveDeclMap(rules, ['.nc-basecamp-harvest-name']);
      const hMetaDecls = resolveDeclMap(rules, ['.nc-basecamp-harvest-meta']);
      const hInfoGap = parseRowGap(resolveDeclMap(rules, ['.nc-basecamp-harvest-info']));
      const hInfoH =
        Math.ceil(parsePx(hNameDecls.get('font-size'), 13) * parseLineHeight(hNameDecls, 1.25)) +
        hInfoGap +
        Math.ceil(parsePx(hMetaDecls.get('font-size'), 12) * parseLineHeight(hMetaDecls, 1.25));
      const harvestCardH = cardPad.top + cardPad.bottom + cardBorder.top + cardBorder.bottom + Math.max(harvestPortraitH, hInfoH);
      const harvestCardsRowH = harvestCardH + harvestScrollbarH;

      const unlockPillDecls = resolveDeclMap(rules, ['.nc-basecamp-unlock-pill']);
      const unlockPillPad = parseVerticalPadding(unlockPillDecls);
      const unlockPillBorder = parseVerticalBorder(unlockPillDecls);
      const unlockPillTextH = Math.ceil(
        parsePx(unlockPillDecls.get('font-size'), 12) * parseLineHeight(unlockPillDecls, 1.3),
      );
      const unlockStripRowH =
        unlockPillPad.top + unlockPillPad.bottom + unlockPillBorder.top + unlockPillBorder.bottom + unlockPillTextH + unlockScrollbarH;

      const harvestH =
        harvestPad.top +
        harvestPad.bottom +
        harvestBorder.top +
        harvestBorder.bottom +
        2 * harvestGap +
        headMinH +
        harvestCardsRowH +
        unlockStripRowH;

      // First-guide strip height (parsed from padding + border + max(dismissBtn min-height, 1-line text))
      const fgDecls = resolveDeclMap(rules, ['.nc-basecamp-first-guide']);
      const fgPad = parseVerticalPadding(fgDecls);
      const fgBorder = parseVerticalBorder(fgDecls);
      const fgDismissH = parsePx(resolveDeclMap(rules, ['.nc-basecamp-first-guide-dismiss']).get('min-height'), 20);
      const fgTextDecls = resolveDeclMap(rules, ['.nc-basecamp-first-guide-text']);
      const fgTextH = Math.ceil(parsePx(fgTextDecls.get('font-size'), 12) * parseLineHeight(fgTextDecls, 1.3));
      const firstGuideH = fgPad.top + fgPad.bottom + fgBorder.top + fgBorder.bottom + Math.max(fgDismissH, fgTextH);

      const bodyAvailableH = shellInnerH - headerH - harvestH - firstGuideH;

      // Left squad column height (parsed strictly from CSS; dual-visible compound selectors have higher specificity!)
      const squadColDecls = resolveDeclMap(rules, ['.nc-basecamp-squad-col', `${DUAL_PREFIX} .nc-basecamp-squad-col`]);
      const squadColPad = parseVerticalPadding(squadColDecls);
      const squadColGap = parseRowGap(squadColDecls);

      const colTitleDecls = resolveDeclMap(rules, ['.nc-basecamp-col-title']);
      const squadCountDecls = resolveDeclMap(rules, ['.nc-basecamp-squad-count']);
      const scPad = parseVerticalPadding(squadCountDecls);
      const scBorder = parseVerticalBorder(squadCountDecls);
      const colHeadH = Math.max(
        Math.ceil(parsePx(colTitleDecls.get('font-size'), 14) * 1.4),
        scPad.top + scPad.bottom + scBorder.top + scBorder.bottom + Math.ceil(parsePx(squadCountDecls.get('font-size'), 12) * 1.4),
      );

      const slotsGap = parseRowGap(resolveDeclMap(rules, ['.nc-basecamp-squad-slots']));
      const slotDecls = resolveDeclMap(rules, ['.nc-basecamp-slot', '.nc-basecamp-slot--filled']);
      const slotPad = parseVerticalPadding(slotDecls);
      const slotBorder = parseVerticalBorder(slotDecls);
      const slotRowGap = parseRowGap(slotDecls);
      const slotRow1H = parsePx(resolveDeclMap(rules, ['.nc-basecamp-promote-btn']).get('min-height'), 20);
      const slotPortraitH = parsePx(
        resolveDeclMap(rules, [
          '.nc-basecamp-slot-portrait',
          '.nc-basecamp-slot--filled .nc-basecamp-slot-portrait',
        ]).get('height'),
        28,
      );
      const slotInfoGap = parseRowGap(resolveDeclMap(rules, ['.nc-basecamp-slot-info']));
      const slotNameDecls = resolveDeclMap(rules, ['.nc-basecamp-slot-name']);
      const slotPillDecls = resolveDeclMap(rules, ['.nc-basecamp-pill-clan']);
      const slotPillBorder = parseVerticalBorder(slotPillDecls);
      const slotPillH =
        slotPillBorder.top +
        slotPillBorder.bottom +
        Math.ceil(parsePx(slotPillDecls.get('font-size'), 12) * parseLineHeight(slotPillDecls, 1.25));
      const slotStatDecls = resolveDeclMap(rules, ['.nc-basecamp-stat-row']);
      const slotInfoH =
        Math.max(
          Math.ceil(parsePx(slotNameDecls.get('font-size'), 13) * parseLineHeight(slotNameDecls, 1.2)),
          slotPillH,
        ) +
        slotInfoGap +
        Math.ceil(parsePx(slotStatDecls.get('font-size'), 12) * parseLineHeight(slotStatDecls, 1.2));
      const filledSlotH =
        slotPad.top + slotPad.bottom + slotBorder.top + slotBorder.bottom + slotRow1H + slotRowGap + Math.max(slotPortraitH, slotInfoH);
      const slotsTotalH = 3 * filledSlotH + 2 * slotsGap;

      const synDecls = resolveDeclMap(rules, ['.nc-basecamp-synergy']);
      const synPad = parseVerticalPadding(synDecls);
      const synBorder = parseVerticalBorder(synDecls);
      const synergyWorstH =
        synPad.top +
        synPad.bottom +
        synBorder.top +
        synBorder.bottom +
        Math.ceil(2 * parsePx(synDecls.get('font-size'), 12) * parseLineHeight(synDecls, 1.24));

      const loadoutSecDecls = resolveDeclMap(rules, [
        '.nc-basecamp-loadout-section',
        `${DUAL_PREFIX} .nc-basecamp-loadout-section`,
      ]);
      const loadoutSecPad = parseVerticalPadding(loadoutSecDecls);
      const loadoutSecBorder = parseVerticalBorder(loadoutSecDecls);
      const loadoutSecGap = parseRowGap(loadoutSecDecls);
      const loadoutGroupGap = parseRowGap(resolveDeclMap(rules, ['.nc-basecamp-loadout-group']));
      const loadoutLabelDecls = resolveDeclMap(rules, ['.nc-basecamp-loadout-label']);
      const loadoutLabelH = Math.ceil(
        parsePx(loadoutLabelDecls.get('font-size'), 12) * parseLineHeight(loadoutLabelDecls, 1.2),
      );
      const chipsDecls = resolveDeclMap(rules, [
        '.nc-basecamp-loadout-chips',
        `${DUAL_PREFIX} .nc-basecamp-loadout-chips`,
      ]);
      const chipsPad = parseVerticalPadding(chipsDecls);
      const chipMinH = parsePx(resolveDeclMap(rules, ['.nc-basecamp-loadout-chip']).get('min-height'), 20);
      const dualChipsCapPx = parsePx(chipsDecls.get('max-height'), 100);
      const diffGroupH = loadoutLabelH + loadoutGroupGap + (chipsPad.top + chipsPad.bottom + chipMinH);
      const relicGroupH = loadoutLabelH + loadoutGroupGap + dualChipsCapPx;

      const detailDecls = resolveDeclMap(rules, [
        '.nc-basecamp-loadout-detail',
        '.nc-basecamp-loadout-detail.nc-basecamp-loadout-detail--structured',
        `${DUAL_PREFIX} .nc-basecamp-loadout-detail.nc-basecamp-loadout-detail--structured`,
      ]);
      const detailPad = parseVerticalPadding(detailDecls);
      const detailBorder = parseVerticalBorder(detailDecls);
      const detailGap = parseRowGap(detailDecls);
      const detailUnbounded4LineH =
        detailPad.top +
        detailPad.bottom +
        detailBorder.top +
        detailBorder.bottom +
        Math.ceil(4 * parsePx(detailDecls.get('font-size'), 12) * parseLineHeight(detailDecls, 1.24)) +
        2 * detailGap;
      const detailCapPx = detailDecls.has('max-height')
        ? parsePx(detailDecls.get('max-height'), detailUnbounded4LineH)
        : detailUnbounded4LineH;
      const detailH = Math.min(detailUnbounded4LineH, detailCapPx);

      const loadoutSectionH =
        loadoutSecBorder.top +
        loadoutSecBorder.bottom +
        loadoutSecPad.top +
        loadoutSecPad.bottom +
        2 * loadoutSecGap +
        diffGroupH +
        relicGroupH +
        detailH;

      const embarkDecls = resolveDeclMap(rules, ['.nc-basecamp-embark-bar']);
      const embarkPad = parseVerticalPadding(embarkDecls);
      const embarkBorder = parseVerticalBorder(embarkDecls);
      const startBtnMinH = parsePx(resolveDeclMap(rules, ['.nc-basecamp-start-btn']).get('min-height'), 32);
      const embarkBarH =
        embarkPad.top + embarkPad.bottom + embarkBorder.top + embarkBorder.bottom + startBtnMinH;

      const squadTotalH =
        squadColPad.top +
        squadColPad.bottom +
        4 * squadColGap +
        colHeadH +
        slotsTotalH +
        synergyWorstH +
        loadoutSectionH +
        embarkBarH;

      return {
        shellInnerH,
        headerH,
        harvestH,
        firstGuideH,
        bodyAvailableH,
        dualChipsCapPx,
        squadTotalH,
        headroomPx: bodyAvailableH - squadTotalH,
      };
    }

    // 4. Dual-visible 1280x720 budget (with BOTH horizontal scrollbars active!)
    const budget720 = computeDualVisibleBudget(720, rules720);
    expect(budget720.dualChipsCapPx, '1280x720 dual-visible chip cap must show 3 full rows (>= 66px)').toBeGreaterThanOrEqual(66);
    expect(
      budget720.squadTotalH,
      `1280x720 dual-visible squad (${budget720.squadTotalH}px) must fit body (${budget720.bodyAvailableH}px; header=${budget720.headerH}, harvest=${budget720.harvestH}, guide=${budget720.firstGuideH}, chipsCap=${budget720.dualChipsCapPx})`,
    ).toBeLessThanOrEqual(budget720.bodyAvailableH);
    expect(
      budget720.headroomPx,
      `1280x720 dual-visible headroom (${budget720.headroomPx}px) must be >= 4px`,
    ).toBeGreaterThanOrEqual(4);

    // 5. Dual-visible 1024x640 budget (with BOTH horizontal scrollbars active!)
    const budget640 = computeDualVisibleBudget(640, rules640);
    expect(budget640.dualChipsCapPx, '1024x640 dual-visible chip cap must show 2 full rows (>= 44px)').toBeGreaterThanOrEqual(44);
    expect(
      budget640.squadTotalH,
      `1024x640 dual-visible squad (${budget640.squadTotalH}px) must fit body (${budget640.bodyAvailableH}px; header=${budget640.headerH}, harvest=${budget640.harvestH}, guide=${budget640.firstGuideH}, chipsCap=${budget640.dualChipsCapPx})`,
    ).toBeLessThanOrEqual(budget640.bodyAvailableH);
    expect(
      budget640.headroomPx,
      `1024x640 dual-visible headroom (${budget640.headroomPx}px) must be >= 4px`,
    ).toBeGreaterThanOrEqual(4);
  });
  it('enforces copy hygiene on baseCampOverlay.ts and all CSS redlines on styles.css', () => {
    const overlaySrc = readWorkspaceFile('src/ui/baseCampOverlay.ts');
    expect(overlaySrc).not.toContain('Math.random');
    expect(overlaySrc).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(overlaySrc).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);
    expect(findForbiddenTerm(overlaySrc)).toBeNull();
    expect(overlaySrc).not.toMatch(SLANG_RE);
    expect(overlaySrc).not.toMatch(FALSE_OPTION_B_HP_RE);

    const rawCss = readWorkspaceFile('src/ui/styles.css');
    const css = stripCssComments(rawCss);

    // Zero blur / pure black / pure white
    expect(css).not.toMatch(/backdrop-filter:\s*blur\s*\(/i);
    expect(css).not.toMatch(/-webkit-backdrop-filter\s*:/i);
    expect(css).not.toMatch(/filter:\s*blur\s*\(/i);
    expect(css).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(css).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);

    // Font floor >= 12px
    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }

    // All var(--nc-*) defined
    const definedVars = new Set(Array.from(css.matchAll(/(--nc-[a-z0-9-]+)\s*:/gi), (m) => m[1]));
    for (const m of css.matchAll(/var\(\s*(--nc-[a-z0-9-]+)\s*[,)]/gi)) {
      expect(definedVars.has(m[1]!), `Undefined CSS variable ${m[1]}`).toBe(true);
    }

    // Balanced braces
    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      expect(depth).toBeGreaterThanOrEqual(0);
    }
    expect(depth).toBe(0);

    // Strict cascade ordering: last @media (max-height: 780px) before first @media (max-height: 660px)
    const lastH780 = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660 = css.indexOf('@media (max-height: 660px)');
    expect(lastH780).toBeGreaterThan(-1);
    expect(firstH660).toBeGreaterThan(lastH780);

    // New selectors exist before responsive media section
    expect(css).toContain('.nc-basecamp-harvest-skip');
    expect(css).toContain('.nc-basecamp-harvest-overflow');
    expect(css).toContain('.nc-basecamp-first-guide');
    expect(css).toContain('.nc-basecamp-first-guide-dismiss');
    expect(css.indexOf('.nc-basecamp-harvest-overflow')).toBeLessThan(
      css.indexOf('@media (max-width: 1600px) and (max-height: 780px)'),
    );
    expect(css.indexOf('.nc-basecamp-first-guide')).toBeLessThan(
      css.indexOf('@media (max-width: 1600px) and (max-height: 780px)'),
    );
  });
});
