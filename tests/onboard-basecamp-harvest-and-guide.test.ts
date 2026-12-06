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

function createNoopCanvasCtx(): CanvasRenderingContext2D {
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

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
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
    if (this.children.length === 0) return this._textContent;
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

  public click(): void {
    if (this.tagName === 'BUTTON' && this.disabled) {
      return;
    }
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
      return createNoopCanvasCtx();
    }
    return null;
  }
}

interface InstalledEnv {
  readonly container: FakeElement;
  readonly createdCanvases: FakeElement[];
  readonly windowListeners: ListenerEntry[];
  readonly restore: () => void;
}

const DOM_KEYS = ['document', 'window', 'HTMLElement', 'HTMLButtonElement'] as const;

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;
let activeEnv: InstalledEnv | null = null;

function installFakeDom(): InstalledEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const container = new FakeElement('div');
  activeHost = container;
  const createdCanvases: FakeElement[] = [];
  const windowListeners: ListenerEntry[] = [];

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

  const fakeWin = {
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

  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });

  return {
    container,
    createdCanvases,
    windowListeners,
    restore() {
      activeHost = null;
      activeDoc = null;
      for (const [key, desc] of saved.entries()) {
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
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

  it('click-to-skip on .nc-basecamp-harvest-skip button flushes remaining reveal cleanly and destroy() leaks zero listeners', () => {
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

    ctrl.update(view, { isPreview: false, reducedMotion: false });
    const skipBtn = activeEnv.container.findByClass('nc-basecamp-harvest-skip')!;
    const cardsRow = activeEnv.container.findByClass('nc-basecamp-harvest-cards')!;
    const dismissBtn = activeEnv.container.findByClass('nc-basecamp-first-guide-dismiss')!;

    vi.advanceTimersByTime(250);
    expect(onCardReveal.mock.calls.length).toBeGreaterThan(0);
    expect(onCardReveal.mock.calls.length).toBeLessThan(26);

    skipBtn.click();
    expect(onCardReveal).toHaveBeenCalledTimes(26);
    expect(onUnlockHighlight).toHaveBeenCalledTimes(1);
    expect(skipBtn.hidden).toBe(true);

    ctrl.destroy();
    expect(activeEnv.windowListeners).toHaveLength(0);
    expect(cardsRow.listeners).toHaveLength(0);
    expect(skipBtn.listeners).toHaveLength(0);
    expect(dismissBtn.listeners).toHaveLength(0);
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

    // 2. First return with 0 newly bound beasts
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
    expect(zeroPactCopy).toBe(
      '初归灯台：兽谱收录与共鸣已永久保留。右侧可查各夜兽解锁条件——下局切 [2] 苔蚀兽叠虚弱再按 [P] 结契，即可持续壮大编队！',
    );
    assertCleanPlayerCopy(zeroPactCopy!, 'first-return 0-pact guide');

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
      const run2View = buildLiveBaseCampView({
        content: CONTENT_PACK,
        meta: {
          ...createDefaultMetaProgress(CONTENT_PACK),
          runsAttempted: 2,
          bestFloor: 2,
        },
      });
      ctrl.update(run2View, { isPreview: false, reducedMotion: true });
      expect(guideEl.hidden).toBe(false);
      expect(guideTextEl.textContent).toContain('兽谱共鸣已永久生效');

      // Veteran (runsAttempted = 3) automatically hides the guide
      const vetView = makeEarlyRunView({ runsAttempted: 3, lastRun: null });
      ctrl.update(vetView, { isPreview: false, reducedMotion: true });
      expect(guideEl.hidden).toBe(true);
    } finally {
      ctrl.destroy();
    }
  });
});

// =============================================================================
// 4. Static Source & CSS Redline Guardrails
// =============================================================================

describe('Track B Redlines: zero forbidden terms/slang/Math.random and strict styles.css invariants', () => {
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
    expect(css).toContain('.nc-basecamp-first-guide');
    expect(css).toContain('.nc-basecamp-first-guide-dismiss');
    expect(css.indexOf('.nc-basecamp-first-guide')).toBeLessThan(
      css.indexOf('@media (max-width: 1600px) and (max-height: 780px)'),
    );
  });
});
