import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { findForbiddenTerm } from '../src/data/index';
import type { SanctuaryChoice, VaultChoice } from '../src/sim/index';
import {
  mountEliteTrialModal,
  type EliteTrialChoice,
  type EliteTrialModalView,
} from '../src/ui/eliteTrialModal';
import { mountSanctuaryModal } from '../src/ui/sanctuaryModal';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import { mountVaultOfferModal } from '../src/ui/vaultOfferModal';
import type {
  SanctuaryPromptView,
  ShrineOfferView,
  VaultPromptView,
} from '../src/ui/viewModel';

// =============================================================================
// Configurable Headless DOM Harness (Supports Dataset/Window/Document/Proxy Faults)
// =============================================================================

interface WindowListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

interface FakeDomOptions {
  readonly omitDataset?: boolean;
  readonly nullDataset?: boolean;
  readonly readOnlyDataset?: boolean;
  readonly throwingDataset?: boolean;
  readonly throwingSetAttribute?: boolean;
  readonly omitRemove?: boolean;
  readonly enableDocQuerySelectorAll?: boolean;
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
  public style: Record<string, string> | undefined = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: Array<{
    readonly type: string;
    readonly listener: (ev: unknown) => void;
  }> = [];
  public focusCount = 0;
  public blurCount = 0;
  public remove?: () => void;
  public classList: {
    add: (...tokens: string[]) => void;
    remove: (...tokens: string[]) => void;
    toggle: (token: string, force?: boolean) => boolean;
    contains: (token: string) => boolean;
  };
  private _textContent = '';
  private readonly ownerDoc: FakeDocument;
  private readonly throwOnSetAttr: boolean;

  constructor(tagName: string, ownerDoc: FakeDocument, options?: FakeDomOptions) {
    this.tagName = tagName.toUpperCase();
    this.ownerDoc = ownerDoc;
    this.throwOnSetAttr = Boolean(options?.throwingSetAttribute);

    if (options?.throwingDataset) {
      Object.defineProperty(this, 'dataset', {
        configurable: true,
        get() {
          throw new TypeError('dataset getter blocked');
        },
      });
    } else if (options?.readOnlyDataset) {
      this.dataset = Object.freeze({}) as Record<string, string | undefined>;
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
    if (this.throwOnSetAttr && name.startsWith('data-')) {
      throw new TypeError(`setAttribute(${name}) blocked`);
    }
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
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
      if (selector.includes('contenteditable')) {
        const attr = cur.getAttribute('contenteditable');
        if (attr !== null && (attr === '' || attr === 'true' || attr === 'plaintext-only')) {
          return cur;
        }
      }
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
  public querySelectorAll?: (selector: string) => FakeElement[];
  private readonly options: FakeDomOptions | undefined;

  constructor(options?: FakeDomOptions) {
    this.options = options;
    if (options?.enableDocQuerySelectorAll) {
      this.querySelectorAll = (selector: string): FakeElement[] =>
        this.documentElement?.querySelectorAll(selector) ?? [];
    }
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
  const htmlEl = doc.createElement('html');
  htmlEl.parentElement = null;
  htmlEl.parentNode = doc;
  const host = doc.createElement('div');
  htmlEl.appendChild(host);
  doc.documentElement = htmlEl;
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

// =============================================================================
// View Fixtures & Unified Modal Adapters Across All 4 Target Modals
// =============================================================================

function makeShrineOffer(id = 'shrine-r103'): ShrineOfferView {
  return {
    shrineId: id,
    source: 'shrine',
    options: [
      {
        id: 'relic-a',
        name: '青铜照影镜',
        category: 'combat',
        upside: '首回合暴击率 +15%',
        downside: '最大气血 -4',
        charges: 0,
        active: false,
      },
      {
        id: 'relic-b',
        name: '玄玉避风符',
        category: 'dungeon',
        upside: '视野 +1 格',
        downside: '初始充能 -1',
        charges: 0,
        active: false,
      },
    ],
  };
}

function makeVaultPrompt(id = 'vault-r103'): VaultPromptView {
  return {
    vaultId: id,
    floor: 2,
    floorHostility: 20,
    plunderHostilityAfter: 35,
    alertRadius: 4,
    nearbyAlertableCount: 2,
    hasUnownedHighTierRelic: true,
    hasUnownedUncommonRelic: true,
    hasUnownedCommonRelic: true,
    plunderFallbackTotalHeal: 30,
    skimFallbackHeal: 15,
  };
}

function makeSanctuaryPrompt(id = 'sanctuary-r103'): SanctuaryPromptView {
  return {
    sanctuaryId: id,
    floor: 2,
    floorHostility: 25,
    livingCount: 3,
    faintedCount: 0,
    partyCount: 3,
    kindleLivingHealPct: 40,
    kindleRevivePct: 30,
    kindleHostilityDelta: 15,
    kindleTotalHeal: 36,
    meditateHostilityRelief: 20,
    meditateActualHostilityDelta: -20,
    meditateLivingHealPct: 15,
    meditateTotalHeal: 12,
    meditateChargeGain: 1,
  };
}

function makeEliteTrialView(id = 'elite-r103'): EliteTrialModalView {
  return {
    eliteTrialId: id,
    floor: 3,
    kind: 'iron_gauntlet',
    rewardKind: 'rare_relic',
    floorHostility: 30,
    enemyPreviewNames: ['玄甲石狮', '鎏金镇卫'],
  };
}

type TargetModalKind = 'shrine' | 'vault' | 'sanctuary' | 'eliteTrial';

interface MountedModalHarness {
  readonly kind: TargetModalKind;
  readonly backdrop: FakeElement;
  readonly dialog: FakeElement;
  readonly optionWrap: FakeElement;
  readonly footerBtn: FakeElement;
  readonly optionClass: string;
  readonly choices: string[];
  readonly sounds: string[];
  open(id?: string): void;
  close(): void;
  isOpen(): boolean;
  destroy(): void;
}

function mountTargetModal(kind: TargetModalKind, host: FakeElement): MountedModalHarness {
  const choices: string[] = [];
  const sounds: string[] = [];
  if (kind === 'shrine') {
    const ctrl = mountShrineOfferModal(host as unknown as HTMLElement, {
      onPick: (idx) => choices.push(`pick:${idx}`),
      onSkip: () => choices.push('skip'),
      onUiSound: (sound) => sounds.push(sound),
    });
    const backdrop = host.findByClass('nc-shrine-backdrop')!;
    const dialog = host.findByClass('nc-shrine-modal')!;
    const optionWrap = host.findByClass('nc-shrine-cards')!;
    const footerBtn = host.findByClass('nc-shrine-skip-btn')!;
    return {
      kind,
      backdrop,
      dialog,
      optionWrap,
      footerBtn,
      optionClass: 'nc-shrine-card',
      choices,
      sounds,
      open: (id) => ctrl.update(makeShrineOffer(id)),
      close: () => ctrl.update(null),
      isOpen: () => ctrl.isOpen(),
      destroy: () => ctrl.destroy(),
    };
  }
  if (kind === 'vault') {
    const ctrl = mountVaultOfferModal(host as unknown as HTMLElement, {
      onChoose: (c: VaultChoice) => choices.push(c),
      onUiSound: (sound) => sounds.push(sound),
    });
    const backdrop = host.findByClass('nc-vault-backdrop')!;
    const dialog = host.findByClass('nc-vault-card')!;
    const optionWrap = host.findByClass('nc-vault-options')!;
    const footerBtn = host.findByClass('nc-vault-leave-btn')!;
    return {
      kind,
      backdrop,
      dialog,
      optionWrap,
      footerBtn,
      optionClass: 'nc-vault-option',
      choices,
      sounds,
      open: (id) => ctrl.update(makeVaultPrompt(id)),
      close: () => ctrl.update(null),
      isOpen: () => ctrl.isOpen(),
      destroy: () => ctrl.destroy(),
    };
  }
  if (kind === 'sanctuary') {
    const ctrl = mountSanctuaryModal(host as unknown as HTMLElement, {
      onChoose: (c: SanctuaryChoice) => choices.push(c),
      onUiSound: (sound) => sounds.push(sound),
    });
    const backdrop = host.findByClass('nc-sanctuary-backdrop')!;
    const dialog = host.findByClass('nc-sanctuary-modal')!;
    const optionWrap = host.findByClass('nc-sanctuary-cards')!;
    const footerBtn = host.findByClass('nc-sanctuary-leave-btn')!;
    return {
      kind,
      backdrop,
      dialog,
      optionWrap,
      footerBtn,
      optionClass: 'nc-sanctuary-card',
      choices,
      sounds,
      open: (id) => ctrl.update(makeSanctuaryPrompt(id)),
      close: () => ctrl.update(null),
      isOpen: () => ctrl.isOpen(),
      destroy: () => ctrl.destroy(),
    };
  }
  const ctrl = mountEliteTrialModal(host as unknown as HTMLElement, {
    onChoose: (c: EliteTrialChoice) => choices.push(c),
    onUiSound: (sound) => sounds.push(sound),
  });
  const backdrop = host.findByClass('nc-elite-trial-backdrop')!;
  const dialog = host.findByClass('nc-elite-trial-card')!;
  const optionWrap = host.findByClass('nc-elite-trial-options')!;
  const footerBtn = host.findByClass('nc-elite-trial-leave-btn')!;
  return {
    kind,
    backdrop,
    dialog,
    optionWrap,
    footerBtn,
    optionClass: 'nc-elite-trial-option',
    choices,
    sounds,
    open: (id) => ctrl.update(makeEliteTrialView(id)),
    close: () => ctrl.update(null),
    isOpen: () => ctrl.isOpen(),
    destroy: () => ctrl.destroy(),
  };
}

const ALL_MODALS: readonly TargetModalKind[] = ['shrine', 'vault', 'sanctuary', 'eliteTrial'];

let activeDom: InstalledDom | null = null;

afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// Part 1: [R103-1][P1] Safe setDatasetValue + setAttribute Fallback & Anti-Zombie update()
// =============================================================================

describe('R69-B7S [R103-1][P1]: safe dataset writes, setAttribute fallback, and anti-zombie update()', () => {
  it.each(ALL_MODALS)(
    '%s opens cleanly with undefined/null/read-only/throwing .dataset, falls back to setAttribute(data-*), and survives throwing setAttribute',
    (kind) => {
      const modes = [
        { label: 'omitDataset', opts: { omitDataset: true }, expectAttrFallback: true },
        { label: 'nullDataset', opts: { nullDataset: true }, expectAttrFallback: true },
        { label: 'readOnlyDataset', opts: { readOnlyDataset: true }, expectAttrFallback: true },
        { label: 'throwingDataset', opts: { throwingDataset: true }, expectAttrFallback: true },
        {
          label: 'throwingDataset+throwingSetAttribute',
          opts: { throwingDataset: true, throwingSetAttribute: true },
          expectAttrFallback: false,
        },
      ] as const;

      for (const mode of modes) {
        activeDom?.restore();
        activeDom = installFakeDom(mode.opts);
        const modal = mountTargetModal(kind, activeDom.host);

        expect(() => modal.open(`${kind}-${mode.label}`), `${kind}/${mode.label}`).not.toThrow();
        expect(modal.isOpen(), `${kind}/${mode.label}`).toBe(true);
        expect(modal.backdrop.hidden, `${kind}/${mode.label}`).toBe(false);

        const buttons = modal.dialog.findAllByClass(modal.optionClass);
        expect(buttons.length, `${kind}/${mode.label}`).toBe(2);

        if (mode.expectAttrFallback) {
          if (kind === 'vault') {
            expect(buttons[0]!.getAttribute('data-choice')).toBe('plunder');
            expect(buttons[1]!.getAttribute('data-choice')).toBe('skim');
          } else if (kind === 'sanctuary') {
            expect(buttons[0]!.getAttribute('data-choice')).toBe('kindle');
            expect(buttons[1]!.getAttribute('data-choice')).toBe('meditate');
          } else if (kind === 'eliteTrial') {
            expect(buttons[0]!.getAttribute('data-choice')).toBe('accept');
            expect(buttons[1]!.getAttribute('data-choice')).toBe('leave');
          } else {
            expect(modal.dialog.getAttribute('data-offer-source')).toBe('shrine');
            expect(modal.optionWrap.getAttribute('data-count')).toBe('2');
            expect(buttons[0]!.getAttribute('data-option-index')).toBe('0');
            expect(buttons[0]!.getAttribute('data-relic-id')).toBe('relic-a');
          }
        }

        // Shortcuts and clicks remain fully operational
        const res = activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
        expect(res.defaultPrevented).toBe(true);
        expect(modal.choices.length).toBe(1);

        modal.destroy();
        expect(activeDom.windowListeners.length).toBe(0);
      }
    },
  );

  it.each(ALL_MODALS)(
    '%s never becomes an invisible zombie modal hijacking keys when render throws mid-update(), and recovers cleanly on retry with same signature',
    (kind) => {
      activeDom = installFakeDom();
      const modal = mountTargetModal(kind, activeDom.host);

      const origReplace = modal.optionWrap.replaceChildren.bind(modal.optionWrap);
      let failRender = true;
      modal.optionWrap.replaceChildren = (...nodes: FakeElement[]): void => {
        if (failRender) {
          throw new Error('simulated mid-render DOM failure');
        }
        origReplace(...nodes);
      };

      // Initial open fails mid-render -> MUST NOT leave openState=true or poison lastRenderSignature
      expect(() => modal.open('same-id')).toThrow('simulated mid-render DOM failure');
      expect(modal.isOpen()).toBe(false);
      expect(modal.backdrop.hidden).toBe(true);

      // Must NOT hijack keys as an invisible zombie modal!
      for (const evInit of [
        { key: '1', code: 'Digit1' },
        { key: '2', code: 'Digit2' },
        { key: 'Escape', code: 'Escape' },
        { key: 'Tab', code: 'Tab' },
      ]) {
        const res = activeDom.dispatchWindowKeyDown(evInit);
        expect(res.defaultPrevented, `${kind} zombie check ${evInit.key}`).toBe(false);
        expect(res.propagationStopped, `${kind} zombie check ${evInit.key}`).toBe(false);
      }
      expect(modal.choices).toEqual([]);

      // Retry with the EXACT SAME signature once DOM heals -> must NOT short-circuit on poisoned signature
      failRender = false;
      expect(() => modal.open('same-id')).not.toThrow();
      expect(modal.isOpen()).toBe(true);
      expect(modal.backdrop.hidden).toBe(false);
      expect(modal.dialog.findAllByClass(modal.optionClass).length).toBe(2);

      const okRes = activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
      expect(okRes.defaultPrevented).toBe(true);
      expect(modal.choices.length).toBe(1);

      modal.destroy();
      expect(activeDom.windowListeners.length).toBe(0);
    },
  );
});

// =============================================================================
// Part 2: [R103-2][P1] window === null, document === null, & Hostile Proxy Getters
// =============================================================================

describe('R69-B7S [R103-2][P1]: null window/document & isolated try/catch for hostile DOM getters', () => {
  it.each(ALL_MODALS)(
    '%s mounts, updates, closes, and destroys cleanly when globalThis.window === null (both at mount and mid-lifecycle)',
    (kind) => {
      // Phase A: window === null at mount time
      activeDom = installFakeDom();
      Object.defineProperty(globalThis, 'window', {
        value: null,
        configurable: true,
        writable: true,
      });

      const modalA = mountTargetModal(kind, activeDom.host);
      expect(() => modalA.open('win-null-a')).not.toThrow();
      expect(modalA.isOpen()).toBe(true);
      expect(() => modalA.close()).not.toThrow();
      expect(modalA.isOpen()).toBe(false);
      expect(() => modalA.destroy()).not.toThrow();

      // Phase B: valid window at mount time -> window becomes null before keydown / close / destroy
      activeDom.restore();
      activeDom = installFakeDom();
      const modalB = mountTargetModal(kind, activeDom.host);
      modalB.open('win-null-b');
      expect(activeDom.windowListeners.length).toBe(1);

      Object.defineProperty(globalThis, 'window', {
        value: null,
        configurable: true,
        writable: true,
      });

      expect(() => activeDom!.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' })).not.toThrow();
      expect(() => modalB.close()).not.toThrow();
      expect(() => modalB.destroy()).not.toThrow();
      // Listener attached to the original window object MUST be detached cleanly!
      expect(activeDom.windowListeners.length).toBe(0);
    },
  );

  it.each(ALL_MODALS)(
    '%s survives globalThis.document === null during keydown, same-signature update, close, and destroy',
    (kind) => {
      activeDom = installFakeDom();
      const opener = activeDom.doc.createElement('button');
      activeDom.host.appendChild(opener);
      opener.focus();

      const modal = mountTargetModal(kind, activeDom.host);
      modal.open('doc-null');

      Object.defineProperty(globalThis, 'document', {
        value: null,
        configurable: true,
        writable: true,
      });

      expect(() => activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' })).not.toThrow();
      expect(() => activeDom!.dispatchWindowKeyDown({ key: '1', code: 'Digit1' })).not.toThrow();
      expect(() => modal.open('doc-null')).not.toThrow();
      expect(() => modal.close()).not.toThrow();
      expect(() => modal.destroy()).not.toThrow();
      expect(activeDom.windowListeners.length).toBe(0);
    },
  );

  it.each(ALL_MODALS)(
    '%s isolates throwing isConnected, focus, parentNode, parentElement, getComputedStyle, and isEditableEventTarget getters',
    (kind) => {
      activeDom = installFakeDom();

      // 1. Throwing activeElement.focus & parentNode when opening modal
      const hostileFocusActive = new Proxy(
        {},
        {
          get(_target, prop) {
            if (prop === 'focus' || prop === 'parentNode' || prop === 'closest') {
              throw new TypeError(`hostile ${String(prop)} getter`);
            }
            return undefined;
          },
        },
      );
      activeDom.doc.activeElement = hostileFocusActive;

      const modal = mountTargetModal(kind, activeDom.host);
      expect(() => modal.open('hostile-open')).not.toThrow();
      expect(modal.isOpen()).toBe(true);
      modal.close();

      // 2. Throwing isConnected on previouslyFocused element during close/restoreFocus
      const throwingConnectedOpener = activeDom.doc.createElement('button');
      activeDom.host.appendChild(throwingConnectedOpener);
      activeDom.doc.activeElement = throwingConnectedOpener;
      modal.open('hostile-isconnected');
      Object.defineProperty(throwingConnectedOpener, 'isConnected', {
        configurable: true,
        get() {
          throw new TypeError('isConnected getter blocked');
        },
      });
      expect(() => modal.close()).not.toThrow();

      // 3. Re-open and test throwing parentElement (with valid parentNode fallback) + throwing window.getComputedStyle getter
      modal.open('hostile-stacking');
      const siblingBackdrop = activeDom.doc.createElement('div');
      siblingBackdrop.style!.zIndex = '200';
      const siblingDlg = activeDom.doc.createElement('section');
      siblingDlg.setAttribute('role', 'dialog');
      siblingBackdrop.appendChild(siblingDlg);
      activeDom.host.appendChild(siblingBackdrop);

      // parentElement throws on siblingDlg, but parentNode still points to siblingBackdrop (zIndex: 200)
      Object.defineProperty(siblingDlg, 'parentElement', {
        configurable: true,
        get() {
          throw new TypeError('parentElement getter blocked');
        },
      });
      Object.defineProperty(activeDom.winObj, 'getComputedStyle', {
        configurable: true,
        get() {
          throw new TypeError('window.getComputedStyle getter blocked');
        },
      });

      // Because parentElement falls through to parentNode -> siblingBackdrop (z=200), modal MUST yield without throwing!
      modal.backdrop.style!.zIndex = '40';
      let keyRes: KeyDispatchResult = {
        defaultPrevented: false,
        propagationStopped: false,
        immediatePropagationStopped: false,
      };
      expect(() => {
        keyRes = activeDom!.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
      }).not.toThrow();
      expect(keyRes.defaultPrevented).toBe(false);

      // Hide sibling so we can test isEditableEventTarget independent try/catch isolation!
      siblingBackdrop.hidden = true;
      modal.choices.length = 0;

      // 4a. isContentEditable throws, tagName='INPUT' -> MUST detect editable and NOT swallow Escape/1
      const throwingContentEditableInput = {
        get isContentEditable(): boolean {
          throw new TypeError('isContentEditable blocked');
        },
        tagName: 'INPUT',
      } as unknown as EventTarget;
      expect(
        activeDom.dispatchWindowKeyDown({
          key: '1',
          code: 'Digit1',
          target: throwingContentEditableInput,
        }).defaultPrevented,
      ).toBe(false);
      expect(modal.choices).toEqual([]);

      // 4b. isContentEditable & tagName throw, getAttribute('contenteditable') === 'true' -> MUST detect editable
      const throwingTagAttrEditable = {
        get isContentEditable(): boolean {
          throw new TypeError('isContentEditable blocked');
        },
        get tagName(): string {
          throw new TypeError('tagName blocked');
        },
        getAttribute(name: string): string | null {
          return name === 'contenteditable' ? 'true' : null;
        },
      } as unknown as EventTarget;
      expect(
        activeDom.dispatchWindowKeyDown({
          key: '1',
          code: 'Digit1',
          target: throwingTagAttrEditable,
        }).defaultPrevented,
      ).toBe(false);
      expect(modal.choices).toEqual([]);

      // 4c. isContentEditable, tagName, getAttribute all throw, closest() matches editable ancestor -> MUST detect editable
      const throwingClosestEditable = {
        get isContentEditable(): boolean {
          throw new TypeError('isContentEditable blocked');
        },
        get tagName(): string {
          throw new TypeError('tagName blocked');
        },
        getAttribute(): never {
          throw new TypeError('getAttribute blocked');
        },
        closest(selector: string): unknown {
          return selector.includes('contenteditable') ? {} : null;
        },
      } as unknown as EventTarget;
      expect(
        activeDom.dispatchWindowKeyDown({
          key: '1',
          code: 'Digit1',
          target: throwingClosestEditable,
        }).defaultPrevented,
      ).toBe(false);
      expect(modal.choices).toEqual([]);

      // 4d. ALL FOUR editable checks throw -> MUST NOT crash, returns false so modal still handles Escape
      const totallyHostileTarget = new Proxy(
        {},
        {
          get(_t, prop) {
            throw new TypeError(`hostile target.${String(prop)}`);
          },
        },
      ) as unknown as EventTarget;
      let hostileRes: KeyDispatchResult = {
        defaultPrevented: false,
        propagationStopped: false,
        immediatePropagationStopped: false,
      };
      expect(() => {
        hostileRes = activeDom!.dispatchWindowKeyDown({
          key: 'Escape',
          code: 'Escape',
          target: totallyHostileTarget,
        });
      }).not.toThrow();
      expect(hostileRes.defaultPrevented).toBe(true);
      expect(modal.choices.length).toBe(1);

      modal.destroy();
      expect(activeDom.windowListeners.length).toBe(0);
    },
  );
});

// =============================================================================
// Part 3: [R103-3][P1] + [R103-5][P2] LCA Stacking, position:static, Child Priority, & Key Short-Circuit
// =============================================================================

describe('R69-B7S [R103-3][P1] + [R103-5][P2]: LCA stacking, position:static guard, child-dialog priority, and key short-circuit', () => {
  it.each(ALL_MODALS)(
    '%s compares in-container dialogs relative to their LCA (ignoring shared z-index wrapper inside container)',
    (kind) => {
      activeDom = installFakeDom();
      const outerContainer = activeDom.host;
      const sharedWrapper = activeDom.doc.createElement('div');
      sharedWrapper.style!.position = 'relative';
      sharedWrapper.style!.zIndex = '10';
      outerContainer.appendChild(sharedWrapper);

      // Mount modal inside outerContainer, then relocate its backdrop inside sharedWrapper
      const modal = mountTargetModal(kind, outerContainer);
      sharedWrapper.appendChild(modal.backdrop);
      modal.backdrop.style!.position = 'fixed';
      modal.backdrop.style!.zIndex = '40';

      // Append a LATER sibling dialog inside the SAME sharedWrapper with LOWER z-index (20 < 40)
      const lowerLaterBackdrop = activeDom.doc.createElement('div');
      lowerLaterBackdrop.style!.position = 'fixed';
      lowerLaterBackdrop.style!.zIndex = '20';
      const lowerLaterDialog = activeDom.doc.createElement('section');
      lowerLaterDialog.setAttribute('role', 'dialog');
      lowerLaterBackdrop.appendChild(lowerLaterDialog);
      sharedWrapper.appendChild(lowerLaterBackdrop);

      modal.open('lca-shared-wrapper');

      // Because LCA is sharedWrapper, selfZ=40 > otherZ=20 -> modal MUST stay on top and handle Escape!
      const res = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(res.defaultPrevented).toBe(true);
      expect(modal.choices.length).toBe(1);

      modal.destroy();
    },
  );

  it.each(ALL_MODALS)(
    '%s ignores z-index on position:static non-flex/grid elements, honors flex/grid static items, and preserves inline z-index on empty {} computedStyle stubs',
    (kind) => {
      activeDom = installFakeDom();

      // Earlier sibling dialog inside a block wrapper (non-flex/grid)
      const blockParent = activeDom.doc.createElement('div');
      const staticSiblingBackdrop = activeDom.doc.createElement('div');
      staticSiblingBackdrop.style!.zIndex = '999';
      const staticSiblingDlg = activeDom.doc.createElement('section');
      staticSiblingDlg.setAttribute('role', 'dialog');
      staticSiblingBackdrop.appendChild(staticSiblingDlg);
      blockParent.appendChild(staticSiblingBackdrop);
      activeDom.host.appendChild(blockParent);

      const modal = mountTargetModal(kind, activeDom.host);
      modal.backdrop.style!.zIndex = '40';
      modal.open('pos-static-check');

      // Case A: computed position === 'static' and parent display === 'block' -> zIndex 999 ignored!
      let parentDisplay = 'block';
      let stubMode: 'real-static' | 'empty-object' = 'real-static';
      activeDom.winObj.getComputedStyle = (el: unknown): Record<string, string> => {
        if (stubMode === 'empty-object') {
          return {};
        }
        if (el === blockParent) {
          return { display: parentDisplay, visibility: 'visible', position: 'static', zIndex: 'auto' };
        }
        if (el === staticSiblingBackdrop) {
          return { display: 'block', visibility: 'visible', position: 'static', zIndex: '999' };
        }
        if (el === modal.backdrop) {
          return { display: 'flex', visibility: 'visible', position: 'fixed', zIndex: '40' };
        }
        return { display: 'block', visibility: 'visible', position: 'static', zIndex: 'auto' };
      };

      const resBlock = activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
      expect(resBlock.defaultPrevented, `${kind} static non-flex z=999 must be ignored`).toBe(true);
      expect(modal.choices.length).toBe(1);

      // Case B: parent becomes display: 'flex' -> static child IS a flex item, so z=999 DOES create stacking context -> modal yields!
      parentDisplay = 'flex';
      const resFlex = activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
      expect(resFlex.defaultPrevented, `${kind} static flex-item z=999 must take effect`).toBe(false);
      expect(modal.choices.length).toBe(1);

      // Case C: parent becomes display: 'inline-grid' -> static child IS a grid item -> modal yields!
      parentDisplay = 'inline-grid';
      const resGrid = activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
      expect(resGrid.defaultPrevented, `${kind} static grid-item z=999 must take effect`).toBe(false);
      expect(modal.choices.length).toBe(1);

      // Case D: headless stub where getComputedStyle returns empty {} (no position field!) -> MUST NOT falsely ignore inline style.zIndex='999'!
      stubMode = 'empty-object';
      const resEmptyStub = activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
      expect(
        resEmptyStub.defaultPrevented,
        `${kind} empty {} getComputedStyle must NOT ignore inline zIndex`,
      ).toBe(false);
      expect(modal.choices.length).toBe(1);

      // Case E: static non-flex ancestor wrapper with z=5 around our fixed z=60 backdrop must NOT mask z=60 below a sibling z=30!
      const staticWrapper = activeDom.doc.createElement('div');
      staticWrapper.style!.position = 'static';
      staticWrapper.style!.zIndex = '5';
      activeDom.host.appendChild(staticWrapper);
      staticWrapper.appendChild(modal.backdrop);
      modal.backdrop.style!.position = 'fixed';
      modal.backdrop.style!.zIndex = '60';
      staticSiblingBackdrop.style!.position = 'fixed';
      staticSiblingBackdrop.style!.zIndex = '30';
      delete activeDom.winObj.getComputedStyle;

      const resWrapper = activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
      expect(
        resWrapper.defaultPrevented,
        `${kind} static non-flex ancestor wrapper z=5 must NOT cap positioned child z=60`,
      ).toBe(true);
      expect(modal.choices.length).toBe(2);

      modal.destroy();
    },
  );

  it.each(ALL_MODALS)(
    '%s enforces child-dialog priority in both nesting directions (yields to child dialog inside self; takes priority over enclosing parent dialog)',
    (kind) => {
      // Direction 1: childDialog is nested INSIDE our modal's dialog (even with lower zIndex=1 vs self zIndex=100)
      activeDom = installFakeDom();
      const modal1 = mountTargetModal(kind, activeDom.host);
      modal1.backdrop.style!.position = 'fixed';
      modal1.backdrop.style!.zIndex = '100';
      modal1.open('parent-with-child');

      const childDialog = activeDom.doc.createElement('section');
      childDialog.setAttribute('role', 'dialog');
      childDialog.style!.position = 'relative';
      childDialog.style!.zIndex = '1';
      const childBtn = activeDom.doc.createElement('button');
      childDialog.appendChild(childBtn);
      modal1.dialog.appendChild(childDialog);
      childBtn.focus();

      // Parent modal MUST yield to its visible nested childDialog!
      const res1 = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(res1.defaultPrevented, `${kind} must yield to child dialog nested inside self`).toBe(false);
      expect(modal1.choices).toEqual([]);
      modal1.destroy();

      // Direction 2: our modal is mounted INSIDE an enclosing parentDialog (parentDialog z=100, focus on parentBtn)
      activeDom.restore();
      activeDom = installFakeDom();
      const parentDialog = activeDom.doc.createElement('section');
      parentDialog.setAttribute('role', 'dialog');
      parentDialog.style!.position = 'fixed';
      parentDialog.style!.zIndex = '100';
      const parentBtn = activeDom.doc.createElement('button');
      parentDialog.appendChild(parentBtn);
      const innerMountHost = activeDom.doc.createElement('div');
      parentDialog.appendChild(innerMountHost);
      activeDom.host.appendChild(parentDialog);

      parentBtn.focus();

      // Mount our modal inside innerMountHost (so parentDialog is an ancestor outside innerMountHost!)
      const modal2 = mountTargetModal(kind, innerMountHost);
      modal2.open('child-inside-parent');

      // Because our modal is a CHILD of parentDialog (lca === parentDialog), child takes priority:
      // 1) It must NOT yield during open -> focus moves into our modal
      expect(modal2.dialog.contains(activeDom.doc.activeElement)).toBe(true);

      // 2) Even if focus returns to parentBtn, child modal MUST NOT yield to its enclosing parentDialog!
      parentBtn.focus();
      const res2 = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(res2.defaultPrevented, `${kind} child modal must take priority over enclosing parentDialog`).toBe(
        true,
      );
      expect(modal2.choices.length).toBe(1);
      modal2.destroy();
    },
  );

  it.each(ALL_MODALS)(
    '%s [R103-5][P2] checks isHandledModalKey before hasHigherOpenDialog so unrelated keys invoke 0 getComputedStyle and 0 querySelectorAll calls',
    (kind) => {
      activeDom = installFakeDom();
      const modal = mountTargetModal(kind, activeDom.host);
      modal.open('perf-key-shortcircuit');

      // Add a visible sibling dialog so hasHigherOpenDialog would definitely call getComputedStyle if reached
      const siblingBackdrop = activeDom.doc.createElement('div');
      const siblingDlg = activeDom.doc.createElement('section');
      siblingDlg.setAttribute('role', 'dialog');
      siblingBackdrop.appendChild(siblingDlg);
      activeDom.host.appendChild(siblingBackdrop);

      const getComputedStyleSpy = vi.fn(() => ({
        display: 'flex',
        visibility: 'visible',
        position: 'fixed',
        zIndex: 'auto',
      }));
      activeDom.winObj.getComputedStyle = getComputedStyleSpy;
      const qsaSpy = vi.spyOn(activeDom.host, 'querySelectorAll');

      getComputedStyleSpy.mockClear();
      qsaSpy.mockClear();

      const unrelatedKeys = [
        { key: 'w', code: 'KeyW' },
        { key: 'a', code: 'KeyA' },
        { key: 'd', code: 'KeyD' },
        { key: 'j', code: 'KeyJ' },
        { key: ' ', code: 'Space' },
        { key: 'Enter', code: 'Enter' },
        { key: '9', code: 'Digit9' },
        { key: 'F2', code: 'F2' },
        ...(kind === 'shrine' ? [{ key: '3', code: 'Digit3' }] : []),
      ];

      for (const evInit of unrelatedKeys) {
        const res = activeDom.dispatchWindowKeyDown(evInit);
        expect(res.defaultPrevented).toBe(false);
      }

      expect(qsaSpy, `${kind} unrelated keys must trigger 0 querySelectorAll`).toHaveBeenCalledTimes(0);
      expect(
        getComputedStyleSpy,
        `${kind} unrelated keys must trigger 0 getComputedStyle`,
      ).toHaveBeenCalledTimes(0);

      qsaSpy.mockRestore();
      modal.destroy();
    },
  );
});

// =============================================================================
// Part 4: R2 RedTeam Fixes (P1-1 destroy fallback, P1-2 doc.qsa + same-z, P2-1 perf, P2-2 parentElement=null, P2-3 arrow wrap)
// =============================================================================

describe('R69-B7S R2 [P1-1]: destroy() independent dual try/catch removal fallback', () => {
  it.each(ALL_MODALS)(
    '%s falls back to parentNode.removeChild when backdrop.remove is missing (omitRemove), throwing, or no-op, leaving 0 leaked window listeners',
    (kind) => {
      const modes = ['omitRemove', 'throwingRemove', 'noopRemove'] as const;
      for (const mode of modes) {
        activeDom?.restore();
        activeDom = installFakeDom(mode === 'omitRemove' ? { omitRemove: true } : undefined);
        const modal = mountTargetModal(kind, activeDom.host);
        modal.open(`${kind}-${mode}`);

        expect(modal.isOpen(), `${kind}/${mode}`).toBe(true);
        expect(modal.backdrop.hidden, `${kind}/${mode}`).toBe(false);
        expect(modal.backdrop.parentNode, `${kind}/${mode}`).toBe(activeDom.host);
        expect(activeDom.windowListeners.length, `${kind}/${mode}`).toBe(1);

        const removeChildSpy = vi.spyOn(activeDom.host, 'removeChild');
        if (mode === 'throwingRemove') {
          modal.backdrop.remove = (): void => {
            throw new TypeError('backdrop.remove() blocked');
          };
        } else if (mode === 'noopRemove') {
          modal.backdrop.remove = (): void => {
            // Intentionally no-op: leaves backdrop attached to parentNode.
          };
        } else {
          expect(modal.backdrop.remove, `${kind}/${mode}`).toBeUndefined();
        }

        expect(() => modal.destroy(), `${kind}/${mode}`).not.toThrow();
        expect(modal.isOpen(), `${kind}/${mode}`).toBe(false);
        expect(modal.backdrop.hidden, `${kind}/${mode}`).toBe(true);
        expect(modal.backdrop.parentNode, `${kind}/${mode}`).toBeNull();
        expect(activeDom.host.children.includes(modal.backdrop), `${kind}/${mode}`).toBe(false);
        expect(removeChildSpy, `${kind}/${mode}`).toHaveBeenCalledWith(modal.backdrop);
        expect(activeDom.windowListeners.length, `${kind}/${mode}`).toBe(0);
      }
    },
  );
});

describe('R69-B7S R2 [P1-2]: document.querySelectorAll first & same-z cross-container non-deadlock', () => {
  it.each(ALL_MODALS)(
    '%s probes document.querySelectorAll first and yields to unfocused higher-z sibling portals mounted outside container on document.body',
    (kind) => {
      activeDom = installFakeDom({ enableDocQuerySelectorAll: true });

      const modalHost = activeDom.doc.createElement('div');
      const portalHost = activeDom.doc.createElement('div');
      activeDom.host.appendChild(modalHost);
      activeDom.host.appendChild(portalHost);

      const modal = mountTargetModal(kind, modalHost);
      modal.backdrop.style!.position = 'fixed';
      modal.backdrop.style!.zIndex = '40';

      // Mount an UNFOCUSED higher-z portal dialog in a separate sibling container under document.body
      const portalBackdrop = activeDom.doc.createElement('div');
      portalBackdrop.style!.position = 'fixed';
      portalBackdrop.style!.zIndex = '200';
      const portalDialog = activeDom.doc.createElement('section');
      portalDialog.setAttribute('role', 'dialog');
      portalBackdrop.appendChild(portalDialog);
      portalHost.appendChild(portalBackdrop);

      // Keep focus outside both modals (unfocused higher-z portal)
      activeDom.doc.activeElement = null;
      modal.open('portal-unfocused-higher');

      // Because doc.querySelectorAll sees the unfocused z=200 portal, modal MUST NOT steal focus on open!
      expect(modal.dialog.contains(activeDom.doc.activeElement)).toBe(false);

      // Keydown MUST also yield to the unfocused higher-z portal!
      const resBlocked = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(resBlocked.defaultPrevented).toBe(false);
      expect(modal.choices).toEqual([]);

      // Once portal hides, modal immediately handles keys normally!
      portalBackdrop.hidden = true;
      const resOpen = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(resOpen.defaultPrevented).toBe(true);
      expect(modal.choices.length).toBe(1);

      modal.destroy();
      expect(activeDom.windowListeners.length).toBe(0);
    },
  );

  it.each(ALL_MODALS)(
    '%s avoids same-z cross-container open() deadlock (allowSameZEarlierActive=false) in both activeDialogIdx<0 and fallback branches while still yielding on higher-z and on keydown',
    (kind) => {
      // Branch A: activeDialogIdx < 0 (container has querySelectorAll finding self, doc has no querySelectorAll, active dialog is in sibling container)
      activeDom = installFakeDom({ enableDocQuerySelectorAll: false });
      const modalHost = activeDom.doc.createElement('div');
      const portalHost = activeDom.doc.createElement('div');
      activeDom.host.appendChild(modalHost);
      activeDom.host.appendChild(portalHost);

      const portalBackdrop = activeDom.doc.createElement('div');
      portalBackdrop.style!.position = 'fixed';
      portalBackdrop.style!.zIndex = '40';
      const portalDialog = activeDom.doc.createElement('section');
      portalDialog.setAttribute('role', 'dialog');
      const portalBtn = activeDom.doc.createElement('button');
      portalDialog.appendChild(portalBtn);
      portalBackdrop.appendChild(portalDialog);
      portalHost.appendChild(portalBackdrop);

      const modalA = mountTargetModal(kind, modalHost);
      modalA.backdrop.style!.position = 'fixed';
      modalA.backdrop.style!.zIndex = '40';

      // Focus is in same-z cross-container dialog (z=40 === self z=40)
      portalBtn.focus();
      modalA.open('same-z-cross-container-a');

      // open() uses allowSameZEarlierActive=false -> MUST NOT deadlock; focus moves into our modal!
      expect(
        modalA.dialog.contains(activeDom.doc.activeElement),
        `${kind} activeDialogIdx<0 same-z open() must not deadlock`,
      ).toBe(true);

      // If focus returns to same-z cross-container portal while our modal is open, keydown (allowSameZEarlierActive=true) MUST yield!
      portalBtn.focus();
      const keySameZ = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(keySameZ.defaultPrevented).toBe(false);
      expect(modalA.choices).toEqual([]);

      // Strictly higher-z cross-container dialog (z=80 > 40) MUST still block focus steal on open()!
      modalA.close();
      portalBackdrop.style!.zIndex = '80';
      portalBtn.focus();
      modalA.open('higher-z-cross-container-a');
      expect(activeDom.doc.activeElement).toBe(portalBtn);
      modalA.destroy();

      // Branch B: fallback branch (neither doc nor container has querySelectorAll)
      activeDom.restore();
      activeDom = installFakeDom({ enableDocQuerySelectorAll: false });
      const noQsaHost = activeDom.doc.createElement('div');
      (noQsaHost as { querySelectorAll?: unknown }).querySelectorAll = undefined;
      const otherHost = activeDom.doc.createElement('div');
      activeDom.host.appendChild(noQsaHost);
      activeDom.host.appendChild(otherHost);

      const extBackdrop = activeDom.doc.createElement('div');
      extBackdrop.style!.position = 'fixed';
      extBackdrop.style!.zIndex = '40';
      const extDialog = activeDom.doc.createElement('section');
      extDialog.setAttribute('role', 'dialog');
      const extBtn = activeDom.doc.createElement('button');
      extDialog.appendChild(extBtn);
      extBackdrop.appendChild(extDialog);
      otherHost.appendChild(extBackdrop);

      const modalB = mountTargetModal(kind, noQsaHost);
      modalB.backdrop.style!.position = 'fixed';
      modalB.backdrop.style!.zIndex = '40';

      extBtn.focus();
      modalB.open('same-z-fallback-b');
      expect(
        modalB.dialog.contains(activeDom.doc.activeElement),
        `${kind} fallback same-z open() must not deadlock`,
      ).toBe(true);

      extBtn.focus();
      expect(activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' }).defaultPrevented).toBe(
        false,
      );

      modalB.close();
      extBackdrop.style!.zIndex = '90';
      extBtn.focus();
      modalB.open('higher-z-fallback-b');
      expect(activeDom.doc.activeElement).toBe(extBtn);

      modalB.destroy();
      expect(activeDom.windowListeners.length).toBe(0);
    },
  );
});

describe('R69-B7S R2 [P2-1] + [P2-2] + [P2-3]: performance, parentElement=null fallback, and arrow-key wrap', () => {
  it.each(ALL_MODALS)(
    '%s [P2-1] performs single hasHigherOpenDialog scan on open/refresh/close, two-pass visibility skips getComputedStyle on hidden ancestor, and reuses activeDialogCmp',
    (kind) => {
      activeDom = installFakeDom({ enableDocQuerySelectorAll: true });
      const modal = mountTargetModal(kind, activeDom.host);
      const docQsaSpy = vi.spyOn(activeDom.doc, 'querySelectorAll');

      // 1. Solo open() MUST scan dialogs only ONCE (0 duplicate post-render scan)
      docQsaSpy.mockClear();
      modal.open('perf-solo-1');
      expect(docQsaSpy, `${kind} solo open() single dialog scan`).toHaveBeenCalledTimes(1);

      // 2. Same-signature no-op update MUST scan dialogs 0 times
      docQsaSpy.mockClear();
      modal.open('perf-solo-1');
      expect(docQsaSpy, `${kind} same-signature refresh 0 scans`).toHaveBeenCalledTimes(0);

      // 3. Changed-signature refresh while open MUST scan dialogs only ONCE (before DOM writes)
      docQsaSpy.mockClear();
      modal.open('perf-solo-2');
      expect(docQsaSpy, `${kind} changed-signature refresh single scan`).toHaveBeenCalledTimes(1);

      // 4. Close MUST scan dialogs only ONCE (0 duplicate post-hide scan)
      docQsaSpy.mockClear();
      modal.close();
      expect(docQsaSpy, `${kind} close() single scan`).toHaveBeenCalledTimes(1);

      // 5. Two-pass isElementVisible: ancestor with inline display:none avoids premature getComputedStyle on child dialog
      modal.open('perf-hidden-ancestor');
      const hiddenAncestor = activeDom.doc.createElement('div');
      hiddenAncestor.style!.display = 'none';
      const hiddenSiblingDlg = activeDom.doc.createElement('section');
      hiddenSiblingDlg.setAttribute('role', 'dialog');
      hiddenAncestor.appendChild(hiddenSiblingDlg);
      activeDom.host.appendChild(hiddenAncestor);

      const computedSpy = vi.fn(() => ({
        display: 'flex',
        visibility: 'visible',
        position: 'fixed',
        zIndex: 'auto',
      }));
      activeDom.winObj.getComputedStyle = computedSpy;
      computedSpy.mockClear();

      const resHidden = activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
      expect(resHidden.defaultPrevented).toBe(true);
      expect(
        computedSpy,
        `${kind} hidden ancestor via inline display:none must trigger 0 getComputedStyle`,
      ).toHaveBeenCalledTimes(0);

      // 6. activeDialogIdx >= 0 reuses activeDialogCmp computed during loop (no duplicate visibility + compare pass)
      hiddenAncestor.remove?.();
      const earlierBackdrop = activeDom.doc.createElement('div');
      earlierBackdrop.style!.position = 'fixed';
      const earlierDlg = activeDom.doc.createElement('section');
      earlierDlg.setAttribute('role', 'dialog');
      const earlierBtn = activeDom.doc.createElement('button');
      earlierDlg.appendChild(earlierBtn);
      earlierBackdrop.appendChild(earlierDlg);
      // Insert earlierBackdrop BEFORE modal.backdrop so activeDialogIdx < selfIdx
      activeDom.host.children.unshift(earlierBackdrop);
      earlierBackdrop.parentNode = activeDom.host;
      earlierBackdrop.parentElement = activeDom.host;

      modal.backdrop.style!.position = 'fixed';
      modal.backdrop.style!.zIndex = '40';
      earlierBackdrop.style!.zIndex = '40';
      earlierBtn.focus();

      let earlierDlgComputedCalls = 0;
      activeDom.winObj.getComputedStyle = (el: unknown): Record<string, string> => {
        if (el === earlierDlg) {
          earlierDlgComputedCalls += 1;
        }
        return { display: 'flex', visibility: 'visible', position: 'fixed', zIndex: 'auto' };
      };

      const resYield = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(resYield.defaultPrevented).toBe(false);
      // Once in isElementVisible(earlierDlg) + once in getEffectiveZIndex(earlierDlg) = 2 (NOT 4 from re-running!)
      expect(
        earlierDlgComputedCalls,
        `${kind} activeDialogIdx>=0 must reuse activeDialogCmp without re-running visibility+compare`,
      ).toBeLessThanOrEqual(2);

      modal.destroy();
      expect(activeDom.windowListeners.length).toBe(0);
    },
  );

  it.each(ALL_MODALS)(
    '%s [P2-2] getNextParent falls through to parentNode when parentElement is null on minimal stubs',
    (kind) => {
      activeDom = installFakeDom();
      const modal = mountTargetModal(kind, activeDom.host);
      modal.backdrop.style!.position = 'fixed';
      modal.backdrop.style!.zIndex = '40';
      modal.open('parent-el-null');

      const highWrapper = activeDom.doc.createElement('div');
      highWrapper.style!.position = 'fixed';
      highWrapper.style!.zIndex = '200';
      const stubDlg = activeDom.doc.createElement('section');
      stubDlg.setAttribute('role', 'dialog');
      highWrapper.appendChild(stubDlg);
      activeDom.host.appendChild(highWrapper);

      // Minimal stub: parentElement is explicitly null, while parentNode points to highWrapper (z=200)
      stubDlg.parentElement = null;

      // Modal MUST walk through parentNode to highWrapper (z=200 > 40) and yield!
      const resYield = activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
      expect(resYield.defaultPrevented, `${kind} must see parentNode z=200 when parentElement=null`).toBe(
        false,
      );
      expect(modal.choices).toEqual([]);

      // Hide highWrapper via inline display:none (and disable closest so walk must rely on getNextParent)
      highWrapper.style!.display = 'none';
      (stubDlg as { closest?: unknown }).closest = undefined;

      // Modal MUST walk through parentNode to hidden highWrapper and NOT yield!
      const resVisible = activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
      expect(
        resVisible.defaultPrevented,
        `${kind} must see parentNode display:none when parentElement=null`,
      ).toBe(true);
      expect(modal.choices.length).toBe(1);

      modal.destroy();
      expect(activeDom.windowListeners.length).toBe(0);
    },
  );

  it.each(['eliteTrial', 'sanctuary', 'vault'] as const)(
    '%s [P2-3] wraps ArrowUp/ArrowLeft from dialog to last focusable, ArrowDown/ArrowRight to first, and focuses dialog when 0 focusables',
    (kind) => {
      activeDom = installFakeDom();
      const modal = mountTargetModal(kind, activeDom.host);
      modal.open('arrow-wrap');

      const optionBtns = modal.dialog.findAllByClass(modal.optionClass);
      expect(optionBtns.length).toBe(2);

      // Focus dialog itself (curIdx === -1) -> ArrowUp wraps to LAST focusable (footerBtn)
      modal.dialog.focus();
      modal.sounds.length = 0;
      const resUp = activeDom.dispatchWindowKeyDown({ key: 'ArrowUp', code: 'ArrowUp' });
      expect(resUp.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(modal.footerBtn);
      expect(modal.sounds).toEqual(['focus']);

      // Focus dialog itself (curIdx === -1) -> ArrowLeft wraps to LAST focusable (footerBtn)
      modal.dialog.focus();
      const resLeft = activeDom.dispatchWindowKeyDown({ key: 'ArrowLeft', code: 'ArrowLeft' });
      expect(resLeft.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(modal.footerBtn);

      // Focus dialog itself (curIdx === -1) -> ArrowDown lands on FIRST focusable (optionBtns[0])
      modal.dialog.focus();
      const resDown = activeDom.dispatchWindowKeyDown({ key: 'ArrowDown', code: 'ArrowDown' });
      expect(resDown.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(optionBtns[0]);

      // When focusables.length === 0, Arrow keys call focusElementSafely(dialog)
      for (const btn of optionBtns) {
        btn.disabled = true;
      }
      modal.footerBtn.disabled = true;
      activeDom.doc.activeElement = null;

      const resEmpty = activeDom.dispatchWindowKeyDown({ key: 'ArrowUp', code: 'ArrowUp' });
      expect(resEmpty.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(modal.dialog);

      modal.destroy();
      expect(activeDom.windowListeners.length).toBe(0);
    },
  );
});

// =============================================================================
// Part 5: Static Hygiene & Hard Redlines Across All 4 Target Modals + This Test
// =============================================================================

describe('R69-B7S Part 5: static hygiene & hard redline conservation', () => {
  const TARGET_FILES = [
    'src/ui/vaultOfferModal.ts',
    'src/ui/sanctuaryModal.ts',
    'src/ui/eliteTrialModal.ts',
    'src/ui/shrineOfferModal.ts',
  ] as const;

  it.each(TARGET_FILES)('%s satisfies all R103 hardening invariants and hard redlines', (relPath) => {
    const src = fs.readFileSync(path.resolve(__dirname, '..', relPath), 'utf8');

    // No bare `.dataset.<key> =` writes
    expect(src).not.toMatch(/\.dataset\.[a-zA-Z_$][\w$]*\s*=/);
    // Safe setDatasetValue with setAttribute fallback
    expect(src).toContain('function setDatasetValue(');
    expect(src).toContain('setAttribute');
    // No unguarded `window` / `document` nullability leaks
    expect(src).toContain('window !== null');
    expect(src).toContain('document !== null');
    // isHandledModalKey short-circuit before hasHigherOpenDialog
    expect(src).toContain('isHandledModalKey');
    // Hard redlines
    expect(src).not.toMatch(/:\s*any\b|\bas\s+any\b|<any>/);
    expect(src).not.toContain('@ts-ignore');
    expect(src).not.toContain('eslint-disable');
    expect(src).not.toContain('innerHTML');
    expect(src).not.toContain('Math.random');
    expect(src).not.toContain('JSON.stringify');
    expect(src).not.toContain('instanceof HTMLElement');
    expect(findForbiddenTerm(src)).toBeNull();
  });

  it('this test file satisfies zero-forbidden-term and zero-any hygiene', () => {
    const src = fs.readFileSync(path.resolve(__dirname, 'r69-b7s-modals-r103-hardening.test.ts'), 'utf8');
    expect(findForbiddenTerm(src)).toBeNull();
    expect(src).not.toMatch(/:\s*any\b|\bas\s+any\b/);
  });
});
