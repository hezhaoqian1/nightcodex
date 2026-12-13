/**
 * R69-B7K Regression & Hardening Tests — `src/ui/chronicleModal.ts`
 *
 * Closes Five-Dimension Audit `bc89bf26` Issue #1 [P1]:
 * 1. Z-index inversion: earlier-mounted `codexModal` (`z-index: 90`) above `chronicleModal` (`z-index: 85`)
 *    must never lose `Escape` / `Tab` or suffer focus hijacking.
 * 2. Lower-z Base Camp reverse self-lock: `chronicleModal` (`z-index: 85`) above `baseCampOverlay` (`z-index: 65`)
 *    must remain responsive to `Escape` / `Tab` even when focus rests inside `baseCampOverlay`.
 * 3. LCA-scoped stacking context comparison across shared z-index host shells (`<div id="app" style="z-index: 1">`)
 *    plus cycle-safe ancestor traversal & `<html>` termination via `parentElement === null`.
 * 4. Full visibility checks (`display: none`, `visibility: hidden | collapse`, `aria-hidden="true"`,
 *    raw `hidden` attribute) across inline & computed styles.
 * 5. `open()`, `hideSilently()`, and `destroy()` focus capture/focus/restore guards against higher open dialogs
 *    and hidden openers.
 * 6. Restricted/Proxy throwing DOM stubs, malicious `dialogs.length` (`Infinity`/`NaN`/huge), and deterministic
 *    zero-leak `destroy()` (`destroyed = true`, `backdrop.hidden = true`, window/button detach, `remove` -> `removeChild` fallback).
 * 7. Safe `setDatasetValue()` removing all bare `.dataset.* =` assignments so dataset-less / throwing-dataset
 *    minimal stubs suffer zero `TypeError` and fall back to `data-*` attributes.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import type { MetaChronicleSummary } from '../src/save/chronicle';
import { mountChronicleModal } from '../src/ui/chronicleModal';

// =============================================================================
// Flexible Headless DOM Harness (full, dataset-less, omit-remove, throwing Proxy)
// =============================================================================

interface WindowListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

interface FakeDomOptions {
  readonly omitDataset?: boolean;
  readonly throwingDataset?: boolean;
  readonly omitRemove?: boolean;
  readonly omitParentElement?: boolean;
  readonly classZIndexMap?: Readonly<Record<string, string>>;
  readonly computedStyleOverride?: (el: unknown) => Record<string, unknown> | null;
}

class FakeElement {
  public nodeType = 1;
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public readOnly = false;
  public rows = 0;
  public placeholder = '';
  public value = '';
  public title = '';
  public type = '';
  public tabIndex = -1;
  public isConnected = true;
  public parentElement: FakeElement | null | undefined;
  public parentNode: unknown = null;
  public readonly children: FakeElement[] = [];
  public readonly attributes = new Map<string, string>();
  public readonly listeners: Array<{ readonly type: string; readonly listener: (ev: unknown) => void }> = [];
  public style: Record<string, unknown> = {};
  public dataset?: Record<string, string | undefined>;
  public focusCount = 0;
  public blurCount = 0;
  public removeCount = 0;
  public removeChildCalls = 0;
  public remove?: () => void;
  public closest?: (selector: string) => FakeElement | null;
  private _text = '';
  private readonly ownerDoc: FakeDocument;
  private readonly opts: FakeDomOptions;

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
      const list = this.className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this.className = list.join(' ');
      return want;
    },
  };

  constructor(tagName: string, ownerDoc: FakeDocument, opts: FakeDomOptions) {
    this.tagName = tagName.toUpperCase();
    this.ownerDoc = ownerDoc;
    this.opts = opts;
    this.parentElement = opts.omitParentElement ? undefined : null;

    if (opts.throwingDataset) {
      Object.defineProperty(this, 'dataset', {
        configurable: true,
        get() {
          throw new TypeError('Restricted DOM dataset getter');
        },
      });
    } else if (!opts.omitDataset) {
      this.dataset = {};
    }

    if (!opts.omitRemove) {
      this.remove = () => {
        this.removeCount += 1;
        const parent = this.parentNode as FakeElement | null;
        if (parent && typeof parent.removeChild === 'function') {
          parent.removeChild(this);
        }
      };
    }

    this.closest = (selector: string): FakeElement | null => {
      let cur: FakeElement | null = this;
      let guard = 0;
      while (cur !== null && guard < 64) {
        guard += 1;
        if (selector === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') {
          return cur;
        }
        if (
          selector === '[hidden]' &&
          (cur.hidden === true || cur.getAttribute('hidden') !== null)
        ) {
          return cur;
        }
        cur =
          cur.parentElement !== undefined
            ? cur.parentElement
            : ((cur.parentNode as FakeElement | null) ?? null);
      }
      return null;
    };
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._text = val;
    for (const c of this.children) {
      c.parentNode = null;
      if (!this.opts.omitParentElement) c.parentElement = null;
    }
    this.children.length = 0;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    const prevParent = child.parentNode as FakeElement | null;
    if (prevParent && typeof prevParent.removeChild === 'function') {
      prevParent.removeChild(child);
    }
    child.parentNode = this;
    if (!this.opts.omitParentElement) {
      child.parentElement = this;
    }
    child.isConnected = this.isConnected;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    this.removeChildCalls += 1;
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      if (!this.opts.omitParentElement) {
        child.parentElement = null;
      }
      child.isConnected = false;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of [...this.children]) {
      this.removeChild(c);
    }
    this._text = '';
    for (const n of nodes) {
      this.appendChild(n);
    }
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.has(name) ? (this.attributes.get(name) ?? null) : null;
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

  public listenerCount(type?: string): number {
    return type ? this.listeners.filter((l) => l.type === type).length : this.listeners.length;
  }

  public focus(): void {
    this.focusCount += 1;
    this.ownerDoc.activeElement = this;
  }

  public blur(): void {
    this.blurCount += 1;
    if (this.ownerDoc.activeElement === this) {
      this.ownerDoc.activeElement = null;
    }
  }

  public select(): void {}

  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const c of this.children) {
      if (c.contains(target)) return true;
    }
    return false;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    if (selector === '[role="dialog"]') {
      return this.findAll((el) => el.attributes.get('role') === 'dialog');
    }
    return [];
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (pred(node)) out.push(node);
      for (const c of node.children) visit(c);
    };
    visit(this);
    return out;
  }

  public findAllByClass(cls: string): FakeElement[] {
    return this.findAll((el) => el.classList.contains(cls));
  }

  public findByClass(cls: string): FakeElement | null {
    return this.findAllByClass(cls)[0] ?? null;
  }
}

class FakeDocument {
  public readonly nodeType = 9;
  public activeElement: unknown = null;
  public documentElement: FakeElement;
  public body: FakeElement;
  private readonly opts: FakeDomOptions;

  constructor(opts: FakeDomOptions) {
    this.opts = opts;
    this.documentElement = new FakeElement('html', this, opts);
    this.documentElement.parentElement = null;
    this.documentElement.parentNode = this;
    this.body = new FakeElement('body', this, opts);
    this.documentElement.appendChild(this.body);
  }

  public createElement(tag: string): FakeElement {
    return new FakeElement(tag, this, this.opts);
  }
}

interface KeyDispatchResult {
  readonly defaultPrevented: boolean;
  readonly propagationStopped: boolean;
  readonly immediatePropagationStopped: boolean;
}

interface InstalledDom {
  readonly doc: FakeDocument;
  readonly host: FakeElement;
  readonly winObj: Record<string, unknown>;
  readonly windowListeners: WindowListenerEntry[];
  readonly computedStyleTargets: unknown[];
  dispatchWindowKeyDown(init: {
    readonly key: string;
    readonly code?: string;
    readonly shiftKey?: boolean;
    readonly ctrlKey?: boolean;
    readonly altKey?: boolean;
    readonly metaKey?: boolean;
    readonly repeat?: boolean;
    readonly isComposing?: boolean;
    readonly defaultPrevented?: boolean;
    readonly target?: EventTarget | null;
  }): KeyDispatchResult;
  restore(): void;
}

function installFakeDom(opts: FakeDomOptions = {}): InstalledDom {
  const g = globalThis as Record<string, unknown>;
  const origDocument = g.document;
  const origWindow = g.window;
  const origHTMLElement = g.HTMLElement;

  const doc = new FakeDocument(opts);
  const host = doc.createElement('div');
  host.id = 'nc-ui-container';
  doc.body.appendChild(host);

  const windowListeners: WindowListenerEntry[] = [];
  const computedStyleTargets: unknown[] = [];

  const winObj: Record<string, unknown> = {
    addEventListener(type: string, listener: (ev: unknown) => void, capture = false): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (ev: unknown) => void, capture = false): void {
      const cap = Boolean(capture);
      for (let i = windowListeners.length - 1; i >= 0; i -= 1) {
        const entry = windowListeners[i]!;
        if (entry.type === type && entry.listener === listener && entry.capture === cap) {
          windowListeners.splice(i, 1);
        }
      }
    },
    getComputedStyle(el: unknown): Record<string, unknown> | null {
      computedStyleTargets.push(el);
      if (opts.computedStyleOverride) {
        return opts.computedStyleOverride(el);
      }
      if (!(el instanceof FakeElement) || el.nodeType !== 1) {
        throw new TypeError('Failed to execute getComputedStyle: parameter 1 is not of type Element.');
      }
      let classZ = 'auto';
      if (opts.classZIndexMap) {
        for (const [cls, z] of Object.entries(opts.classZIndexMap)) {
          if (el.classList.contains(cls)) {
            classZ = z;
            break;
          }
        }
      }
      let inlineZ: unknown;
      let inlineDisplay: unknown;
      let inlineVisibility: unknown;
      try {
        inlineZ = el.style.zIndex;
        inlineDisplay = el.style.display;
        inlineVisibility = el.style.visibility;
      } catch {
        // Fallback cleanly when test deliberately installs a throwing .style getter.
      }
      return {
        zIndex:
          typeof inlineZ === 'string' && inlineZ.trim() !== ''
            ? inlineZ
            : typeof inlineZ === 'number'
              ? String(inlineZ)
              : classZ,
        display: typeof inlineDisplay === 'string' && inlineDisplay !== '' ? inlineDisplay : 'block',
        visibility:
          typeof inlineVisibility === 'string' && inlineVisibility !== ''
            ? inlineVisibility
            : 'visible',
      };
    },
  };

  g.document = doc;
  g.window = winObj;
  g.HTMLElement = FakeElement;

  const dispatchWindowKeyDown: InstalledDom['dispatchWindowKeyDown'] = (init) => {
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
      repeat: Boolean(init.repeat),
      isComposing: Boolean(init.isComposing),
      target: init.target ?? null,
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
      if (entry.type !== 'keydown') continue;
      entry.listener(ev);
      if (immediatePropagationStopped) break;
    }
    return { defaultPrevented, propagationStopped, immediatePropagationStopped };
  };

  const restore = (): void => {
    g.document = origDocument;
    g.window = origWindow;
    g.HTMLElement = origHTMLElement;
  };

  return { doc, host, winObj, windowListeners, computedStyleTargets, dispatchWindowKeyDown, restore };
}

function makeSummary(): MetaChronicleSummary {
  return {
    totalRuns: 3,
    totalVictories: 2,
    winRateBp: 6666,
    bestFloor: 5,
    bestWinStreak: 2,
    currentBestStreak: 1,
    fastestVictoryTurns: 28,
    clearedDifficultyCount: 1,
    totalDifficultyCount: 3,
    difficulties: [
      {
        difficulty: 'standard',
        unlocked: true,
        cleared: true,
        runs: 2,
        victories: 2,
        winRateBp: 10000,
        currentStreak: 2,
        bestStreak: 2,
        bestFloor: 5,
        fastestVictoryTurns: 28,
      },
      {
        difficulty: 'ashen',
        unlocked: true,
        cleared: false,
        runs: 1,
        victories: 0,
        winRateBp: 0,
        currentStreak: 0,
        bestStreak: 0,
        bestFloor: 3,
        fastestVictoryTurns: null,
      },
      {
        difficulty: 'abyssal',
        unlocked: false,
        cleared: false,
        runs: 0,
        victories: 0,
        winRateBp: 0,
        currentStreak: 0,
        bestStreak: 0,
        bestFloor: 0,
        fastestVictoryTurns: null,
      },
    ],
    recentRuns: [
      {
        runNumber: 3,
        seed: 20261211,
        difficulty: 'standard',
        outcome: 'victory',
        maxFloor: 5,
        turns: 28,
        defeatedCount: 9,
        bondedCount: 2,
        partySpeciesIds: ['echo_eave'],
        relicIds: [],
      },
    ],
  };
}

function createDialogLayer(
  doc: FakeDocument,
  backdropClass: string,
  zIndex?: string,
): { readonly backdrop: FakeElement; readonly dialog: FakeElement; readonly button: FakeElement } {
  const backdrop = doc.createElement('div');
  backdrop.className = backdropClass;
  if (zIndex !== undefined) {
    backdrop.style.zIndex = zIndex;
  }
  const dialog = doc.createElement('section');
  dialog.setAttribute('role', 'dialog');
  const button = doc.createElement('button');
  button.type = 'button';
  dialog.appendChild(button);
  backdrop.appendChild(dialog);
  return { backdrop, dialog, button };
}

let activeDom: InstalledDom | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// 1. Z-index Inversion (Codex z=90 earlier in DOM above Chronicle z=85)
//    & Reverse Self-Lock (Chronicle z=85 above BaseCamp z=65)
// =============================================================================

describe('R69-B7K Fix 1: Z-index aware stacking (Codex z=90 earlier in DOM & BaseCamp z=65 beneath Chronicle z=85)', () => {
  it('yields Escape and Tab when earlier-mounted codexModal (z=90) is visible above chronicleModal (z=85), via both computed and inline z-index', () => {
    const dom = installFakeDom({
      classZIndexMap: {
        'nc-basecamp-backdrop': '65',
        'nc-codex-backdrop': '90',
        'nc-chronicle-backdrop': '85',
      },
    });
    activeDom = dom;

    // Exact ExploreScene.ts:9225-9320 mount order: baseCamp (65) -> codex (90) -> chronicle (85)
    const baseCamp = createDialogLayer(dom.doc, 'nc-basecamp-backdrop');
    dom.host.appendChild(baseCamp.backdrop);

    const codex = createDialogLayer(dom.doc, 'nc-codex-backdrop');
    dom.host.appendChild(codex.backdrop);

    const onClose = vi.fn();
    const onUiSound = vi.fn();
    const modal = mountChronicleModal(dom.host as unknown as HTMLElement, {
      onClose,
      onUiSound,
    });

    try {
      // Open chronicle while codex (z=90, mounted earlier!) is visible; focus is on body (NOT inside codex!)
      dom.doc.activeElement = dom.doc.body;
      modal.open(makeSummary());
      expect(modal.isOpen()).toBe(true);

      // Must NOT hijack focus from body/codex when higher-z codex is visible
      expect(dom.doc.activeElement).toBe(dom.doc.body);

      // Escape MUST yield to top-layer codex (z=90 > 85)
      const escRes = dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(escRes.defaultPrevented).toBe(false);
      expect(escRes.propagationStopped).toBe(false);
      expect(modal.isOpen()).toBe(true);
      expect(onClose).not.toHaveBeenCalled();

      // Tab & Shift+Tab MUST yield to top-layer codex (z=90 > 85)
      const tabRes = dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(tabRes.defaultPrevented).toBe(false);
      expect(tabRes.propagationStopped).toBe(false);
      expect(onUiSound).not.toHaveBeenCalled();

      const shiftTabRes = dom.dispatchWindowKeyDown({
        key: 'Tab',
        code: 'Tab',
        shiftKey: true,
      });
      expect(shiftTabRes.defaultPrevented).toBe(false);
      expect(shiftTabRes.propagationStopped).toBe(false);
      expect(onUiSound).not.toHaveBeenCalled();
      // Verify inline style.zIndex inversion works identically even without getComputedStyle
      const savedGetComputedStyle = dom.winObj.getComputedStyle;
      delete dom.winObj.getComputedStyle;
      try {
        codex.backdrop.style.zIndex = ' 90 ';
        const chronicleBackdrop = dom.host.findByClass('nc-chronicle-backdrop')!;
        chronicleBackdrop.style.zIndex = '85';
        const escInline = dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
        expect(escInline.defaultPrevented).toBe(false);
        expect(modal.isOpen()).toBe(true);
      } finally {
        dom.winObj.getComputedStyle = savedGetComputedStyle;
      }
    } finally {
      modal.destroy();
    }
    expect(dom.windowListeners).toHaveLength(0);
  });

  it('does NOT reverse self-lock Escape or Tab when chronicleModal (z=85) is open above lower-z baseCampOverlay (z=65) and focus rests in baseCampOverlay', () => {
    const dom = installFakeDom({
      classZIndexMap: {
        'nc-basecamp-backdrop': '65',
        'nc-chronicle-backdrop': '85',
      },
    });
    activeDom = dom;

    const baseCamp = createDialogLayer(dom.doc, 'nc-basecamp-backdrop');
    dom.host.appendChild(baseCamp.backdrop);

    const onClose = vi.fn();
    const onUiSound = vi.fn();
    const modal = mountChronicleModal(dom.host as unknown as HTMLElement, {
      onClose,
      onUiSound,
    });

    try {
      baseCamp.button.focus();
      modal.open(makeSummary());
      const closeBtn = dom.host.findByClass('nc-chronicle-close-btn')!;
      expect(dom.doc.activeElement).toBe(closeBtn);

      // Simulate focus drifting back into lower-z baseCamp dialog (z=65 < 85)
      baseCamp.button.focus();
      expect(dom.doc.activeElement).toBe(baseCamp.button);

      // Tab MUST trap focus back into top-layer chronicleModal and trigger focus sound
      const tabRes = dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(tabRes.defaultPrevented).toBe(true);
      expect(tabRes.propagationStopped).toBe(true);
      expect(dom.doc.activeElement).toBe(closeBtn);
      expect(onUiSound).toHaveBeenCalledWith('focus');

      // Focus drifts back to lower-z baseCamp again -> Escape MUST still close top-layer chronicleModal!
      baseCamp.button.focus();
      const escRes = dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(escRes.defaultPrevented).toBe(true);
      expect(escRes.propagationStopped).toBe(true);
      expect(modal.isOpen()).toBe(false);
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      modal.destroy();
    }
    expect(dom.windowListeners).toHaveLength(0);
  });
});

// =============================================================================
// 2. LCA-Scoped Stacking Contexts, Visibility Modes & <html> Termination
// =============================================================================

describe('R69-B7K Fix 2: LCA stacking context, full visibility (display/visibility:hidden|collapse/aria-hidden/hidden attr) & <html> termination', () => {
  it('compares sibling external portals relative to LCA inside shared z-index: 1 app shell and handles cyclic parent chains safely', () => {
    const dom = installFakeDom();
    activeDom = dom;

    const appShell = dom.doc.createElement('div');
    appShell.id = 'app';
    appShell.style.zIndex = '1';
    dom.doc.body.appendChild(appShell);

    const modalContainer = dom.doc.createElement('div');
    appShell.appendChild(modalContainer);

    const portal = createDialogLayer(dom.doc, 'nc-external-portal', '65');
    appShell.appendChild(portal.backdrop);

    const onClose = vi.fn();
    const modal = mountChronicleModal(modalContainer as unknown as HTMLElement, { onClose });
    const chronicleBackdrop = modalContainer.findByClass('nc-chronicle-backdrop')!;
    chronicleBackdrop.style.zIndex = '85';

    try {
      // 1. External lower-z portal (65 < 85) inside shared z=1 shell -> LCA is appShell -> chronicle claims focus & Escape
      portal.button.focus();
      modal.open(makeSummary());
      const closeBtn = modalContainer.findByClass('nc-chronicle-close-btn')!;
      expect(dom.doc.activeElement).toBe(closeBtn);

      portal.button.focus();
      const escLower = dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(escLower.defaultPrevented).toBe(true);
      expect(modal.isOpen()).toBe(false);
      expect(onClose).toHaveBeenCalledTimes(1);

      // 2. Raise external portal to z=95 (> 85) -> chronicle yields open focus & Escape cleanly
      portal.backdrop.style.zIndex = '95';
      portal.button.focus();
      modal.open(makeSummary());
      expect(dom.doc.activeElement).toBe(portal.button);
      const escHigher = dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(escHigher.defaultPrevented).toBe(false);
      expect(modal.isOpen()).toBe(true);

      // 3. Cyclic parent chain on an external active dialog must terminate immediately via Set cycle guard without hanging
      const cyclicA = dom.doc.createElement('div');
      const cyclicB = dom.doc.createElement('section');
      cyclicB.setAttribute('role', 'dialog');
      const cyclicBtn = dom.doc.createElement('button');
      cyclicB.appendChild(cyclicBtn);
      cyclicA.appendChild(cyclicB);
      cyclicA.parentElement = cyclicB;
      cyclicA.parentNode = cyclicB;
      dom.doc.activeElement = cyclicBtn;
      expect(() => dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' })).not.toThrow();
    } finally {
      modal.destroy();
    }
    expect(dom.windowListeners).toHaveLength(0);
  });

  it('recognizes display:none, visibility:hidden, visibility:collapse (inline & computed), aria-hidden="true", and raw hidden attribute as invisible, and stops at <html> via parentElement === null', () => {
    let computedDisplay = 'block';
    let computedVisibility = 'visible';

    const dom = installFakeDom({
      computedStyleOverride(el: unknown) {
        if (!(el instanceof FakeElement) || el.nodeType !== 1) {
          throw new TypeError('getComputedStyle called on non-Element node!');
        }
        const isCodex = el.classList.contains('nc-codex-backdrop');
        return {
          zIndex: isCodex
            ? '90'
            : el.classList.contains('nc-chronicle-backdrop')
              ? '85'
              : 'auto',
          display: isCodex ? computedDisplay : 'block',
          visibility: isCodex ? computedVisibility : 'visible',
        };
      },
    });
    activeDom = dom;

    const codex = createDialogLayer(dom.doc, 'nc-codex-backdrop');
    dom.host.appendChild(codex.backdrop);

    const onClose = vi.fn();
    const modal = mountChronicleModal(dom.host as unknown as HTMLElement, { onClose });

    const cases: ReadonlyArray<{
      readonly label: string;
      readonly hide: () => void;
      readonly unhide: () => void;
    }> = [
      {
        label: 'inline display: none',
        hide: () => {
          codex.backdrop.style.display = 'none';
        },
        unhide: () => {
          delete codex.backdrop.style.display;
        },
      },
      {
        label: 'computed display: none',
        hide: () => {
          computedDisplay = 'none';
        },
        unhide: () => {
          computedDisplay = 'block';
        },
      },
      {
        label: 'inline visibility: hidden',
        hide: () => {
          codex.backdrop.style.visibility = 'hidden';
        },
        unhide: () => {
          delete codex.backdrop.style.visibility;
        },
      },
      {
        label: 'inline visibility: collapse',
        hide: () => {
          codex.backdrop.style.visibility = 'collapse';
        },
        unhide: () => {
          delete codex.backdrop.style.visibility;
        },
      },
      {
        label: 'computed visibility: collapse',
        hide: () => {
          computedVisibility = 'collapse';
        },
        unhide: () => {
          computedVisibility = 'visible';
        },
      },
      {
        label: 'aria-hidden="true"',
        hide: () => {
          codex.backdrop.setAttribute('aria-hidden', 'true');
        },
        unhide: () => {
          codex.backdrop.removeAttribute('aria-hidden');
        },
      },
      {
        label: 'raw hidden attribute without .hidden or closest()',
        hide: () => {
          codex.backdrop.setAttribute('hidden', '');
          codex.backdrop.hidden = false;
          codex.dialog.closest = undefined;
        },
        unhide: () => {
          codex.backdrop.removeAttribute('hidden');
        },
      },
    ];

    try {
      // Baseline: while codex (z=90) is visible, chronicle (z=85) MUST yield Escape
      modal.open(makeSummary());
      const escWhileVisible = dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(escWhileVisible.defaultPrevented).toBe(false);
      expect(modal.isOpen()).toBe(true);
      modal.update(null);

      for (const tc of cases) {
        tc.hide();
        modal.open(makeSummary());
        const esc = dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
        expect(esc.defaultPrevented, `Chronicle should NOT be blocked by codex hidden via ${tc.label}`).toBe(true);
        expect(modal.isOpen(), `Chronicle should close when codex hidden via ${tc.label}`).toBe(false);
        tc.unhide();
      }

      // Page Visibility API `document.hidden = true` MUST NOT falsify element visibility
      (dom.doc as unknown as { hidden: boolean }).hidden = true;
      modal.open(makeSummary());
      const escWhilePageHidden = dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(escWhilePageHidden.defaultPrevented).toBe(false);
      expect(modal.isOpen()).toBe(true);
      modal.update(null);
      (dom.doc as unknown as { hidden: boolean }).hidden = false;

      // Confirm getComputedStyle was NEVER called on `document` because walk terminates at <html> via parentElement === null
      expect(dom.computedStyleTargets).not.toContain(dom.doc);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 3. open(), hideSilently(), destroy() Focus Hijack & Restoration Guards
// =============================================================================

describe('R69-B7K Fix 3: open(), hideSilently() & destroy() respect higher open dialogs and hidden openers', () => {
  it('never hijacks focus on open() and never clobbers higher codex focus on hideSilently() or destroy()', () => {
    const dom = installFakeDom({
      classZIndexMap: {
        'nc-basecamp-backdrop': '65',
        'nc-codex-backdrop': '90',
        'nc-chronicle-backdrop': '85',
      },
    });
    activeDom = dom;

    const baseCamp = createDialogLayer(dom.doc, 'nc-basecamp-backdrop');
    dom.host.appendChild(baseCamp.backdrop);

    const codex = createDialogLayer(dom.doc, 'nc-codex-backdrop');
    codex.backdrop.hidden = true;
    dom.host.appendChild(codex.backdrop);

    const modal = mountChronicleModal(dom.host as unknown as HTMLElement, {});

    try {
      // 1. Open chronicle normally from baseCamp button -> focuses closeBtn, captures baseCamp.button
      baseCamp.button.focus();
      const baseCampFocusBefore = baseCamp.button.focusCount;
      modal.open(makeSummary());
      const closeBtn = dom.host.findByClass('nc-chronicle-close-btn')!;
      expect(dom.doc.activeElement).toBe(closeBtn);

      // 2. Top-layer codex (z=90) opens on top; even if focus happens to sit on body or inside chronicle,
      //    closing chronicle via hideSilently() (update(null)) MUST NOT restore focus to baseCamp.button!
      codex.backdrop.hidden = false;
      dom.doc.activeElement = dom.doc.body;
      modal.update(null);
      expect(modal.isOpen()).toBe(false);
      expect(baseCamp.button.focusCount).toBe(baseCampFocusBefore);
      expect(dom.doc.activeElement).toBe(dom.doc.body);

      // 3. Re-opening chronicle while codex (z=90) is visible MUST NOT hijack codex.button focus
      codex.button.focus();
      const closeFocusBefore = closeBtn.focusCount;
      modal.open(makeSummary());
      expect(dom.doc.activeElement).toBe(codex.button);
      expect(closeBtn.focusCount).toBe(closeFocusBefore);

      // 4. Close codex, re-open chronicle cleanly from baseCamp.button, then open codex (z=90) and destroy() chronicle:
      //    destroy() MUST NOT restore focus to baseCamp.button while codex (z=90) is open!
      modal.update(null);
      codex.backdrop.hidden = true;
      baseCamp.button.focus();
      const baseCampFocusBeforeDestroy = baseCamp.button.focusCount;
      modal.open(makeSummary());
      expect(dom.doc.activeElement).toBe(closeBtn);

      codex.backdrop.hidden = false;
      modal.destroy();
      expect(modal.isOpen()).toBe(false);
      expect(baseCamp.button.focusCount).toBe(baseCampFocusBeforeDestroy);
    } finally {
      modal.destroy();
    }
    expect(dom.windowListeners).toHaveLength(0);
  });

  it('skips restoring focus to an opener that became hidden (visibility: collapse) while chronicle was open', () => {
    const dom = installFakeDom();
    activeDom = dom;

    const opener = dom.doc.createElement('button');
    dom.host.appendChild(opener);
    opener.focus();

    const modal = mountChronicleModal(dom.host as unknown as HTMLElement, {});
    try {
      modal.open(makeSummary());
      const openerFocusBefore = opener.focusCount;
      opener.style.visibility = 'collapse';
      modal.close();
      expect(opener.focusCount).toBe(openerFocusBefore);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 4. Throwing Restricted/Proxy Stubs, Malicious dialogs.length & Deterministic destroy()
// =============================================================================

describe('R69-B7K Fix 4: Throwing stubs, malicious dialogs.length cap & deterministic zero-leak destroy()', () => {
  it('survives throwing getters/methods and malicious non-finite/huge dialogs.length without hanging or leaking listeners', () => {
    const dom = installFakeDom();
    activeDom = dom;

    const hostileContainer = dom.doc.createElement('div');
    dom.host.appendChild(hostileContainer);

    let styleThrowHits = 0;
    const hostileSiblingBackdrop = dom.doc.createElement('div');
    const hostileSiblingDialog = dom.doc.createElement('section');
    hostileSiblingDialog.setAttribute('role', 'dialog');
    hostileSiblingBackdrop.appendChild(hostileSiblingDialog);
    hostileContainer.appendChild(hostileSiblingBackdrop);
    hostileSiblingDialog.closest = () => {
      throw new Error('Restricted closest()');
    };
    hostileSiblingDialog.getAttribute = () => {
      throw new Error('Restricted getAttribute()');
    };
    Object.defineProperty(hostileSiblingDialog, 'nodeType', {
      configurable: true,
      get() {
        throw new Error('Restricted nodeType');
      },
    });
    Object.defineProperty(hostileSiblingDialog, 'style', {
      configurable: true,
      get() {
        styleThrowHits += 1;
        throw new Error('Restricted style getter');
      },
    });
    Object.defineProperty(hostileSiblingDialog, 'parentElement', {
      configurable: true,
      get() {
        throw new Error('Restricted parentElement getter');
      },
    });
    Object.defineProperty(hostileSiblingDialog, 'parentNode', {
      configurable: true,
      get() {
        throw new Error('Restricted parentNode getter');
      },
    });

    // Also include a sibling dialog whose style object itself has throwing property getters (readStylePropSafe)
    const proxyStyleBackdrop = dom.doc.createElement('div');
    const proxyStyleDialog = dom.doc.createElement('section');
    proxyStyleDialog.setAttribute('role', 'dialog');
    proxyStyleDialog.style = new Proxy<Record<string, unknown>>(
      {},
      {
        get() {
          styleThrowHits += 1;
          throw new Error('Restricted CSSStyleDeclaration prop');
        },
      },
    );
    proxyStyleBackdrop.appendChild(proxyStyleDialog);
    hostileContainer.appendChild(proxyStyleBackdrop);

    const modal = mountChronicleModal(hostileContainer as unknown as HTMLElement, {});
    expect(dom.windowListeners).toHaveLength(1);

    // 1. Open and keydown against throwing sibling dialogs must never crash
    expect(() => modal.open(makeSummary())).not.toThrow();
    expect(modal.isOpen()).toBe(true);
    expect(() => dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' })).not.toThrow();
    expect(styleThrowHits).toBeGreaterThan(0);

    // 2. Malicious dialogs.length: Infinity, NaN, and 1_000_000 (with throwing index getter) must never hang or throw
    const badLengths: readonly number[] = [Number.POSITIVE_INFINITY, Number.NaN, 1_000_000];
    for (const badLen of badLengths) {
      hostileContainer.querySelectorAll = () =>
        new Proxy({ length: badLen }, {
          get(target, prop) {
            if (prop === 'length') return target.length;
            throw new Error('Malicious indexed getter');
          },
        }) as unknown as FakeElement[];
      expect(() => dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' })).not.toThrow();
    }

    // 3. Throwing querySelectorAll + throwing removeEventListener + throwing backdrop.remove in destroy():
    //    MUST still set destroyed=true, backdrop.hidden=true, remove window keydown listener & fall back to parentNode.removeChild!
    hostileContainer.querySelectorAll = () => {
      throw new Error('Restricted querySelectorAll()');
    };
    const closeBtn = hostileContainer.findByClass('nc-chronicle-close-btn')!;
    const exportBtn = hostileContainer.findByClass('nc-chronicle-export-btn')!;
    const backdrop = hostileContainer.findByClass('nc-chronicle-backdrop')!;

    closeBtn.removeEventListener = () => {
      throw new Error('Restricted closeBtn.removeEventListener');
    };
    exportBtn.removeEventListener = () => {
      throw new Error('Restricted exportBtn.removeEventListener');
    };
    let removeCalled = false;
    backdrop.remove = () => {
      removeCalled = true;
      throw new Error('Restricted backdrop.remove()');
    };

    expect(() => modal.destroy()).not.toThrow();
    expect(modal.isOpen()).toBe(false);
    expect(backdrop.hidden).toBe(true);
    expect(removeCalled).toBe(true);
    expect(hostileContainer.removeChildCalls).toBeGreaterThanOrEqual(1);
    expect(hostileContainer.findByClass('nc-chronicle-backdrop')).toBeNull();
    expect(dom.windowListeners).toHaveLength(0);

    // Post-destroy open() is a deterministic no-op
    modal.open(makeSummary());
    expect(modal.isOpen()).toBe(false);
  });

  it('cleanly removes backdrop via parentNode.removeChild when backdrop.remove is omitted on minimal stubs', () => {
    const dom = installFakeDom({ omitRemove: true });
    activeDom = dom;

    const modal = mountChronicleModal(dom.host as unknown as HTMLElement, {});
    const backdrop = dom.host.findByClass('nc-chronicle-backdrop')!;
    expect(backdrop.remove).toBeUndefined();

    modal.open(makeSummary());
    expect(() => modal.destroy()).not.toThrow();
    expect(backdrop.hidden).toBe(true);
    expect(dom.host.findByClass('nc-chronicle-backdrop')).toBeNull();
    expect(dom.windowListeners).toHaveLength(0);
  });
});

// =============================================================================
// 5. Safe setDatasetValue() on Dataset-Less & Throwing-Dataset Stubs
// =============================================================================

describe('R69-B7K Fix 5: Zero bare .dataset.* = writes (dataset-less & throwing-dataset minimal stubs)', () => {
  it.each([
    { label: 'omitDataset (el.dataset === undefined)', opts: { omitDataset: true } },
    { label: 'throwingDataset (el.dataset getter throws)', opts: { throwingDataset: true } },
  ])('mounts, opens, and renders difficulty cards cleanly under $label with data-* attribute fallback', ({ opts }) => {
    const dom = installFakeDom(opts);
    activeDom = dom;

    const modal = mountChronicleModal(dom.host as unknown as HTMLElement, {
      onExportBackup: () => ({ ok: true, code: 'NC1-0123456789abcdef-TEST' }),
      onImportBackup: (_code, mode) => ({ ok: true, mode }),
    });

    try {
      expect(() => modal.open(makeSummary())).not.toThrow();

      const closeBtn = dom.host.findByClass('nc-chronicle-close-btn')!;
      const exportBtn = dom.host.findByClass('nc-chronicle-export-btn')!;
      const mergeBtn = dom.host.findByClass('nc-chronicle-import-merge-btn')!;
      const replaceBtn = dom.host.findByClass('nc-chronicle-import-replace-btn')!;
      const diffCards = dom.host.findAllByClass('nc-chronicle-diff-card');

      expect(closeBtn.getAttribute('data-action')).toBe('close');
      expect(exportBtn.getAttribute('data-action')).toBe('export-backup');
      expect(mergeBtn.getAttribute('data-action')).toBe('import-merge');
      expect(replaceBtn.getAttribute('data-action')).toBe('import-replace');
      expect(diffCards.map((c) => c.getAttribute('data-difficulty'))).toEqual([
        'standard',
        'ashen',
        'abyssal',
      ]);
    } finally {
      modal.destroy();
    }
    expect(dom.windowListeners).toHaveLength(0);
  });
  it('continues writing .dataset.* directly when a valid writable dataset object exists', () => {
    const dom = installFakeDom();
    activeDom = dom;

    const modal = mountChronicleModal(dom.host as unknown as HTMLElement, {});
    try {
      modal.open(makeSummary());
      expect(dom.host.findByClass('nc-chronicle-close-btn')!.dataset?.action).toBe('close');
      expect(dom.host.findByClass('nc-chronicle-export-btn')!.dataset?.action).toBe('export-backup');
      expect(dom.host.findByClass('nc-chronicle-import-merge-btn')!.dataset?.action).toBe('import-merge');
      expect(dom.host.findByClass('nc-chronicle-import-replace-btn')!.dataset?.action).toBe('import-replace');
      expect(dom.host.findAllByClass('nc-chronicle-diff-card').map((c) => c.dataset?.difficulty)).toEqual([
        'standard',
        'ashen',
        'abyssal',
      ]);
    } finally {
      modal.destroy();
    }
    expect(dom.windowListeners).toHaveLength(0);
  });
});

// =============================================================================
// 6. Hard Redlines & Source Hygiene
// =============================================================================

describe('R69-B7K Source Hygiene & Hard Redlines', () => {
  it('enforces zero bare dataset writes, zero explicit any, zero suppression directives, zero raw HTML, zero unseeded RNG, zero serialization, and zero forbidden terms', () => {
    const tsIgnoreDirective = '@' + 'ts-ignore';
    const eslintDisableDirective = 'eslint-' + 'disable';
    const unseededRng = 'Math.' + 'random';
    const jsonStringify = 'JSON.' + 'stringify';
    const rawInnerHtml = 'inner' + 'HTML';
    const explicitAnyPattern = new RegExp(':\\s*' + 'any\\b|\\bas\\s+' + 'any\\b|<' + 'any>');

    for (const rel of [
      'src/ui/chronicleModal.ts',
      'tests/r69-b7k-chronicle-modal-hardening.test.ts',
    ] as const) {
      const src = fs.readFileSync(path.resolve(import.meta.dirname, '..', rel), 'utf8');
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
      expect(src, `explicit any in ${rel}`).not.toMatch(explicitAnyPattern);
      expect(src, `ts suppression directive in ${rel}`).not.toContain(tsIgnoreDirective);
      expect(src, `lint suppression directive in ${rel}`).not.toContain(eslintDisableDirective);
      expect(src, `raw html write in ${rel}`).not.toContain(rawInnerHtml);
      expect(src, `unseeded RNG in ${rel}`).not.toContain(unseededRng);
      expect(src, `serialization in ${rel}`).not.toContain(jsonStringify);
      if (rel === 'src/ui/chronicleModal.ts') {
        expect(src, 'bare .dataset.<prop> = write in chronicleModal.ts').not.toMatch(
          /\.dataset\.[a-zA-Z_$][\w$]*\s*=/,
        );
      }
    }
  });
});
