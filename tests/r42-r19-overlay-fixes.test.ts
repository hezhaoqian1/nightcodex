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
import { createDefaultMetaProgress, type MetaProgress } from '../src/save/storage';
import { createRun, type RunState } from '../src/sim/index';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import {
  buildBaseCampView,
  buildLiveBaseCampView,
  createPreviewBaseCampView,
} from '../src/ui/baseCampView';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type { SettlementView } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM & Canvas2D Harness (tracks canvases, listeners, focus)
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
  public tabIndex = -1;
  public width = 0;
  public height = 0;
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
    contains: (token: string): boolean => {
      return this.className.split(/\s+/).filter(Boolean).includes(token);
    },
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
  readonly createdCanvases: FakeElement[];
  readonly createdElements: FakeElement[];
  readonly windowListeners: ListenerEntry[];
  readonly dispatchWindowKeyDown: (partial: Partial<KeyboardEvent>) => {
    readonly defaultPrevented: boolean;
    readonly immediatePropagationStopped: boolean;
    readonly propagationStopped: boolean;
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
] as const;

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;
let activeEnv: InstalledEnv | null = null;

function installFakeDom(): InstalledEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const host = new FakeElement('div');
  activeHost = host;
  const createdCanvases: FakeElement[] = [];
  const createdElements: FakeElement[] = [];
  const windowListeners: ListenerEntry[] = [];

  const doc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      const el = new FakeElement(tag);
      createdElements.push(el);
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
    devicePixelRatio: 2,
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

  return {
    host,
    doc,
    createdCanvases,
    createdElements,
    windowListeners,
    dispatchWindowKeyDown(partial: Partial<KeyboardEvent>) {
      let prevented = Boolean(partial.defaultPrevented);
      let immediateStopped = false;
      let stopped = false;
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
        immediatePropagationStopped: immediateStopped,
        propagationStopped: stopped,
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

function makeRichSettlement(overrides?: Partial<SettlementView>): SettlementView {
  return {
    outcome: 'victory',
    floorReached: 5,
    maxFloor: 5,
    turnsElapsed: 84,
    battlesWon: 7,
    pactsSucceeded: 3,
    pactsAttempted: 4,
    relicsCollected: 3,
    codexBoundCount: 8,
    previousCodexBoundCount: 3,
    codexTotalSpecies: 48,
    nextRunBonusPct: 1.7,
    nextRunBonusLabel: '+1.7%',
    runBonusDeltaLabel: '+1.1%',
    newlyBoundSpecies: ['檐鸣兽', '苔蚀兽', '烛烬兽'],
    newlyBoundBeasts: [
      { speciesId: 'echo_eave', name: '檐鸣兽', clan: 'echo', element: 'metal' },
      { speciesId: 'corrode_moss', name: '苔蚀兽', clan: 'corrode', element: 'wood' },
      { speciesId: 'ember_candle', name: '烛烬兽', clan: 'ember', element: 'fire' },
    ],
    ...overrides,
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

afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
  drawCreatureSpy.mockClear();
  drawClanEmblemSpy.mockClear();
  drawElementEmblemSpy.mockClear();
  vi.useRealTimers();
});

// =============================================================================
// 1. Settlement Overlay: R19 Finding 4 [P1] + Keyboard Hardening
// =============================================================================

describe('R42 Settlement Overlay: R19 Finding 4 [P1] motion-toggle idempotence & keyboard hardening', () => {
  it('flushes ONLY still-sealed cards and pending unlock banner when switching full -> reduced motion mid-flip, without re-sealing or replaying audio', () => {
    vi.useFakeTimers();
    activeEnv = installFakeDom();
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const revealed: Array<{ index: number; speciesId: string }> = [];
    const unlocks: number[] = [];

    const overlay = mountSettlementOverlay(activeEnv.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
      onCardReveal: (index, speciesId) => revealed.push({ index, speciesId }),
      onUnlockHighlight: (count) => unlocks.push(count),
    });

    const settlement = makeRichSettlement();
    overlay.update(settlement, codex, false, { reducedMotion: false });
    const chipsBefore = activeEnv.host.findAllByClass('nc-settlement-beast-chip');
    const banner = activeEnv.host.findByClass('nc-settlement-unlock-banner');
    expect(chipsBefore).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(4);

    // Advance 160ms: only card 0 flips
    vi.advanceTimersByTime(160);
    expect(revealed).toEqual([{ index: 0, speciesId: 'echo_eave' }]);
    expect(chipsBefore[0]!.getAttribute('data-revealed')).toBe('true');
    expect(chipsBefore[1]!.getAttribute('data-revealed')).toBe('false');
    expect(chipsBefore[2]!.getAttribute('data-revealed')).toBe('false');
    expect(banner?.getAttribute('data-ding')).toBe('false');
    expect(vi.getTimerCount()).toBe(3);

    // Toggle to reducedMotion mid-flip: must NOT rebuild DOM or re-fire card 0!
    overlay.update(settlement, codex, false, { reducedMotion: true });
    expect(vi.getTimerCount()).toBe(0);

    const chipsAfter = activeEnv.host.findAllByClass('nc-settlement-beast-chip');
    expect(chipsAfter).toEqual(chipsBefore);
    for (const chip of chipsAfter) {
      expect(chip.classList.contains('nc-settlement-beast-chip--sealed')).toBe(false);
      expect(chip.classList.contains('nc-settlement-beast-chip--revealed')).toBe(true);
      expect(chip.getAttribute('data-revealed')).toBe('true');
    }
    expect(banner?.classList.contains('nc-settlement-unlock-banner--pending')).toBe(false);
    expect(banner?.classList.contains('nc-settlement-unlock-banner--ding')).toBe(true);
    expect(banner?.getAttribute('data-ding')).toBe('true');

    // Exact 3 total card reveals (card 0 was NOT re-fired!) and 1 unlock highlight
    expect(revealed).toEqual([
      { index: 0, speciesId: 'echo_eave' },
      { index: 1, speciesId: 'corrode_moss' },
      { index: 2, speciesId: 'ember_candle' },
    ]);
    expect(unlocks).toEqual([3]);

    // Switching back reduced -> full -> reduced on already-revealed cards must be a strict NO-OP
    overlay.update(settlement, codex, false, { reducedMotion: false });
    expect(vi.getTimerCount()).toBe(0);
    expect(revealed).toHaveLength(3);
    expect(unlocks).toEqual([3]);
    for (const chip of chipsAfter) {
      expect(chip.classList.contains('nc-settlement-beast-chip--sealed')).toBe(false);
      expect(chip.classList.contains('nc-settlement-beast-chip--revealed')).toBe(true);
      expect(chip.getAttribute('data-revealed')).toBe('true');
    }
    expect(banner?.classList.contains('nc-settlement-unlock-banner--ding')).toBe(true);
    expect(banner?.getAttribute('data-ding')).toBe('true');

    overlay.update(settlement, codex, false, { reducedMotion: true });
    expect(vi.getTimerCount()).toBe(0);
    expect(revealed).toHaveLength(3);
    expect(unlocks).toEqual([3]);

    // Also verify toggling full -> reduced after ALL cards flipped (t=680ms) while ONLY banner is still pending
    overlay.update(null, codex, false);
    revealed.length = 0;
    unlocks.length = 0;
    overlay.update(settlement, codex, false, { reducedMotion: false });
    vi.advanceTimersByTime(680); // cards 0, 1, 2 all flipped; banner timer still pending (1 timer left)
    expect(revealed).toHaveLength(3);
    expect(unlocks).toEqual([]);
    expect(vi.getTimerCount()).toBe(1);
    overlay.update(settlement, codex, false, { reducedMotion: true });
    expect(vi.getTimerCount()).toBe(0);
    expect(revealed).toHaveLength(3); // zero duplicate card flips
    expect(unlocks).toEqual([3]); // banner immediately promoted and dinged once
    expect(banner?.classList.contains('nc-settlement-unlock-banner--ding')).toBe(true);
    expect(banner?.getAttribute('data-ding')).toBe('true');

    overlay.destroy();
  });

  it('does nothing when toggling reduced -> full motion after opening in reduced motion (zero re-sealing or replayed card-flip audio)', () => {
    vi.useFakeTimers();
    activeEnv = installFakeDom();
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const onCardReveal = vi.fn();
    const onUnlockHighlight = vi.fn();

    const overlay = mountSettlementOverlay(activeEnv.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onCardReveal,
      onUnlockHighlight,
    });

    const settlement = makeRichSettlement();
    overlay.update(settlement, codex, false, { reducedMotion: true });
    expect(onCardReveal).toHaveBeenCalledTimes(3);
    expect(onUnlockHighlight).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    // Toggle reduced -> full while open: zero re-sealing, zero timers, zero replayed audio
    overlay.update(settlement, codex, false, { reducedMotion: false });
    expect(vi.getTimerCount()).toBe(0);
    expect(onCardReveal).toHaveBeenCalledTimes(3);
    expect(onUnlockHighlight).toHaveBeenCalledTimes(1);

    const chips = activeEnv.host.findAllByClass('nc-settlement-beast-chip');
    expect(chips.every((c) => c.getAttribute('data-revealed') === 'true')).toBe(true);
    expect(chips.every((c) => !c.classList.contains('nc-settlement-beast-chip--sealed'))).toBe(true);
    const banner = activeEnv.host.findByClass('nc-settlement-unlock-banner');
    expect(banner?.getAttribute('data-ding')).toBe('true');

    overlay.destroy();
  });

  it('flushes fallback-name pills mid-flip and resets unlockHighlightFiredForOpen when genuinely new settlement data arrives without intermediate update(null)', () => {
    vi.useFakeTimers();
    activeEnv = installFakeDom();
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const onCardReveal = vi.fn();
    const onUnlockHighlight = vi.fn();

    const overlay = mountSettlementOverlay(activeEnv.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onCardReveal,
      onUnlockHighlight,
    });

    // Run 1: fallback names only, flush mid-flip after first pill reveals
    const run1 = makeRichSettlement({
      outcome: 'defeat',
      floorReached: 2,
      turnsElapsed: 31,
      newlyBoundBeasts: [],
      newlyBoundSpecies: ['檐鸣兽', '苔蚀兽'],
    });
    overlay.update(run1, codex, false, { reducedMotion: false });
    vi.advanceTimersByTime(160);
    expect(onCardReveal).toHaveBeenCalledTimes(1);

    overlay.update(run1, codex, false, { reducedMotion: true });
    expect(vi.getTimerCount()).toBe(0);
    expect(onCardReveal).toHaveBeenCalledTimes(2);
    expect(onUnlockHighlight).toHaveBeenCalledTimes(1);
    const pills = activeEnv.host.findAllByClass('nc-settlement-beast-pill');
    expect(pills.every((p) => p.getAttribute('data-revealed') === 'true')).toBe(true);

    // Run 2 arrives directly (no update(null)) with different run identity (outcome/floor/turns)
    // even if newlyBoundSpecies / deltaLabel happen to match -> must reset unlockHighlightFiredForOpen!
    const run2 = makeRichSettlement({
      outcome: 'victory',
      floorReached: 5,
      turnsElapsed: 92,
      newlyBoundBeasts: [],
      newlyBoundSpecies: ['檐鸣兽', '苔蚀兽'],
    });
    overlay.update(run2, codex, false, { reducedMotion: true });
    expect(onCardReveal).toHaveBeenCalledTimes(4);
    expect(onUnlockHighlight).toHaveBeenCalledTimes(2);

    overlay.destroy();
  });

  it('guards onWindowKeyDown against already defaultPrevented events and calls stopImmediatePropagation when handling Tab', () => {
    activeEnv = installFakeDom();
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const overlay = mountSettlementOverlay(activeEnv.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    overlay.update(makeRichSettlement(), codex, false, { reducedMotion: true });

    const baseCampBtn = activeEnv.host.findByClass('nc-settlement-basecamp-btn')!;
    const codexBtn = activeEnv.host
      .findAll((el) => el.tagName === 'BUTTON')
      .find((b) => b.textContent.includes('翻阅兽谱'))!;

    // Pre-prevented Tab event MUST be ignored completely (focus does NOT wrap, stopImmediatePropagation NOT called)
    baseCampBtn.focus();
    const prePrevented = activeEnv.dispatchWindowKeyDown({
      key: 'Tab',
      shiftKey: true,
      defaultPrevented: true,
    });
    expect(activeEnv.doc.activeElement).toBe(baseCampBtn);
    expect(prePrevented.immediatePropagationStopped).toBe(false);

    // Normal Shift+Tab wrap handles Tab and stops immediate propagation so lower window listeners never fire
    const downstreamSpy = vi.fn();
    window.addEventListener('keydown', downstreamSpy, true);
    const wrapped = activeEnv.dispatchWindowKeyDown({ key: 'Tab', shiftKey: true });
    expect(wrapped.defaultPrevented).toBe(true);
    expect(wrapped.immediatePropagationStopped).toBe(true);
    expect(activeEnv.doc.activeElement).toBe(codexBtn);
    expect(downstreamSpy).not.toHaveBeenCalled();

    window.removeEventListener('keydown', downstreamSpy, true);
    overlay.destroy();
  });
});

// =============================================================================
// 2. Base Camp Overlay: R19 Finding 3 [P1] Caching + Keyboard Hardening
// =============================================================================

describe('R42 Base Camp Overlay: R19 Finding 3 [P1] portrait & roster caching + keyboard hardening', () => {
  it('reuses cached roster cards and squad/roster portrait & emblem canvases with 0 drawCreature calls on clicks, promotes, and filter switches', () => {
    activeEnv = installFakeDom();
    const meta = makeMetaWithBound(
      ['echo_eave', 'corrode_moss', 'ember_candle', 'corrode_salt', 'corrode_rust', 'seal_stele'],
      { selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'] },
    );

    let currentStarterIds = ['echo_eave', 'corrode_moss', 'ember_candle'];
    const makeView = () =>
      buildLiveBaseCampView({
        content: CONTENT_PACK,
        meta: { ...meta, selectedStarterIds: currentStarterIds },
      });

    const ctrl = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onToggleStarter: (id) => {
        currentStarterIds = currentStarterIds.includes(id)
          ? currentStarterIds.filter((s) => s !== id)
          : [...currentStarterIds, id];
        ctrl.update(makeView(), { reducedMotion: true });
      },
      onPromoteLead: (id) => {
        currentStarterIds = [id, ...currentStarterIds.filter((s) => s !== id)];
        ctrl.update(makeView(), { reducedMotion: true });
      },
      onResetDefaultSquad: vi.fn(),
      onStartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });

    const expectedStarterPoolCount = new Set<string>([
      ...SANCTUARY_DEFAULT_STARTER_SPECIES_IDS,
      ...SANCTUARY_UNLOCK_RULES.flatMap((rule) =>
        rule.reward.kind === 'starter_species' ? [rule.reward.speciesId] : [],
      ),
    ]).size;

    // Initial render draws squad (3) + roster (expectedStarterPoolCount) creatures
    ctrl.update(makeView(), { reducedMotion: true });
    expect(drawCreatureSpy).toHaveBeenCalledTimes(3 + expectedStarterPoolCount);

    const initialRosterCards = new Map<string, FakeElement>();
    const initialRosterCanvases = new Map<string, FakeElement>();
    for (const card of activeEnv.host.findAllByClass('nc-starter-card')) {
      const id = card.dataset.speciesId!;
      initialRosterCards.set(id, card);
      initialRosterCanvases.set(id, card.findByClass('nc-starter-portrait')!);
    }
    const initialSquadCanvases = new Map<string, FakeElement>();
    for (const slot of activeEnv.host.findAllByClass('nc-basecamp-slot--filled')) {
      initialSquadCanvases.set(slot.dataset.speciesId!, slot.findByClass('nc-basecamp-slot-portrait')!);
    }

    drawCreatureSpy.mockClear();
    drawClanEmblemSpy.mockClear();
    drawElementEmblemSpy.mockClear();

    // 1. Promote slot 2 (`corrode_moss`) -> 0 drawCreature, 0 emblem redraws, all canvases & roster cards identical
    const promoteMoss = activeEnv.host
      .findAll((el) => el.dataset.action === 'promote' && el.dataset.speciesId === 'corrode_moss')[0]!;
    promoteMoss.click();
    expect(drawCreatureSpy).toHaveBeenCalledTimes(0);
    expect(drawClanEmblemSpy).toHaveBeenCalledTimes(0);
    expect(drawElementEmblemSpy).toHaveBeenCalledTimes(0);

    for (const card of activeEnv.host.findAllByClass('nc-starter-card')) {
      const id = card.dataset.speciesId!;
      expect(card).toBe(initialRosterCards.get(id));
      expect(card.findByClass('nc-starter-portrait')).toBe(initialRosterCanvases.get(id));
    }
    for (const slot of activeEnv.host.findAllByClass('nc-basecamp-slot--filled')) {
      expect(slot.findByClass('nc-basecamp-slot-portrait')).toBe(
        initialSquadCanvases.get(slot.dataset.speciesId!),
      );
    }

    // 2. Focus & click selected starter card (`ember_candle`) to remove -> 0 drawCreature, DOM identity & focus preserved!
    const emberCard = initialRosterCards.get('ember_candle')!;
    emberCard.focus();
    emberCard.click();
    expect(drawCreatureSpy).toHaveBeenCalledTimes(0);
    expect(drawClanEmblemSpy).toHaveBeenCalledTimes(0);
    expect(drawElementEmblemSpy).toHaveBeenCalledTimes(0);
    expect(activeEnv.doc.activeElement).toBe(emberCard);
    expect(emberCard.classList.contains('nc-starter-card--unlocked')).toBe(true);
    expect(emberCard.classList.contains('nc-starter-card--selected')).toBe(false);
    expect(emberCard.getAttribute('aria-pressed')).toBe('false');
    expect(emberCard.textContent).toContain('点击入队');

    // Previously squad-full unlocked card (`corrode_rust`) is now enabled and aria-disabled cleared
    const rustCard = initialRosterCards.get('corrode_rust')!;
    expect(rustCard.disabled).toBe(false);
    expect(rustCard.getAttribute('aria-disabled')).toBeNull();

    // 3. Re-add `ember_candle` (already cached in squadPortraitCache!) -> 0 drawCreature calls
    emberCard.click();
    expect(drawCreatureSpy).toHaveBeenCalledTimes(0);
    expect(emberCard.classList.contains('nc-starter-card--selected')).toBe(true);
    expect(emberCard.getAttribute('aria-pressed')).toBe('true');
    // R44 quick-swap: full 3/3 squad keeps unselected unlocked cards enabled with slot-3 swap hint
    expect(rustCard.disabled).toBe(false);
    expect(rustCard.getAttribute('aria-disabled')).toBeNull();
    expect(rustCard.textContent).toContain('点击替换 [3] 烛烬兽');

    // 4. Swap `ember_candle` out and add `corrode_rust` (same clan as `corrode_moss`!)
    emberCard.click();
    drawCreatureSpy.mockClear();
    drawClanEmblemSpy.mockClear();
    drawElementEmblemSpy.mockClear();
    rustCard.click();
    // Only 1 drawCreature call for `corrode_rust`'s never-cached 44px squad portrait; 0 roster redraws!
    expect(drawCreatureSpy).toHaveBeenCalledTimes(1);

    // Two corrode squad members MUST have two distinct clan emblem canvases in their slots!
    const filledSlots = activeEnv.host.findAllByClass('nc-basecamp-slot--filled');
    const clanEmblemCanvases = filledSlots.map(
      (slot) => slot.findByClass('nc-basecamp-pill-clan')!.findByClass('nc-basecamp-mini-emblem')!,
    );
    expect(new Set(clanEmblemCanvases).size).toBe(3);

    // Promoting `corrode_rust` to lead now performs 0 drawCreature and 0 emblem calls!
    drawCreatureSpy.mockClear();
    drawClanEmblemSpy.mockClear();
    drawElementEmblemSpy.mockClear();
    const promoteRust = activeEnv.host
      .findAll((el) => el.dataset.action === 'promote' && el.dataset.speciesId === 'corrode_rust')[0]!;
    promoteRust.click();
    expect(drawCreatureSpy).toHaveBeenCalledTimes(0);
    expect(drawClanEmblemSpy).toHaveBeenCalledTimes(0);
    expect(drawElementEmblemSpy).toHaveBeenCalledTimes(0);

    // 5. Filter tab switches reuse cached roster cards with 0 drawCreature calls and zero duplicates
    const findFilter = (kind: string, val: string) =>
      activeEnv!.host.findAll((el) => el.dataset.filterKind === kind && el.dataset.filterValue === val)[0]!;
    findFilter('availability', 'unlocked').click();
    findFilter('clan', 'corrode').click();
    findFilter('availability', 'locked').click();
    findFilter('clan', 'all').click();
    findFilter('availability', 'all').click();
    expect(drawCreatureSpy).toHaveBeenCalledTimes(0);

    const rosterGrid = activeEnv.host.findByClass('nc-basecamp-roster-grid')!;
    expect(rosterGrid.children).toHaveLength(expectedStarterPoolCount);
    expect(new Set(rosterGrid.children).size).toBe(expectedStarterPoolCount);
    for (const card of activeEnv.host.findAllByClass('nc-starter-card')) {
      expect(card).toBe(initialRosterCards.get(card.dataset.speciesId!));
    }

    ctrl.destroy();
  });

  it('zeroes all cached canvases and removes all roster & window listeners on update(null) and destroy()', () => {
    activeEnv = installFakeDom();
    const view = createPreviewBaseCampView();
    const ctrl = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onToggleStarter: vi.fn(),
      onPromoteLead: vi.fn(),
      onStartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });

    ctrl.update(view, { reducedMotion: true });
    const firstBatchCanvases = [...activeEnv.createdCanvases];
    const firstBatchCards = activeEnv.host.findAllByClass('nc-starter-card');
    expect(firstBatchCanvases.length).toBeGreaterThan(0);
    expect(firstBatchCanvases.some((c) => c.width > 0 && c.height > 0)).toBe(true);

    // update(null) MUST zero EVERY cached canvas and clean up all interactive card click listeners
    ctrl.update(null);
    for (const canvas of firstBatchCanvases) {
      expect(canvas.width).toBe(0);
      expect(canvas.height).toBe(0);
    }
    for (const card of firstBatchCards) {
      expect(card.listeners).toHaveLength(0);
    }

    // Re-open and destroy() MUST zero every canvas and remove all listeners (including window keydown)
    ctrl.update(view, { reducedMotion: true });
    const allCanvases = [...activeEnv.createdCanvases];
    const secondBatchCards = activeEnv.host.findAllByClass('nc-starter-card');
    ctrl.destroy();

    for (const canvas of allCanvases) {
      expect(canvas.width).toBe(0);
      expect(canvas.height).toBe(0);
    }
    for (const card of secondBatchCards) {
      expect(card.listeners).toHaveLength(0);
    }
    expect(activeEnv.windowListeners).toHaveLength(0);
  });

  it('checks defaultPrevented before Tab and calls stopImmediatePropagation when handling Tab, KeyC, and Enter', () => {
    activeEnv = installFakeDom();
    const onOpenCodex = vi.fn();
    const onStartRun = vi.fn();
    const ctrl = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onToggleStarter: vi.fn(),
      onOpenCodex,
      onStartRun,
    });
    ctrl.update(createPreviewBaseCampView(), { isPreview: false, reducedMotion: true });

    const downstreamSpy = vi.fn();
    window.addEventListener('keydown', downstreamSpy, true);

    // 1. Pre-prevented Tab MUST be ignored before Tab trapping runs
    activeEnv.doc.activeElement = null;
    const prePreventedTab = activeEnv.dispatchWindowKeyDown({
      key: 'Tab',
      defaultPrevented: true,
    });
    expect(prePreventedTab.immediatePropagationStopped).toBe(false);
    expect(activeEnv.doc.activeElement).toBeNull();

    // 2. Normal Tab handled by Base Camp calls stopImmediatePropagation
    downstreamSpy.mockClear();
    const handledTab = activeEnv.dispatchWindowKeyDown({ key: 'Tab' });
    expect(handledTab.defaultPrevented).toBe(true);
    expect(handledTab.immediatePropagationStopped).toBe(true);
    expect(downstreamSpy).not.toHaveBeenCalled();

    // 3. KeyC handled by Base Camp calls preventDefault + stopImmediatePropagation
    downstreamSpy.mockClear();
    activeEnv.doc.activeElement = null;
    const handledC = activeEnv.dispatchWindowKeyDown({ code: 'KeyC', key: 'c' });
    expect(handledC.defaultPrevented).toBe(true);
    expect(handledC.immediatePropagationStopped).toBe(true);
    expect(onOpenCodex).toHaveBeenCalledTimes(1);
    expect(downstreamSpy).not.toHaveBeenCalled();

    // 4. Enter (when focus is not on a button/link) calls preventDefault + stopImmediatePropagation
    downstreamSpy.mockClear();
    activeEnv.doc.activeElement = null;
    const handledEnter = activeEnv.dispatchWindowKeyDown({ key: 'Enter' });
    expect(handledEnter.defaultPrevented).toBe(true);
    expect(handledEnter.immediatePropagationStopped).toBe(true);
    expect(onStartRun).toHaveBeenCalledTimes(1);
    expect(downstreamSpy).not.toHaveBeenCalled();

    window.removeEventListener('keydown', downstreamSpy, true);
    ctrl.destroy();
  });
});

// =============================================================================
// 3. Unified Settlement & Base Camp Resonance Rounding (baseCampView.ts)
// =============================================================================

describe('R42 Unified Resonance Rounding: baseCampView matches liveAdapter (Math.round(bp / 10) / 10)', () => {
  it('rounds 8/48 (166 bp) to +1.7% and 3/48 -> 8/48 delta to +1.1% identically to Settlement liveAdapter', () => {
    const eightBound = CONTENT_PACK.species.slice(0, 8).map((s) => s.id);
    const newlyPacted = eightBound.slice(3, 8); // 5 newly bound (3/48 -> 8/48)
    const meta = makeMetaWithBound(eightBound, {
      lastRunSummary: {
        outcome: 'victory',
        floorReached: 5,
        maxFloors: 5,
        battlesWon: 10,
        newlyPactedSpeciesIds: newlyPacted,
        difficultyId: 'standard',
        deathCause: null,
      },
      lastRunUnlocks: [],
    });

    // Dynamic bp & unified half-up rounding for 8 / totalSpecies vs 3 / totalSpecies
    const totalSp = CONTENT_PACK.species.length;
    const expectedBp8 = Math.floor((8 * 1000) / totalSp);
    const expectedBp3 = Math.floor((3 * 1000) / totalSp);
    const tenths8 = Math.round(Math.min(1000, expectedBp8) / 10);
    const tenths3 = Math.round(Math.min(1000, expectedBp3) / 10);
    const fmtTenths = (t: number): string => (t % 10 === 0 ? `+${t / 10}%` : `+${(t / 10).toFixed(1)}%`);
    const expectedPct8 = tenths8 / 10;
    const expectedLabel8 = fmtTenths(tenths8);
    const expectedDelta8 = fmtTenths(Math.max(0, tenths8 - tenths3));

    expect(meta.codex.globalBonusBp).toBe(expectedBp8);

    // 1. Live Base Camp projection
    const liveCamp = buildLiveBaseCampView({
      content: CONTENT_PACK,
      meta,
      previousCodexBoundCount: 3,
      relicsCollected: 2,
    });
    expect(liveCamp.globalBonusPct).toBe(expectedPct8);
    expect(liveCamp.globalBonusSummary).toContain(expectedLabel8);
    expect(liveCamp.lastRun?.bonusPctAfter).toBe(expectedPct8);
    expect(liveCamp.lastRun?.bonusDeltaLabel).toBe(expectedDelta8);

    // 2. Compare directly with liveAdapter Settlement projection for the exact same run
    const baseRun = createRun(42, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const terminalRun: RunState = {
      ...baseRun,
      phase: 'victory',
      codex: meta.codex,
      stats: {
        ...baseRun.stats,
        maxFloorReached: 5,
        battlesWon: 10,
        newlyPactedSpeciesIds: newlyPacted,
      },
    };
    const settlementVm = projectRunStateToViewModel(terminalRun, { content: CONTENT_PACK });
    expect(settlementVm.settlement?.nextRunBonusLabel).toBe(expectedLabel8);
    expect(settlementVm.settlement?.runBonusDeltaLabel).toBe(expectedDelta8);
    expect(expectedLabel8).toBe(settlementVm.settlement?.nextRunBonusLabel);
    expect(liveCamp.lastRun?.bonusDeltaLabel).toBe(settlementVm.settlement?.runBonusDeltaLabel);

    // 3. Explicit fixed 166bp (8/48) rounding lock independent of CONTENT_PACK expansion
    const fixed166Meta = makeMetaWithBound(['echo_eave'], {
      codex: {
        entries: {},
        pactedSpeciesCount: 8,
        totalSpeciesCount: 48,
        globalBonusBp: 166,
      },
    });
    expect(buildBaseCampView({ content: CONTENT_PACK, meta: fixed166Meta }).globalBonusPct).toBe(1.7);
  });

  it('rounds preview & buildBaseCampView resonance consistently (including fixed 125 bp -> +1.3%)', () => {
    const totalSp = CONTENT_PACK.species.length;
    const bp6 = Math.floor((6 * 1000) / totalSp);
    const bp4 = Math.floor((4 * 1000) / totalSp);
    const tenths6 = Math.round(Math.min(1000, bp6) / 10);
    const tenths4 = Math.round(Math.min(1000, bp4) / 10);
    const fmtTenths = (t: number): string => (t % 10 === 0 ? `+${t / 10}%` : `+${(t / 10).toFixed(1)}%`);

    const preview = createPreviewBaseCampView();
    expect(preview.globalBonusPct).toBe(tenths6 / 10);
    expect(preview.globalBonusSummary).toContain(fmtTenths(tenths6));
    expect(preview.lastRun?.bonusPctAfter).toBe(tenths6 / 10);
    expect(preview.lastRun?.bonusDeltaLabel).toBe(fmtTenths(Math.max(0, tenths6 - tenths4)));

    // Explicit fixed 125bp (6/48) -> +1.3% rounding check independent of CONTENT_PACK expansion
    const bp125Meta = makeMetaWithBound(['echo_eave'], {
      codex: {
        entries: {},
        pactedSpeciesCount: 6,
        totalSpeciesCount: 48,
        globalBonusBp: 125,
      },
    });
    expect(buildBaseCampView({ content: CONTENT_PACK, meta: bp125Meta }).globalBonusPct).toBe(1.3);

    // Boundary checks on buildBaseCampView
    const bp5Meta = makeMetaWithBound(['echo_eave'], {
      codex: {
        entries: {},
        pactedSpeciesCount: 1,
        totalSpeciesCount: 48,
        globalBonusBp: 5,
      },
    });
    expect(buildBaseCampView({ content: CONTENT_PACK, meta: bp5Meta }).globalBonusPct).toBe(0.1);

    const bp4Meta = makeMetaWithBound(['echo_eave'], {
      codex: {
        entries: {},
        pactedSpeciesCount: 1,
        totalSpeciesCount: 48,
        globalBonusBp: 4,
      },
    });
    expect(buildBaseCampView({ content: CONTENT_PACK, meta: bp4Meta }).globalBonusPct).toBe(0);
  });
});

// =============================================================================
// 4. Redline Hygiene Check
// =============================================================================

describe('R42 Source Redlines', () => {
  it('keeps zero forbidden terms, zero pure white/black hex, zero Math-random, and zero canvas shadow blur across owned files', () => {
    const files = [
      'src/ui/settlementOverlay.ts',
      'src/ui/baseCampOverlay.ts',
      'src/ui/baseCampView.ts',
      'tests/r42-r19-overlay-fixes.test.ts',
    ];
    for (const rel of files) {
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      expect(findForbiddenTerm(content), `Forbidden term in ${rel}`).toBeNull();
      expect(content, `Pure white/black hex in ${rel}`).not.toMatch(/#(?:fff|ffffff|000|000000)\b/i);
      expect(content, `Forbidden RNG call in ${rel}`).not.toContain('Math.' + 'random');
      expect(content, `Forbidden canvas blur in ${rel}`).not.toContain('shadow' + 'Blur');
    }
  });
});
