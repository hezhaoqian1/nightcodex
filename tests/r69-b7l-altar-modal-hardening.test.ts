import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { findForbiddenTerm } from '../src/data/index';
import { mountAltarOfferModal, type AltarOfferModalView } from '../src/ui/altarOfferModal';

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
  readonly throwingStyle?: boolean;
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
  public remove?: () => void;
  private _textContent = '';
  private readonly ownerDoc: FakeDocument;

  constructor(tagName: string, ownerDoc: FakeDocument, options?: FakeDomOptions) {
    this.tagName = tagName.toUpperCase();
    this.ownerDoc = ownerDoc;

    if (options?.throwingStyle) {
      Object.defineProperty(this, 'style', {
        configurable: true,
        get() {
          throw new TypeError('style getter blocked');
        },
      });
    } else {
      this.style = options?.omitStyle ? undefined : {};
    }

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
      throw new TypeError(
        "Failed to execute 'getComputedStyle' on 'Window': parameter 1 is not of type 'Element'.",
      );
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

function makeAltarOffer(
  altarId = 'altar_b7l',
  overrides?: Partial<AltarOfferModalView>,
): AltarOfferModalView {
  return {
    altarId,
    floor: 2,
    kind: 'vitality_pact',
    hpCostPct: 20,
    livingCount: 2,
    totalHpSacrificed: 31,
    totalHpHealed: 11,
    anyClampedToOneHp: false,
    memberPreviews: [
      { name: '檐鸣兽', currentHp: 78, maxHp: 78, hpLoss: 15, hpAfter: 63 },
      { name: '苔蚀兽', currentHp: 83, maxHp: 83, hpLoss: 16, hpAfter: 67 },
    ],
    blessingHeadline: '存活全队最大气血 +15% 且攻击 +2',
    blessingDetail: '立契后立即按新增气血上限的一半回复气血，全队持久战力永驻本局。',
    fallbackNote: null,
    ...overrides,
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
// 1. z-index Stacking, Visibility, LCA, External Portals & Focus Protection
// =============================================================================

describe('R69-B7L Part 1: altarOfferModal z-index aware stacking, visibility, LCA & focus guards', () => {
  it('does NOT deadlock altar hotkeys when a lower-z dialog (z=50 mixer) or hidden high-z dialog is mounted AFTER altar (z=56)', () => {
    activeDom = installFakeDom();
    const computedOverrides = new WeakMap<object, Record<string, string>>();
    const { computedStyleCalls } = wireBrowserTree(activeDom, computedOverrides);
    const onChoose = vi.fn();

    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose,
    });
    const altarBackdrop = activeDom.host.findByClass('nc-altar-backdrop')!;
    altarBackdrop.style!.zIndex = '56';

    // Mount audio-mixer dialog (z=50 < 56) AFTER altar in DOM
    const mixer = makeDialogBackdrop(activeDom, '50');
    activeDom.host.appendChild(mixer.backdrop);

    // Also mount hidden dialogs AFTER altar with higher z-index (90), hidden via every CSS/ARIA channel
    const hiddenCases = [
      { label: 'display:none inline', hide: (b: FakeElement) => { b.style!.display = 'none'; } },
      { label: 'visibility:hidden inline', hide: (b: FakeElement) => { b.style!.visibility = 'hidden'; } },
      { label: 'visibility:collapse inline', hide: (b: FakeElement) => { b.style!.visibility = 'collapse'; } },
      { label: 'aria-hidden=true', hide: (b: FakeElement) => { b.setAttribute('aria-hidden', 'true'); } },
      { label: 'hidden attr', hide: (b: FakeElement) => { b.setAttribute('hidden', ''); } },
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
      // Even when mixer button (z=50) is focused before open, altar (z=56 > 50) opens and focuses [1] offer card
      mixer.btn.focus();
      modal.update(makeAltarOffer('altar_lower_mixer'));
      expect(activeDom.doc.activeElement).toBe(activeDom.host.findByClass('nc-altar-option--offer'));

      // Hotkeys 1 / 2 / 0 / S / Escape all respond cleanly
      expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(true);
      expect(onChoose).toHaveBeenLastCalledWith('offer');
      expect(activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' }).defaultPrevented).toBe(true);
      expect(onChoose).toHaveBeenLastCalledWith('leave');

      // Even if activeElement is on lower-z mixer button (z=50 < 56), altar MUST NOT yield keyboard
      mixer.btn.focus();
      expect(activeDom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' }).defaultPrevented).toBe(true);
      expect(onChoose).toHaveBeenLastCalledWith('leave');
      expect(activeDom.dispatchWindowKeyDown({ key: 's', code: 'KeyS' }).defaultPrevented).toBe(true);
      expect(onChoose).toHaveBeenLastCalledWith('leave');

      // Even if activeElement is inside a display:none dialog, altar MUST NOT yield
      hiddenBackdrops[0]!.children[0]!.children[0]!.focus();
      expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(true);
      expect(onChoose).toHaveBeenCalledTimes(5);

      // getComputedStyle must NEVER be called with Document (<html> parentElement termination)
      expect(computedStyleCalls.some((c) => c === activeDom!.doc)).toBe(false);
    } finally {
      modal.destroy();
    }
  });

  it('blocks altar hotkeys and focus hijacks (open / re-render / close / destroy) when an EARLIER-mounted higher-z dialog (e.g. codex z=90 > 56) is open', () => {
    activeDom = installFakeDom();
    wireBrowserTree(activeDom);
    const onChoose = vi.fn();
    const onUiSound = vi.fn();

    // Mount codex (z=90) BEFORE altar in DOM
    const codex = makeDialogBackdrop(activeDom, '90');
    activeDom.host.appendChild(codex.backdrop);

    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose,
      onUiSound,
    });
    const altarBackdrop = activeDom.host.findByClass('nc-altar-backdrop')!;
    altarBackdrop.style!.zIndex = '56';

    try {
      codex.btn.focus();
      const codexFocusBefore = codex.btn.focusCount;
      modal.update(makeAltarOffer('altar_blocked_codex'));

      // Must NOT hijack focus on open
      expect(activeDom.doc.activeElement).toBe(codex.btn);
      expect(codex.btn.focusCount).toBe(codexFocusBefore);

      // All altar keys (1/2/0/S/Esc/Tab/Arrow*) must pass through untouched
      for (const evInit of [
        { key: '1', code: 'Digit1' },
        { key: '2', code: 'Digit2' },
        { key: '0', code: 'Digit0' },
        { key: 's', code: 'KeyS' },
        { key: 'S', code: 'KeyS' },
        { key: 'Escape', code: 'Escape' },
        { key: 'Tab', code: 'Tab' },
        { key: 'ArrowLeft', code: 'ArrowLeft' },
        { key: 'ArrowRight', code: 'ArrowRight' },
      ]) {
        const res = activeDom.dispatchWindowKeyDown(evInit);
        expect(res.defaultPrevented, `Key ${evInit.key} must yield to codex (z=90)`).toBe(false);
      }
      expect(onChoose).not.toHaveBeenCalled();
      expect(onUiSound).not.toHaveBeenCalled();

      // Even if activeElement is null (not inside codex), z=90 > z=56 MUST STILL block altar!
      activeDom.doc.activeElement = null;
      expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(false);
      expect(activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' }).defaultPrevented).toBe(false);
      expect(onChoose).not.toHaveBeenCalled();

      // Re-render and close must NOT steal focus away from codex
      codex.btn.focus();
      const focusBeforeUpdate = codex.btn.focusCount;
      modal.update(makeAltarOffer('altar_blocked_codex_2'));
      expect(activeDom.doc.activeElement).toBe(codex.btn);
      modal.update(null);
      expect(activeDom.doc.activeElement).toBe(codex.btn);
      expect(codex.btn.focusCount).toBe(focusBeforeUpdate);

      // [R1-P1] Equal-z earlier dialog (e.g. vault/sanctuary z=56):
      // 1) When altar opens for the first time (!wasOpen) on top in DOM order, it MUST take focus & capture previouslyFocused (no keyboard deadlock!)
      codex.backdrop.style!.zIndex = '56';
      codex.btn.focus();
      modal.update(makeAltarOffer('altar_same_z'));
      const sameZOfferBtn = activeDom.host.findByClass('nc-altar-option--offer')!;
      expect(activeDom.doc.activeElement).toBe(sameZOfferBtn);

      // 2) Once altar is already open (wasOpen === true), if focus moves back to earlier equal-z dialog, altar yields keyboard & re-render does NOT steal focus back
      codex.btn.focus();
      modal.update(makeAltarOffer('altar_same_z_rerender'));
      expect(activeDom.doc.activeElement).toBe(codex.btn);
      expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(false);
      expect(onChoose).not.toHaveBeenCalled();

      activeDom.host.findByClass('nc-altar-option--offer')!.focus();
      expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(true);
      expect(onChoose).toHaveBeenCalledTimes(1);

      // Hiding codex unblocks opener restore; hiding opener via visibility:collapse suppresses restore
      codex.backdrop.style!.zIndex = '90';
      codex.backdrop.style!.visibility = 'collapse';
      modal.update(null);

      const opener = activeDom.doc.createElement('button');
      activeDom.host.appendChild(opener);
      opener.focus();
      modal.update(makeAltarOffer('altar_vis_restore'));
      const openerFocusBeforeHide = opener.focusCount;
      opener.style!.visibility = 'collapse';
      modal.update(null);
      expect(opener.focusCount).toBe(openerFocusBeforeHide);

      // destroy() evaluates higher-z dialog BEFORE backdrop removal and suppresses restoreFocus()
      opener.style!.visibility = 'visible';
      opener.focus();
      const openerCountBeforeDestroy = opener.focusCount;
      modal.update(makeAltarOffer('altar_destroy_higher'));
      expect(activeDom.doc.activeElement).toBe(activeDom.host.findByClass('nc-altar-option--offer'));
      codex.backdrop.style!.visibility = 'visible';
      modal.destroy();
      expect(opener.focusCount).toBe(openerCountBeforeDestroy);
    } finally {
      modal.destroy();
    }
  });

  it('uses findLowestCommonAncestor to compare stacking contexts accurately under shared z-index wrappers & external portals', () => {
    activeDom = installFakeDom();
    const { bodyEl } = wireBrowserTree(activeDom);
    const onChoose = vi.fn();

    // 1. Shared wrapper inside container has z-index=40; altar (z=56) mounted BEFORE mixer (z=50).
    //    Without LCA, walking up to container overwrites both z-indexes to 40, causing mixer (i > selfIdx) to falsely block altar!
    const sharedLayer = activeDom.doc.createElement('div');
    sharedLayer.style!.zIndex = '40';
    activeDom.host.appendChild(sharedLayer);

    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose,
    });
    const altarBackdrop = activeDom.host.findByClass('nc-altar-backdrop')!;
    altarBackdrop.style!.zIndex = '56';
    sharedLayer.appendChild(altarBackdrop);

    const mixer = makeDialogBackdrop(activeDom, '50');
    sharedLayer.appendChild(mixer.backdrop);

    try {
      modal.update(makeAltarOffer('altar_shared_lca'));
      expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(true);
      expect(onChoose).toHaveBeenCalledTimes(1);
      expect(onChoose).toHaveBeenLastCalledWith('offer');

      // 2. External portal sharing appShell (z=10) above container:
      //    portal z=90 > altar z=56 MUST block; portal z=50 < altar z=56 MUST NOT block!
      const appShell = activeDom.doc.createElement('div');
      appShell.style!.zIndex = '10';
      bodyEl.appendChild(appShell);
      appShell.appendChild(activeDom.host);
      sharedLayer.style!.zIndex = 'auto';

      const portal = makeDialogBackdrop(activeDom, '90');
      appShell.appendChild(portal.backdrop);
      portal.btn.focus();
      expect(activeDom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' }).defaultPrevented).toBe(false);
      expect(onChoose).toHaveBeenCalledTimes(1);

      portal.backdrop.style!.zIndex = '50';
      expect(activeDom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' }).defaultPrevented).toBe(true);
      expect(onChoose).toHaveBeenCalledTimes(2);
      expect(onChoose).toHaveBeenLastCalledWith('leave');
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 2. Keyboard Edge Cases: Windows IME 'Process' & ArrowLeft/ArrowUp on Dialog
// =============================================================================

describe('R69-B7L Part 2: keyboard edge cases (Windows IME Process & ArrowLeft/ArrowUp from dialog)', () => {
  it('blocks Windows IME event.key === "Process" across Digit1/Numpad1/Digit2/0/S/Escape/Arrow/Tab to prevent accidental irreversible blood sacrifice', () => {
    activeDom = installFakeDom();
    const onChoose = vi.fn();
    const onUiSound = vi.fn();

    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose,
      onUiSound,
    });

    try {
      modal.update(makeAltarOffer('altar_ime'));
      const initialFocus = activeDom.doc.activeElement;

      for (const code of [
        'Digit1',
        'Numpad1',
        'Digit2',
        'Numpad2',
        'Digit0',
        'KeyS',
        'Escape',
        'ArrowLeft',
        'ArrowUp',
        'ArrowRight',
        'ArrowDown',
        'Tab',
      ]) {
        const res = activeDom.dispatchWindowKeyDown({ key: 'Process', code });
        expect(res.defaultPrevented, `Process + ${code} must not preventDefault`).toBe(false);
        expect(res.propagationStopped, `Process + ${code} must not stopPropagation`).toBe(false);
      }

      expect(onChoose).not.toHaveBeenCalled();
      expect(onUiSound).not.toHaveBeenCalled();
      expect(activeDom.doc.activeElement).toBe(initialFocus);
    } finally {
      modal.destroy();
    }
  });

  it('jumps to the LAST focusable (leaveBtn) when ArrowLeft or ArrowUp is pressed while focus is on dialog, and FIRST on ArrowRight/ArrowDown', () => {
    activeDom = installFakeDom();
    const onChoose = vi.fn();
    const onUiSound = vi.fn();

    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose,
      onUiSound,
    });

    try {
      modal.update(makeAltarOffer('altar_arrow_dialog'));
      const dialog = activeDom.host.findByClass('nc-altar-card')!;
      const offerBtn = activeDom.host.findByClass('nc-altar-option--offer')!;
      const leaveBtn = activeDom.host.findByClass('nc-altar-leave-btn')!;

      // ArrowLeft from dialog -> last focusable (leaveBtn)
      dialog.focus();
      onUiSound.mockClear();
      const leftRes = activeDom.dispatchWindowKeyDown({ key: 'ArrowLeft', code: 'ArrowLeft' });
      expect(leftRes.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(leaveBtn);
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // ArrowUp from dialog -> last focusable (leaveBtn)
      dialog.focus();
      onUiSound.mockClear();
      const upRes = activeDom.dispatchWindowKeyDown({ key: 'ArrowUp', code: 'ArrowUp' });
      expect(upRes.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(leaveBtn);
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // ArrowRight from dialog -> first focusable (offerBtn)
      dialog.focus();
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
      expect(activeDom.doc.activeElement).toBe(offerBtn);
      expect(onUiSound).toHaveBeenCalledTimes(1);

      // ArrowDown from dialog -> first focusable (offerBtn)
      dialog.focus();
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: 'ArrowDown', code: 'ArrowDown' });
      expect(activeDom.doc.activeElement).toBe(offerBtn);
      expect(onUiSound).toHaveBeenCalledTimes(1);

      // Zero focusables -> ArrowLeft focuses dialog safely without firing onUiSound
      offerBtn.disabled = true;
      activeDom.host.findByClass('nc-altar-option--leave')!.disabled = true;
      leaveBtn.disabled = true;
      activeDom.doc.activeElement = null;
      onUiSound.mockClear();
      const emptyRes = activeDom.dispatchWindowKeyDown({ key: 'ArrowLeft', code: 'ArrowLeft' });
      expect(emptyRes.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(dialog);
      expect(onUiSound).not.toHaveBeenCalled();

      expect(onChoose).not.toHaveBeenCalled();
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 3. Throwing Proxy/Getter Stubs, Cyclic Parent Chains & Non-Finite dialogs.length
// =============================================================================

describe('R69-B7L Part 3: throwing Proxy stubs, cyclic parent chains & non-finite dialogs.length resilience', () => {
  it('never throws or hangs when DOM getters/methods throw or dialogs.length is Infinity / NaN / throwing', () => {
    activeDom = installFakeDom();
    const onChoose = vi.fn();

    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose,
    });

    const hostileDialog = new Proxy(
      {},
      {
        get(_target, prop) {
          if (
            prop === 'style' ||
            prop === 'hidden' ||
            prop === 'nodeType' ||
            prop === 'parentElement' ||
            prop === 'parentNode' ||
            prop === 'focus' ||
            prop === 'isConnected'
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
    const altarDialog = activeDom.host.findByClass('nc-altar-card')!;
    let qsaMode:
      | 'hostile-list'
      | 'throw'
      | 'infinite-len'
      | 'nan-len'
      | 'throwing-len'
      | 'huge-finite-len'
      | 'throwing-index' = 'hostile-list';
    let hugeReadCount = 0;

    activeDom.host.querySelectorAll = ((selector: string) => {
      if (selector !== '[role="dialog"]') return origQsa(selector);
      if (qsaMode === 'throw') throw new Error('querySelectorAll blocked');
      if (qsaMode === 'infinite-len') {
        return { length: Number.POSITIVE_INFINITY, 0: altarDialog } as unknown as FakeElement[];
      }
      if (qsaMode === 'nan-len') {
        return { length: Number.NaN, 0: altarDialog } as unknown as FakeElement[];
      }
      if (qsaMode === 'throwing-len') {
        return {
          get length(): number {
            throw new Error('dialogs.length getter blocked');
          },
        } as unknown as FakeElement[];
      }
      if (qsaMode === 'huge-finite-len') {
        hugeReadCount = 0;
        return new Proxy(
          { length: 5000 },
          {
            get(target, prop) {
              if (prop === 'length') return target.length;
              if (typeof prop === 'string' && /^\d+$/.test(prop)) {
                hugeReadCount += 1;
                return prop === '0' ? altarDialog : undefined;
              }
              return undefined;
            },
          },
        ) as unknown as FakeElement[];
      }
      if (qsaMode === 'throwing-index') {
        return {
          length: 2,
          0: altarDialog,
          get 1(): FakeElement {
            throw new Error('dialogs[1] index getter blocked');
          },
        } as unknown as FakeElement[];
      }
      return [altarDialog, hostileDialog as unknown as FakeElement];
    }) as FakeElement['querySelectorAll'];

    activeDom.winObj.getComputedStyle = () => {
      throw new Error('getComputedStyle blocked');
    };

    try {
      expect(() => modal.update(makeAltarOffer('altar_hostile'))).not.toThrow();
      expect(modal.isOpen()).toBe(true);

      // Active element is a throwing Proxy
      activeDom.doc.activeElement = hostileDialog;
      expect(() => activeDom!.dispatchWindowKeyDown({ key: '1', code: 'Digit1' })).not.toThrow();

      // document.activeElement getter itself throwing must not crash keydown, Tab, or Arrow*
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
      expect(() =>
        activeDom!.dispatchWindowKeyDown({ key: 'ArrowLeft', code: 'ArrowLeft', target: null }),
      ).not.toThrow();
      Object.defineProperty(activeDom.doc, 'activeElement', {
        configurable: true,
        writable: true,
        value: null,
      });

      // Non-finite / huge finite / throwing index / throwing dialogs.length modes must never hang or throw
      for (const mode of [
        'infinite-len',
        'nan-len',
        'throwing-len',
        'huge-finite-len',
        'throwing-index',
        'throw',
      ] as const) {
        qsaMode = mode;
        activeDom.doc.activeElement = activeDom.host.findByClass('nc-altar-option--offer')!;
        let keyRes: KeyDispatchResult | undefined;
        expect(() => {
          keyRes = activeDom!.dispatchWindowKeyDown({ key: '2', code: 'Digit2' });
        }, `qsaMode=${mode}`).not.toThrow();
        expect(keyRes?.defaultPrevented, `qsaMode=${mode}`).toBe(true);
        if (mode === 'huge-finite-len') {
          expect(hugeReadCount).toBeLessThanOrEqual(1024);
        }
      }
      expect(onChoose).toHaveBeenCalledWith('leave');
    } finally {
      modal.destroy();
    }
  });

  it('terminates cleanly without hanging on cyclic parentElement/parentNode chains', () => {
    activeDom = installFakeDom();
    const onChoose = vi.fn();
    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose,
    });
    const altarBackdrop = activeDom.host.findByClass('nc-altar-backdrop')!;
    altarBackdrop.style!.zIndex = '56';

    const cycleA = activeDom.doc.createElement('div');
    const cycleB = activeDom.doc.createElement('div');
    const cyclicDialog = activeDom.doc.createElement('section');
    cyclicDialog.setAttribute('role', 'dialog');
    cyclicDialog.style!.zIndex = '40';
    cycleA.appendChild(cyclicDialog);
    cycleB.appendChild(cycleA);
    cycleB.parentElement = cycleA;
    cycleB.parentNode = cycleA;

    const altarDialog = activeDom.host.findByClass('nc-altar-card')!;
    activeDom.host.querySelectorAll = (selector: string): FakeElement[] =>
      selector === '[role="dialog"]' ? [altarDialog, cyclicDialog] : [];

    try {
      modal.update(makeAltarOffer('altar_cycle'));
      const res = activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
      expect(res.defaultPrevented).toBe(true);
      expect(onChoose).toHaveBeenCalledWith('offer');
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 4. Safe .dataset Fallback, update(undefined) & Deterministic destroy()
// =============================================================================

describe('R69-B7L Part 4: safe dataset/style helpers, update(undefined) & deterministic destroy()', () => {
  it('renders cleanly when .dataset is undefined, null, or throws (falling back to setAttribute("data-choice", ...)) and when .style throws', () => {
    for (const mode of [
      { label: 'omitDataset', opts: { omitDataset: true } },
      { label: 'nullDataset', opts: { nullDataset: true } },
      { label: 'throwingDataset', opts: { throwingDataset: true } },
      { label: 'throwingStyle', opts: { throwingStyle: true } },
    ] as const) {
      activeDom?.restore();
      activeDom = installFakeDom(mode.opts);
      const onChoose = vi.fn();
      const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
        onChoose,
      });

      try {
        expect(() => modal.update(makeAltarOffer(`altar_${mode.label}`)), mode.label).not.toThrow();
        expect(modal.isOpen()).toBe(true);

        const offerBtn = activeDom.host.findByClass('nc-altar-option--offer')!;
        const leaveCardBtn = activeDom.host.findByClass('nc-altar-option--leave')!;
        expect(offerBtn).not.toBeNull();
        expect(leaveCardBtn).not.toBeNull();

        if (mode.label !== 'throwingStyle') {
          expect(offerBtn.getAttribute('data-choice'), `${mode.label} offer fallback attr`).toBe(
            'offer',
          );
          expect(leaveCardBtn.getAttribute('data-choice'), `${mode.label} leave fallback attr`).toBe(
            'leave',
          );
        }

        // Hotkeys & clicks remain 100% functional
        expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(true);
        expect(onChoose).toHaveBeenLastCalledWith('offer');
        leaveCardBtn.click();
        expect(onChoose).toHaveBeenLastCalledWith('leave');
      } finally {
        modal.destroy();
      }
    }
  });

  it('treats update(undefined) identically to update(null) without throwing in both closed and open states', () => {
    activeDom = installFakeDom();
    const opener = activeDom.doc.createElement('button');
    activeDom.host.appendChild(opener);
    opener.focus();

    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });

    try {
      // Closed state update(undefined) -> clean no-op
      expect(() =>
        modal.update(undefined as unknown as AltarOfferModalView | null),
      ).not.toThrow();
      expect(modal.isOpen()).toBe(false);

      // Open -> update(undefined) -> closes cleanly, hides backdrop, restores opener focus
      modal.update(makeAltarOffer('altar_undef_close'));
      expect(modal.isOpen()).toBe(true);
      expect(() =>
        modal.update(undefined as unknown as AltarOfferModalView | null),
      ).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect((modal.root as unknown as FakeElement).hidden).toBe(true);
      expect(activeDom.doc.activeElement).toBe(opener);
    } finally {
      modal.destroy();
    }
  });

  it('deterministically sets destroyed=true, hides backdrop, and releases window & button listeners even when backdrop.remove() is missing or throws alongside throwing listener removals', () => {
    // Case A: backdrop.remove is omitted (undefined) -> falls back to parentNode.removeChild
    activeDom = installFakeDom({ omitRemove: true });
    const onChooseA = vi.fn();
    const modalA = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: onChooseA,
    });
    modalA.update(makeAltarOffer('altar_no_remove'));
    const backdropA = activeDom.host.findByClass('nc-altar-backdrop')!;
    expect(activeDom.windowListeners).toHaveLength(1);
    expect(() => modalA.destroy()).not.toThrow();
    expect(modalA.isOpen()).toBe(false);
    expect(backdropA.hidden).toBe(true);
    expect(activeDom.windowListeners).toHaveLength(0);
    expect(activeDom.host.children).toHaveLength(0);
    modalA.update(makeAltarOffer('altar_after_destroy_a'));
    expect(modalA.isOpen()).toBe(false);
    activeDom.restore();

    // Case B: backdrop.remove(), offerBtn.removeEventListener(), and leaveBtn.removeEventListener() ALL throw
    activeDom = installFakeDom();
    const onChooseB = vi.fn();
    const modalB = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: onChooseB,
    });
    modalB.update(makeAltarOffer('altar_throwing_destroy'));

    const backdrop = activeDom.host.findByClass('nc-altar-backdrop')!;
    const offerBtn = activeDom.host.findByClass('nc-altar-option--offer')!;
    const leaveCardBtn = activeDom.host.findByClass('nc-altar-option--leave')!;
    const leaveBtn = activeDom.host.findByClass('nc-altar-leave-btn')!;

    backdrop.remove = () => {
      throw new Error('backdrop.remove boom');
    };
    offerBtn.removeEventListener = () => {
      throw new Error('offerBtn.removeEventListener boom');
    };
    leaveBtn.removeEventListener = () => {
      throw new Error('leaveBtn.removeEventListener boom');
    };

    expect(activeDom.windowListeners).toHaveLength(1);
    expect(() => modalB.destroy()).not.toThrow();

    // destroyed = true, backdrop hidden, window keydown detached, non-throwing leaveCardBtn detached
    expect(modalB.isOpen()).toBe(false);
    expect(backdrop.hidden).toBe(true);
    expect(activeDom.windowListeners).toHaveLength(0);
    expect(leaveCardBtn.listeners).toHaveLength(0);

    // Post-destroy events and updates are strict no-ops
    expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(false);
    offerBtn.click();
    leaveBtn.click();
    modalB.update(makeAltarOffer('altar_post_destroy_b'));
    expect(modalB.isOpen()).toBe(false);
    expect(onChooseB).not.toHaveBeenCalled();
  });
});

// =============================================================================
// 5. Hard Redlines & Source Guards for src/ui/altarOfferModal.ts
// =============================================================================

describe('R69-B7L Part 5: altarOfferModal.ts source hygiene & hard redlines', () => {
  it('enforces safe dataset/remove/nullish guards, full z-index/LCA helpers, and global project redlines', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../src/ui/altarOfferModal.ts'), 'utf8');

    // No bare `.dataset.<key> =` writes anywhere in altarOfferModal.ts
    expect(src).not.toMatch(/\.dataset\.[a-zA-Z_$][\w$]*\s*=/);
    expect(src).toContain('function setDatasetValue(');
    // No bare `backdrop.remove();`
    expect(src).not.toMatch(/^\s*backdrop\.remove\(\);/m);
    // Nullish check `offer == null` instead of strict `offer === null`
    expect(src).toContain('offer == null');
    expect(src).not.toContain('offer === null');
    // Full z-index / LCA / visibility / IME Process guards present
    expect(src).toContain('getComputedStyleSafe');
    expect(src).toContain('isNonElementNode');
    expect(src).toContain('getNextParent');
    expect(src).toContain('readStylePropSafe');
    expect(src).toContain('isElementVisible');
    expect(src).toContain('parseEffectiveZIndex');
    expect(src).toContain('getEffectiveZIndex');
    expect(src).toContain('findLowestCommonAncestor');
    expect(src).toContain("event.key === 'Process'");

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
