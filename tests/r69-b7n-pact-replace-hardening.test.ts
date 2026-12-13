/**
 * R69-B7N Regression & Hardening Suite (RED-FIRST) for `src/ui/pactReplaceModal.ts`:
 *
 * Covers:
 * 1. [Audit 8c068d0e #6][P2] Higher-layer modal focus guards on `open()`, `close()`, and `destroy()`:
 *    - `open()` checks `!hasHigherOpenDialog(false)` before recording `previouslyFocused` and calling
 *      `focusElementSafely(initialBtn)` so open `codexModal (z=90)` / `chronicleModal (z=85)` never
 *      lose focus or pollute `previouslyFocused`.
 *    - `destroy()` and `close()` evaluate `!hasHigherOpenDialog(true)` BEFORE hiding/removing `backdrop`
 *      and skip focus restoration while a higher visible dialog is open (even if `activeElement` is `body`).
 *    - `restoreFocus()` checks `isElementVisible(target)` so hidden/invisible openers are never focused.
 * 2. Cross-container LCA stacking context comparison & malicious `dialogs.length` defense:
 *    - `findLowestCommonAncestor` with `Set` cycle guard & depth cap 32 unlocks shared `z-index: 1`
 *      host shells (`#app`) while still yielding to higher-z sibling portals (`z=90`).
 *    - External/unscanned same-z `activeDialog` distinguishes `allowSameZEarlierActive`
 *      (`open()` uses `otherZ > selfZ`; `keydown`/`destroy()` use `otherZ >= selfZ`).
 *    - `dialogs.length` capped via `Number.isFinite(rawLen) && rawLen > 0 ? Math.min(Math.floor(rawLen), 1024) : 0`,
 *      with per-index `try/catch` against `Infinity`, huge lengths, and throwing index getters.
 * 3. Duck-typed `isElementLike` / `isButtonElementLike` with zero `instanceof HTMLElement`/`HTMLButtonElement`:
 *    - Mixed headless/jsdom click targets that do not inherit from global `HTMLElement`/`HTMLButtonElement`
 *      still resolve and activate slot buttons cleanly; throwing Proxies never crash.
 * 4. Visual V3/V5 non-locked `[0]` copy slimming without breaking any existing test locks.
 * 5. Hard redlines: zero explicit `any`, suppression directives, unsafe HTML injection,
 *    unseeded RNG, serialization, Western stars, forbidden terms, or modern slang.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { findForbiddenTerm } from '../src/data/index';
import {
  mountPactReplaceModal,
  resolvePactReplaceGuidanceNote,
  type PactReplaceRequest,
  type PactReplaceSlotOption,
} from '../src/ui/pactReplaceModal';
import type { UnitView } from '../src/ui/viewModel';

const WORKTREE_ROOT = path.resolve(import.meta.dirname, '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(WORKTREE_ROOT, relPath), 'utf8');
}

function stripTsComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

// =============================================================================
// Configurable Headless DOM Harness (Supports Shared z=1 Shells, Cross-Realm
// Duck-Typed Click Targets, Malicious querySelectorAll & Hostile Stubs)
// =============================================================================

interface WindowListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

interface FakeDomOptions {
  readonly enableDocQuerySelectorAll?: boolean;
  readonly defineStrictHtmlElementGlobals?: boolean;
  readonly omitRemove?: boolean;
  readonly throwingRemove?: boolean;
  readonly throwingGetComputedStyle?: boolean;
  readonly throwingActiveElement?: boolean;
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
  public width = 0;
  public height = 0;
  public isConnected = true;
  public parentNode: FakeElement | FakeDocument | null = null;
  public parentElement: FakeElement | null = null;
  public style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: Array<{
    readonly type: string;
    readonly listener: (ev: unknown) => void;
  }> = [];
  public focusCount = 0;
  public blurCount = 0;
  public remove?: () => void;
  public closest?: (selector: string) => FakeElement | null;
  private _textContent = '';
  private readonly ownerDoc: FakeDocument;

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

  constructor(tagName: string, ownerDoc: FakeDocument, options?: FakeDomOptions) {
    this.tagName = tagName.toUpperCase();
    this.ownerDoc = ownerDoc;

    if (options?.throwingRemove) {
      this.remove = (): void => {
        throw new Error('backdrop.remove() threw');
      };
    } else if (!options?.omitRemove) {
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

    this.closest = (selector: string): FakeElement | null => {
      let cur: FakeElement | FakeDocument | null = this;
      let depth = 0;
      while (cur instanceof FakeElement && depth < 64) {
        if (selector === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') {
          return cur;
        }
        if (selector === '[hidden]' && (cur.hidden || cur.attributes.has('hidden'))) {
          return cur;
        }
        if (
          selector === 'button[data-slot-index]' &&
          cur.tagName === 'BUTTON' &&
          cur.dataset.slotIndex !== undefined
        ) {
          return cur;
        }
        cur = cur.parentNode;
        depth += 1;
      }
      return null;
    };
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

  private setConnectedRecursive(connected: boolean): void {
    this.isConnected = connected;
    for (const c of this.children) {
      c.setConnectedRecursive(connected);
    }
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

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
      child.setConnectedRecursive(false);
      if (this.ownerDoc.rawActiveElement === child) {
        this.ownerDoc.rawActiveElement = null;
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

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const c of this.children) {
      if (c.contains(target)) return true;
    }
    return false;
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

  public dispatchClickWithTarget(target: unknown): void {
    let cur: FakeElement | FakeDocument | null = this;
    while (cur instanceof FakeElement) {
      for (const entry of [...cur.listeners]) {
        if (entry.type === 'click') {
          entry.listener({ type: 'click', target, currentTarget: cur });
        }
      }
      cur = cur.parentNode;
    }
  }

  public click(): void {
    if (this.disabled) return;
    this.dispatchClickWithTarget(this);
  }

  public focus(): void {
    this.focusCount += 1;
    this.ownerDoc.rawActiveElement = this;
  }

  public blur(): void {
    this.blurCount += 1;
    if (this.ownerDoc.rawActiveElement === this) {
      this.ownerDoc.rawActiveElement = null;
    }
  }

  public getContext(): null {
    return null;
  }

  public querySelectorAll(selector: string): ArrayLike<FakeElement> {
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
    return this.findAll((el) => el.classList.contains(token));
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAllByClass(token)[0] ?? null;
  }
}

class FakeButtonElement extends FakeElement {
  constructor(ownerDoc: FakeDocument, options?: FakeDomOptions) {
    super('button', ownerDoc, options);
  }
}

class StrictForeignHtmlElement {}
class StrictForeignHtmlButtonElement extends StrictForeignHtmlElement {}

class FakeDocument {
  public readonly nodeType = 9;
  public rawActiveElement: unknown = null;
  public body: FakeElement | null = null;
  public documentElement: FakeElement | null = null;
  public querySelectorAll?: (selector: string) => ArrayLike<FakeElement>;
  private readonly options: FakeDomOptions | undefined;

  constructor(options?: FakeDomOptions) {
    this.options = options;
    if (options?.throwingActiveElement) {
      Object.defineProperty(this, 'activeElement', {
        configurable: true,
        get() {
          throw new Error('activeElement blocked');
        },
      });
    } else {
      Object.defineProperty(this, 'activeElement', {
        configurable: true,
        get: () => this.rawActiveElement,
        set: (v: unknown) => {
          this.rawActiveElement = v;
        },
      });
    }
    if (options?.enableDocQuerySelectorAll) {
      this.querySelectorAll = (selector: string): ArrayLike<FakeElement> =>
        this.body ? this.body.querySelectorAll(selector) : [];
    }
  }

  public createElement(tag: string): FakeElement {
    return tag.toLowerCase() === 'button'
      ? new FakeButtonElement(this, this.options)
      : new FakeElement(tag, this, this.options);
  }
}

const DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

interface InstalledDom {
  readonly doc: FakeDocument;
  readonly body: FakeElement;
  readonly host: FakeElement;
  readonly computedStyles: WeakMap<object, Partial<CSSStyleDeclaration>>;
  readonly windowListeners: WindowListenerEntry[];
  dispatchWindowKeyDown(init: {
    readonly key: string;
    readonly code?: string;
    readonly shiftKey?: boolean;
    readonly repeat?: boolean;
    readonly defaultPrevented?: boolean;
  }): {
    readonly defaultPrevented: boolean;
    readonly propagationStopped: boolean;
    readonly immediatePropagationStopped: boolean;
  };
  restore(): void;
}

let activeDom: InstalledDom | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  activeDom?.restore();
  activeDom = null;
});

function installFakeDom(options?: FakeDomOptions): InstalledDom {
  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const computedStyles = new WeakMap<object, Partial<CSSStyleDeclaration>>();
  const doc = new FakeDocument(options);
  const body = doc.createElement('body');
  const host = doc.createElement('div');
  body.appendChild(host);
  doc.body = body;
  const windowListeners: WindowListenerEntry[] = [];

  const winObj: Record<string, unknown> = {
    devicePixelRatio: 1,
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
    getComputedStyle(el: object): Partial<CSSStyleDeclaration> {
      if (options?.throwingGetComputedStyle) {
        throw new Error('getComputedStyle blocked');
      }
      return computedStyles.get(el) ?? {};
    },
  };

  Object.defineProperty(globalThis, 'document', {
    value: doc,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: winObj,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Node', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Element', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: options?.defineStrictHtmlElementGlobals ? StrictForeignHtmlElement : FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: options?.defineStrictHtmlElementGlobals
      ? StrictForeignHtmlButtonElement
      : FakeButtonElement,
    configurable: true,
    writable: true,
  });

  const installed: InstalledDom = {
    doc,
    body,
    host,
    computedStyles,
    windowListeners,
    dispatchWindowKeyDown(init) {
      let defaultPrevented = Boolean(init.defaultPrevented);
      let propagationStopped = false;
      let immediatePropagationStopped = false;
      const ev = {
        key: init.key,
        code: init.code ?? init.key,
        shiftKey: Boolean(init.shiftKey),
        ctrlKey: false,
        altKey: false,
        metaKey: false,
        repeat: Boolean(init.repeat),
        isComposing: false,
        target: doc.rawActiveElement ?? body,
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
        if (entry.type === 'keydown') {
          entry.listener(ev);
          if (immediatePropagationStopped) break;
        }
      }
      return { defaultPrevented, propagationStopped, immediatePropagationStopped };
    },
    restore(): void {
      for (const key of DOM_KEYS) {
        const desc = prevDescriptors.get(key);
        if (desc) {
          Object.defineProperty(globalThis, key, desc);
        } else {
          delete (globalThis as Record<string, unknown>)[key];
        }
      }
    },
  };

  activeDom = installed;
  return installed;
}

function makeUnit(
  overrides: Partial<UnitView> & { readonly speciesId: string; readonly name: string },
): UnitView {
  return {
    instanceId: overrides.instanceId ?? `uid_${overrides.speciesId}`,
    speciesId: overrides.speciesId,
    name: overrides.name,
    clan: overrides.clan ?? 'echo',
    element: overrides.element ?? 'water',
    side: overrides.side ?? 'ally',
    row: overrides.row ?? 'front',
    isActive: overrides.isActive ?? false,
    isBoss: overrides.isBoss ?? false,
    hp: overrides.hp ?? 60,
    maxHp: overrides.maxHp ?? 78,
    shield: overrides.shield ?? 0,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 0,
    charge: overrides.charge ?? 0,
    maxCharge: overrides.maxCharge ?? 4,
    affixes: overrides.affixes ?? [],
  };
}

function makePactRequest(overrides?: Partial<PactReplaceRequest>): PactReplaceRequest {
  const slots: readonly PactReplaceSlotOption[] = [
    {
      slotIndex: 0,
      unit: makeUnit({
        speciesId: 'echo_eave',
        name: '檐鸣兽',
        clan: 'echo',
        element: 'water',
        isActive: true,
        hp: 72,
        maxHp: 78,
      }),
      isLivingActive: true,
      isRecommended: false,
    },
    {
      slotIndex: 1,
      unit: makeUnit({
        speciesId: 'corrode_moss',
        name: '苔蚀兽',
        clan: 'corrode',
        element: 'wood',
        row: 'back',
        hp: 84,
        maxHp: 84,
      }),
      isLivingActive: false,
      isRecommended: false,
    },
    {
      slotIndex: 2,
      unit: makeUnit({
        speciesId: 'ember_candle',
        name: '烛烬兽',
        clan: 'ember',
        element: 'fire',
        row: 'back',
        hp: 40,
        maxHp: 84,
      }),
      isLivingActive: false,
      isRecommended: true,
    },
  ];
  return {
    targetIndex: 0,
    targetName: '碑印兽',
    targetSpeciesId: 'seal_stele',
    targetClan: 'seal',
    targetElement: 'earth',
    targetAlreadyInCodex: false,
    chancePct: 76,
    slots,
    recommendedSlotIndex: 2,
    ...overrides,
  };
}

function createStackedDialog(
  doc: FakeDocument,
  parent: FakeElement,
  backdropClass: string,
  zIndex?: string,
): { readonly backdrop: FakeElement; readonly dialog: FakeElement; readonly btn: FakeElement } {
  const backdrop = doc.createElement('div');
  backdrop.className = backdropClass;
  if (zIndex !== undefined) {
    backdrop.style.zIndex = zIndex;
  }
  const dialog = doc.createElement('section');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  const btn = doc.createElement('button');
  btn.textContent = 'Close';
  dialog.appendChild(btn);
  backdrop.appendChild(dialog);
  parent.appendChild(backdrop);
  return { backdrop, dialog, btn };
}

// =============================================================================
// 1. Audit 8c068d0e #6 [P2]: open() / close() / destroy() Higher-Modal Guards
// =============================================================================

describe('R69-B7N [Audit 8c068d0e #6]: higher-layer modal focus guards on open(), close(), and destroy()', () => {
  it('open() MUST NOT steal focus or pollute previouslyFocused when a higher visible dialog (codexModal z=90 / chronicleModal z=85) is already open', () => {
    const dom = installFakeDom();
    const modal = mountPactReplaceModal(dom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel: vi.fn(),
    });
    const pactBackdrop = dom.host.findByClass('nc-pact-replace-backdrop')!;
    pactBackdrop.style.zIndex = '60';

    const codex = createStackedDialog(dom.doc, dom.host, 'nc-codex-backdrop', '90');
    const chronicle = createStackedDialog(dom.doc, dom.host, 'nc-chronicle-backdrop', '85');
    chronicle.backdrop.hidden = true;

    try {
      // 1. Codex (z=90) is visible and focused -> open() MUST NOT steal focus!
      codex.btn.focus();
      const codexFocusBefore = codex.btn.focusCount;
      modal.open(makePactRequest());
      expect(modal.isOpen()).toBe(true);
      expect(dom.doc.rawActiveElement, 'open() must not steal focus from codexModal z=90').toBe(
        codex.btn,
      );

      // Verify previouslyFocused did NOT capture codex.btn:
      // Hide codex, drop activeElement to body, then close pactReplaceModal -> codex.btn must NOT be focused!
      codex.backdrop.hidden = true;
      dom.doc.rawActiveElement = dom.body;
      modal.close();
      expect(
        codex.btn.focusCount,
        'previouslyFocused must not have recorded codexModal button when blocked by z=90',
      ).toBe(codexFocusBefore);

      // 2. Chronicle (z=85) is visible and focused -> open() MUST NOT steal focus either!
      chronicle.backdrop.hidden = false;
      chronicle.btn.focus();
      modal.open(makePactRequest({ chancePct: 81 }));
      expect(dom.doc.rawActiveElement, 'open() must not steal focus from chronicleModal z=85').toBe(
        chronicle.btn,
      );

      // 3. Even if activeElement drops to body while chronicle (z=85) is visible,
      //    repeated open(sameReq) and live open(updatedReq) MUST NOT steal focus!
      dom.doc.rawActiveElement = dom.body;
      modal.open(makePactRequest({ chancePct: 81 }));
      expect(dom.doc.rawActiveElement).toBe(dom.body);
      modal.open(makePactRequest({ chancePct: 88 }));
      expect(dom.doc.rawActiveElement).toBe(dom.body);
    } finally {
      modal.destroy();
    }
  });

  it('destroy() and close() evaluate !hasHigherOpenDialog(true) BEFORE removing backdrop and skip focus restore when z=90 codexModal is visible', () => {
    const dom = installFakeDom();
    const opener = dom.doc.createElement('button');
    dom.host.appendChild(opener);

    const codex = createStackedDialog(dom.doc, dom.host, 'nc-codex-backdrop', '90');
    codex.backdrop.hidden = true;

    // Part A: destroy() while z=90 codexModal is visible (even when activeElement is body!)
    const modalA = mountPactReplaceModal(dom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel: vi.fn(),
    });
    const pactBackdropA = dom.host.findByClass('nc-pact-replace-backdrop')!;
    pactBackdropA.style.zIndex = '60';

    opener.focus();
    modalA.open(makePactRequest());
    expect(dom.doc.rawActiveElement).not.toBe(opener);

    // Codex (z=90) opens on top; even if focus dropped to body (which makes captureShouldRestoreFocusBeforeClose() true!),
    // destroy() MUST see codex (z=90) before removing backdrop and skip restoring focus to opener!
    codex.backdrop.hidden = false;
    dom.doc.rawActiveElement = dom.body;
    const openerFocusBeforeDestroy = opener.focusCount;
    modalA.destroy();
    expect(
      opener.focusCount,
      'destroy() must skip focus restoration while higher visible dialog z=90 is open',
    ).toBe(openerFocusBeforeDestroy);
    expect(dom.doc.rawActiveElement).toBe(dom.body);

    // Part B: close() while z=90 codexModal is visible (focus on body) also skips restoring focus to opener
    const modalB = mountPactReplaceModal(dom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel: vi.fn(),
    });
    try {
      const pactBackdropB = dom.host.findByClass('nc-pact-replace-backdrop')!;
      pactBackdropB.style.zIndex = '60';
      codex.backdrop.hidden = true;
      opener.focus();
      modalB.open(makePactRequest());

      codex.backdrop.hidden = false;
      dom.doc.rawActiveElement = dom.body;
      const openerFocusBeforeClose = opener.focusCount;
      modalB.close();
      expect(
        opener.focusCount,
        'close() must skip focus restoration while higher visible dialog z=90 is open',
      ).toBe(openerFocusBeforeClose);
    } finally {
      modalB.destroy();
    }
  });

  it('restoreFocus() skips hidden/invisible opener targets across hidden prop, hidden attr, aria-hidden, display:none, visibility:hidden/collapse & hidden ancestor', () => {
    const dom = installFakeDom();
    const cases: ReadonlyArray<{
      readonly label: string;
      readonly hideOpener: (wrapper: FakeElement, opener: FakeElement) => void;
    }> = [
      { label: 'opener.hidden = true', hideOpener: (_w, o) => { o.hidden = true; } },
      { label: 'opener setAttribute("hidden", "")', hideOpener: (_w, o) => { o.setAttribute('hidden', ''); } },
      { label: 'opener aria-hidden="true"', hideOpener: (_w, o) => { o.setAttribute('aria-hidden', 'true'); } },
      { label: 'opener inline display:none', hideOpener: (_w, o) => { o.style.display = 'none'; } },
      { label: 'opener inline visibility:hidden', hideOpener: (_w, o) => { o.style.visibility = 'hidden'; } },
      { label: 'opener computed visibility:collapse', hideOpener: (_w, o) => { dom.computedStyles.set(o, { visibility: 'collapse' }); } },
      { label: 'hidden ancestor wrapper', hideOpener: (w) => { w.style.display = 'none'; } },
    ];

    for (const tc of cases) {
      const wrapper = dom.doc.createElement('div');
      const opener = dom.doc.createElement('button');
      wrapper.appendChild(opener);
      dom.host.appendChild(wrapper);

      const modal = mountPactReplaceModal(dom.host as unknown as HTMLElement, {
        onSelectSlot: vi.fn(),
        onCancel: vi.fn(),
      });
      try {
        opener.focus();
        modal.open(makePactRequest());
        const focusBeforeClose = opener.focusCount;
        tc.hideOpener(wrapper, opener);
        modal.close();
        expect(opener.focusCount, `close() must not focus hidden opener (${tc.label})`).toBe(
          focusBeforeClose,
        );

        // Also test destroy() on open modal with hidden opener
        const visibleOpener = dom.doc.createElement('button');
        wrapper.style.display = '';
        wrapper.appendChild(visibleOpener);
        visibleOpener.focus();
        modal.open(makePactRequest({ chancePct: 77 }));
        const focusBeforeDestroy = visibleOpener.focusCount;
        tc.hideOpener(wrapper, visibleOpener);
        modal.destroy();
        expect(
          visibleOpener.focusCount,
          `destroy() must not focus hidden opener (${tc.label})`,
        ).toBe(focusBeforeDestroy);
      } finally {
        modal.destroy();
        wrapper.remove?.();
      }
    }

    // Positive control: visible connected opener STILL receives focus on close() & destroy()
    const goodOpener = dom.doc.createElement('button');
    dom.host.appendChild(goodOpener);
    const modal = mountPactReplaceModal(dom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel: vi.fn(),
    });
    try {
      goodOpener.focus();
      const before = goodOpener.focusCount;
      modal.open(makePactRequest());
      modal.close();
      expect(goodOpener.focusCount).toBe(before + 1);
      expect(dom.doc.rawActiveElement).toBe(goodOpener);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 2. Cross-Container LCA Stacking Context & Malicious dialogs.length Defense
// =============================================================================

describe('R69-B7N: Cross-container LCA stacking context, allowSameZEarlierActive & malicious dialogs.length defense', () => {
  it('compares sibling-container dialogs relative to LCA inside a shared z-index: 1 host shell without deadlocking lower-z portals, and distinguishes allowSameZEarlierActive', () => {
    const dom = installFakeDom();
    const appShell = dom.doc.createElement('div');
    appShell.id = 'app';
    appShell.style.zIndex = '1';
    dom.body.appendChild(appShell);

    const modalContainer = dom.doc.createElement('div');
    appShell.appendChild(modalContainer);

    const siblingPortal = createStackedDialog(dom.doc, appShell, 'nc-portal-backdrop', '10');
    const onSelectSlot = vi.fn();
    const onCancel = vi.fn();

    const modal = mountPactReplaceModal(modalContainer as unknown as HTMLElement, {
      onSelectSlot,
      onCancel,
    });
    const pactBackdrop = modalContainer.findByClass('nc-pact-replace-backdrop')!;
    pactBackdrop.style.zIndex = '60';

    try {
      // 1. Lower-z (10 < 60) sibling portal inside shared z=1 #app shell:
      //    LCA is #app -> selfZ=60 > otherZ=10 -> open() MUST claim focus & [2] MUST NOT deadlock!
      siblingPortal.btn.focus();
      modal.open(makePactRequest());
      const slots = modalContainer.findAllByClass('nc-pact-replace-slot');
      expect(
        dom.doc.rawActiveElement,
        'pactReplaceModal (z=60) must claim focus over lower-z (10) sibling under z=1 shell',
      ).toBe(slots[2]);

      siblingPortal.btn.focus();
      const key2 = dom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' });
      expect(
        key2.defaultPrevented,
        'pactReplaceModal (z=60) must NOT deadlock behind z=10 sibling under z=1 shell',
      ).toBe(true);
      expect(onSelectSlot).toHaveBeenCalledWith(0, 1);

      // 2. External same-z (60 === 60) activeDialog:
      //    - open() uses allowSameZEarlierActive=false (otherZ > selfZ is false) -> claims focus!
      //    - keydown uses allowSameZEarlierActive=true (otherZ >= selfZ is true) -> yields when external dialog is focused!
      siblingPortal.backdrop.style.zIndex = '60';
      siblingPortal.btn.focus();
      modal.open(makePactRequest({ chancePct: 79 }));
      const slotsSameZ = modalContainer.findAllByClass('nc-pact-replace-slot');
      expect(
        dom.doc.rawActiveElement,
        'open() with allowSameZEarlierActive=false must claim focus over external same-z activeDialog',
      ).toBe(slotsSameZ[2]);

      siblingPortal.btn.focus();
      const keyEscSameZ = dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(
        keyEscSameZ.defaultPrevented,
        'keydown with allowSameZEarlierActive=true must yield to focused external same-z activeDialog',
      ).toBe(false);
      expect(modal.isOpen()).toBe(true);

      // 3. Raise sibling portal to z=90 (> 60) -> open(), keydown, and destroy() ALL yield cleanly
      modal.close();
      siblingPortal.backdrop.style.zIndex = '90';
      siblingPortal.btn.focus();
      modal.open(makePactRequest({ chancePct: 82 }));
      expect(dom.doc.rawActiveElement).toBe(siblingPortal.btn);
      expect(dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' }).defaultPrevented).toBe(
        false,
      );
      expect(onCancel).not.toHaveBeenCalled();

      // 4. Hide sibling portal via raw hidden attr ONLY (no .hidden = true, no closest) -> unblocked!
      modal.close();
      siblingPortal.backdrop.setAttribute('hidden', '');
      siblingPortal.backdrop.hidden = false;
      siblingPortal.dialog.closest = undefined;
      siblingPortal.btn.focus();
      modal.open(makePactRequest({ chancePct: 83 }));
      expect(dom.doc.rawActiveElement).toBe(modalContainer.findAllByClass('nc-pact-replace-slot')[2]);
    } finally {
      modal.destroy();
    }
  });

  it('caps malicious dialogs.length (Infinity / 1_000_000 / NaN / throwing) and survives throwing index getters & cyclic parentNode chains', () => {
    const dom = installFakeDom();
    const onSelectSlot = vi.fn();
    const modal = mountPactReplaceModal(dom.host as unknown as HTMLElement, {
      onSelectSlot,
      onCancel: vi.fn(),
    });
    const pactBackdrop = dom.host.findByClass('nc-pact-replace-backdrop')!;
    const pactCard = dom.host.findByClass('nc-pact-replace-card')!;
    pactBackdrop.style.zIndex = '60';

    const higherDialog = createStackedDialog(dom.doc, dom.host, 'nc-codex-backdrop', '90');
    const origQsa = dom.host.querySelectorAll.bind(dom.host);

    try {
      // 1. Malicious dialogs.length = Infinity -> MUST NOT hang (caps to 0 safely)!
      let infiniteReads = 0;
      const infiniteList = new Proxy(
        { length: Number.POSITIVE_INFINITY },
        {
          get(target, prop) {
            if (prop === 'length') return target.length;
            const idx = Number(prop);
            if (Number.isInteger(idx)) {
              infiniteReads += 1;
              if (infiniteReads > 2048) {
                throw new Error('Runaway unbounded loop on dialogs.length = Infinity');
              }
              if (idx === 0) return pactCard;
            }
            return undefined;
          },
        },
      );
      dom.host.querySelectorAll = () => infiniteList as unknown as ArrayLike<FakeElement>;

      expect(() => modal.open(makePactRequest())).not.toThrow();
      expect(infiniteReads).toBe(0);
      expect(() => dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' })).not.toThrow();
      expect(infiniteReads).toBe(0);

      // 2. Malicious dialogs.length = 1_000_000 with throwing index [1] and higher z=90 at [2]:
      //    MUST cap loop at <= 1024, catch [1] throw, and STILL detect higherDialog at [2]!
      let maxIndexAccessed = -1;
      const hugeMaliciousList = new Proxy(
        { length: 1_000_000 },
        {
          get(target, prop) {
            if (prop === 'length') return target.length;
            const idx = Number(prop);
            if (Number.isInteger(idx)) {
              maxIndexAccessed = Math.max(maxIndexAccessed, idx);
              if (idx > 2048) {
                throw new Error('Runaway unbounded loop on dialogs.length = 1_000_000');
              }
              if (idx === 0) return pactCard;
              if (idx === 1) throw new Error('Hostile dialogs[1] getter');
              if (idx === 2) return higherDialog.dialog;
            }
            return undefined;
          },
        },
      );
      dom.host.querySelectorAll = () => hugeMaliciousList as unknown as ArrayLike<FakeElement>;

      const escBlocked = dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(maxIndexAccessed, 'dialogs scan must cap at 1024 items').toBeLessThan(1024);
      expect(
        escBlocked.defaultPrevented,
        'must survive throwing dialogs[1] and still yield to dialogs[2] z=90',
      ).toBe(false);
      expect(modal.isOpen()).toBe(true);

      // 3. Throwing dialogs.length getter & NaN length -> zero crash
      for (const badList of [
        {
          get length(): number {
            throw new Error('length getter boom');
          },
        },
        { length: Number.NaN },
        { length: -42 },
      ]) {
        dom.host.querySelectorAll = () => badList as unknown as ArrayLike<FakeElement>;
        expect(() => dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' })).not.toThrow();
      }

      // 4. Cyclic parentNode / parentElement pointers on external activeDialog -> terminates cleanly via Set cycle guard
      dom.host.querySelectorAll = origQsa;
      const cycleA = dom.doc.createElement('div');
      const cycleB = dom.doc.createElement('section');
      cycleB.setAttribute('role', 'dialog');
      cycleB.style.zIndex = '90';
      const cycleBtn = dom.doc.createElement('button');
      cycleB.appendChild(cycleBtn);
      cycleA.appendChild(cycleB);
      // Introduce an explicit cycle above cycleA
      cycleA.parentElement = cycleB;
      cycleA.parentNode = cycleB;
      dom.doc.rawActiveElement = cycleBtn;
      expect(() => dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' })).not.toThrow();
    } finally {
      dom.host.querySelectorAll = origQsa;
      modal.destroy();
    }
    expect(dom.windowListeners).toHaveLength(0);
  });

  it('survives throwing backdrop.remove / missing backdrop.remove (parentNode.removeChild fallback) and hostile activeElement/getComputedStyle with 0 leaked listeners', () => {
    // Case A: omitRemove -> destroy() detaches backdrop via parentNode.removeChild and sets backdrop.hidden = true
    const domMin = installFakeDom({ omitRemove: true });
    const modalMin = mountPactReplaceModal(domMin.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
    });
    const minBackdrop = domMin.host.findByClass('nc-pact-replace-backdrop')!;
    modalMin.open(makePactRequest());
    expect(() => modalMin.destroy()).not.toThrow();
    expect(minBackdrop.hidden).toBe(true);
    expect(minBackdrop.parentNode).toBeNull();
    expect(domMin.windowListeners).toHaveLength(0);
    domMin.restore();
    activeDom = null;

    // Case B: throwing remove + throwing getComputedStyle + throwing activeElement
    // MUST still fall back to parentNode.removeChild and leave backdrop hidden & detached!
    const domHostile = installFakeDom({
      throwingRemove: true,
      throwingGetComputedStyle: true,
      throwingActiveElement: true,
    });
    const modalHostile = mountPactReplaceModal(domHostile.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
    });
    const hostileBackdrop = domHostile.host.findByClass('nc-pact-replace-backdrop')!;
    expect(() => modalHostile.open(makePactRequest())).not.toThrow();
    expect(() => domHostile.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' })).not.toThrow();
    expect(() => modalHostile.destroy()).not.toThrow();
    expect(modalHostile.isOpen()).toBe(false);
    expect(hostileBackdrop.hidden).toBe(true);
    expect(hostileBackdrop.parentNode).toBeNull();
    expect(domHostile.windowListeners).toHaveLength(0);
    domHostile.restore();
    activeDom = null;

    // Case C: closeInternal() survives throwing DOM stubs, resets openState and still restores opener focus
    const domCloseHostile = installFakeDom();
    const opener = domCloseHostile.doc.createElement('button');
    domCloseHostile.host.appendChild(opener);
    const modalCloseHostile = mountPactReplaceModal(
      domCloseHostile.host as unknown as HTMLElement,
      { onSelectSlot: vi.fn() },
    );
    try {
      opener.focus();
      modalCloseHostile.open(makePactRequest());
      const guidanceEl = domCloseHostile.host.findByClass('nc-pact-replace-guidance')!;
      Object.defineProperty(guidanceEl, 'textContent', {
        configurable: true,
        get: () => '',
        set() {
          throw new Error('guidance textContent blocked');
        },
      });
      const focusBeforeClose = opener.focusCount;
      expect(() => modalCloseHostile.close()).not.toThrow();
      expect(modalCloseHostile.isOpen()).toBe(false);
      expect(opener.focusCount).toBe(focusBeforeClose + 1);
      expect(domCloseHostile.doc.rawActiveElement).toBe(opener);
    } finally {
      modalCloseHostile.destroy();
    }
  });

  it('scans dialogs only once with 0 getComputedStyle calls on solo open() and detects higher sibling portal via document.querySelectorAll', () => {
    const dom = installFakeDom({ enableDocQuerySelectorAll: true });
    const getComputedSpy = vi.spyOn(window, 'getComputedStyle');
    const docQsaSpy = vi.spyOn(dom.doc, 'querySelectorAll');

    const modal = mountPactReplaceModal(dom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel: vi.fn(),
    });
    try {
      // Solo open(): must scan [role="dialog"] once (before DOM writes, NOT again after renderSlots)
      // and make 0 getComputedStyle calls when no other dialogs exist.
      modal.open(makePactRequest());
      expect(docQsaSpy).toHaveBeenCalledTimes(1);
      expect(getComputedSpy).toHaveBeenCalledTimes(0);

      // Cross-container higher portal mounted outside dom.host is found via document.querySelectorAll
      const externalShell = dom.doc.createElement('div');
      dom.body.appendChild(externalShell);
      const highPortal = createStackedDialog(dom.doc, externalShell, 'nc-external-modal', '90');
      const pactBackdrop = dom.host.findByClass('nc-pact-replace-backdrop')!;
      pactBackdrop.style.zIndex = '60';
      const externalBtn = dom.doc.createElement('button');
      highPortal.dialog.appendChild(externalBtn);
      externalBtn.focus();

      const escResult = dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(escResult.defaultPrevented).toBe(false);
      expect(modal.isOpen()).toBe(true);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 3. Pure Duck-Typed isElementLike / isButtonElementLike (No instanceof HTMLElement)
// =============================================================================

describe('R69-B7N: Pure duck-typed isElementLike / isButtonElementLike without instanceof HTMLElement', () => {
  it('resolves mixed/cross-realm duck-typed click targets and buttons even when globalThis.HTMLElement/HTMLButtonElement are unrelated classes', () => {
    const dom = installFakeDom({ defineStrictHtmlElementGlobals: true });
    const onSelectSlot = vi.fn();
    const modal = mountPactReplaceModal(dom.host as unknown as HTMLElement, {
      onSelectSlot,
      onCancel: vi.fn(),
    });

    try {
      modal.open(makePactRequest());
      const slotsGrid = dom.host.findByClass('nc-pact-replace-slots')!;
      const realSlots = dom.host.findAllByClass('nc-pact-replace-slot');

      // Confirm globals are defined and FakeElement is NOT an instanceof globalThis.HTMLElement!
      expect(typeof globalThis.HTMLElement).toBe('function');
      expect(realSlots[1] instanceof globalThis.HTMLElement).toBe(false);

      // 1. Clicking a nested span inside slot 1 (NOT instanceof global HTMLElement!) MUST confirm slot 1
      const nestedName = realSlots[1]!.findByClass('nc-pact-replace-name')!;
      nestedName.click();
      expect(onSelectSlot).toHaveBeenCalledTimes(1);
      expect(onSelectSlot).toHaveBeenLastCalledWith(0, 1);

      // 2. Clicking a pure duck-typed plain object target whose closest() returns a pure duck-typed button
      modal.open(makePactRequest());
      const duckButton = {
        tagName: 'button',
        disabled: false,
        dataset: { slotIndex: '2' },
        parentNode: slotsGrid,
        blur: vi.fn(),
      };
      const duckChildTarget = {
        tagName: 'SPAN',
        closest(selector: string) {
          return selector === 'button[data-slot-index]' ? duckButton : null;
        },
      };
      slotsGrid.dispatchClickWithTarget(duckChildTarget);
      expect(onSelectSlot).toHaveBeenCalledTimes(2);
      expect(onSelectSlot).toHaveBeenLastCalledWith(0, 2);
      expect(duckButton.blur).toHaveBeenCalledTimes(1);

      // 3. Hostile Proxy click target whose tagName/closest/dataset getters throw -> ignored safely
      modal.open(makePactRequest());
      const hostileTarget = new Proxy(
        {},
        {
          get() {
            throw new Error('hostile event target');
          },
        },
      );
      expect(() => slotsGrid.dispatchClickWithTarget(hostileTarget)).not.toThrow();
      expect(onSelectSlot).toHaveBeenCalledTimes(2);

      // 4. Text node (nodeType: 3) inside slot button & throwing closest getter both fall through to renderedSlotButtons
      const freshSlots = dom.host.findAllByClass('nc-pact-replace-slot');
      const textNodeInSlot1 = {
        nodeType: 3,
        parentNode: freshSlots[1]!,
      };
      slotsGrid.dispatchClickWithTarget(textNodeInSlot1);
      expect(onSelectSlot).toHaveBeenCalledTimes(3);
      expect(onSelectSlot).toHaveBeenLastCalledWith(0, 1);

      modal.open(makePactRequest());
      const freshSlots2 = dom.host.findAllByClass('nc-pact-replace-slot');
      let closestReads = 0;
      const throwingClosestTarget = {
        nodeType: 1,
        tagName: 'SPAN',
        parentNode: freshSlots2[2]!,
        get closest() {
          closestReads += 1;
          if (closestReads >= 2) {
            throw new Error('stateful closest getter boom');
          }
          return () => null;
        },
      };
      expect(() => slotsGrid.dispatchClickWithTarget(throwingClosestTarget)).not.toThrow();
      expect(onSelectSlot).toHaveBeenCalledTimes(4);
      expect(onSelectSlot).toHaveBeenLastCalledWith(0, 2);

      // 5. Missing/null HTMLElement & HTMLButtonElement globals still resolve clicks cleanly
      Object.defineProperty(globalThis, 'HTMLElement', {
        value: null,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, 'HTMLButtonElement', {
        value: null,
        configurable: true,
        writable: true,
      });
      modal.open(makePactRequest());
      const freshSlots3 = dom.host.findAllByClass('nc-pact-replace-slot');
      const nestedNameNullGlobals = freshSlots3[1]!.findByClass('nc-pact-replace-name')!;
      nestedNameNullGlobals.click();
      expect(onSelectSlot).toHaveBeenCalledTimes(5);
      expect(onSelectSlot).toHaveBeenLastCalledWith(0, 1);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 4. Visual V3/V5 Copy Slimming & Hard Source Redlines
// =============================================================================

describe('R69-B7N: Slimmed non-locked [0] copy & hard source redlines', () => {
  it('trims non-locked duplicate [0]/[Shift+P] copy while preserving all existing locked assertions', () => {
    const dom = installFakeDom();
    const modal = mountPactReplaceModal(dom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
    });

    try {
      modal.open(makePactRequest({ targetAlreadyInCodex: false, recommendedSlotIndex: 2 }));

      // Subtitle line 2 removes redundant "本窗按 [Shift+P] 同效，" while preserving locked substrings
      const subtitle = dom.host.findByClass('nc-pact-replace-subtitle')!;
      expect(subtitle.textContent).toContain('[0] 仅入谱不换阵');
      expect(subtitle.textContent).toContain('战中按 [Shift+P] 可跳过本窗直接仅入谱');
      expect(subtitle.textContent).not.toContain('本窗按 [Shift+P] 同效');

      // Footer hint text preserves exact 34-char locked string; tooltip removes redundant [0] repetition
      const footerHint = dom.host.findByClass('nc-pact-replace-hint')!;
      expect(footerHint.textContent).toBe(
        '提示：出战存活兽不可换；按 [0] 仅入谱不换阵，按数字键立即结契。',
      );
      expect(footerHint.title).toContain('[Shift+P]');
      expect(footerHint.title).not.toContain('本窗按 [0] 仅入谱不换阵');

      // Recommended codex-only button removes duplicate "仅结契入谱" stutter inside the button
      modal.open(
        makePactRequest({
          targetName: '檐鸣兽',
          targetSpeciesId: 'echo_eave',
          targetAlreadyInCodex: false,
          recommendedSlotIndex: -1,
        }),
      );
      const codexBtn = dom.host.findByClass('nc-pact-replace-codex-btn')!;
      expect(codexBtn.textContent).toBe('◆ 推荐仅入谱 · [0] 保留当前三兽');
      expect(codexBtn.textContent).not.toContain('仅结契入谱');

      // New-species [0] recommendation notes drop redundant "保留当前三兽并"
      const dupNewNote = resolvePactReplaceGuidanceNote(
        makePactRequest({
          targetName: '檐鸣兽',
          targetSpeciesId: 'echo_eave',
          targetAlreadyInCodex: false,
          recommendedSlotIndex: -1,
        }),
      );
      expect(dupNewNote).toContain('◆ 队内已有同名夜兽，建议 [0] 仅结契入谱不换位');
      expect(dupNewNote).toContain('永久收录新种');
      expect(dupNewNote).toContain('共鸣');
      expect(dupNewNote).not.toContain('保留当前三兽');
    } finally {
      modal.destroy();
    }
  });

  it('enforces zero instanceof HTMLElement/HTMLButtonElement and all hard source redlines in pactReplaceModal.ts & test file', () => {
    const rawModalSrc = readRepoFile('src/ui/pactReplaceModal.ts');
    const modalCode = stripTsComments(rawModalSrc);

    expect(modalCode, 'must not depend on instanceof HTMLElement').not.toMatch(
      /\binstanceof\s+HTMLElement\b/,
    );
    expect(modalCode, 'must not depend on instanceof HTMLButtonElement').not.toMatch(
      /\binstanceof\s+HTMLButtonElement\b/,
    );

    const tsIgnoreDirective = '@' + 'ts-ignore';
    const eslintDisableDirective = 'eslint-' + 'disable';
    const unseededRng = 'Math.' + 'random';
    const jsonStringify = 'JSON.' + 'stringify';
    const innerHtmlProp = 'inner' + 'HTML';
    const westernStar = '\u2605';
    const explicitAnyRe = new RegExp(':\\s*' + 'any\\b|\\bas\\s+' + 'any\\b|<' + 'any>');

    for (const rel of [
      'src/ui/pactReplaceModal.ts',
      'tests/r69-b7n-pact-replace-hardening.test.ts',
    ] as const) {
      const src = readRepoFile(rel);
      const code = stripTsComments(src);
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
      expect(code, `explicit any in ${rel}`).not.toMatch(explicitAnyRe);
      expect(src, `ts suppression directive in ${rel}`).not.toContain(tsIgnoreDirective);
      expect(src, `lint suppression directive in ${rel}`).not.toContain(eslintDisableDirective);
      expect(src, `Western star in ${rel}`).not.toContain(westernStar);
      if (rel.startsWith('src/ui/')) {
        expect(code, `innerHTML in ${rel}`).not.toContain(innerHtmlProp);
        expect(code, `Math.random in ${rel}`).not.toContain(unseededRng);
        expect(code, `JSON.stringify in ${rel}`).not.toContain(jsonStringify);
        expect(code, `deep sim import in ${rel}`).not.toMatch(
          /from\s+['"]\.\.\/sim\/(?!index['"])[^'"]+['"]/,
        );
      }
    }
  });
});
