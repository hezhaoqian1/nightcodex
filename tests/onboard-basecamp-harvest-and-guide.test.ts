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
} from '../src/ui/baseCampOverlay';
import {
  buildBaseCampView,
  buildLiveBaseCampView,
  createPreviewBaseCampView,
  type BaseCampLastRunView,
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
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  public canvasDrawCount = 0;
  public writeCount = 0;
  public readonly writeOps: string[] = [];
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

  return {
    container,
    doc: fakeDoc,
    win: fakeWin,
    createdCanvases,
    windowListeners,
    pendingRafs,
    flushOneRafFrame,
    flushAllRafFrames,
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

  it('[R1 P2-1] performs zero redundant DOM writes on unchanged reducedMotion update() and intermediate reveal ticks', () => {
    vi.useFakeTimers();
    activeEnv = installFakeDom();

    const view = makeLargeHarvestView(26, 17);
    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onCardReveal: vi.fn(),
      onUnlockHighlight: vi.fn(),
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
    });

    try {
      // 1. Repeated unchanged update() in reducedMotion: true must do 0 writes on harvest skip & first-guide nodes
      ctrl.update(view, { isPreview: false, reducedMotion: true });
      const skipBtn = activeEnv.container.findByClass('nc-basecamp-harvest-skip')!;
      const cardsRow = activeEnv.container.findByClass('nc-basecamp-harvest-cards')!;
      const guideEl = activeEnv.container.findByClass('nc-basecamp-first-guide')!;
      const guideTextEl = activeEnv.container.findByClass('nc-basecamp-first-guide-text')!;
      const dismissBtn = activeEnv.container.findByClass('nc-basecamp-first-guide-dismiss')!;

      skipBtn.resetWrites();
      cardsRow.resetWrites();
      guideEl.resetWrites();
      guideTextEl.resetWrites();
      dismissBtn.resetWrites();

      ctrl.update(view, { isPreview: false, reducedMotion: true });
      ctrl.update(view, { isPreview: false, reducedMotion: true });

      expect(skipBtn.writeCount, `skipBtn writes: ${skipBtn.writeOps.join(', ')}`).toBe(0);
      expect(cardsRow.writeCount, `cardsRow writes: ${cardsRow.writeOps.join(', ')}`).toBe(0);
      expect(guideEl.writeCount, `guideEl writes: ${guideEl.writeOps.join(', ')}`).toBe(0);
      expect(guideTextEl.writeCount, `guideTextEl writes: ${guideTextEl.writeOps.join(', ')}`).toBe(0);
      expect(dismissBtn.writeCount, `dismissBtn writes: ${dismissBtn.writeOps.join(', ')}`).toBe(0);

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
});

// =============================================================================
// 4. Static Source & CSS Redline Guardrails
// =============================================================================

describe('Track B Redlines: zero forbidden terms/slang/Math.random and strict styles.css invariants', () => {
  it('[F-03] enforces 0px skip-hide layout shift and 1280x720 post-run vertical fit with both harvest & first-guide visible', () => {
    const css = stripCssComments(readWorkspaceFile('src/ui/styles.css'));

    // 1. .nc-basecamp-harvest-head pins min-height: 20px so hiding harvestSkipBtn produces 0px shift
    const harvestHeadMatch = /\.nc-basecamp-harvest-head\s*\{([^}]*)\}/.exec(css);
    expect(harvestHeadMatch).not.toBeNull();
    expect(harvestHeadMatch![1]).toMatch(/min-height:\s*20px/);

    // 2. Inside @media (max-width: 1600px) and (max-height: 780px), compound sibling rule caps chips to 82px
    const mq780Start = css.indexOf('@media (max-width: 1600px) and (max-height: 780px)');
    expect(mq780Start).toBeGreaterThan(-1);
    const mq780Open = css.indexOf('{', mq780Start);
    let depth = 0;
    let mq780Body = '';
    for (let i = mq780Open; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          mq780Body = css.slice(mq780Open + 1, i);
          break;
        }
      }
    }
    const dualVisibleRule =
      /\.nc-basecamp-harvest:not\(\[hidden\]\)\s*~\s*\.nc-basecamp-first-guide:not\(\[hidden\]\)\s*~\s*\.nc-basecamp-body\s+\.nc-basecamp-loadout-chips\s*\{([^}]*)\}/.exec(
        mq780Body,
      );
    expect(dualVisibleRule, 'Missing 720p dual-visible harvest+guide chip cap rule').not.toBeNull();
    const dualChipsCapPx = Number.parseInt(/max-height:\s*(\d+)px/.exec(dualVisibleRule![1] ?? '')?.[1] ?? '0', 10);
    expect(dualChipsCapPx).toBe(82);

    // 3. Exact 1280x720 vertical box-model check when BOTH .nc-basecamp-harvest & .nc-basecamp-first-guide are visible
    const shellInnerH = 720 - 14 * 2 - 2; // 690px
    const headerH = 51;
    // harvest at 720p: padding 3*2 + border 1 + 2 gaps (2*2) + head (min-height 20) + cards (38) + unlock (21) = 90px
    const harvestH = 3 * 2 + 1 + 2 * 2 + 20 + 38 + 21; // 90px
    // first-guide at 720p: padding 3*2 + border 1 + min-height 20 (single line at 1280px width) = 27px
    const firstGuideH = 3 * 2 + 1 + 20; // 27px
    const bodyAvailableH = shellInnerH - headerH - harvestH - firstGuideH; // 522px
    // squad total with dual-visible 82px chip cap (baseline 472px at 42px chips + 40px delta = 512px)
    const squadTotalH = 472 + (dualChipsCapPx - 42); // 512px
    expect(squadTotalH, `1280x720 dual-visible squad height (${squadTotalH}px) must fit body (${bodyAvailableH}px)`).toBeLessThanOrEqual(bodyAvailableH);
    expect(bodyAvailableH - squadTotalH).toBeGreaterThanOrEqual(8);

    // 4. Inside @media (max-width: 1120px), (max-height: 680px), dual-visible compound rule preserves 66px cap
    const mq680Start = css.indexOf('@media (max-width: 1120px), (max-height: 680px)', mq780Start);
    expect(mq680Start).toBeGreaterThan(mq780Start);
    const mq680Open = css.indexOf('{', mq680Start);
    let d680 = 0;
    let mq680Body = '';
    for (let i = mq680Open; i < css.length; i += 1) {
      if (css[i] === '{') d680 += 1;
      else if (css[i] === '}') {
        d680 -= 1;
        if (d680 === 0) {
          mq680Body = css.slice(mq680Open + 1, i);
          break;
        }
      }
    }
    const dualVisible640 =
      /\.nc-basecamp-harvest:not\(\[hidden\]\)\s*~\s*\.nc-basecamp-first-guide:not\(\[hidden\]\)\s*~\s*\.nc-basecamp-body\s+\.nc-basecamp-loadout-chips\s*\{([^}]*)\}/.exec(
        mq680Body,
      );
    expect(dualVisible640, 'Missing 640p dual-visible harvest+guide 66px chip cap rule').not.toBeNull();
    expect(dualVisible640![1]).toMatch(/max-height:\s*66px/);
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
