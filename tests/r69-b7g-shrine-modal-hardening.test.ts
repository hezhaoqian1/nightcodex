import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { findForbiddenTerm } from '../src/data/index';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type {
  RelicOfferSynergyPreview,
  ShrineOfferOptionView,
  ShrineOfferView,
} from '../src/ui/viewModel';

// =============================================================================
// Configurable Headless DOM Harness (Supports Dataset-Less / Throwing Stubs)
// =============================================================================

interface WindowListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

interface FakeDomOptions {
  readonly omitDataset?: boolean;
  readonly nullDataset?: boolean;
  readonly throwingDataset?: boolean;
  readonly omitStyle?: boolean;
  readonly omitRemove?: boolean;
}

class FakeElement {
  public nodeType = 1;
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public tabIndex = 0;
  public isContentEditable = false;
  public isConnected = true;
  public parentNode: FakeElement | FakeDocument | null = null;
  public parentElement: FakeElement | null = null;
  public dataset: Record<string, string | undefined> | null | undefined;
  public style: Record<string, string> | undefined;
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: Array<{
    readonly type: string;
    readonly listener: (ev: unknown) => void;
  }> = [];
  public focusCount = 0;
  public blurCount = 0;
  public classList: {
    add: (...tokens: string[]) => void;
    remove: (...tokens: string[]) => void;
    toggle: (token: string, force?: boolean) => boolean;
    contains: (token: string) => boolean;
  };
  public remove?: () => void;
  private _textContent = '';
  private readonly ownerDoc: FakeDocument;

  constructor(tagName: string, ownerDoc: FakeDocument, options?: FakeDomOptions) {
    this.tagName = tagName.toUpperCase();
    this.ownerDoc = ownerDoc;
    this.style = options?.omitStyle ? undefined : {};

    if (options?.throwingDataset) {
      Object.defineProperty(this, 'dataset', {
        configurable: true,
        get() {
          throw new TypeError('dataset getter blocked');
        },
      });
    } else if (options?.omitDataset) {
      this.dataset = undefined;
    } else if (options?.nullDataset) {
      this.dataset = null;
    } else {
      this.dataset = {};
    }

    this.classList = {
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
      toggle: (token: string, force?: boolean): boolean => {
        const list = this.className.split(/\s+/).filter(Boolean);
        const has = list.includes(token);
        const want = force === undefined ? !has : force;
        if (want && !has) list.push(token);
        if (!want && has) list.splice(list.indexOf(token), 1);
        this.className = list.join(' ');
        return want;
      },
      contains: (token: string): boolean =>
        this.className.split(/\s+/).filter(Boolean).includes(token),
    };

    if (!options?.omitRemove) {
      this.remove = (): void => {
        if (this.parentNode instanceof FakeElement) {
          this.parentNode.removeChild(this);
        } else {
          this.parentNode = null;
          this.parentElement = null;
          this.setConnectedRecursive(false);
        }
      };
    }
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._textContent = val;
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
      c.isConnected = false;
    }
    this.children.length = 0;
  }

  public hasToken(token: string): boolean {
    return this.className.split(/\s+/).filter(Boolean).includes(token);
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode instanceof FakeElement) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    child.parentElement = this;
    child.setConnectedRecursive(this.isConnected);
    this.children.push(child);
    return child;
  }

  private setConnectedRecursive(connected: boolean): void {
    this.isConnected = connected;
    for (const c of this.children) {
      c.setConnectedRecursive(connected);
    }
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
      child.setConnectedRecursive(false);
      if (this.ownerDoc.activeElement === child) {
        this.ownerDoc.activeElement = null;
      }
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
      c.setConnectedRecursive(false);
    }
    this.children.length = 0;
    this._textContent = '';
    for (const n of nodes) {
      this.appendChild(n);
    }
  }

  public contains(node: unknown): boolean {
    let cur = node as { readonly parentNode?: unknown } | null;
    let depth = 0;
    while (cur !== null && cur !== undefined && depth < 64) {
      if (cur === this) return true;
      cur = (cur.parentNode as { readonly parentNode?: unknown } | null) ?? null;
      depth += 1;
    }
    return false;
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public getAttributeNames(): string[] {
    return Array.from(this.attributes.keys());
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

  public click(): void {
    if (this.disabled) return;
    let cur: FakeElement | FakeDocument | null = this;
    while (cur instanceof FakeElement) {
      for (const entry of [...cur.listeners]) {
        if (entry.type === 'click') {
          entry.listener({ target: this });
        }
      }
      cur = cur.parentNode;
    }
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | FakeDocument | null = this;
    let depth = 0;
    while (cur instanceof FakeElement && depth < 64) {
      if (selector === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') return cur;
      if (selector === '[hidden]' && cur.hidden) return cur;
      cur = cur.parentNode;
      depth += 1;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    if (selector === '[role="dialog"]') {
      return this.findAll((el) => el.getAttribute('role') === 'dialog');
    }
    return [];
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

  public findAllByClass(token: string): FakeElement[] {
    return this.findAll((el) => el.hasToken(token));
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAllByClass(token)[0] ?? null;
  }
}

class FakeDocument {
  public readonly nodeType = 9;
  public hidden = false;
  public activeElement: unknown = null;
  public body: FakeElement | null = null;
  public documentElement: FakeElement | null = null;
  private readonly options: FakeDomOptions | undefined;

  constructor(options?: FakeDomOptions) {
    this.options = options;
  }

  public createElement(tag: string): FakeElement {
    return new FakeElement(tag, this, this.options);
  }
}

const DOM_KEYS = ['document', 'window', 'Node', 'Element', 'HTMLElement', 'HTMLButtonElement'] as const;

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
  dispatchWindowKeyDown(init: {
    readonly key: string;
    readonly code?: string;
    readonly shiftKey?: boolean;
    readonly ctrlKey?: boolean;
    readonly altKey?: boolean;
    readonly metaKey?: boolean;
    readonly repeat?: boolean;
    readonly isComposing?: boolean;
    readonly target?: EventTarget | null;
  }): KeyDispatchResult;
  restore(): void;
}

function installFakeDom(options?: FakeDomOptions): InstalledDom {
  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const doc = new FakeDocument(options);
  const host = doc.createElement('div');
  doc.body = host;
  const windowListeners: WindowListenerEntry[] = [];

  const winObj: Record<string, unknown> = {
    addEventListener(
      type: string,
      listener: (event: unknown) => void,
      opts?: boolean | { readonly capture?: boolean },
    ): void {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      windowListeners.push({ type, listener, capture });
    },
    removeEventListener(
      type: string,
      listener: (event: unknown) => void,
      opts?: boolean | { readonly capture?: boolean },
    ): void {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      for (let i = windowListeners.length - 1; i >= 0; i -= 1) {
        const entry = windowListeners[i]!;
        if (entry.type === type && entry.listener === listener && entry.capture === capture) {
          windowListeners.splice(i, 1);
        }
      }
    },
  };

  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: winObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });

  const dispatchWindowKeyDown: InstalledDom['dispatchWindowKeyDown'] = (init) => {
    let defaultPrevented = false;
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
      target:
        init.target !== undefined
          ? init.target
          : (() => {
              try {
                return (doc.activeElement as EventTarget | null) ?? null;
              } catch {
                return null;
              }
            })(),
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
    for (const key of DOM_KEYS) {
      const desc = prevDescriptors.get(key);
      if (desc === undefined) {
        Reflect.deleteProperty(globalThis, key);
      } else {
        Object.defineProperty(globalThis, key, desc);
      }
    }
  };

  return { doc, host, winObj, windowListeners, dispatchWindowKeyDown, restore };
}

function wireBrowserTree(
  dom: InstalledDom,
  computedOverrides?: WeakMap<object, Record<string, string>>,
): {
  readonly htmlEl: FakeElement;
  readonly bodyEl: FakeElement;
  readonly computedStyleCalls: unknown[];
} {
  const htmlEl = dom.doc.createElement('html');
  htmlEl.parentElement = null;
  htmlEl.parentNode = dom.doc;
  const bodyEl = dom.doc.createElement('body');
  htmlEl.appendChild(bodyEl);
  bodyEl.appendChild(dom.host);
  dom.doc.documentElement = htmlEl;
  dom.doc.body = bodyEl;
  dom.doc.hidden = true;

  const computedStyleCalls: unknown[] = [];
  dom.winObj.getComputedStyle = (el: unknown) => {
    computedStyleCalls.push(el);
    if (!(el instanceof FakeElement) || el.nodeType !== 1) {
      throw new TypeError("Failed to execute 'getComputedStyle' on 'Window': parameter 1 is not of type 'Element'.");
    }
    const over = computedOverrides?.get(el);
    return {
      zIndex: over?.zIndex ?? el.style?.zIndex ?? 'auto',
      display: over?.display ?? el.style?.display ?? 'block',
      visibility: over?.visibility ?? el.style?.visibility ?? 'visible',
    };
  };
  return { htmlEl, bodyEl, computedStyleCalls };
}

let activeDom: InstalledDom | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  activeDom?.restore();
  activeDom = null;
});

function makeRelicOption(
  id: string,
  name: string,
  synergyPreviews?: readonly RelicOfferSynergyPreview[],
): ShrineOfferOptionView {
  return {
    id,
    name,
    category: 'combat',
    upside: '全队攻势 +15%',
    downside: '最大气血 -8%',
    charges: null,
    active: true,
    ...(synergyPreviews !== undefined ? { synergyPreviews } : {}),
  };
}

function makeRichOffer(shrineId = 'shrine_b7g'): ShrineOfferView {
  return {
    shrineId,
    source: 'elite',
    options: [
      makeRelicOption('r_act', '青铜共鸣鼎', [
        {
          tag: 'corrode',
          tagLabel: '蚀渊',
          currentCount: 2,
          nextCount: 3,
          currentTier: 1,
          nextTier: 2,
          willActivateTier: 2,
          threshold: 3,
          chipLabel: '蚀渊 2→3 · 升格极鸣',
          bonusSummary: '引爆伤 +15%',
        },
      ]),
      makeRelicOption('r_tease', '墨玉剑珌', [
        {
          tag: 'breaker',
          tagLabel: '破盾',
          currentCount: 0,
          nextCount: 1,
          currentTier: 0,
          nextTier: 0,
          willActivateTier: null,
          threshold: 2,
          chipLabel: '破盾 0→1（差1共鸣）',
          bonusSummary: '',
          teaserBonusSummary: '破盾叠1虚弱',
        },
        {
          tag: 'burst',
          tagLabel: '迸发',
          currentCount: 0,
          nextCount: 1,
          currentTier: 0,
          nextTier: 0,
          willActivateTier: null,
          threshold: 2,
          chipLabel: '迸发 0→1（差1共鸣）',
          bonusSummary: '',
          teaserBonusSummary: '开战全队充能 +1',
        },
      ]),
      makeRelicOption('r_plain', '玄铁镇印'),
    ],
  };
}

function makeDialogBackdrop(
  dom: InstalledDom,
  zIndex?: string,
): { readonly backdrop: FakeElement; readonly dialog: FakeElement; readonly btn: FakeElement } {
  const backdrop = dom.doc.createElement('div');
  if (zIndex !== undefined && backdrop.style) {
    backdrop.style.zIndex = zIndex;
  }
  const dialog = dom.doc.createElement('section');
  dialog.setAttribute('role', 'dialog');
  const btn = dom.doc.createElement('button');
  dialog.appendChild(btn);
  backdrop.appendChild(dialog);
  return { backdrop, dialog, btn };
}

// =============================================================================
// 1. z-index Stacking, Visibility, LCA & External Portal Awareness
// =============================================================================

describe('R69-B7G Part 1: shrineOfferModal z-index aware stacking, visibility & LCA', () => {
  it('does NOT deadlock shrine hotkeys when a lower-z dialog (e.g. z=50 audio mixer) or hidden dialog is mounted AFTER shrine (z=55)', () => {
    activeDom = installFakeDom();
    const computedOverrides = new WeakMap<object, Record<string, string>>();
    const { computedStyleCalls } = wireBrowserTree(activeDom, computedOverrides);
    const onPick = vi.fn();
    const onSkip = vi.fn();

    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick,
      onSkip,
    });
    const shrineBackdrop = activeDom.host.findByClass('nc-shrine-backdrop')!;
    shrineBackdrop.style!.zIndex = '55';

    // Mount audio-mixer popover (z=50 < 55) AFTER shrine in DOM
    const mixer = makeDialogBackdrop(activeDom, '50');
    activeDom.host.appendChild(mixer.backdrop);

    // Also mount hidden dialogs AFTER shrine with higher z-index (90), hidden via every CSS/ARIA channel
    const hiddenCases = [
      { label: 'display:none inline', hide: (b: FakeElement) => { b.style!.display = 'none'; } },
      { label: 'visibility:hidden inline', hide: (b: FakeElement) => { b.style!.visibility = 'hidden'; } },
      { label: 'visibility:collapse inline', hide: (b: FakeElement) => { b.style!.visibility = 'collapse'; } },
      { label: 'aria-hidden=true', hide: (b: FakeElement) => { b.setAttribute('aria-hidden', 'true'); } },
      {
        label: 'computed display:none',
        hide: (b: FakeElement) => { computedOverrides.set(b, { display: 'none', zIndex: '90' }); },
      },
      {
        label: 'computed visibility:hidden',
        hide: (b: FakeElement) => { computedOverrides.set(b, { visibility: 'hidden', zIndex: '90' }); },
      },
      {
        label: 'computed visibility:collapse',
        hide: (b: FakeElement) => { computedOverrides.set(b, { visibility: 'collapse', zIndex: '90' }); },
      },
    ] as const;

    const hiddenBackdrops: FakeElement[] = [];
    for (const c of hiddenCases) {
      const h = makeDialogBackdrop(activeDom, '90');
      c.hide(h.backdrop);
      activeDom.host.appendChild(h.backdrop);
      hiddenBackdrops.push(h.backdrop);
    }

    try {
      // Even when mixer button is focused before open, shrine (z=55 > z=50) opens and focuses its first card
      mixer.btn.focus();
      modal.update(makeRichOffer('shrine_lower_mixer'));
      expect(activeDom.doc.activeElement).toBe(activeDom.host.findAllByClass('nc-shrine-card')[0]);

      // Hotkeys 1 / 2 / 3 / 0 / S / Escape all respond cleanly
      expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(true);
      expect(onPick).toHaveBeenLastCalledWith(0);
      expect(activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' }).defaultPrevented).toBe(true);
      expect(onSkip).toHaveBeenCalledTimes(1);

      // Even if activeElement is on lower-z mixer button (z=50 < 55), shrine MUST NOT yield keyboard
      mixer.btn.focus();
      expect(activeDom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' }).defaultPrevented).toBe(true);
      expect(onPick).toHaveBeenLastCalledWith(1);
      expect(activeDom.dispatchWindowKeyDown({ key: 's', code: 'KeyS' }).defaultPrevented).toBe(true);
      expect(onSkip).toHaveBeenCalledTimes(2);

      // Even if activeElement is inside a display:none dialog, shrine MUST NOT yield
      hiddenBackdrops[0]!.children[0]!.children[0]!.focus();
      expect(activeDom.dispatchWindowKeyDown({ key: '3', code: 'Digit3' }).defaultPrevented).toBe(true);
      expect(onPick).toHaveBeenLastCalledWith(2);

      // getComputedStyle must NEVER be called with Document (<html> parentElement termination)
      expect(computedStyleCalls.some((c) => c === activeDom!.doc)).toBe(false);
    } finally {
      modal.destroy();
    }
  });

  it('blocks shrine hotkeys (1/2/3/0/S/Esc/Tab) and focus steals when an EARLIER-mounted higher-z dialog (z=120 > 55) is open', () => {
    activeDom = installFakeDom();
    wireBrowserTree(activeDom);
    const onPick = vi.fn();
    const onSkip = vi.fn();

    // Mount higher-z dialog BEFORE shrine in DOM
    const higher = makeDialogBackdrop(activeDom, '120');
    activeDom.host.appendChild(higher.backdrop);

    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick,
      onSkip,
    });
    const shrineBackdrop = activeDom.host.findByClass('nc-shrine-backdrop')!;
    shrineBackdrop.style!.zIndex = '55';

    try {
      higher.btn.focus();
      const higherFocusBefore = higher.btn.focusCount;
      modal.update(makeRichOffer('shrine_blocked_higher'));

      // Must NOT steal focus on open
      expect(activeDom.doc.activeElement).toBe(higher.btn);
      expect(higher.btn.focusCount).toBe(higherFocusBefore);

      // All shrine keys (1/2/3/0/S/Esc/Tab) must pass through without preventDefault or callbacks
      for (const evInit of [
        { key: '1', code: 'Digit1' },
        { key: '2', code: 'Digit2' },
        { key: '3', code: 'Digit3' },
        { key: '0', code: 'Digit0' },
        { key: 's', code: 'KeyS' },
        { key: 'S', code: 'KeyS' },
        { key: 'Escape', code: 'Escape' },
        { key: 'Tab', code: 'Tab' },
      ]) {
        const res = activeDom.dispatchWindowKeyDown(evInit);
        expect(res.defaultPrevented, `Key ${evInit.key} must yield to higher-z dialog`).toBe(false);
      }
      expect(onPick).not.toHaveBeenCalled();
      expect(onSkip).not.toHaveBeenCalled();

      // Even if activeElement is null (not inside higher dialog), z=120 > z=55 MUST STILL block shrine!
      activeDom.doc.activeElement = null;
      expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(false);
      expect(activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' }).defaultPrevented).toBe(false);
      expect(onPick).not.toHaveBeenCalled();
      expect(onSkip).not.toHaveBeenCalled();

      // Re-render and close must NOT steal focus away from higher dialog
      higher.btn.focus();
      const focusBeforeUpdate = higher.btn.focusCount;
      modal.update(makeRichOffer('shrine_blocked_higher_2'));
      expect(activeDom.doc.activeElement).toBe(higher.btn);
      modal.update(null);
      expect(activeDom.doc.activeElement).toBe(higher.btn);
      expect(higher.btn.focusCount).toBe(focusBeforeUpdate);

      // Equal-z earlier dialog yields keyboard ONLY while focused (allowSameZEarlierActive)
      higher.backdrop.style!.zIndex = '55';
      modal.update(makeRichOffer('shrine_same_z'));
      higher.btn.focus();
      expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(false);
      expect(onPick).not.toHaveBeenCalled();

      activeDom.host.findAllByClass('nc-shrine-card')[0]!.focus();
      expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(true);
      expect(onPick).toHaveBeenCalledTimes(1);

      // Hiding higher dialog via visibility:collapse unblocks opener restore; hiding opener suppresses restore
      higher.backdrop.style!.zIndex = '120';
      higher.backdrop.style!.visibility = 'collapse';
      modal.update(null);

      const opener = activeDom.doc.createElement('button');
      activeDom.host.appendChild(opener);
      opener.focus();
      modal.update(makeRichOffer('shrine_vis_restore'));
      const openerFocusBeforeHide = opener.focusCount;
      opener.style!.visibility = 'collapse';
      modal.update(null);
      expect(opener.focusCount).toBe(openerFocusBeforeHide);

      // destroy() evaluates higher-z dialog BEFORE backdrop.remove() and suppresses restoreFocus()
      opener.style!.visibility = 'visible';
      opener.focus();
      const openerCountBeforeDestroy = opener.focusCount;
      modal.update(makeRichOffer('shrine_destroy_higher'));
      expect(activeDom.doc.activeElement).toBe(activeDom.host.findAllByClass('nc-shrine-card')[0]);
      higher.backdrop.style!.visibility = 'visible';
      modal.destroy();
      expect(opener.focusCount).toBe(openerCountBeforeDestroy);
    } finally {
      modal.destroy();
    }
  });

  it('uses findLowestCommonAncestor to compare stacking contexts accurately under shared z-index wrappers & external portals', () => {
    activeDom = installFakeDom();
    const { bodyEl } = wireBrowserTree(activeDom);
    const onPick = vi.fn();
    const onSkip = vi.fn();

    // 1. Shared wrapper inside container has z-index=40; shrine (z=55) mounted BEFORE mixer (z=50).
    //    Without LCA, walking up to container overwrites both z-indexes to 40, causing mixer (i > selfIdx) to falsely block shrine!
    const sharedLayer = activeDom.doc.createElement('div');
    sharedLayer.style!.zIndex = '40';
    activeDom.host.appendChild(sharedLayer);

    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick,
      onSkip,
    });
    const shrineBackdrop = activeDom.host.findByClass('nc-shrine-backdrop')!;
    shrineBackdrop.style!.zIndex = '55';
    sharedLayer.appendChild(shrineBackdrop);

    const mixer = makeDialogBackdrop(activeDom, '50');
    sharedLayer.appendChild(mixer.backdrop);

    try {
      modal.update(makeRichOffer('shrine_shared_lca'));
      expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(true);
      expect(onPick).toHaveBeenCalledTimes(1);
      expect(onPick).toHaveBeenLastCalledWith(0);

      // 2. External portal sharing an appShell wrapper (z=10) above container:
      //    portal z=90 > shrine z=55 MUST block; portal z=50 < shrine z=55 MUST NOT block!
      const appShell = activeDom.doc.createElement('div');
      appShell.style!.zIndex = '10';
      bodyEl.appendChild(appShell);
      appShell.appendChild(activeDom.host);
      // Clear sharedLayer z-index so shrine's stacking context under appShell is 55
      sharedLayer.style!.zIndex = 'auto';

      const portal = makeDialogBackdrop(activeDom, '90');
      appShell.appendChild(portal.backdrop);
      portal.btn.focus();
      expect(activeDom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' }).defaultPrevented).toBe(false);
      expect(onPick).toHaveBeenCalledTimes(1);

      portal.backdrop.style!.zIndex = '50';
      expect(activeDom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' }).defaultPrevented).toBe(true);
      expect(onPick).toHaveBeenCalledTimes(2);
      expect(onPick).toHaveBeenLastCalledWith(1);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 2. Hostile / Throwing DOM & Proxy Stubs + Cyclic Parent Chains
// =============================================================================

describe('R69-B7G Part 2: throwing Proxy/getter DOM stubs & cyclic parent chain resilience', () => {
  it('never throws when .style, .closest, .getAttribute, querySelectorAll, .parentElement, .parentNode, .nodeType, or getComputedStyle throw', () => {
    activeDom = installFakeDom();
    const onPick = vi.fn();
    const onSkip = vi.fn();

    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick,
      onSkip,
    });

    // Inject hostile dialog inside host whose getters/methods all throw
    const hostileDialog = new Proxy(
      {},
      {
        get(_target, prop) {
          if (
            prop === 'style' ||
            prop === 'hidden' ||
            prop === 'nodeType' ||
            prop === 'parentElement' ||
            prop === 'parentNode'
          ) {
            throw new Error(`hostile getter ${String(prop)}`);
          }
          if (prop === 'closest' || prop === 'getAttribute') {
            return () => {
              throw new Error(`hostile method ${String(prop)}`);
            };
          }
          return undefined;
        },
      },
    );

    const origQsa = activeDom.host.querySelectorAll.bind(activeDom.host);
    const shrineDialog = activeDom.host.findByClass('nc-shrine-modal')!;
    let qsaMode: 'hostile-list' | 'throw' = 'hostile-list';
    activeDom.host.querySelectorAll = (selector: string): FakeElement[] => {
      if (qsaMode === 'throw') {
        throw new Error('querySelectorAll blocked');
      }
      if (selector === '[role="dialog"]') {
        return [shrineDialog, hostileDialog as unknown as FakeElement];
      }
      return origQsa(selector);
    };
    activeDom.winObj.getComputedStyle = () => {
      throw new Error('getComputedStyle blocked');
    };

    try {
      expect(() => modal.update(makeRichOffer('shrine_hostile'))).not.toThrow();
      expect(modal.isOpen()).toBe(true);

      // Active element is also a throwing Proxy
      activeDom.doc.activeElement = hostileDialog;
      expect(() => activeDom!.dispatchWindowKeyDown({ key: '1', code: 'Digit1' })).not.toThrow();

      // document.activeElement getter itself throwing must not crash keydown or Tab trap
      Object.defineProperty(activeDom.doc, 'activeElement', {
        configurable: true,
        get() {
          throw new Error('activeElement getter blocked');
        },
        set() {
          // ignore
        },
      });
      expect(() =>
        activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', target: null }),
      ).not.toThrow();
      Object.defineProperty(activeDom.doc, 'activeElement', {
        configurable: true,
        writable: true,
        value: null,
      });

      // Now make querySelectorAll itself throw
      qsaMode = 'throw';
      activeDom.doc.activeElement = activeDom.host.findAllByClass('nc-shrine-card')[0]!;
      let keyRes: KeyDispatchResult | undefined;
      expect(() => {
        keyRes = activeDom!.dispatchWindowKeyDown({ key: '2', code: 'Digit2' });
      }).not.toThrow();
      expect(keyRes?.defaultPrevented).toBe(true);
      expect(onPick).toHaveBeenCalledWith(1);
    } finally {
      modal.destroy();
    }
  });

  it('terminates cleanly without hanging on cyclic parentElement/parentNode chains', () => {
    activeDom = installFakeDom();
    const onPick = vi.fn();
    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick,
      onSkip: vi.fn(),
    });
    const shrineBackdrop = activeDom.host.findByClass('nc-shrine-backdrop')!;
    shrineBackdrop.style!.zIndex = '55';

    const cycleA = activeDom.doc.createElement('div');
    const cycleB = activeDom.doc.createElement('div');
    const cyclicDialog = activeDom.doc.createElement('section');
    cyclicDialog.setAttribute('role', 'dialog');
    cyclicDialog.style!.zIndex = '40';
    cycleA.appendChild(cyclicDialog);
    cycleB.appendChild(cycleA);
    // Deliberate cycle above cyclicDialog
    cycleB.parentElement = cycleA;
    cycleB.parentNode = cycleA;

    const shrineDialog = activeDom.host.findByClass('nc-shrine-modal')!;
    activeDom.host.querySelectorAll = (selector: string): FakeElement[] =>
      selector === '[role="dialog"]' ? [shrineDialog, cyclicDialog] : [];

    try {
      modal.update(makeRichOffer('shrine_cycle'));
      const res = activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
      expect(res.defaultPrevented).toBe(true);
      expect(onPick).toHaveBeenCalledWith(0);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 3. Safe .dataset Writes & Safe destroy() / backdrop.remove()
// =============================================================================

describe('R69-B7G Part 3: safe dataset helper & deterministic destroy() under throwing/minimal stubs', () => {
  it('updates all shrine modal elements cleanly when .dataset is undefined, null, or throws on access', () => {
    for (const mode of [
      { label: 'omitDataset', opts: { omitDataset: true } },
      { label: 'nullDataset', opts: { nullDataset: true } },
      { label: 'throwingDataset', opts: { throwingDataset: true } },
    ] as const) {
      activeDom?.restore();
      activeDom = installFakeDom(mode.opts);
      const onPick = vi.fn();
      const onSkip = vi.fn();
      const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
        onPick,
        onSkip,
      });

      try {
        expect(() => modal.update(makeRichOffer(`shrine_${mode.label}`)), mode.label).not.toThrow();
        expect(modal.isOpen()).toBe(true);
        const cards = activeDom.host.findAllByClass('nc-shrine-card');
        expect(cards).toHaveLength(3);
        expect(activeDom.host.findAllByClass('nc-shrine-synergy-chip').length).toBeGreaterThanOrEqual(3);
        expect(activeDom.host.findAllByClass('nc-shrine-synergy-bonus--max')).toHaveLength(1);
        expect(activeDom.host.findAllByClass('nc-shrine-synergy-teaser-item')).toHaveLength(2);

        // Hotkey & click remain 100% functional
        expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(true);
        expect(onPick).toHaveBeenCalledWith(0);
        activeDom.host.findByClass('nc-shrine-skip-btn')!.click();
        expect(onSkip).toHaveBeenCalledTimes(1);
      } finally {
        modal.destroy();
      }
    }
  });

  it('deterministically sets destroyed=true and removes window & button listeners even when backdrop.remove() is missing or throws alongside throwing listener removals', () => {
    // Case A: backdrop.remove is omitted (undefined)
    activeDom = installFakeDom({ omitRemove: true });
    const onPickA = vi.fn();
    const onSkipA = vi.fn();
    const modalA = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: onPickA,
      onSkip: onSkipA,
    });
    modalA.update(makeRichOffer('shrine_no_remove'));
    expect(activeDom.windowListeners).toHaveLength(1);
    expect(() => modalA.destroy()).not.toThrow();
    expect(modalA.isOpen()).toBe(false);
    expect(activeDom.windowListeners).toHaveLength(0);
    expect(activeDom.host.children).toHaveLength(0);
    modalA.update(makeRichOffer('shrine_after_destroy_a'));
    expect(modalA.isOpen()).toBe(false);
    activeDom.restore();

    // Case B: backdrop.remove(), card[0].removeEventListener(), skipBtn.removeEventListener(), and dialog.classList.toggle() ALL throw
    activeDom = installFakeDom();
    const onPickB = vi.fn();
    const onSkipB = vi.fn();
    const modalB = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: onPickB,
      onSkip: onSkipB,
    });
    // Use 2 options so compactState=true and destroy() invokes syncCompactClass(false)
    modalB.update({
      shrineId: 'shrine_throwing_destroy',
      options: [makeRelicOption('r1', '寒泉玉佩'), makeRelicOption('r2', '古铜铎')],
    });
    const backdrop = activeDom.host.findByClass('nc-shrine-backdrop')!;
    const dialog = activeDom.host.findByClass('nc-shrine-modal')!;
    const cards = activeDom.host.findAllByClass('nc-shrine-card');
    const skipBtn = activeDom.host.findByClass('nc-shrine-skip-btn')!;

    backdrop.remove = () => {
      throw new Error('backdrop.remove boom');
    };
    dialog.classList.toggle = () => {
      throw new Error('classList.toggle boom');
    };
    cards[0]!.removeEventListener = () => {
      throw new Error('card0.removeEventListener boom');
    };
    skipBtn.removeEventListener = () => {
      throw new Error('skipBtn.removeEventListener boom');
    };

    expect(activeDom.windowListeners).toHaveLength(1);
    expect(() => modalB.destroy()).not.toThrow();

    // destroyed = true, window keydown detached, non-throwing card[1] listener detached, post-destroy calls are no-ops
    expect(modalB.isOpen()).toBe(false);
    expect(activeDom.windowListeners).toHaveLength(0);
    expect(cards[1]!.listeners).toHaveLength(0);

    expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(false);
    cards[0]!.click();
    skipBtn.click();
    modalB.update(makeRichOffer('shrine_post_destroy_b'));
    expect(modalB.isOpen()).toBe(false);
    expect(onPickB).not.toHaveBeenCalled();
    expect(onSkipB).not.toHaveBeenCalled();
  });
});

// =============================================================================
// 4. Hard Redlines & Source Guards for src/ui/shrineOfferModal.ts
// =============================================================================

describe('R69-B7G Part 4: shrineOfferModal.ts source hygiene & hard redlines', () => {
  it('eliminates bare .dataset.* writes and bare backdrop.remove() while upholding zero-any / zero-innerHTML / zero-forbidden-term redlines', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../src/ui/shrineOfferModal.ts'), 'utf8');

    // No bare `.dataset.<key> =` writes anywhere in shrineOfferModal.ts
    expect(src).not.toMatch(/\.dataset\.[a-zA-Z_$][\w$]*\s*=/);
    // Must define and use safe setDatasetValue helper
    expect(src).toContain('function setDatasetValue(');
    // No bare `backdrop.remove();` outside try/guarded removal
    expect(src).not.toMatch(/^\s*backdrop\.remove\(\);/m);
    // Must include LCA & z-index helpers
    expect(src).toContain('findLowestCommonAncestor');
    expect(src).toContain('parseEffectiveZIndex');
    expect(src).toContain('getEffectiveZIndex');

    // Global project redlines
    expect(findForbiddenTerm(src)).toBeNull();
    expect(src).not.toMatch(/:\s*any\b|\bas\s+any\b/);
    expect(src).not.toContain('@ts-ignore');
    expect(src).not.toContain('eslint-disable');
    expect(src).not.toContain('innerHTML');
    expect(src).not.toContain('Math.' + 'random');
    expect(src).not.toContain('JSON.stringify');
    expect(src).not.toMatch(/#000(?:000)?\b/i);
    expect(src).not.toMatch(/#FFF(?:FFF)?\b/i);
  });
});
