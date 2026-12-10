import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import type { VaultChoice } from '../src/sim/index';
import { mountVaultOfferModal } from '../src/ui/vaultOfferModal';
import type { VaultPromptView } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM Harness (Supports Focus Tracking, Dialog Stacking & Stubs)
// =============================================================================

interface WindowListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class FakeElement {
  public readonly tagName: string;
  public nodeType = 1;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = 0;
  public isContentEditable = false;
  public parentNode: FakeElement | FakeDocument | null = null;
  public parentElement: FakeElement | null | undefined = undefined;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: Array<{
    readonly type: string;
    readonly listener: (ev: unknown) => void;
  }> = [];
  public focusCount = 0;
  public blurCount = 0;
  private _textContent = '';
  private readonly ownerDoc: FakeDocument;

  constructor(tagName: string, ownerDoc: FakeDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDoc = ownerDoc;
  }

  public get textContent(): string {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._textContent = val;
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
  }

  public get isConnected(): boolean {
    let cur: FakeElement | FakeDocument | null = this;
    while (cur !== null) {
      if (cur === this.ownerDoc.root) {
        return true;
      }
      cur = cur instanceof FakeElement ? cur.parentNode : null;
    }
    return false;
  }

  public hasToken(token: string): boolean {
    return this.className.split(/\s+/).filter(Boolean).includes(token);
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) {
      child.remove();
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
    this._textContent = '';
    for (const n of nodes) {
      this.appendChild(n);
    }
  }

  public remove(): void {
    if (this.parentNode instanceof FakeElement) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) {
        this.parentNode.children.splice(idx, 1);
      }
      this.parentNode = null;
    }
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') {
      this.id = value;
    }
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public getAttributeNames(): string[] {
    return [...this.attributes.keys()];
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
    if (this.disabled) {
      return;
    }
    const ev = { target: this };
    for (const entry of [...this.listeners]) {
      if (entry.type === 'click') {
        entry.listener(ev);
      }
    }
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | FakeDocument | null = this;
    while (cur instanceof FakeElement) {
      if (selector === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') {
        return cur;
      }
      if (selector === '[hidden]' && cur.hidden) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    if (selector !== '[role="dialog"]') {
      return [];
    }
    const out: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const child of node.children) {
        if (child.getAttribute('role') === 'dialog') {
          out.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  public findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (predicate(node)) {
        out.push(node);
      }
      for (const child of node.children) {
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  public findAllByClass(cls: string): FakeElement[] {
    return this.findAll((el) => el.hasToken(cls));
  }

  public findByClass(cls: string): FakeElement | null {
    return this.findAllByClass(cls)[0] ?? null;
  }
}

class FakeDocument {
  public readonly nodeType = 9;
  public hidden = false;
  public readonly root: FakeElement;
  public activeElement: FakeElement | null = null;

  constructor() {
    this.root = new FakeElement('div', this);
  }

  public createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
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
  readonly windowListeners: WindowListenerEntry[];
  readonly winObj: Record<string, unknown>;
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

function installFakeDom(): InstalledDom {
  const prevDocument = (globalThis as { document?: unknown }).document;
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevHtmlElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;

  const doc = new FakeDocument();
  const host = doc.root;
  const windowListeners: WindowListenerEntry[] = [];

  const winObj: Record<string, unknown> = {
    addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      for (let i = windowListeners.length - 1; i >= 0; i -= 1) {
        const entry = windowListeners[i]!;
        if (
          entry.type === type &&
          entry.listener === listener &&
          entry.capture === Boolean(capture)
        ) {
          windowListeners.splice(i, 1);
        }
      }
    },
  };

  (globalThis as { document?: unknown }).document = doc;
  (globalThis as { window?: unknown }).window = winObj;
  (globalThis as { HTMLElement?: unknown }).HTMLElement = FakeElement;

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
      if (entry.type !== 'keydown') {
        continue;
      }
      entry.listener(ev);
      if (immediatePropagationStopped) {
        break;
      }
    }
    return { defaultPrevented, propagationStopped, immediatePropagationStopped };
  };

  const restore = (): void => {
    (globalThis as { document?: unknown }).document = prevDocument;
    (globalThis as { window?: unknown }).window = prevWindow;
    (globalThis as { HTMLElement?: unknown }).HTMLElement = prevHtmlElement;
  };

  return { doc, host, windowListeners, winObj, dispatchWindowKeyDown, restore };
}

let activeDom: InstalledDom | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  activeDom?.restore();
  activeDom = null;
});

function makePrompt(overrides?: Partial<VaultPromptView>): VaultPromptView {
  return {
    vaultId: 'vault_f2_0',
    floor: 2,
    floorHostility: 12,
    plunderHostilityAfter: 20,
    alertRadius: 9,
    nearbyAlertableCount: 3,
    hasUnownedHighTierRelic: true,
    hasUnownedUncommonRelic: true,
    hasUnownedCommonRelic: true,
    plunderFallbackTotalHeal: 36,
    skimFallbackHeal: 14,
    ...overrides,
  };
}

const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label} contains forbidden term`).toBeNull();
  expect(text, `${label} contains modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label} contains English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label} leaked undefined`).not.toContain('undefined');
  expect(text, `${label} leaked NaN`).not.toContain('NaN');
}

// =============================================================================
// Part 1: Accessibility, IME, Focus-Trap, Higher-Dialog & Stub-DOM Hardening
// =============================================================================

describe('R69-B5 Part 1: vaultOfferModal accessibility, IME, focus cycling & stub-DOM hardening', () => {
  it('sets dialog.tabIndex = -1, guards Windows IME key === Process & isComposing, and guards window.removeEventListener in destroy()', () => {
    activeDom = installFakeDom();
    const chosen: VaultChoice[] = [];
    const modal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (c) => chosen.push(c),
    });

    const dialog = activeDom.host.findByClass('nc-vault-card')!;
    expect(dialog.tabIndex).toBe(-1);

    modal.update(makePrompt());

    // Windows IME key === 'Process' and isComposing === true must NEVER fire choices or intercept Tab/Arrow
    for (const evInit of [
      { key: 'Process', code: 'Digit1' },
      { key: 'Process', code: 'Digit2' },
      { key: 'Process', code: 'Digit0' },
      { key: 'Process', code: 'KeyS' },
      { key: 'Process', code: 'Escape' },
      { key: 'Process', code: 'Tab' },
      { key: 'Process', code: 'ArrowRight' },
      { key: 'Process', code: 'ArrowLeft' },
      { key: '1', code: 'Digit1', isComposing: true },
      { key: '2', code: 'Digit2', isComposing: true },
      { key: 'Escape', code: 'Escape', isComposing: true },
      { key: 'Tab', code: 'Tab', isComposing: true },
      { key: 'ArrowDown', code: 'ArrowDown', isComposing: true },
    ]) {
      const res = activeDom.dispatchWindowKeyDown(evInit);
      expect(res.defaultPrevented, `IME event ${evInit.key}/${evInit.code} must pass through`).toBe(
        false,
      );
      expect(
        res.propagationStopped,
        `IME event ${evInit.key}/${evInit.code} must not stop propagation`,
      ).toBe(false);
      expect(res.immediatePropagationStopped).toBe(false);
    }
    expect(chosen).toEqual([]);

    // Modifier + Tab / Arrow combos pass through untouched
    for (const mod of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }] as const) {
      for (const k of [
        { key: 'Tab', code: 'Tab' },
        { key: 'ArrowRight', code: 'ArrowRight' },
      ]) {
        const res = activeDom.dispatchWindowKeyDown({ ...k, ...mod });
        expect(res.defaultPrevented).toBe(false);
        expect(res.propagationStopped).toBe(false);
      }
    }

    // Empty focus-trap focuses dialog (which has tabIndex = -1)
    for (const btn of activeDom.host.findAllByClass('nc-vault-option')) {
      btn.disabled = true;
    }
    activeDom.host.findByClass('nc-vault-leave-btn')!.disabled = true;
    dialog.focusCount = 0;
    const emptyTab = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
    expect(emptyTab).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(dialog.focusCount).toBe(1);
    expect(activeDom.doc.activeElement).toBe(dialog);

    // destroy() must guard missing / non-function window.removeEventListener
    delete activeDom.winObj.removeEventListener;
    expect(() => modal.destroy()).not.toThrow();
    expect(modal.isOpen()).toBe(false);
    expect(activeDom.host.findByClass('nc-vault-backdrop')).toBeNull();
  });

  it('cycles focus smoothly across [plunder, skim, leave] with ArrowLeft/ArrowRight/ArrowUp/ArrowDown and stops propagation', () => {
    activeDom = installFakeDom();
    const modal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    const downstreamSpy = vi.fn();
    (activeDom.winObj.addEventListener as (t: string, fn: (ev: unknown) => void, c: boolean) => void)(
      'keydown',
      downstreamSpy,
      true,
    );

    try {
      modal.update(makePrompt());
      const plunderBtn = activeDom.host.findByClass('nc-vault-option--plunder')!;
      const skimBtn = activeDom.host.findByClass('nc-vault-option--skim')!;
      const leaveBtn = activeDom.host.findByClass('nc-vault-leave-btn')!;
      const dialog = activeDom.host.findByClass('nc-vault-card')!;

      expect(activeDom.doc.activeElement).toBe(plunderBtn);

      // Forward cycle: Right -> skim, Down -> leave, Right -> wrap to plunder
      const r1 = activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
      expect(r1).toEqual({
        defaultPrevented: true,
        propagationStopped: true,
        immediatePropagationStopped: true,
      });
      expect(activeDom.doc.activeElement).toBe(skimBtn);

      activeDom.dispatchWindowKeyDown({ key: 'ArrowDown', code: 'ArrowDown' });
      expect(activeDom.doc.activeElement).toBe(leaveBtn);

      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
      expect(activeDom.doc.activeElement).toBe(plunderBtn);

      // Backward cycle: Left -> wrap to leave, Up -> skim, Left -> plunder
      activeDom.dispatchWindowKeyDown({ key: 'ArrowLeft', code: 'ArrowLeft' });
      expect(activeDom.doc.activeElement).toBe(leaveBtn);

      activeDom.dispatchWindowKeyDown({ key: 'ArrowUp', code: 'ArrowUp' });
      expect(activeDom.doc.activeElement).toBe(skimBtn);

      activeDom.dispatchWindowKeyDown({ key: 'ArrowLeft', code: 'ArrowLeft' });
      expect(activeDom.doc.activeElement).toBe(plunderBtn);

      // When activeElement is dialog (outside button list): ArrowDown -> first, ArrowUp -> last
      dialog.focus();
      activeDom.dispatchWindowKeyDown({ key: 'ArrowDown', code: 'ArrowDown' });
      expect(activeDom.doc.activeElement).toBe(plunderBtn);

      dialog.focus();
      activeDom.dispatchWindowKeyDown({ key: 'ArrowUp', code: 'ArrowUp' });
      expect(activeDom.doc.activeElement).toBe(leaveBtn);

      // Downstream listener never received any intercepted Arrow keydown
      expect(downstreamSpy).not.toHaveBeenCalled();

      // Empty focusables with ArrowRight focuses dialog safely
      plunderBtn.disabled = true;
      skimBtn.disabled = true;
      leaveBtn.disabled = true;
      dialog.focusCount = 0;
      const emptyArrow = activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
      expect(emptyArrow.defaultPrevented).toBe(true);
      expect(dialog.focusCount).toBe(1);
      expect(activeDom.doc.activeElement).toBe(dialog);
    } finally {
      modal.destroy();
    }
  });

  it('guards restoreFocus() against hidden elements/ancestors and guards focus/restore with hasHigherOpenDialog() across open, re-render, close, and destroy() before backdrop.remove()', () => {
    activeDom = installFakeDom();
    const chosen: VaultChoice[] = [];

    // 1. restoreFocus skips directly-hidden opener
    const hiddenOpener = activeDom.doc.createElement('button');
    activeDom.host.appendChild(hiddenOpener);
    hiddenOpener.focus();
    const modal1 = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (c) => chosen.push(c),
    });
    modal1.update(makePrompt());
    const countBeforeHide = hiddenOpener.focusCount;
    hiddenOpener.hidden = true;
    modal1.update(null);
    expect(hiddenOpener.focusCount).toBe(countBeforeHide);

    // 2. restoreFocus skips opener inside hidden ancestor ([hidden])
    const ancestor = activeDom.doc.createElement('div');
    const nestedOpener = activeDom.doc.createElement('button');
    ancestor.appendChild(nestedOpener);
    activeDom.host.appendChild(ancestor);
    nestedOpener.focus();
    modal1.update(makePrompt());
    const countBeforeAncestorHide = nestedOpener.focusCount;
    ancestor.hidden = true;
    modal1.update(null);
    expect(nestedOpener.focusCount).toBe(countBeforeAncestorHide);
    modal1.destroy();

    // 3. Higher sibling dialog blocks focus steal on open & re-render, and blocks keyboard shortcuts
    const modal2 = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (c) => chosen.push(c),
    });
    const higherBackdrop = activeDom.doc.createElement('div');
    const higherDialog = activeDom.doc.createElement('section');
    higherDialog.setAttribute('role', 'dialog');
    const higherBtn = activeDom.doc.createElement('button');
    higherDialog.appendChild(higherBtn);
    higherBackdrop.appendChild(higherDialog);
    activeDom.host.appendChild(higherBackdrop);

    higherBtn.focus();
    modal2.update(makePrompt());
    expect(activeDom.doc.activeElement).toBe(higherBtn);
    expect(activeDom.host.findByClass('nc-vault-option--plunder')!.focusCount).toBe(0);

    // Re-render while higher dialog is visible still MUST NOT steal focus
    modal2.update(makePrompt({ floorHostility: 18 }));
    expect(activeDom.doc.activeElement).toBe(higherBtn);
    expect(activeDom.host.findByClass('nc-vault-option--plunder')!.focusCount).toBe(0);

    // Keyboard shortcuts yield to higher dialog
    const blockedKey = activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
    expect(blockedKey.defaultPrevented).toBe(false);
    expect(chosen).toEqual([]);

    // Closing vault while higher dialog is open MUST NOT steal focus away from higherBtn
    modal2.update(null);
    expect(activeDom.doc.activeElement).toBe(higherBtn);

    // 4. destroy() evaluates higherOpen BEFORE backdrop.remove() even when activeElement is inside vault dialog!
    higherBackdrop.hidden = true;
    const normalOpener = activeDom.doc.createElement('button');
    activeDom.host.appendChild(normalOpener);
    normalOpener.focus();
    const openerFocusBeforeOpen = normalOpener.focusCount;

    modal2.update(makePrompt({ floorHostility: 14 }));
    const plunderBtn = activeDom.host.findByClass('nc-vault-option--plunder')!;
    expect(activeDom.doc.activeElement).toBe(plunderBtn);

    // Now reveal the higher sibling dialog WITHOUT moving activeElement out of plunderBtn
    higherBackdrop.hidden = false;
    expect(activeDom.doc.activeElement).toBe(plunderBtn);
    modal2.destroy();
    // Because higherOpen was checked BEFORE backdrop.remove(), restoreFocus() was suppressed!
    expect(normalOpener.focusCount).toBe(openerFocusBeforeOpen);

    // 5. Lower (earlier) dialog in container does NOT falsely block a higher vault modal
    const lowerBackdrop = activeDom.doc.createElement('div');
    const lowerDialog = activeDom.doc.createElement('section');
    lowerDialog.setAttribute('role', 'dialog');
    const lowerBtn = activeDom.doc.createElement('button');
    lowerDialog.appendChild(lowerBtn);
    lowerBackdrop.appendChild(lowerDialog);
    activeDom.host.appendChild(lowerBackdrop);

    const modal3 = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (c) => chosen.push(c),
    });
    lowerBtn.focus();
    modal3.update(makePrompt({ floorHostility: 16 }));
    const modal3Plunder = activeDom.host.findByClass('nc-vault-option--plunder')!;
    expect(activeDom.doc.activeElement).toBe(modal3Plunder);
    const keyRes = activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
    expect(keyRes.defaultPrevented).toBe(true);
    expect(chosen).toEqual(['plunder']);
    modal3.destroy();
  });

  it('respects CSS z-index stacking (inline & getComputedStyle) even when a higher dialog is earlier in DOM, yields when an earlier dialog owns focus while open, and handles stub closest() returning undefined + aria-hidden/display:none/visibility:hidden', () => {
    activeDom = installFakeDom();
    const chosen: VaultChoice[] = [];

    // 1. Earlier-mounted dialog with higher z-index on its backdrop (e.g. codex/chronicle z=120 vs vault z=70)
    const earlierHigherBackdrop = activeDom.doc.createElement('div');
    earlierHigherBackdrop.style.zIndex = '120';
    const earlierHigherDialog = activeDom.doc.createElement('section');
    earlierHigherDialog.setAttribute('role', 'dialog');
    const earlierHigherBtn = activeDom.doc.createElement('button');
    earlierHigherDialog.appendChild(earlierHigherBtn);
    earlierHigherBackdrop.appendChild(earlierHigherDialog);
    activeDom.host.appendChild(earlierHigherBackdrop);

    const modal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (c) => chosen.push(c),
    });
    const vaultBackdrop = activeDom.host.findByClass('nc-vault-backdrop')!;
    vaultBackdrop.style.zIndex = '70';

    earlierHigherBtn.focus();
    const higherCountStart = earlierHigherBtn.focusCount;

    // Open, re-render, keyboard (1/2/Esc/Tab/ArrowRight), close, and destroy must all yield to earlier higher-z dialog
    modal.update(makePrompt());
    expect(activeDom.doc.activeElement).toBe(earlierHigherBtn);
    expect(activeDom.host.findByClass('nc-vault-option--plunder')!.focusCount).toBe(0);

    modal.update(makePrompt({ floorHostility: 19 }));
    expect(activeDom.doc.activeElement).toBe(earlierHigherBtn);
    expect(activeDom.host.findByClass('nc-vault-option--plunder')!.focusCount).toBe(0);

    for (const evInit of [
      { key: '1', code: 'Digit1' },
      { key: '2', code: 'Digit2' },
      { key: 'Escape', code: 'Escape' },
      { key: 'Tab', code: 'Tab' },
      { key: 'ArrowRight', code: 'ArrowRight' },
    ]) {
      const res = activeDom.dispatchWindowKeyDown(evInit);
      expect(res.defaultPrevented, `${evInit.key} must yield to higher-z earlier dialog`).toBe(
        false,
      );
      expect(res.propagationStopped).toBe(false);
    }
    expect(chosen).toEqual([]);

    modal.update(null);
    expect(activeDom.doc.activeElement).toBe(earlierHigherBtn);
    expect(earlierHigherBtn.focusCount).toBe(higherCountStart);

    // 2. When earlier dialog is hidden via style.display='none', style.visibility='hidden', or aria-hidden='true', vault works normally
    earlierHigherBackdrop.style.display = 'none';
    const normalOpener = activeDom.doc.createElement('button');
    activeDom.host.appendChild(normalOpener);
    normalOpener.focus();
    const openerBefore = normalOpener.focusCount;

    modal.update(makePrompt({ floorHostility: 14 }));
    const plunderBtn = activeDom.host.findByClass('nc-vault-option--plunder')!;
    expect(activeDom.doc.activeElement).toBe(plunderBtn);

    // Reveal earlier higher-z dialog via getComputedStyle while focus is still inside vault -> destroy() must NOT steal focus back to opener
    earlierHigherBackdrop.style.display = '';
    earlierHigherBackdrop.style.zIndex = '';
    vaultBackdrop.style.zIndex = '';
    activeDom.winObj.getComputedStyle = (el: unknown) => {
      if (el === earlierHigherBackdrop) {
        return { zIndex: '200', display: 'flex', visibility: 'visible' };
      }
      if (el === vaultBackdrop) {
        return { zIndex: '90', display: 'flex', visibility: 'visible' };
      }
      return { zIndex: 'auto', display: 'block', visibility: 'visible' };
    };
    modal.destroy();
    expect(normalOpener.focusCount).toBe(openerBefore);

    // 3. Later-mounted dialog with LOWER z-index (z=20 < vault z=70) does NOT block vault;
    //    aria-hidden='true' / visibility='hidden' on higher dialog also does NOT block vault;
    //    and stub closest() returning undefined still restores focus cleanly!
    delete activeDom.winObj.getComputedStyle;
    earlierHigherBackdrop.setAttribute('aria-hidden', 'true');
    const modal2 = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (c) => chosen.push(c),
    });
    const vaultBackdrop2 = activeDom.host.findByClass('nc-vault-backdrop')!;
    vaultBackdrop2.style.zIndex = '70';

    const laterLowerBackdrop = activeDom.doc.createElement('div');
    laterLowerBackdrop.style.zIndex = '20';
    const laterLowerDialog = activeDom.doc.createElement('section');
    laterLowerDialog.setAttribute('role', 'dialog');
    laterLowerBackdrop.appendChild(laterLowerDialog);
    activeDom.host.appendChild(laterLowerBackdrop);

    const stubOpener = activeDom.doc.createElement('button');
    activeDom.host.appendChild(stubOpener);
    // Simulate a minimal DOM stub where closest() returns undefined instead of null
    (stubOpener as unknown as { closest: (s: string) => unknown }).closest = () => undefined;
    stubOpener.focus();
    const stubOpenerBefore = stubOpener.focusCount;

    modal2.update(makePrompt({ floorHostility: 15 }));
    expect(activeDom.doc.activeElement).toBe(
      activeDom.host.findByClass('nc-vault-option--plunder')!,
    );
    const k1 = activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
    expect(k1.defaultPrevented).toBe(true);
    expect(chosen).toEqual(['plunder']);

    // Closing vault restores focus to stubOpener (proving closest() returning undefined is treated as visible)
    modal2.update(null);
    expect(stubOpener.focusCount).toBe(stubOpenerBefore + 1);

    // 4. Hidden opener via style.visibility='hidden' is NOT focused on close
    modal2.update(makePrompt({ floorHostility: 16 }));
    const stubCountBeforeVisHide = stubOpener.focusCount;
    stubOpener.style.visibility = 'hidden';
    modal2.update(null);
    expect(stubOpener.focusCount).toBe(stubCountBeforeVisHide);

    // 5. While vault is already open, an earlier-mounted equal-z-index visible dialog owning activeElement blocks keyboard & re-render focus steal
    const earlierSameZBackdrop = activeDom.doc.createElement('div');
    const earlierSameZDialog = activeDom.doc.createElement('section');
    earlierSameZDialog.setAttribute('role', 'dialog');
    const earlierSameZBtn = activeDom.doc.createElement('button');
    earlierSameZDialog.appendChild(earlierSameZBtn);
    earlierSameZBackdrop.appendChild(earlierSameZDialog);
    activeDom.host.appendChild(earlierSameZBackdrop);

    const modalSameZ = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (c) => chosen.push(c),
    });
    modalSameZ.update(makePrompt({ floorHostility: 17 }));
    // Now focus moves into earlierSameZBtn while vault is open
    earlierSameZBtn.focus();
    const sameZKey = activeDom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' });
    expect(sameZKey.defaultPrevented).toBe(false);
    expect(chosen).toEqual(['plunder']);
    // Re-render while earlierSameZBtn owns focus must NOT steal focus
    modalSameZ.update(makePrompt({ floorHostility: 18 }));
    expect(activeDom.doc.activeElement).toBe(earlierSameZBtn);
    modalSameZ.destroy();

    modal2.destroy();
  });

  it('stops ancestor traversal at <html> so document.hidden (Page Visibility API) never falsifies visibility, never passes Document to getComputedStyle, compares external dialogs in root z-index context, and normalizes undefined closest()', () => {
    activeDom = installFakeDom();
    const chosen: VaultChoice[] = [];

    // Model real browser DOM chain: htmlEl.parentElement = null, htmlEl.parentNode = doc (nodeType = 9, doc.hidden = true)
    const htmlEl = activeDom.doc.createElement('html');
    htmlEl.parentElement = null;
    htmlEl.parentNode = activeDom.doc;
    const bodyEl = activeDom.doc.createElement('body');
    bodyEl.parentElement = htmlEl;
    htmlEl.appendChild(bodyEl);
    activeDom.host.parentElement = bodyEl;
    bodyEl.appendChild(activeDom.host);
    // Simulate background tab (Page Visibility API)
    activeDom.doc.hidden = true;

    const computedStyleCalls: unknown[] = [];
    activeDom.winObj.getComputedStyle = (el: unknown) => {
      computedStyleCalls.push(el);
      if (!(el instanceof FakeElement) || el.nodeType !== 1) {
        throw new TypeError("Failed to execute 'getComputedStyle' on 'Window': parameter 1 is not of type 'Element'.");
      }
      return {
        zIndex: el.style.zIndex || 'auto',
        display: el.style.display || 'block',
        visibility: el.style.visibility || 'visible',
      };
    };

    // 1. Background tab (doc.hidden === true) MUST NOT falsely hide a visible higher dialog or opener!
    const higherBackdrop = activeDom.doc.createElement('div');
    higherBackdrop.style.zIndex = '120';
    const higherDialog = activeDom.doc.createElement('section');
    higherDialog.setAttribute('role', 'dialog');
    const higherBtn = activeDom.doc.createElement('button');
    higherDialog.appendChild(higherBtn);
    higherBackdrop.appendChild(higherDialog);
    activeDom.host.appendChild(higherBackdrop);

    const modal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (c) => chosen.push(c),
    });
    const vaultBackdrop = activeDom.host.findByClass('nc-vault-backdrop')!;
    vaultBackdrop.style.zIndex = '70';

    higherBtn.focus();
    modal.update(makePrompt());
    // Higher dialog must STILL block vault even when document.hidden === true
    expect(activeDom.doc.activeElement).toBe(higherBtn);
    expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(false);
    expect(chosen).toEqual([]);

    // Close vault & hide higher dialog -> fresh open + close must STILL restore opener focus even when document.hidden === true
    modal.update(null);
    higherBackdrop.hidden = true;
    const opener = activeDom.doc.createElement('button');
    activeDom.host.appendChild(opener);
    opener.focus();
    const openerBefore = opener.focusCount;
    modal.update(makePrompt({ floorHostility: 14 }));
    modal.update(null);
    expect(opener.focusCount).toBe(openerBefore + 1);

    // Verify getComputedStyle was NEVER called with FakeDocument (nodeType 9)
    expect(computedStyleCalls.some((c) => c === activeDom!.doc)).toBe(false);
    modal.destroy();

    // 2. External portal dialog on bodyEl compared in root z-index context when container has its own z-index
    activeDom.host.style.zIndex = '10'; // container establishes stacking context z=10
    const portalBackdrop = activeDom.doc.createElement('div');
    portalBackdrop.style.zIndex = '20'; // 20 > container's 10 -> visually ABOVE vault even though vaultBackdrop is 56!
    const portalDialog = activeDom.doc.createElement('section');
    portalDialog.setAttribute('role', 'dialog');
    const portalBtn = activeDom.doc.createElement('button');
    portalDialog.appendChild(portalBtn);
    portalBackdrop.appendChild(portalDialog);
    bodyEl.appendChild(portalBackdrop);

    const modalPortal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (c) => chosen.push(c),
    });
    const vaultBackdropPortal = activeDom.host.findByClass('nc-vault-backdrop')!;
    vaultBackdropPortal.style.zIndex = '56';

    portalBtn.focus();
    modalPortal.update(makePrompt({ floorHostility: 15 }));
    expect(activeDom.doc.activeElement).toBe(portalBtn);
    expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(false);
    expect(chosen).toEqual([]);
    modalPortal.destroy();

    // Conversely, if container z-index (100) > portal z-index (60), portal is BELOW vault and must NOT block it
    activeDom.host.style.zIndex = '100';
    portalBackdrop.style.zIndex = '60';
    const modalAbovePortal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (c) => chosen.push(c),
    });
    const vaultBackdropAbove = activeDom.host.findByClass('nc-vault-backdrop')!;
    vaultBackdropAbove.style.zIndex = '56';
    portalBtn.focus();
    modalAbovePortal.update(makePrompt({ floorHostility: 16 }));
    expect(activeDom.doc.activeElement).toBe(
      activeDom.host.findByClass('nc-vault-option--plunder')!,
    );
    expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(true);
    expect(chosen).toEqual(['plunder']);
    modalAbovePortal.destroy();

    // 3. Minimal stub activeElement whose closest() returns undefined normalizes cleanly without throwing
    const stubActive = activeDom.doc.createElement('button');
    (stubActive as unknown as { closest: (s: string) => unknown }).closest = () => undefined;
    activeDom.host.appendChild(stubActive);
    stubActive.focus();
    const modalStub = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (c) => chosen.push(c),
    });
    modalStub.update(makePrompt({ floorHostility: 17 }));
    expect(activeDom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' }).defaultPrevented).toBe(true);
    expect(chosen).toEqual(['plunder', 'skim']);
    modalStub.destroy();
  });
});

// =============================================================================
// Part 2: Copy Clarity, Zero 3x Repetition & Exhausted-Relic Truthfulness
// =============================================================================

describe('R69-B5 Part 2: vaultOfferModal copy clarity, deduplication & exhausted-relic truthfulness', () => {
  it('eliminates 3x calm-phrase repetition from subtitleEl and removes positive 零敌意增幅 from Card [2] ▼ 权衡 when nearbyAlertableCount === 0', () => {
    activeDom = installFakeDom();
    const modal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      // 1. Calm room with hostility delta > 0
      modal.update(
        makePrompt({
          nearbyAlertableCount: 0,
          floorHostility: 12,
          plunderHostilityAfter: 20,
        }),
      );
      const subtitle = activeDom.host.findByClass('nc-vault-subtitle')!;
      const skimCard = activeDom.host.findByClass('nc-vault-option--skim')!;
      const skimUpside = skimCard.findByClass('nc-vault-upside')!;
      const skimDownside = skimCard.findByClass('nc-vault-downside')!;

      expect(subtitle.textContent).not.toContain('近邻无游荡敌兽');
      expect(subtitle.textContent).not.toContain('不会引动追击');
      expect(subtitle.textContent).toContain('不惊动');
      expect(subtitle.textContent).not.toContain('惊动周边异兽');

      // Positive zero-hostility upside belongs in ▲ 增益, NOT in ▼ 权衡
      expect(skimUpside.textContent).toContain('零敌意增幅');
      expect(skimDownside.textContent).not.toContain('零敌意增幅');
      expect(skimDownside.textContent).toContain('仅取偏匣常品而不启主匣稀珍');
      expect(skimDownside.textContent).toContain('启封后宝匣即空');
      assertCleanPlayerCopy(activeDom.host.textContent, 'vault calm delta>0');

      // 2. Calm room with hostility already capped (actualHostilityDelta === 0)
      modal.update(
        makePrompt({
          nearbyAlertableCount: 0,
          floorHostility: 60,
          plunderHostilityAfter: 60,
        }),
      );
      expect(subtitle.textContent).not.toContain('近邻无游荡敌兽');
      expect(subtitle.textContent).not.toContain('不会引动追击');
      expect(subtitle.textContent).toContain('敌意已达上限');
      expect(subtitle.textContent).not.toContain('而无敌意之虞');
      expect(
        activeDom.host.findByClass('nc-vault-option--skim')!.findByClass('nc-vault-downside')!
          .textContent,
      ).not.toContain('零敌意增幅');
      assertCleanPlayerCopy(activeDom.host.textContent, 'vault calm capped');

      // 3. Calm room with only high-tier relics remaining (skim falls back to heal)
      modal.update(
        makePrompt({
          nearbyAlertableCount: 0,
          hasUnownedHighTierRelic: true,
          hasUnownedUncommonRelic: false,
          hasUnownedCommonRelic: false,
        }),
      );
      const rareOnlySkimDown = activeDom.host
        .findByClass('nc-vault-option--skim')!
        .findByClass('nc-vault-downside')!;
      expect(rareOnlySkimDown.textContent).not.toContain('零敌意增幅');
      expect(rareOnlySkimDown.textContent).toContain('稀珍');
      expect(rareOnlySkimDown.textContent).toContain('启封后宝匣即空');
      assertCleanPlayerCopy(activeDom.host.textContent, 'vault calm rare-only');
    } finally {
      modal.destroy();
    }
  });

  it('replaces opaque shorthand 全拥 in Card [1] plunderUpside while keeping balanced card line length', () => {
    activeDom = installFakeDom();
    const modal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      // Branch 1: high-tier relic available
      modal.update(makePrompt({ hasUnownedHighTierRelic: true, hasUnownedCommonRelic: true }));
      const plunderUpside1 = activeDom.host
        .findByClass('nc-vault-option--plunder')!
        .findByClass('nc-vault-upside')!;
      const skimUpside1 = activeDom.host
        .findByClass('nc-vault-option--skim')!
        .findByClass('nc-vault-upside')!;

      expect(plunderUpside1.textContent).not.toContain('全拥');
      expect(plunderUpside1.textContent).toContain('若均已持有则改为全队回血 +25% 并 +1 充能');
      expect(skimUpside1.textContent.length).toBeGreaterThanOrEqual(
        plunderUpside1.textContent.length,
      );
      assertCleanPlayerCopy(plunderUpside1.textContent, 'plunderUpside high-tier');

      // Branch 2: high-tier exhausted, common available
      modal.update(makePrompt({ hasUnownedHighTierRelic: false, hasUnownedCommonRelic: true }));
      const plunderUpside2 = activeDom.host
        .findByClass('nc-vault-option--plunder')!
        .findByClass('nc-vault-upside')!;
      expect(plunderUpside2.textContent).not.toContain('全拥');
      expect(plunderUpside2.textContent).toContain('稀珍遗物已尽收');
      expect(plunderUpside2.textContent).toContain('若均已持有则改为全队回血 +25% 并 +1 充能');
      assertCleanPlayerCopy(plunderUpside2.textContent, 'plunderUpside common-fallback');
    } finally {
      modal.destroy();
    }
  });

  it('branches subtitleEl truthfully when ALL relics are already owned so it never falsely promises 可求稀珍 or 稳取常品', () => {
    activeDom = installFakeDom();
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    const modal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      const scenarios: ReadonlyArray<{
        readonly label: string;
        readonly patch: Partial<VaultPromptView>;
      }> = [
        {
          label: 'all-owned active alert',
          patch: {
            nearbyAlertableCount: 2,
            floorHostility: 12,
            plunderHostilityAfter: 20,
            hasUnownedHighTierRelic: false,
            hasUnownedUncommonRelic: false,
            hasUnownedCommonRelic: false,
          },
        },
        {
          label: 'all-owned calm delta>0',
          patch: {
            nearbyAlertableCount: 0,
            floorHostility: 12,
            plunderHostilityAfter: 20,
            hasUnownedHighTierRelic: false,
            hasUnownedUncommonRelic: false,
            hasUnownedCommonRelic: false,
          },
        },
        {
          label: 'all-owned calm capped',
          patch: {
            nearbyAlertableCount: 0,
            floorHostility: 60,
            plunderHostilityAfter: 60,
            hasUnownedHighTierRelic: false,
            hasUnownedUncommonRelic: undefined,
            hasUnownedCommonRelic: false,
          },
        },
      ];

      for (const { label, patch } of scenarios) {
        modal.update(makePrompt(patch));
        const subtitle = activeDom.host.findByClass('nc-vault-subtitle')!;
        expect(subtitle.textContent, `${label} must not promise 可求稀珍`).not.toContain('可求稀珍');
        expect(subtitle.textContent, `${label} must not promise 直取稀珍`).not.toContain('直取稀珍');
        expect(subtitle.textContent, `${label} must not promise 稳取常品`).not.toContain('稳取常品');
        expect(subtitle.textContent, `${label} must state relics exhausted`).toContain(
          '本局遗物已尽数收入囊中',
        );
        expect(subtitle.textContent, `${label} must not repeat 近邻无游荡敌兽`).not.toContain(
          '近邻无游荡敌兽',
        );
        assertCleanPlayerCopy(activeDom.host.textContent, label);
      }

      // Calm all-owned skimDownside states real tradeoff without positive 零敌意增幅
      const allOwnedCalmSkimDown = activeDom.host
        .findByClass('nc-vault-option--skim')!
        .findByClass('nc-vault-downside')!;
      expect(allOwnedCalmSkimDown.textContent).not.toContain('零敌意增幅');
      expect(allOwnedCalmSkimDown.textContent).toContain('启封后宝匣即空');

      // Partial exhaustion: only rare left -> subtitle does not falsely promise 稳取常品
      modal.update(
        makePrompt({
          nearbyAlertableCount: 0,
          hasUnownedHighTierRelic: true,
          hasUnownedUncommonRelic: false,
          hasUnownedCommonRelic: false,
        }),
      );
      const rareOnlySubtitle = activeDom.host.findByClass('nc-vault-subtitle')!;
      expect(rareOnlySubtitle.textContent).toContain('稀珍');
      expect(rareOnlySubtitle.textContent).not.toContain('稳取常品');
      expect(rareOnlySubtitle.textContent).toContain('稳健休整');

      // Partial exhaustion: only common left -> subtitle does not falsely promise 可求稀珍/直取稀珍
      modal.update(
        makePrompt({
          nearbyAlertableCount: 0,
          hasUnownedHighTierRelic: false,
          hasUnownedUncommonRelic: false,
          hasUnownedCommonRelic: true,
        }),
      );
      const commonOnlySubtitle = activeDom.host.findByClass('nc-vault-subtitle')!;
      expect(commonOnlySubtitle.textContent).not.toContain('稀珍');
      expect(commonOnlySubtitle.textContent).toContain('常品');

      // Exhaustive 4x2 matrix of (hasHighTier, hasCommon) under BOTH nearby > 0 and nearby === 0
      const matrixCases: ReadonlyArray<{
        readonly label: string;
        readonly nearby: number;
        readonly hasHighTier: boolean;
        readonly hasUncommon: boolean;
        readonly hasCommon: boolean;
        readonly mustContain: readonly string[];
        readonly mustNotContain: readonly string[];
      }> = [
        {
          label: 'nearby>0 high=T common=T',
          nearby: 2,
          hasHighTier: true,
          hasUncommon: true,
          hasCommon: true,
          mustContain: ['零敌意增幅', '不惊动周边异兽', '仅取偏匣常品而不启主匣稀珍', '启封后宝匣即空'],
          mustNotContain: [],
        },
        {
          label: 'nearby>0 high=F common=T (must NOT falsely mention 主匣稀珍)',
          nearby: 2,
          hasHighTier: false,
          hasUncommon: false,
          hasCommon: true,
          mustContain: ['零敌意增幅', '不惊动周边异兽', '仅取偏匣常品', '启封后宝匣即空'],
          mustNotContain: ['稀珍', '而不启主匣稀珍'],
        },
        {
          label: 'nearby>0 high=T common=F (locked r51/r57 exact contract)',
          nearby: 2,
          hasHighTier: true,
          hasUncommon: false,
          hasCommon: false,
          mustContain: ['零敌意增幅、不惊动周边异兽；启封后宝匣即空。'],
          mustNotContain: ['常品'],
        },
        {
          label: 'nearby>0 high=F common=F uncommon=F (all owned truthful tradeoff)',
          nearby: 2,
          hasHighTier: false,
          hasUncommon: false,
          hasCommon: false,
          mustContain: ['零敌意增幅', '不惊动周边异兽', '仅为主战回血而不触发全队回血与充能', '启封后宝匣即空'],
          mustNotContain: ['稀珍', '常品'],
        },
        {
          label: 'nearby=0 high=T common=T',
          nearby: 0,
          hasHighTier: true,
          hasUncommon: true,
          hasCommon: true,
          mustContain: ['仅取偏匣常品而不启主匣稀珍', '启封后宝匣即空'],
          mustNotContain: ['零敌意增幅', '不惊动周边异兽'],
        },
        {
          label: 'nearby=0 high=F common=T',
          nearby: 0,
          hasHighTier: false,
          hasUncommon: false,
          hasCommon: true,
          mustContain: ['仅取偏匣常品', '启封后宝匣即空'],
          mustNotContain: ['零敌意增幅', '不惊动周边异兽', '稀珍'],
        },
        {
          label: 'nearby=0 high=T common=F uncommon=F',
          nearby: 0,
          hasHighTier: true,
          hasUncommon: false,
          hasCommon: false,
          mustContain: ['偏匣无新遗物', '主匣稀珍', '启封后宝匣即空'],
          mustNotContain: ['零敌意增幅', '不惊动周边异兽'],
        },
        {
          label: 'nearby=0 high=F common=F uncommon=F',
          nearby: 0,
          hasHighTier: false,
          hasUncommon: false,
          hasCommon: false,
          mustContain: ['仅为主战回血而不触发全队回血与充能', '启封后宝匣即空'],
          mustNotContain: ['零敌意增幅', '不惊动周边异兽', '稀珍', '常品'],
        },
      ];

      for (const c of matrixCases) {
        modal.update(
          makePrompt({
            nearbyAlertableCount: c.nearby,
            hasUnownedHighTierRelic: c.hasHighTier,
            hasUnownedUncommonRelic: c.hasUncommon,
            hasUnownedCommonRelic: c.hasCommon,
          }),
        );
        const skimDown = activeDom.host
          .findByClass('nc-vault-option--skim')!
          .findByClass('nc-vault-downside')!.textContent;
        for (const s of c.mustContain) {
          expect(skimDown, `${c.label} missing "${s}"`).toContain(s);
        }
        for (const s of c.mustNotContain) {
          expect(skimDown, `${c.label} must not contain "${s}"`).not.toContain(s);
        }
        assertCleanPlayerCopy(activeDom.host.textContent, c.label);
      }

      expect(stringifySpy).not.toHaveBeenCalled();
    } finally {
      modal.destroy();
    }
  });

  it('upholds source hygiene guardrails (zero forbidden terms, zero unseeded RNG, zero serialization, zero ts-ignore/eslint-disable/any)', () => {
    const rootDir = path.resolve(process.cwd());
    const ownedFiles = [
      'src/ui/vaultOfferModal.ts',
      'tests/r69-b5-vault-modal-clarity.test.ts',
    ] as const;

    for (const rel of ownedFiles) {
      const src = fs.readFileSync(path.join(rootDir, rel), 'utf8');
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
      expect(src, `Unseeded RNG call in ${rel}`).not.toContain('Math.' + 'random');
      expect(src, `Pure hex in ${rel}`).not.toMatch(/#(?:000|fff|000000|ffffff)\b/i);
      if (rel === 'src/ui/vaultOfferModal.ts') {
        expect(src, `Serialization call in ${rel}`).not.toContain('JSON.' + 'stringify');
        expect(src, `ts-ignore in ${rel}`).not.toContain('@ts-' + 'ignore');
        expect(src, `eslint-disable in ${rel}`).not.toContain('eslint-' + 'disable');
        expect(src, `explicit any in ${rel}`).not.toMatch(/:\s*any\b|\bas\s+any\b/);
      }
    }
  });
});
