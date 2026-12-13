import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { createDefaultMetaProgress, summarizeMetaChronicle } from '../src/save/storage';
import {
  mountAltarOfferModal,
  type AltarOfferModalView,
} from '../src/ui/altarOfferModal';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import { buildBaseCampView } from '../src/ui/baseCampView';
import { mountChronicleModal } from '../src/ui/chronicleModal';
import { mountCodexModal } from '../src/ui/codexModal';
import {
  hasHigherVisibleDialog,
  isVisibleConnectedEditable,
} from '../src/ui/dialogLayering';
import {
  mountEliteTrialModal,
  type EliteTrialModalView,
} from '../src/ui/eliteTrialModal';
import {
  mountPactReplaceModal,
  type PactReplaceRequest,
} from '../src/ui/pactReplaceModal';
import { mountSanctuaryModal } from '../src/ui/sanctuaryModal';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import { mountVaultOfferModal } from '../src/ui/vaultOfferModal';
import type {
  CodexEntryView,
  CodexView,
  SanctuaryPromptView,
  SettlementView,
  ShrineOfferView,
  UnitView,
  VaultPromptView,
} from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM Harness (capture-phase window keydown + dialog queries)
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public value = '';
  public placeholder = '';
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
  private _text = '';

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

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(value: string) {
    this._text = value;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public get parentElement(): FakeElement | null {
    return this.parentNode;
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
    if (child.parentNode !== null) child.parentNode.removeChild(child);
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
    for (const c of [...this.children]) this.removeChild(c);
    this._text = '';
    for (const n of nodes) this.appendChild(n);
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
      (e) => e.type === type && e.listener === listener && e.capture === cap,
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public focus(): void {
    if (activeDoc) activeDoc.activeElement = this;
  }

  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) activeDoc.activeElement = null;
  }

  public select(): void {}

  public getClientRects(): readonly object[] {
    return this.hidden || this.closest('[hidden]') !== null ? [] : [{}];
  }

  public getContext(): CanvasRenderingContext2D | null {
    return activeCanvasCtx;
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  public matches(selector: string): boolean {
    const sel = selector.trim();
    if (sel === '[role="dialog"]') return this.getAttribute('role') === 'dialog';
    if (sel === '[hidden]') return this.hidden === true;
    if (sel === 'button[data-slot-index]') {
      return this.tagName === 'BUTTON' && this.dataset.slotIndex !== undefined;
    }
    if (sel === 'button:not([disabled])') return this.tagName === 'BUTTON' && !this.disabled;
    if (sel === 'input:not([disabled])') return this.tagName === 'INPUT' && !this.disabled;
    if (sel === 'select:not([disabled])') return this.tagName === 'SELECT' && !this.disabled;
    if (sel === 'textarea:not([disabled])') return this.tagName === 'TEXTAREA' && !this.disabled;
    if (sel === '[tabindex]:not([tabindex="-1"])') return this.tabIndex >= 0;
    if (sel === '[href]') return this.getAttribute('href') !== null;
    if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
    return this.tagName === sel.toUpperCase();
  }

  public querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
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
}

interface KeyDispatchResult {
  readonly defaultPrevented: boolean;
  readonly propagationStopped: boolean;
  readonly immediatePropagationStopped: boolean;
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly doc: {
    activeElement: FakeElement | null;
    createElement: (tag: string) => FakeElement;
    querySelectorAll: (selector: string) => FakeElement[];
  };
  readonly dispatchWindowKeyDown: (partial: Partial<KeyboardEvent>) => KeyDispatchResult;
  readonly restore: () => void;
}

const DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;
let activeDom: InstalledDom | null = null;
let activeCanvasCtx: CanvasRenderingContext2D | null = null;

function createNoopCanvasCtx(): CanvasRenderingContext2D {
  const noop = (): void => {};
  return new Proxy(
    {
      fillStyle: '',
      strokeStyle: '',
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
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

function installFakeDom(options?: { readonly withCanvasCtx?: boolean }): InstalledDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
  activeHost = host;
  activeCanvasCtx = options?.withCanvasCtx ? createNoopCanvasCtx() : null;
  const windowListeners: ListenerEntry[] = [];

  const doc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return new FakeElement(tag);
    },
    querySelectorAll(selector: string): FakeElement[] {
      return host.querySelectorAll(selector);
    },
  };
  activeDoc = doc;

  const win = {
    devicePixelRatio: 1,
    addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      const cap = Boolean(capture);
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === cap,
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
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
    dispatchWindowKeyDown(partial: Partial<KeyboardEvent>): KeyDispatchResult {
      let prevented = Boolean(partial.defaultPrevented);
      let stopped = false;
      let immediateStopped = false;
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
        },
      };
      for (const entry of [...windowListeners]) {
        if (immediateStopped) break;
        if (entry.type === 'keydown') entry.listener(ev);
      }
      return {
        defaultPrevented: prevented,
        propagationStopped: stopped,
        immediatePropagationStopped: immediateStopped,
      };
    },
    restore() {
      activeHost = null;
      activeDoc = null;
      activeCanvasCtx = null;
      for (const key of DOM_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// Fixture Builders
// =============================================================================

function makeUnit(overrides: Partial<UnitView> & { readonly name: string }): UnitView {
  return {
    instanceId: overrides.instanceId ?? `u_${overrides.name}`,
    speciesId: overrides.speciesId ?? 'moss_gnawer',
    name: overrides.name,
    clan: overrides.clan ?? 'corrode',
    element: overrides.element ?? 'wood',
    side: overrides.side ?? 'ally',
    row: overrides.row ?? 'front',
    isActive: overrides.isActive ?? false,
    isBoss: overrides.isBoss ?? false,
    hp: overrides.hp ?? 60,
    maxHp: overrides.maxHp ?? 80,
    shield: overrides.shield ?? 0,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 0,
    charge: overrides.charge ?? 1,
    maxCharge: overrides.maxCharge ?? 4,
    spd: overrides.spd ?? 12,
    statuses: overrides.statuses ?? [],
    affixes: overrides.affixes ?? [],
  };
}

function makePactReplaceRequest(): PactReplaceRequest {
  return {
    targetIndex: 0,
    targetName: '烛烬兽',
    targetSpeciesId: 'cinder_fox',
    targetClan: 'ember',
    targetElement: 'fire',
    chancePct: 68,
    recommendedSlotIndex: 1,
    slots: [
      {
        slotIndex: 0,
        unit: makeUnit({ name: '苔蚀兽', hp: 70, maxHp: 80, isActive: true }),
        isLivingActive: true,
        isRecommended: false,
      },
      {
        slotIndex: 1,
        unit: makeUnit({ name: '檐鸣兽', hp: 42, maxHp: 72, clan: 'echo', element: 'water' }),
        isLivingActive: false,
        isRecommended: true,
      },
      {
        slotIndex: 2,
        unit: makeUnit({ name: '石印兽', hp: 80, maxHp: 90, clan: 'seal', element: 'earth' }),
        isLivingActive: false,
        isRecommended: false,
      },
    ],
  };
}

function makeShrineOffer(): ShrineOfferView {
  return {
    shrineId: 'shrine_f1_0',
    source: 'shrine',
    options: [
      {
        id: 'relic_a',
        name: '青铜鸣钟',
        category: 'combat',
        upside: '首回合充能 +1',
        downside: '初始护盾 -2',
        charges: null,
        active: false,
      },
      {
        id: 'relic_b',
        name: '残灯油盏',
        category: 'dungeon',
        upside: '视野半径 +1',
        downside: '敌意增幅 +2',
        charges: null,
        active: false,
      },
    ],
  };
}

function makeSanctuaryPrompt(overrides?: Partial<SanctuaryPromptView>): SanctuaryPromptView {
  return {
    sanctuaryId: 'sanctuary_f2_0',
    floor: 2,
    floorHostility: 18,
    livingCount: 2,
    faintedCount: 1,
    partyCount: 3,
    kindleLivingHealPct: 50,
    kindleRevivePct: 35,
    kindleHostilityDelta: 12,
    kindleTotalHeal: 75,
    meditateHostilityRelief: 15,
    meditateActualHostilityDelta: -15,
    meditateLivingHealPct: 20,
    meditateTotalHeal: 24,
    meditateChargeGain: 2,
    ...overrides,
  };
}

function makeVaultPrompt(overrides?: Partial<VaultPromptView>): VaultPromptView {
  return {
    vaultId: 'vault_f2_0',
    floor: 2,
    floorHostility: 14,
    plunderHostilityAfter: 26,
    alertRadius: 5,
    nearbyAlertableCount: 2,
    hasUnownedHighTierRelic: false,
    hasUnownedCommonRelic: false,
    plunderFallbackTotalHeal: 42,
    skimFallbackHeal: 18,
    ...overrides,
  };
}

function makeAltarOffer(overrides?: Partial<AltarOfferModalView>): AltarOfferModalView {
  return {
    altarId: 'altar_f2_0',
    floor: 2,
    kind: 'vitality_pact',
    hpCostPct: 20,
    livingCount: 2,
    totalHpSacrificed: 30,
    anyClampedToOneHp: false,
    memberPreviews: [
      { name: '苔蚀兽', currentHp: 75, maxHp: 75, hpLoss: 15, hpAfter: 60 },
      { name: '檐鸣兽', currentHp: 75, maxHp: 75, hpLoss: 15, hpAfter: 60 },
    ],
    blessingHeadline: '存活全队最大气血 +15% 且攻击 +2',
    blessingDetail: '立契后立即按新增气血上限的一半回复气血。',
    fallbackNote: null,
    ...overrides,
  };
}

function makeEliteTrial(overrides?: Partial<EliteTrialModalView>): EliteTrialModalView {
  return {
    eliteTrialId: 'elite_trial_f2_0',
    floor: 2,
    kind: 'iron_gauntlet',
    rewardKind: 'rare_relic',
    floorHostility: 12,
    enemyPreviewNames: ['苔蚀兽', '石印兽'],
    ...overrides,
  };
}

const NOT_INTERCEPTED: KeyDispatchResult = {
  defaultPrevented: false,
  propagationStopped: false,
  immediatePropagationStopped: false,
};

// =============================================================================
// Bug #3 [P1]: pactReplaceModal capture-phase keyboard guards
// =============================================================================

describe('Audit Bug #3 [P1]: pactReplaceModal capture-phase keyboard guards', () => {
  it('defers to a later-mounted visible [role="dialog"] without firing callbacks or intercepting Digit1/Enter/Escape/KeyP/Digit0/ArrowRight, and resumes once closed', () => {
    activeDom = installFakeDom();
    const onSelectSlot = vi.fn();
    const onCancel = vi.fn();
    const modal = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot,
      onCancel,
    });
    modal.open(makePactReplaceRequest());

    // Simulate a higher modal (e.g. codexModal / chronicleModal) mounted later in DOM
    const higherBackdrop = new FakeElement('div');
    const higherDialog = new FakeElement('section');
    higherDialog.setAttribute('role', 'dialog');
    const higherCloseBtn = new FakeElement('button');
    higherDialog.appendChild(higherCloseBtn);
    higherBackdrop.appendChild(higherDialog);
    activeDom.host.appendChild(higherBackdrop);

    // Even before focus moves into higherDialog, DOM sibling visibility must block pactReplaceModal
    for (const ev of [
      { code: 'Digit1', key: '1' },
      { code: 'Digit2', key: '2' },
      { code: 'Digit0', key: '0' },
      { code: 'KeyP', key: 'p' },
      { code: 'Enter', key: 'Enter' },
      { code: 'Escape', key: 'Escape' },
      { code: 'ArrowRight', key: 'ArrowRight' },
    ]) {
      expect(activeDom.dispatchWindowKeyDown(ev), `sibling open ${ev.code}`).toEqual(
        NOT_INTERCEPTED,
      );
    }

    // With focus inside higherDialog as well
    higherCloseBtn.focus();
    for (const ev of [
      { code: 'Digit1', key: '1' },
      { code: 'Enter', key: 'Enter' },
      { code: 'Escape', key: 'Escape' },
    ]) {
      expect(activeDom.dispatchWindowKeyDown(ev), `focused higher ${ev.code}`).toEqual(
        NOT_INTERCEPTED,
      );
    }

    expect(onSelectSlot).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    expect(modal.isOpen()).toBe(true);

    // Closing the higher dialog restores normal hotkey handling
    higherBackdrop.hidden = true;
    const res = activeDom.dispatchWindowKeyDown({ code: 'Digit2', key: '2' });
    expect(res.defaultPrevented).toBe(true);
    expect(onSelectSlot).toHaveBeenCalledTimes(1);
    expect(onSelectSlot).toHaveBeenCalledWith(0, 1);

    // Re-open and verify Escape also works cleanly
    modal.open(makePactReplaceRequest());
    const escRes = activeDom.dispatchWindowKeyDown({ code: 'Escape', key: 'Escape' });
    expect(escRes.defaultPrevented).toBe(true);
    expect(onCancel).toHaveBeenCalledTimes(1);

    modal.destroy();
  });

  it('ignores Digit1/Enter/Escape without intercepting when <textarea>/<input>/<select>/contentEditable is focused or event.target', () => {
    activeDom = installFakeDom();
    const onSelectSlot = vi.fn();
    const onCancel = vi.fn();
    const modal = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot,
      onCancel,
    });
    modal.open(makePactReplaceRequest());

    const textarea = new FakeElement('textarea');
    activeDom.host.appendChild(textarea);
    textarea.focus();

    // Both with event.target === textarea AND with target omitted while textarea is activeElement
    for (const ev of [
      { code: 'Digit1', key: '1', target: textarea as unknown as EventTarget },
      { code: 'Enter', key: 'Enter', target: textarea as unknown as EventTarget },
      { code: 'Escape', key: 'Escape', target: textarea as unknown as EventTarget },
      { code: 'Digit1', key: '1' },
      { code: 'Enter', key: 'Enter' },
      { code: 'Escape', key: 'Escape' },
    ]) {
      expect(activeDom.dispatchWindowKeyDown(ev), `textarea ${ev.code}`).toEqual(NOT_INTERCEPTED);
    }

    textarea.blur();

    // Also guard connected <input>, <select>, and contentEditable targets directly
    const input = new FakeElement('input');
    const select = new FakeElement('select');
    const editableDiv = new FakeElement('div');
    editableDiv.isContentEditable = true;
    activeDom.host.appendChild(input);
    activeDom.host.appendChild(select);
    activeDom.host.appendChild(editableDiv);

    for (const targetEl of [input, select, editableDiv]) {
      for (const ev of [
        { code: 'Digit2', key: '2', target: targetEl as unknown as EventTarget },
        { code: 'Enter', key: 'Enter', target: targetEl as unknown as EventTarget },
        { code: 'Escape', key: 'Escape', target: targetEl as unknown as EventTarget },
      ]) {
        expect(
          activeDom.dispatchWindowKeyDown(ev),
          `${targetEl.tagName} ${ev.code}`,
        ).toEqual(NOT_INTERCEPTED);
      }
    }
    input.remove();
    select.remove();
    editableDiv.remove();

    expect(onSelectSlot).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    expect(modal.isOpen()).toBe(true);

    modal.destroy();
  });

  it('ignores IME composition keydown (key === "Process" and isComposing === true) for Digit1/Enter/Escape without intercepting', () => {
    activeDom = installFakeDom();
    const onSelectSlot = vi.fn();
    const onCancel = vi.fn();
    const modal = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot,
      onCancel,
    });
    modal.open(makePactReplaceRequest());

    for (const ev of [
      { key: 'Process', code: 'Digit1', isComposing: false },
      { key: '1', code: 'Digit1', isComposing: true },
      { key: 'Process', code: 'Digit2', isComposing: false },
      { key: '2', code: 'Digit2', isComposing: true },
      { key: 'Process', code: 'Enter', isComposing: false },
      { key: 'Enter', code: 'Enter', isComposing: true },
      { key: 'Process', code: 'Escape', isComposing: false },
      { key: 'Escape', code: 'Escape', isComposing: true },
    ]) {
      expect(
        activeDom.dispatchWindowKeyDown(ev),
        `IME key=${ev.key} code=${ev.code} composing=${String(ev.isComposing)}`,
      ).toEqual(NOT_INTERCEPTED);
    }

    expect(onSelectSlot).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    expect(modal.isOpen()).toBe(true);

    modal.destroy();
  });
});

// =============================================================================
// Bug #4a [P1]: update(undefined) & malformed array guards across 5 modals
// =============================================================================

describe('Audit Bug #4a [P1]: 5 exploration/reward modals safely hide on update(undefined) without TypeError', () => {
  it('shrineOfferModal: update(undefined) and non-array offer.options do not throw and safely hide', () => {
    activeDom = installFakeDom();
    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });
    const backdrop = activeDom.host.findByClass('nc-shrine-backdrop')!;

    modal.update(makeShrineOffer());
    expect(modal.isOpen()).toBe(true);
    expect(backdrop.hidden).toBe(false);

    expect(() => modal.update(undefined as unknown as null)).not.toThrow();
    expect(modal.isOpen()).toBe(false);
    expect(backdrop.hidden).toBe(true);

    modal.update(makeShrineOffer());
    expect(() =>
      modal.update({
        shrineId: 'shrine_malformed',
        options: null as unknown as ShrineOfferView['options'],
      }),
    ).not.toThrow();
    expect(modal.isOpen()).toBe(false);
    expect(backdrop.hidden).toBe(true);

    modal.destroy();
  });

  it('sanctuaryModal: update(undefined) does not throw and safely hides', () => {
    activeDom = installFakeDom();
    const modal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    const backdrop = activeDom.host.findByClass('nc-sanctuary-backdrop')!;

    modal.update(makeSanctuaryPrompt());
    expect(modal.isOpen()).toBe(true);
    expect(backdrop.hidden).toBe(false);

    expect(() => modal.update(undefined as unknown as null)).not.toThrow();
    expect(modal.isOpen()).toBe(false);
    expect(backdrop.hidden).toBe(true);

    modal.destroy();
  });

  it('vaultOfferModal: update(undefined) does not throw and safely hides', () => {
    activeDom = installFakeDom();
    const modal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    const backdrop = activeDom.host.findByClass('nc-vault-backdrop')!;

    modal.update(makeVaultPrompt());
    expect(modal.isOpen()).toBe(true);
    expect(backdrop.hidden).toBe(false);

    expect(() => modal.update(undefined as unknown as null)).not.toThrow();
    expect(modal.isOpen()).toBe(false);
    expect(backdrop.hidden).toBe(true);

    modal.destroy();
  });

  it('altarOfferModal: update(undefined) does not throw and safely hides (and tolerates non-array memberPreviews)', () => {
    activeDom = installFakeDom();
    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    const backdrop = activeDom.host.findByClass('nc-altar-backdrop')!;

    expect(() =>
      modal.update(
        makeAltarOffer({
          memberPreviews: null as unknown as AltarOfferModalView['memberPreviews'],
        }),
      ),
    ).not.toThrow();
    expect(modal.isOpen()).toBe(true);
    expect(backdrop.hidden).toBe(false);

    expect(() => modal.update(undefined as unknown as null)).not.toThrow();
    expect(modal.isOpen()).toBe(false);
    expect(backdrop.hidden).toBe(true);

    modal.destroy();
  });

  it('eliteTrialModal: update(undefined) does not throw and safely hides (and tolerates non-array enemyPreviewNames)', () => {
    activeDom = installFakeDom();
    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    const backdrop = activeDom.host.findByClass('nc-elite-trial-backdrop')!;

    expect(() =>
      modal.update(
        makeEliteTrial({
          enemyPreviewNames: 'bad' as unknown as readonly string[],
        }),
      ),
    ).not.toThrow();
    expect(modal.isOpen()).toBe(true);
    expect(backdrop.hidden).toBe(false);

    expect(() => modal.update(undefined as unknown as null)).not.toThrow();
    expect(modal.isOpen()).toBe(false);
    expect(backdrop.hidden).toBe(true);

    modal.destroy();
  });
});

// =============================================================================
// Bug #4b [P1]: NaN / Infinity sanitization in sanctuaryModal & vaultOfferModal
// =============================================================================

describe('Audit Bug #4b [P1]: sanctuaryModal & vaultOfferModal never leak NaN or Infinity into DOM textContent', () => {
  it('sanctuaryModal sanitizes NaN / Infinity / -Infinity across all numeric fields and preserves signed meditateActualHostilityDelta', () => {
    activeDom = installFakeDom();
    const modal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });

    for (const [idx, bad] of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY].entries()) {
      modal.update(
        makeSanctuaryPrompt({
          sanctuaryId: `sanctuary_bad_${idx}`,
          floor: bad,
          floorHostility: bad,
          livingCount: bad,
          faintedCount: bad,
          partyCount: bad,
          kindleLivingHealPct: bad,
          kindleRevivePct: bad,
          kindleHostilityDelta: bad,
          kindleTotalHeal: bad,
          meditateHostilityRelief: bad,
          meditateActualHostilityDelta: bad,
          meditateLivingHealPct: bad,
          meditateTotalHeal: bad,
          meditateChargeGain: bad,
        }),
      );
      const text = activeDom.host.textContent;
      expect(text, `sanctuary bad=${String(bad)} leaked NaN`).not.toContain('NaN');
      expect(text, `sanctuary bad=${String(bad)} leaked Infinity`).not.toContain('Infinity');
    }

    // Valid negative meditateActualHostilityDelta must still render as hostility reduction (-15)
    modal.update(makeSanctuaryPrompt({ sanctuaryId: 'sanctuary_valid', meditateActualHostilityDelta: -15 }));
    expect(activeDom.host.textContent).toContain('本层敌意 -15');

    modal.destroy();
  });

  it('vaultOfferModal sanitizes NaN / Infinity / -Infinity across all display and derived numeric fields', () => {
    activeDom = installFakeDom();
    const modal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });

    const cases: readonly VaultPromptView[] = [
      // All non-finite with nearbyAlertableCount > 0 so alertRadius / walkLimit / hostilityNote branches all execute
      makeVaultPrompt({
        vaultId: 'vault_nan_nearby',
        floor: Number.NaN,
        floorHostility: Number.NaN,
        plunderHostilityAfter: Number.NaN,
        alertRadius: Number.NaN,
        nearbyAlertableCount: 2,
        plunderFallbackTotalHeal: Number.NaN,
        skimFallbackHeal: Number.NaN,
      }),
      // Positive Infinity across all numeric fields including nearbyAlertableCount
      makeVaultPrompt({
        vaultId: 'vault_pos_inf',
        floor: Number.POSITIVE_INFINITY,
        floorHostility: Number.POSITIVE_INFINITY,
        plunderHostilityAfter: Number.POSITIVE_INFINITY,
        alertRadius: Number.POSITIVE_INFINITY,
        nearbyAlertableCount: Number.POSITIVE_INFINITY,
        plunderFallbackTotalHeal: Number.POSITIVE_INFINITY,
        skimFallbackHeal: Number.POSITIVE_INFINITY,
      }),
      // Negative Infinity with positive nearbyAlertableCount so every numeric branch is exercised
      makeVaultPrompt({
        vaultId: 'vault_neg_inf',
        floor: Number.NEGATIVE_INFINITY,
        floorHostility: Number.NEGATIVE_INFINITY,
        plunderHostilityAfter: Number.NEGATIVE_INFINITY,
        alertRadius: Number.NEGATIVE_INFINITY,
        nearbyAlertableCount: 1,
        plunderFallbackTotalHeal: Number.NEGATIVE_INFINITY,
        skimFallbackHeal: Number.NEGATIVE_INFINITY,
      }),
    ];

    for (const prompt of cases) {
      modal.update(prompt);
      const text = activeDom.host.textContent;
      expect(text, `${prompt.vaultId} leaked NaN`).not.toContain('NaN');
      expect(text, `${prompt.vaultId} leaked Infinity`).not.toContain('Infinity');
    }

    modal.destroy();
  });
});

// =============================================================================
// Bug #4c [P1]: IME composition guards across 4 exploration/reward modals
// =============================================================================

describe('Audit Bug #4c [P1]: 4 exploration/reward modals ignore IME Process and isComposing keydown', () => {
  it('shrineOfferModal ignores IME key === "Process" and isComposing === true without firing callbacks or intercepting', () => {
    activeDom = installFakeDom();
    const onPick = vi.fn();
    const onSkip = vi.fn();
    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick,
      onSkip,
    });
    modal.update(makeShrineOffer());

    expect(
      activeDom.dispatchWindowKeyDown({ key: 'Process', code: 'Digit1', isComposing: false }),
    ).toEqual(NOT_INTERCEPTED);
    expect(
      activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1', isComposing: true }),
    ).toEqual(NOT_INTERCEPTED);
    expect(onPick).not.toHaveBeenCalled();
    expect(onSkip).not.toHaveBeenCalled();

    modal.destroy();
  });

  it('sanctuaryModal ignores IME key === "Process" and isComposing === true without firing callbacks or intercepting', () => {
    activeDom = installFakeDom();
    const onChoose = vi.fn();
    const modal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, { onChoose });
    modal.update(makeSanctuaryPrompt());

    expect(
      activeDom.dispatchWindowKeyDown({ key: 'Process', code: 'Digit1', isComposing: false }),
    ).toEqual(NOT_INTERCEPTED);
    expect(
      activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1', isComposing: true }),
    ).toEqual(NOT_INTERCEPTED);
    expect(onChoose).not.toHaveBeenCalled();

    modal.destroy();
  });

  it('vaultOfferModal ignores IME key === "Process" and isComposing === true without firing callbacks or intercepting', () => {
    activeDom = installFakeDom();
    const onChoose = vi.fn();
    const modal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, { onChoose });
    modal.update(makeVaultPrompt());

    expect(
      activeDom.dispatchWindowKeyDown({ key: 'Process', code: 'Digit1', isComposing: false }),
    ).toEqual(NOT_INTERCEPTED);
    expect(
      activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1', isComposing: true }),
    ).toEqual(NOT_INTERCEPTED);
    expect(onChoose).not.toHaveBeenCalled();

    modal.destroy();
  });

  it('altarOfferModal ignores IME key === "Process" and isComposing === true without firing callbacks or intercepting', () => {
    activeDom = installFakeDom();
    const onChoose = vi.fn();
    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, { onChoose });
    modal.update(makeAltarOffer());

    expect(
      activeDom.dispatchWindowKeyDown({ key: 'Process', code: 'Digit1', isComposing: false }),
    ).toEqual(NOT_INTERCEPTED);
    expect(
      activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1', isComposing: true }),
    ).toEqual(NOT_INTERCEPTED);
    expect(onChoose).not.toHaveBeenCalled();

    modal.destroy();
  });
});

// =============================================================================
// Red-Team Audit (26788b81) Bug #2 / #4 / #5 [P1] Fixtures & Regression Suite
// =============================================================================

function makeCodexEntry(overrides?: Partial<CodexEntryView>): CodexEntryView {
  return {
    speciesId: overrides?.speciesId ?? 'moss_gnawer',
    name: overrides?.name ?? '苔蚀兽',
    clan: overrides?.clan ?? 'corrode',
    element: overrides?.element ?? 'wood',
    rarity: overrides?.rarity ?? 'common',
    discovered: overrides?.discovered ?? true,
    boundCount: overrides?.boundCount ?? 1,
    bondHint: overrides?.bondHint ?? null,
    lore: overrides?.lore ?? '栖息于苔阶石隙的夜兽。【玩法说明】擅长叠毒削甲。（弱点：惧怕金行锐攻）',
    signatureAffixes: overrides?.signatureAffixes ?? [
      { id: 'keen_fang', name: '锐牙', polarity: 'positive', summary: '攻击 +10%' },
    ],
    habitatLabel: overrides?.habitatLabel ?? '第 1 层',
    minFloor: overrides?.minFloor ?? 1,
    floors: overrides?.floors ?? [1],
    skills: overrides?.skills ?? [
      {
        id: 'probe_weakness',
        name: '识隙',
        trigger: 'active',
        description: '对目标施加 2 层虚弱。',
      },
    ],
    ...overrides,
  };
}

function makeCodexView(entries?: readonly CodexEntryView[]): CodexView {
  const safeList = entries ?? [
    makeCodexEntry({ speciesId: 'moss_gnawer', name: '苔蚀兽', boundCount: 1 }),
    makeCodexEntry({ speciesId: 'stone_seal', name: '石印兽', clan: 'seal', element: 'earth', boundCount: 0, discovered: true }),
  ];
  return {
    totalSpecies: safeList.length,
    discoveredCount: safeList.length,
    boundSpeciesCount: 1,
    completionPct: 50,
    globalBonusPct: 4,
    globalBonusSummary: '全队基础属性 +4%',
    entries: safeList,
  };
}

function makeSettlementView(overrides?: Partial<SettlementView>): SettlementView {
  return {
    outcome: 'defeat',
    floorReached: 2,
    maxFloor: 5,
    turnsElapsed: 32,
    battlesWon: 3,
    pactsSucceeded: 1,
    pactsAttempted: 2,
    newlyBoundSpecies: [],
    relicsCollected: 1,
    ...overrides,
  };
}

// =============================================================================
// Bug #2 [P1]: shrineOfferModal 0-card empty modal & sparse optionIndex hotkeys
// =============================================================================

describe('Audit Bug #2 [P1]: shrineOfferModal sparse/all-null options hardening', () => {
  it('closes and hides cleanly (no 0-card empty modal) when all options are null/undefined or sparse holes', () => {
    activeDom = installFakeDom();
    const triggerBtn = new FakeElement('button');
    activeDom.host.appendChild(triggerBtn);
    triggerBtn.focus();

    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });
    const backdrop = activeDom.host.findByClass('nc-shrine-backdrop')!;

    // Directly opening with [null, undefined] must NOT open a 0-card modal
    modal.update({
      shrineId: 'shrine_all_null',
      source: 'shrine',
      options: [null, undefined] as unknown as ShrineOfferView['options'],
    });
    expect(modal.isOpen()).toBe(false);
    expect(backdrop.hidden).toBe(true);
    expect(activeDom.host.findAll((el) => el.classList.contains('nc-shrine-card'))).toHaveLength(0);

    // Sparse array of 3 holes must also stay closed
    const sparseEmpty = new Array(3) as unknown as ShrineOfferView['options'];
    modal.update({
      shrineId: 'shrine_sparse_empty',
      source: 'shrine',
      options: sparseEmpty,
    });
    expect(modal.isOpen()).toBe(false);
    expect(backdrop.hidden).toBe(true);

    // Opening with valid options then updating to all-null must close, hide, and restore focus
    modal.update(makeShrineOffer());
    expect(modal.isOpen()).toBe(true);
    expect(backdrop.hidden).toBe(false);

    modal.update({
      shrineId: 'shrine_now_empty',
      source: 'shrine',
      options: [null, undefined, null] as unknown as ShrineOfferView['options'],
    });
    expect(modal.isOpen()).toBe(false);
    expect(backdrop.hidden).toBe(true);
    expect(activeDom.host.findAll((el) => el.classList.contains('nc-shrine-card'))).toHaveLength(0);
    expect(activeDom.doc.activeElement).toBe(triggerBtn);

    modal.destroy();
  });

  it('matches Digit1/Digit2/Digit3 against real visible optionIndex for sparse [null, relicB, relicC] and [relicA, null, relicC]', () => {
    activeDom = installFakeDom();
    const onPick = vi.fn();
    const onSkip = vi.fn();
    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick,
      onSkip,
    });
    const base = makeShrineOffer();
    const relicA = base.options[0]!;
    const relicB = base.options[1]!;
    const relicC = {
      id: 'relic_c',
      name: '裂石玄镜',
      category: 'pact' as const,
      upside: '结契率 +12%',
      downside: '首回合防御 -2',
      charges: null,
      active: false,
    };

    // Case 1: [null, relicB, relicC] -> only optionIndex 1 (Digit2) and 2 (Digit3) are valid
    modal.update({
      shrineId: 'shrine_sparse_1',
      source: 'shrine',
      options: [null, relicB, relicC] as unknown as ShrineOfferView['options'],
    });
    expect(modal.isOpen()).toBe(true);
    const cards1 = activeDom.host.findAll((el) => el.classList.contains('nc-shrine-card'));
    expect(cards1.map((c) => c.dataset.optionIndex)).toEqual(['1', '2']);

    // Digit1 must NOT mis-fire onPick(0) for the null slot
    expect(activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1' })).toEqual(NOT_INTERCEPTED);
    expect(activeDom.dispatchWindowKeyDown({ code: 'Numpad1', key: '1' })).toEqual(NOT_INTERCEPTED);
    expect(onPick).not.toHaveBeenCalled();

    // Digit2 triggers optionIndex 1
    const res2 = activeDom.dispatchWindowKeyDown({ code: 'Digit2', key: '2' });
    expect(res2.defaultPrevented).toBe(true);
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenLastCalledWith(1);

    // Digit3 triggers optionIndex 2 (previously dead because currentCardButtons.length was 2)
    const res3 = activeDom.dispatchWindowKeyDown({ code: 'Digit3', key: '3' });
    expect(res3.defaultPrevented).toBe(true);
    expect(onPick).toHaveBeenCalledTimes(2);
    expect(onPick).toHaveBeenLastCalledWith(2);

    // Case 2: [relicA, null, relicC] -> optionIndex 0 (Digit1) and 2 (Digit3) are valid; Digit2 is dead
    onPick.mockClear();
    modal.update({
      shrineId: 'shrine_sparse_2',
      source: 'shrine',
      options: [relicA, null, relicC] as unknown as ShrineOfferView['options'],
    });
    expect(activeDom.dispatchWindowKeyDown({ code: 'Digit2', key: '2' })).toEqual(NOT_INTERCEPTED);
    expect(onPick).not.toHaveBeenCalled();

    expect(activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1' }).defaultPrevented).toBe(true);
    expect(onPick).toHaveBeenLastCalledWith(0);

    expect(activeDom.dispatchWindowKeyDown({ code: 'Digit3', key: '3' }).defaultPrevented).toBe(true);
    expect(onPick).toHaveBeenLastCalledWith(2);

    modal.destroy();
  });
});

// =============================================================================
// Bug #4 [P1]: codexModal higher-dialog/IME guards & malformed payload resilience
// =============================================================================

describe('Audit Bug #4 [P1]: codexModal keyboard guards & malformed codex/entry resilience', () => {
  it('yields Escape / Tab / "/" / Arrow keys to a later-mounted visible [role="dialog"] without intercepting or stealing focus, and resumes once closed', () => {
    activeDom = installFakeDom();
    const onClose = vi.fn();
    const modal = mountCodexModal(
      activeDom.host as unknown as HTMLElement,
      onClose,
      { persistSkipState: false },
    );
    modal.open(makeCodexView());
    expect(modal.isOpen()).toBe(true);

    // Mount a later-mounted higher dialog (e.g. chronicleModal)
    const higherBackdrop = new FakeElement('div');
    const higherDialog = new FakeElement('section');
    higherDialog.setAttribute('role', 'dialog');
    const higherCloseBtn = new FakeElement('button');
    higherDialog.appendChild(higherCloseBtn);
    higherBackdrop.appendChild(higherDialog);
    activeDom.host.appendChild(higherBackdrop);

    // Even before focus enters higherDialog, codexModal must yield all hotkeys
    for (const ev of [
      { key: 'Escape', code: 'Escape' },
      { key: 'Tab', code: 'Tab' },
      { key: 'Tab', code: 'Tab', shiftKey: true },
      { key: '/', code: 'Slash' },
      { key: 'ArrowRight', code: 'ArrowRight' },
      { key: 'ArrowDown', code: 'ArrowDown' },
      { key: 'Home', code: 'Home' },
      { key: 'End', code: 'End' },
    ]) {
      expect(activeDom.dispatchWindowKeyDown(ev), `sibling open ${ev.key}`).toEqual(NOT_INTERCEPTED);
    }
    expect(modal.isOpen()).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    // With focus inside higherDialog, codexModal must not intercept or steal focus
    higherCloseBtn.focus();
    for (const ev of [
      { key: 'Escape', code: 'Escape' },
      { key: 'Tab', code: 'Tab' },
      { key: '/', code: 'Slash' },
      { key: 'ArrowRight', code: 'ArrowRight' },
    ]) {
      expect(activeDom.dispatchWindowKeyDown(ev), `focused higher ${ev.key}`).toEqual(NOT_INTERCEPTED);
      expect(activeDom.doc.activeElement, `focus preserved after ${ev.key}`).toBe(higherCloseBtn);
    }
    expect(modal.isOpen()).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    // Close higher dialog -> codexModal ignores IME & Ctrl/Alt/Meta+Tab, then resumes Escape cleanly
    higherBackdrop.hidden = true;
    for (const ev of [
      { key: 'Process', code: 'Escape', isComposing: false },
      { key: 'Escape', code: 'Escape', isComposing: true },
      { key: 'Tab', code: 'Tab', ctrlKey: true },
      { key: 'Tab', code: 'Tab', metaKey: true },
      { key: 'Tab', code: 'Tab', altKey: true },
    ]) {
      expect(activeDom.dispatchWindowKeyDown(ev), `guard ${ev.key}`).toEqual(NOT_INTERCEPTED);
    }
    expect(modal.isOpen()).toBe(true);

    const escRes = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
    expect(escRes.defaultPrevented).toBe(true);
    expect(modal.isOpen()).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);

    modal.destroy();
  });

  it('tolerates null/undefined codex, non-array entries, sparse/null entries, missing/non-array signatureAffixes, and non-string lore in open(), update(), signature & render', () => {
    activeDom = installFakeDom({ withCanvasCtx: true });
    const onClose = vi.fn();
    const modal = mountCodexModal(
      activeDom.host as unknown as HTMLElement,
      onClose,
      { persistSkipState: false },
    );
    const backdrop = activeDom.host.findByClass('nc-codex-backdrop')!;

    // open(null / undefined) must not throw and must stay closed
    expect(() => modal.open(null as unknown as CodexView)).not.toThrow();
    expect(() => modal.open(undefined as unknown as CodexView)).not.toThrow();
    expect(modal.isOpen()).toBe(false);
    expect(backdrop.hidden).toBe(true);

    // Non-array entries must not throw
    expect(() =>
      modal.open({
        ...makeCodexView([]),
        entries: null as unknown as CodexView['entries'],
      }),
    ).not.toThrow();
    expect(modal.isOpen()).toBe(true);

    // Sparse array + null/undefined entries + missing/non-array signatureAffixes + non-string lore
    const malformedEntryA = makeCodexEntry({
      speciesId: 'malformed_a',
      name: '残卷兽甲',
      discovered: true,
      boundCount: 1,
      signatureAffixes: undefined as unknown as CodexEntryView['signatureAffixes'],
      lore: null as unknown as string,
      skills: null as unknown as CodexEntryView['skills'],
      floors: 'bad' as unknown as readonly number[],
    });
    const malformedEntryB = makeCodexEntry({
      speciesId: 'malformed_b',
      name: '残卷兽乙',
      discovered: true,
      boundCount: 0,
      signatureAffixes: 'not-array' as unknown as CodexEntryView['signatureAffixes'],
      lore: 404 as unknown as string,
    });
    const sparseEntries = new Array<CodexEntryView>(4);
    sparseEntries[0] = null as unknown as CodexEntryView;
    sparseEntries[1] = malformedEntryA;
    // index 2 intentionally left as sparse hole
    sparseEntries[3] = malformedEntryB;

    expect(() =>
      modal.update({
        ...makeCodexView([]),
        totalSpecies: 2,
        discoveredCount: 2,
        boundSpeciesCount: 1,
        entries: sparseEntries,
      }),
    ).not.toThrow();
    const cards = activeDom.host.findAll((el) => el.classList.contains('nc-codex-card'));
    expect(cards.map((c) => c.dataset.speciesId)).toEqual(['malformed_a', 'malformed_b']);

    // update(null / undefined) while open must not throw and must hide cleanly without spurious onClose
    expect(() => modal.update(undefined as unknown as CodexView)).not.toThrow();
    expect(modal.isOpen()).toBe(false);
    expect(backdrop.hidden).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    modal.open(makeCodexView());
    expect(() => modal.update(null as unknown as CodexView)).not.toThrow();
    expect(modal.isOpen()).toBe(false);
    expect(backdrop.hidden).toBe(true);

    modal.destroy();
  });
});

// =============================================================================
// Bug #5 [P1]: settlementOverlay, chronicleModal, baseCampOverlay hardening
// =============================================================================

describe('Audit Bug #5 [P1]: settlementOverlay, chronicleModal & baseCampOverlay update(undefined) & Tab trap guards', () => {
  it('settlementOverlay hides safely on update(undefined) without TypeError', () => {
    activeDom = installFakeDom();
    const codex = makeCodexView();
    const settlement = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    const settleBackdrop = activeDom.host.findByClass('nc-settlement-backdrop')!;
    settlement.update(makeSettlementView(), codex, true);
    expect(settlement.isOpen()).toBe(true);
    expect(() => settlement.update(undefined as unknown as null, codex, true)).not.toThrow();
    expect(settlement.isOpen()).toBe(false);
    expect(settleBackdrop.hidden).toBe(true);
    settlement.destroy();
  });

  it('chronicleModal hides safely on update(undefined) without TypeError', () => {
    activeDom = installFakeDom();
    const chronicle = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onClose: vi.fn(),
    });
    const chronicleBackdrop = activeDom.host.findByClass('nc-chronicle-backdrop')!;
    const summary = summarizeMetaChronicle(createDefaultMetaProgress());
    chronicle.open(summary);
    expect(chronicle.isOpen()).toBe(true);
    expect(() => chronicle.update(undefined as unknown as null)).not.toThrow();
    expect(chronicle.isOpen()).toBe(false);
    expect(chronicleBackdrop.hidden).toBe(true);
    chronicle.destroy();
  });

  it('baseCampOverlay hides safely on update(undefined) without TypeError', () => {
    activeDom = installFakeDom();
    const baseCamp = mountBaseCampOverlay(activeDom.host as unknown as HTMLElement, {
      onStartRun: vi.fn(),
    });
    const baseCampBackdrop = activeDom.host.findByClass('nc-basecamp-backdrop')!;
    const baseCampView = buildBaseCampView({
      content: CONTENT_PACK,
      meta: createDefaultMetaProgress(),
    });
    baseCamp.update(baseCampView, { reducedMotion: true });
    expect(baseCamp.isOpen()).toBe(true);
    expect(() => baseCamp.update(undefined as unknown as null)).not.toThrow();
    expect(baseCamp.isOpen()).toBe(false);
    expect(baseCampBackdrop.hidden).toBe(true);
    baseCamp.destroy();
  });

  it('baseCampOverlay guards IME (isComposing / Process) and modifier keys (Ctrl/Meta/Alt) BEFORE Tab focus trap', () => {
    activeDom = installFakeDom();
    const overlay = mountBaseCampOverlay(activeDom.host as unknown as HTMLElement, {
      onStartRun: vi.fn(),
      onOpenCodex: vi.fn(),
      onOpenChronicle: vi.fn(),
    });
    overlay.update(
      buildBaseCampView({ content: CONTENT_PACK, meta: createDefaultMetaProgress() }),
      { reducedMotion: true },
    );
    expect(overlay.isOpen()).toBe(true);

    for (const ev of [
      { key: 'Tab', code: 'Tab', ctrlKey: true },
      { key: 'Tab', code: 'Tab', metaKey: true },
      { key: 'Tab', code: 'Tab', altKey: true },
      { key: 'Tab', code: 'Tab', isComposing: true },
      { key: 'Process', code: 'Tab', isComposing: false },
    ]) {
      expect(
        activeDom.dispatchWindowKeyDown(ev),
        `baseCamp Tab guard ${JSON.stringify(ev)}`,
      ).toEqual(NOT_INTERCEPTED);
    }

    // Plain Tab still traps focus normally
    const outsideBtn = new FakeElement('button');
    outsideBtn.focus();
    const plainTab = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
    expect(plainTab.defaultPrevented).toBe(true);
    expect(activeDom.doc.activeElement).not.toBe(outsideBtn);

    overlay.destroy();
  });

  it('settlementOverlay Tab trap guards IME, modifier keys, hidden activeDialog, and strictly later-mounted visible [role="dialog"]', () => {
    activeDom = installFakeDom();
    const codex = makeCodexView();

    const overlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    overlay.update(makeSettlementView(), codex, false, { reducedMotion: true });
    expect(overlay.isOpen()).toBe(true);

    // 1. IME and Ctrl/Meta/Alt modifiers must NOT be intercepted (with no other dialogs mounted)
    for (const ev of [
      { key: 'Tab', code: 'Tab', ctrlKey: true },
      { key: 'Tab', code: 'Tab', metaKey: true },
      { key: 'Tab', code: 'Tab', altKey: true },
      { key: 'Tab', code: 'Tab', isComposing: true },
      { key: 'Process', code: 'Tab', isComposing: false },
    ]) {
      expect(
        activeDom.dispatchWindowKeyDown(ev),
        `settlement Tab guard ${JSON.stringify(ev)}`,
      ).toEqual(NOT_INTERCEPTED);
    }

    // 2. Stale focus inside a HIDDEN dialog must NOT disable settlementOverlay's Tab trap
    const hiddenBackdrop = new FakeElement('div');
    hiddenBackdrop.hidden = true;
    const hiddenDialog = new FakeElement('section');
    hiddenDialog.setAttribute('role', 'dialog');
    const hiddenBtn = new FakeElement('button');
    hiddenDialog.appendChild(hiddenBtn);
    hiddenBackdrop.appendChild(hiddenDialog);
    activeDom.host.appendChild(hiddenBackdrop);

    hiddenBtn.focus();
    const trapOverHidden = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
    expect(trapOverHidden.defaultPrevented).toBe(true);
    expect(activeDom.doc.activeElement).not.toBe(hiddenBtn);

    // 3. Visible LATER-mounted dialog (e.g. codexModal / chronicleModal) MUST yield Tab, and resume once hidden
    const outsideBtn = new FakeElement('button');
    hiddenBackdrop.hidden = false;
    outsideBtn.focus();
    expect(activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' })).toEqual(NOT_INTERCEPTED);
    expect(activeDom.doc.activeElement).toBe(outsideBtn);

    hiddenBackdrop.hidden = true;
    const resumed = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
    expect(resumed.defaultPrevented).toBe(true);
    expect(activeDom.doc.activeElement).not.toBe(outsideBtn);

    // 4. Visible EARLIER-mounted dialog (before settlementOverlay in DOM) must NOT disable settlementOverlay's Tab trap
    const lowerBackdrop = new FakeElement('div');
    const lowerDialog = new FakeElement('section');
    lowerDialog.setAttribute('role', 'dialog');
    lowerBackdrop.appendChild(lowerDialog);
    activeDom.host.children.unshift(lowerBackdrop);
    lowerBackdrop.parentNode = activeDom.host;

    outsideBtn.focus();
    const trapOverLower = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
    expect(trapOverLower.defaultPrevented).toBe(true);
    expect(activeDom.doc.activeElement).not.toBe(outsideBtn);

    overlay.destroy();
  });
});

describe('Audit d6da4b8e [P1-1]: chronicleModal Ctrl+Tab, hidden/lower activeDialog deadlock, and shrineOfferModal activeElement editable guard', () => {
  it('chronicleModal ignores Ctrl/Meta/Alt+Tab without intercepting or moving focus', () => {
    activeDom = installFakeDom();
    const onClose = vi.fn();
    const chronicle = mountChronicleModal(activeDom.host as unknown as HTMLElement, { onClose });
    chronicle.open(summarizeMetaChronicle(createDefaultMetaProgress()));
    expect(chronicle.isOpen()).toBe(true);

    const outsideBtn = new FakeElement('button');
    outsideBtn.focus();
    for (const ev of [
      { key: 'Tab', code: 'Tab', ctrlKey: true },
      { key: 'Tab', code: 'Tab', metaKey: true },
      { key: 'Tab', code: 'Tab', altKey: true },
    ]) {
      expect(
        activeDom.dispatchWindowKeyDown(ev),
        `chronicle Tab guard ${JSON.stringify(ev)}`,
      ).toEqual(NOT_INTERCEPTED);
      expect(activeDom.doc.activeElement).toBe(outsideBtn);
    }

    // Plain Tab still traps focus inside chronicleModal
    const plainTab = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
    expect(plainTab.defaultPrevented).toBe(true);
    expect(activeDom.doc.activeElement).not.toBe(outsideBtn);

    chronicle.destroy();
  });

  it('chronicleModal, shrineOfferModal, and baseCampOverlay ignore stale focus inside a HIDDEN [role="dialog"]', () => {
    activeDom = installFakeDom();
    const hiddenBackdrop = new FakeElement('div');
    hiddenBackdrop.hidden = true;
    const hiddenDialog = new FakeElement('section');
    hiddenDialog.setAttribute('role', 'dialog');
    const hiddenBtn = new FakeElement('button');
    hiddenDialog.appendChild(hiddenBtn);
    hiddenBackdrop.appendChild(hiddenDialog);
    activeDom.host.appendChild(hiddenBackdrop);

    // 1. chronicleModal: Escape closes cleanly even when stale focus is inside hiddenDialog
    const onChronicleClose = vi.fn();
    const chronicle = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onClose: onChronicleClose,
    });
    chronicle.open(summarizeMetaChronicle(createDefaultMetaProgress()));
    hiddenBtn.focus();
    const chronEsc = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
    expect(chronEsc.defaultPrevented).toBe(true);
    expect(onChronicleClose).toHaveBeenCalledTimes(1);
    chronicle.destroy();

    // 2. shrineOfferModal: Digit1 selects cleanly when stale focus is inside hiddenDialog
    const onShrinePick = vi.fn();
    const shrine = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: onShrinePick,
      onSkip: vi.fn(),
    });
    shrine.update(makeShrineOffer());
    hiddenBtn.focus();
    const shrineDigit = activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
    expect(shrineDigit.defaultPrevented).toBe(true);
    expect(onShrinePick).toHaveBeenCalledWith(0);
    shrine.destroy();

    // 3. baseCampOverlay: Tab traps cleanly when stale focus is inside hiddenDialog
    const baseCamp = mountBaseCampOverlay(activeDom.host as unknown as HTMLElement, {
      onStartRun: vi.fn(),
    });
    baseCamp.update(
      buildBaseCampView({ content: CONTENT_PACK, meta: createDefaultMetaProgress() }),
      { reducedMotion: true },
    );
    hiddenBtn.focus();
    const baseTab = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
    expect(baseTab.defaultPrevented).toBe(true);
    expect(activeDom.doc.activeElement).not.toBe(hiddenBtn);
    baseCamp.destroy();
  });

  it('prevents double-modal keyboard deadlock when chronicleModal opens over visible baseCampOverlay and focus stays on baseCampOverlay', () => {
    activeDom = installFakeDom();
    const onStartRun = vi.fn();
    const onChronicleClose = vi.fn();
    const baseCamp = mountBaseCampOverlay(activeDom.host as unknown as HTMLElement, {
      onStartRun,
    });
    const chronicle = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onClose: onChronicleClose,
    });

    baseCamp.update(
      buildBaseCampView({ content: CONTENT_PACK, meta: createDefaultMetaProgress() }),
      { reducedMotion: true },
    );
    chronicle.open(summarizeMetaChronicle(createDefaultMetaProgress()));

    // Simulate focus remaining on a button inside the underlying visible baseCampOverlay
    const baseCampBtn = activeDom.host.findByClass('nc-basecamp-start-btn') ?? activeDom.host.findAll((el) => el.tagName === 'BUTTON')[0]!;
    baseCampBtn.focus();

    // Tab must be trapped by topmost chronicleModal (NOT deadlocked with both yielding)
    const tabRes = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
    expect(tabRes.defaultPrevented).toBe(true);
    expect(activeDom.doc.activeElement).not.toBe(baseCampBtn);

    // Put focus back on underlying baseCamp button and press Escape -> topmost chronicleModal closes
    baseCampBtn.focus();
    const escRes = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
    expect(escRes.defaultPrevented).toBe(true);
    expect(onChronicleClose).toHaveBeenCalledTimes(1);

    chronicle.destroy();
    baseCamp.destroy();
  });

  it('shrineOfferModal ignores hotkeys when document.activeElement is an editable control even if event.target is window/non-editable', () => {
    activeDom = installFakeDom();
    const onPick = vi.fn();
    const onSkip = vi.fn();
    const shrine = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick,
      onSkip,
    });
    shrine.update(makeShrineOffer());

    const input = new FakeElement('input');
    activeDom.host.appendChild(input);
    input.focus();

    // Dispatch with event.target = host (non-editable), while document.activeElement = <input>
    expect(
      activeDom.dispatchWindowKeyDown({
        key: '1',
        code: 'Digit1',
        target: activeDom.host as unknown as EventTarget,
      }),
    ).toEqual(NOT_INTERCEPTED);
    expect(
      activeDom.dispatchWindowKeyDown({
        key: 'Escape',
        code: 'Escape',
        target: activeDom.host as unknown as EventTarget,
      }),
    ).toEqual(NOT_INTERCEPTED);
    expect(onPick).not.toHaveBeenCalled();
    expect(onSkip).not.toHaveBeenCalled();

    shrine.destroy();
  });
});

describe('Audit 3ac64cc7 [P1-1]: unified dialogLayering across all 10 modals (deadlock prevention, hidden activeDialog, editable activeElement)', () => {
  it('prevents double-modal keyboard deadlock when codexModal opens over visible baseCampOverlay or settlementOverlay with focus on the lower dialog', () => {
    activeDom = installFakeDom();
    const baseCamp = mountBaseCampOverlay(activeDom.host as unknown as HTMLElement, {
      onStartRun: vi.fn(),
    });
    const settlement = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    const onCodexClose = vi.fn();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, onCodexClose, {
      persistSkipState: false,
    });

    // 1. baseCampOverlay visible + codexModal open on top; focus stays on lower baseCamp button
    baseCamp.update(
      buildBaseCampView({ content: CONTENT_PACK, meta: createDefaultMetaProgress() }),
      { reducedMotion: true },
    );
    codex.open(makeCodexView());
    const baseCampBtn = activeDom.host.findAll((el) => el.tagName === 'BUTTON')[0]!;
    baseCampBtn.focus();

    const tabOverBase = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
    expect(tabOverBase.defaultPrevented).toBe(true);
    expect(activeDom.doc.activeElement).not.toBe(baseCampBtn);

    baseCampBtn.focus();
    const escOverBase = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
    expect(escOverBase.defaultPrevented).toBe(true);
    expect(onCodexClose).toHaveBeenCalledTimes(1);

    // 2. settlementOverlay visible + codexModal open on top; focus stays on lower settlement button
    baseCamp.update(null);
    settlement.update(makeSettlementView(), makeCodexView(), false, { reducedMotion: true });
    codex.open(makeCodexView());
    const settleCard = activeDom.host.findByClass('nc-settlement-card')!;
    const settleBtn = settleCard.findAll((el) => el.tagName === 'BUTTON')[0]!;
    settleBtn.focus();

    const escOverSettle = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
    expect(escOverSettle.defaultPrevented).toBe(true);
    expect(onCodexClose).toHaveBeenCalledTimes(2);

    codex.destroy();
    settlement.destroy();
    baseCamp.destroy();
  });

  it('prevents deadlock when pactReplaceModal or settlementOverlay opens over an earlier visible dialog with focus on the lower dialog', () => {
    activeDom = installFakeDom();
    const lowerBackdrop = new FakeElement('div');
    const lowerDialog = new FakeElement('section');
    lowerDialog.setAttribute('role', 'dialog');
    const lowerBtn = new FakeElement('button');
    lowerDialog.appendChild(lowerBtn);
    lowerBackdrop.appendChild(lowerDialog);
    activeDom.host.appendChild(lowerBackdrop);

    const onSelectSlot = vi.fn();
    const onCancel = vi.fn();
    const pact = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot,
      onCancel,
    });
    pact.open(makePactReplaceRequest());

    lowerBtn.focus();
    const digitRes = activeDom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' });
    expect(digitRes.defaultPrevented).toBe(true);
    expect(onSelectSlot).toHaveBeenCalledWith(0, 1);
    pact.destroy();

    const settlement = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    settlement.update(makeSettlementView(), makeCodexView(), false, { reducedMotion: true });
    lowerBtn.focus();
    const tabRes = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
    expect(tabRes.defaultPrevented).toBe(true);
    expect(activeDom.doc.activeElement).not.toBe(lowerBtn);
    settlement.destroy();
  });

  it('4 exploration modals (sanctuary, vault, altar, eliteTrial) ignore stale focus inside a HIDDEN [role="dialog"]', () => {
    activeDom = installFakeDom();
    const hiddenBackdrop = new FakeElement('div');
    hiddenBackdrop.hidden = true;
    const hiddenDialog = new FakeElement('section');
    hiddenDialog.setAttribute('role', 'dialog');
    const hiddenBtn = new FakeElement('button');
    hiddenDialog.appendChild(hiddenBtn);
    hiddenBackdrop.appendChild(hiddenDialog);
    activeDom.host.appendChild(hiddenBackdrop);

    // 1. sanctuaryModal
    const onSanctuaryChoice = vi.fn();
    const sanctuary = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose: onSanctuaryChoice,
    });
    sanctuary.update(makeSanctuaryPrompt());
    hiddenBtn.focus();
    expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(true);
    expect(onSanctuaryChoice).toHaveBeenCalledTimes(1);
    sanctuary.destroy();

    // 2. vaultOfferModal
    const onVaultChoice = vi.fn();
    const vault = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: onVaultChoice,
    });
    vault.update(makeVaultPrompt());
    hiddenBtn.focus();
    expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(true);
    expect(onVaultChoice).toHaveBeenCalledTimes(1);
    vault.destroy();

    // 3. altarOfferModal
    const onAltarChoice = vi.fn();
    const altar = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: onAltarChoice,
    });
    altar.update(makeAltarOffer());
    hiddenBtn.focus();
    expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(true);
    expect(onAltarChoice).toHaveBeenCalledTimes(1);
    altar.destroy();

    // 4. eliteTrialModal
    const onTrialChoice = vi.fn();
    const eliteTrial = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: onTrialChoice,
    });
    eliteTrial.update(makeEliteTrial());
    hiddenBtn.focus();
    expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(true);
    expect(onTrialChoice).toHaveBeenCalledTimes(1);
    eliteTrial.destroy();
  });

  it('4 exploration modals ignore hotkeys when document.activeElement is an editable control even if event.target is non-editable', () => {
    activeDom = installFakeDom();
    const input = new FakeElement('input');
    activeDom.host.appendChild(input);

    const onSanctuaryChoice = vi.fn();
    const sanctuary = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose: onSanctuaryChoice,
    });
    sanctuary.update(makeSanctuaryPrompt());
    input.focus();
    expect(
      activeDom.dispatchWindowKeyDown({
        key: '1',
        code: 'Digit1',
        target: activeDom.host as unknown as EventTarget,
      }),
    ).toEqual(NOT_INTERCEPTED);
    expect(onSanctuaryChoice).not.toHaveBeenCalled();
    sanctuary.destroy();

    const onVaultChoice = vi.fn();
    const vault = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: onVaultChoice,
    });
    vault.update(makeVaultPrompt());
    input.focus();
    expect(
      activeDom.dispatchWindowKeyDown({
        key: '1',
        code: 'Digit1',
        target: activeDom.host as unknown as EventTarget,
      }),
    ).toEqual(NOT_INTERCEPTED);
    expect(onVaultChoice).not.toHaveBeenCalled();
    vault.destroy();

    const onAltarChoice = vi.fn();
    const altar = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: onAltarChoice,
    });
    altar.update(makeAltarOffer());
    input.focus();
    expect(
      activeDom.dispatchWindowKeyDown({
        key: '1',
        code: 'Digit1',
        target: activeDom.host as unknown as EventTarget,
      }),
    ).toEqual(NOT_INTERCEPTED);
    expect(onAltarChoice).not.toHaveBeenCalled();
    altar.destroy();

    const onTrialChoice = vi.fn();
    const eliteTrial = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: onTrialChoice,
    });
    eliteTrial.update(makeEliteTrial());
    input.focus();
    expect(
      activeDom.dispatchWindowKeyDown({
        key: '1',
        code: 'Digit1',
        target: activeDom.host as unknown as EventTarget,
      }),
    ).toEqual(NOT_INTERCEPTED);
    expect(onTrialChoice).not.toHaveBeenCalled();
    eliteTrial.destroy();
  });
});

describe('Audit c43eacc6 [P1-5] & [P2-1]: shared isVisibleConnectedEditable, hideSilently focus cleanup, and dialogLayering disconnected/cross-root guards', () => {
  it('[P1-5] 5 exploration modals + pactReplaceModal are NOT deadlocked by hidden-container or detached <input> in document.activeElement', () => {
    activeDom = installFakeDom();

    const hiddenWrap = new FakeElement('div');
    hiddenWrap.hidden = true;
    const hiddenAncestorInput = new FakeElement('input');
    hiddenWrap.appendChild(hiddenAncestorInput);
    activeDom.host.appendChild(hiddenWrap);

    const selfHiddenInput = new FakeElement('textarea');
    selfHiddenInput.hidden = true;
    activeDom.host.appendChild(selfHiddenInput);

    const detachedInput = new FakeElement('input');
    expect(detachedInput.isConnected).toBe(false);

    const staleInputs = [
      { label: 'hidden-ancestor <input>', el: hiddenAncestorInput },
      { label: 'self-hidden <textarea>', el: selfHiddenInput },
      { label: 'detached <input>', el: detachedInput },
    ] as const;

    for (const { label, el } of staleInputs) {
      // 1. sanctuaryModal
      const onSanctuaryChoice = vi.fn();
      const sanctuary = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
        onChoose: onSanctuaryChoice,
      });
      sanctuary.update(makeSanctuaryPrompt());
      el.focus();
      expect(
        activeDom.dispatchWindowKeyDown({
          key: '1',
          code: 'Digit1',
          target: activeDom.host as unknown as EventTarget,
        }).defaultPrevented,
        `sanctuary Digit1 with ${label}`,
      ).toBe(true);
      expect(onSanctuaryChoice).toHaveBeenCalledWith('kindle');
      sanctuary.destroy();

      // 2. vaultOfferModal
      const onVaultChoice = vi.fn();
      const vault = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
        onChoose: onVaultChoice,
      });
      vault.update(makeVaultPrompt());
      el.focus();
      expect(
        activeDom.dispatchWindowKeyDown({
          key: '1',
          code: 'Digit1',
          target: activeDom.host as unknown as EventTarget,
        }).defaultPrevented,
        `vault Digit1 with ${label}`,
      ).toBe(true);
      expect(onVaultChoice).toHaveBeenCalledWith('plunder');
      vault.destroy();

      // 3. altarOfferModal
      const onAltarChoice = vi.fn();
      const altar = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
        onChoose: onAltarChoice,
      });
      altar.update(makeAltarOffer());
      el.focus();
      expect(
        activeDom.dispatchWindowKeyDown({
          key: '1',
          code: 'Digit1',
          target: activeDom.host as unknown as EventTarget,
        }).defaultPrevented,
        `altar Digit1 with ${label}`,
      ).toBe(true);
      expect(onAltarChoice).toHaveBeenCalledWith('offer');
      altar.destroy();

      // 4. eliteTrialModal
      const onTrialChoice = vi.fn();
      const eliteTrial = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
        onChoose: onTrialChoice,
      });
      eliteTrial.update(makeEliteTrial());
      el.focus();
      expect(
        activeDom.dispatchWindowKeyDown({
          key: '1',
          code: 'Digit1',
          target: activeDom.host as unknown as EventTarget,
        }).defaultPrevented,
        `eliteTrial Digit1 with ${label}`,
      ).toBe(true);
      expect(onTrialChoice).toHaveBeenCalledWith('accept');
      eliteTrial.destroy();

      // 5. shrineOfferModal
      const onShrinePick = vi.fn();
      const onShrineSkip = vi.fn();
      const shrine = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
        onPick: onShrinePick,
        onSkip: onShrineSkip,
      });
      shrine.update(makeShrineOffer());
      el.focus();
      expect(
        activeDom.dispatchWindowKeyDown({
          key: '1',
          code: 'Digit1',
          target: activeDom.host as unknown as EventTarget,
        }).defaultPrevented,
        `shrine Digit1 with ${label}`,
      ).toBe(true);
      expect(onShrinePick).toHaveBeenCalledWith(0);
      el.focus();
      expect(
        activeDom.dispatchWindowKeyDown({
          key: 'Escape',
          code: 'Escape',
          target: activeDom.host as unknown as EventTarget,
        }).defaultPrevented,
        `shrine Escape with ${label}`,
      ).toBe(true);
      expect(onShrineSkip).toHaveBeenCalledTimes(1);
      shrine.destroy();

      // 6. pactReplaceModal (reuses shared isVisibleConnectedEditable)
      const onSelectSlot = vi.fn();
      const pact = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
        onSelectSlot,
        onCancel: vi.fn(),
      });
      pact.open(makePactReplaceRequest());
      el.focus();
      expect(
        activeDom.dispatchWindowKeyDown({
          key: '2',
          code: 'Digit2',
          target: activeDom.host as unknown as EventTarget,
        }).defaultPrevented,
        `pactReplace Digit2 with ${label}`,
      ).toBe(true);
      expect(onSelectSlot).toHaveBeenCalledWith(0, 1);
      pact.destroy();
    }
  });

  it('[P1-5] codexModal and chronicleModal hideSilently() blur internal focused inputs when external previouslyFocused is null or detached', () => {
    activeDom = installFakeDom();

    // 1. codexModal: previouslyFocused === null -> close() and update(null) must blur searchInput
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, vi.fn(), {
      persistSkipState: false,
    });
    activeDom.doc.activeElement = null;
    codex.open(makeCodexView());
    const searchInput = activeDom.host.findByClass('nc-codex-search-input')!;
    expect(searchInput).toBeTruthy();
    searchInput.focus();
    expect(activeDom.doc.activeElement).toBe(searchInput);

    codex.close();
    expect(activeDom.doc.activeElement === null, 'codex close() with null previouslyFocused blurs searchInput').toBe(true);

    // Also via update(null) direct hideSilently() path
    activeDom.doc.activeElement = null;
    codex.open(makeCodexView());
    searchInput.focus();
    codex.update(null as unknown as CodexView);
    expect(activeDom.doc.activeElement === null, 'codex update(null) with null previouslyFocused blurs searchInput').toBe(true);

    // 2. codexModal: detached previouslyFocused -> blur searchInput
    const detachedOpener = new FakeElement('button');
    activeDom.host.appendChild(detachedOpener);
    detachedOpener.focus();
    codex.open(makeCodexView());
    detachedOpener.remove();
    expect(detachedOpener.isConnected).toBe(false);
    searchInput.focus();
    codex.close();
    expect(activeDom.doc.activeElement === null, 'codex close() with detached previouslyFocused blurs searchInput').toBe(true);

    // 3. codexModal: connected external previouslyFocused still restores normally
    const connectedOpener = new FakeElement('button');
    activeDom.host.appendChild(connectedOpener);
    connectedOpener.focus();
    codex.open(makeCodexView());
    searchInput.focus();
    codex.close();
    expect(activeDom.doc.activeElement === connectedOpener).toBe(true);
    codex.destroy();

    // 4. chronicleModal: previouslyFocused === null -> close() and update(null) must blur backupInput
    const chronicle = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onClose: vi.fn(),
    });
    activeDom.doc.activeElement = null;
    chronicle.open(summarizeMetaChronicle(createDefaultMetaProgress()));
    const backupInput = activeDom.host.findByClass('nc-chronicle-backup-input')!;
    expect(backupInput).toBeTruthy();
    backupInput.focus();
    expect(activeDom.doc.activeElement === backupInput).toBe(true);

    chronicle.close();
    expect(activeDom.doc.activeElement === null, 'chronicle close() with null previouslyFocused blurs backupInput').toBe(true);

    // Also via update(null) direct hideSilently() path
    activeDom.doc.activeElement = null;
    chronicle.open(summarizeMetaChronicle(createDefaultMetaProgress()));
    backupInput.focus();
    chronicle.update(null);
    expect(activeDom.doc.activeElement === null, 'chronicle update(null) with null previouslyFocused blurs backupInput').toBe(true);

    // 5. chronicleModal: detached previouslyFocused -> blur backupInput
    const detachedChronOpener = new FakeElement('button');
    activeDom.host.appendChild(detachedChronOpener);
    detachedChronOpener.focus();
    chronicle.open(summarizeMetaChronicle(createDefaultMetaProgress()));
    detachedChronOpener.remove();
    backupInput.focus();
    chronicle.close();
    expect(activeDom.doc.activeElement === null, 'chronicle close() with detached previouslyFocused blurs backupInput').toBe(true);

    // 6. chronicleModal: connected external previouslyFocused still restores normally
    connectedOpener.focus();
    chronicle.open(summarizeMetaChronicle(createDefaultMetaProgress()));
    backupInput.focus();
    chronicle.close();
    expect(activeDom.doc.activeElement === connectedOpener).toBe(true);
    chronicle.destroy();
  });

  it('[P2-1] dialogLayering ignores detached non-hidden activeDialog, masks compareDocumentPosition DISCONNECTED(1) bits, and exports isVisibleConnectedEditable', () => {
    activeDom = installFakeDom();

    // 1. Detached (isConnected === false) non-hidden [role="dialog"] must NOT block selfDialog
    const selfDialog = new FakeElement('section');
    selfDialog.setAttribute('role', 'dialog');
    activeDom.host.appendChild(selfDialog);

    const detachedDialog = new FakeElement('section');
    detachedDialog.setAttribute('role', 'dialog');
    detachedDialog.hidden = false;
    const detachedBtn = new FakeElement('button');
    detachedDialog.appendChild(detachedBtn);
    expect(detachedDialog.isConnected).toBe(false);

    detachedBtn.focus();
    expect(
      hasHigherVisibleDialog(
        selfDialog as unknown as HTMLElement,
        activeDom.host as unknown as ParentNode,
      ),
    ).toBe(false);

    // Live modal check: detached non-hidden dialog must NOT deadlock sanctuaryModal
    const onSanctuaryChoice = vi.fn();
    const sanctuary = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose: onSanctuaryChoice,
    });
    sanctuary.update(makeSanctuaryPrompt());
    detachedBtn.focus();
    expect(
      activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented,
    ).toBe(true);
    expect(onSanctuaryChoice).toHaveBeenCalledWith('kindle');
    sanctuary.destroy();

    // 2. compareDocumentPosition with DOCUMENT_POSITION_DISCONNECTED (1):
    // 2a. Earlier connected dialog in same container with bogus DISCONNECTED|FOLLOWING (1|4|32) must NOT falsely report higher
    const lowerDialog = new FakeElement('section');
    lowerDialog.setAttribute('role', 'dialog');
    const lowerBtn = new FakeElement('button');
    lowerDialog.appendChild(lowerBtn);
    activeDom.host.children.unshift(lowerDialog);
    lowerDialog.parentNode = activeDom.host;
    lowerBtn.focus();

    const selfWithCompare = selfDialog as unknown as HTMLElement & {
      compareDocumentPosition?: (other: Node) => number;
    };
    selfWithCompare.compareDocumentPosition = () => 1 | 4 | 32;
    expect(
      hasHigherVisibleDialog(
        selfWithCompare,
        activeDom.host as unknown as ParentNode,
      ),
    ).toBe(false);

    // 2b. Connected visible cross-root dialog (not in host/document) with DISCONNECTED|PRECEDING (1|2|32)
    //     must ignore arbitrary bit 2 and fall through consistently to true
    const crossRootDialog = new FakeElement('section');
    crossRootDialog.setAttribute('role', 'dialog');
    Object.defineProperty(crossRootDialog, 'isConnected', { value: true, configurable: true });
    const crossRootBtn = new FakeElement('button');
    crossRootDialog.appendChild(crossRootBtn);
    crossRootBtn.focus();

    selfWithCompare.compareDocumentPosition = () => 1 | 2 | 32;
    expect(
      hasHigherVisibleDialog(
        selfWithCompare,
        activeDom.host as unknown as ParentNode,
      ),
    ).toBe(true);

    // 2c. Normal connected compareDocumentPosition (bit 1 === 0) still honors PRECEDING(2) & FOLLOWING(4)
    selfWithCompare.compareDocumentPosition = () => 2;
    expect(
      hasHigherVisibleDialog(
        selfWithCompare,
        activeDom.host as unknown as ParentNode,
      ),
    ).toBe(false);
    selfWithCompare.compareDocumentPosition = () => 4;
    expect(
      hasHigherVisibleDialog(
        selfWithCompare,
        activeDom.host as unknown as ParentNode,
      ),
    ).toBe(true);

    // 3. Exported isVisibleConnectedEditable pure helper contract
    const connectedInput = new FakeElement('input');
    activeDom.host.appendChild(connectedInput);
    const connectedEditableDiv = new FakeElement('div');
    connectedEditableDiv.isContentEditable = true;
    activeDom.host.appendChild(connectedEditableDiv);
    const hiddenWrap = new FakeElement('div');
    hiddenWrap.hidden = true;
    const wrappedInput = new FakeElement('select');
    hiddenWrap.appendChild(wrappedInput);
    activeDom.host.appendChild(hiddenWrap);
    const hiddenInput = new FakeElement('textarea');
    hiddenInput.hidden = true;
    activeDom.host.appendChild(hiddenInput);
    const detachedInput = new FakeElement('input');
    const plainBtn = new FakeElement('button');
    activeDom.host.appendChild(plainBtn);

    expect(isVisibleConnectedEditable(null)).toBe(false);
    expect(isVisibleConnectedEditable(undefined)).toBe(false);
    expect(isVisibleConnectedEditable(plainBtn)).toBe(false);
    expect(isVisibleConnectedEditable(connectedInput)).toBe(true);
    expect(isVisibleConnectedEditable(connectedEditableDiv)).toBe(true);
    expect(isVisibleConnectedEditable(wrappedInput)).toBe(false);
    expect(isVisibleConnectedEditable(hiddenInput)).toBe(false);
    expect(isVisibleConnectedEditable(detachedInput)).toBe(false);
  });
});

describe('Audit 5553ceee [P1-4] & [P2-3b]: chronicleModal/codexModal editable guard and codexModal destroy() focus cleanup', () => {
  it('[P1-4] chronicleModal: hidden-ancestor and detached <input>/<textarea> do NOT block Escape', () => {
    activeDom = installFakeDom();

    const hiddenWrap = new FakeElement('div');
    hiddenWrap.hidden = true;
    const hiddenAncestorInput = new FakeElement('input');
    hiddenWrap.appendChild(hiddenAncestorInput);
    activeDom.host.appendChild(hiddenWrap);

    const selfHiddenTextarea = new FakeElement('textarea');
    selfHiddenTextarea.hidden = true;
    activeDom.host.appendChild(selfHiddenTextarea);

    const detachedInput = new FakeElement('input');
    expect(detachedInput.isConnected).toBe(false);

    const staleEditables = [
      { label: 'hidden-ancestor <input>', el: hiddenAncestorInput },
      { label: 'self-hidden <textarea>', el: selfHiddenTextarea },
      { label: 'detached <input>', el: detachedInput },
    ] as const;

    for (const { label, el } of staleEditables) {
      const onChronicleClose = vi.fn();
      const chronicle = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
        onClose: onChronicleClose,
      });
      chronicle.open(summarizeMetaChronicle(createDefaultMetaProgress()));
      el.focus();
      expect(activeDom.doc.activeElement === el).toBe(true);
      const chronEsc = activeDom.dispatchWindowKeyDown({
        key: 'Escape',
        code: 'Escape',
        target: activeDom.host as unknown as EventTarget,
      });
      expect(chronEsc.defaultPrevented, `chronicle Escape with activeElement=${label}`).toBe(true);
      expect(chronicle.isOpen()).toBe(false);
      expect(onChronicleClose).toHaveBeenCalledTimes(1);

      chronicle.open(summarizeMetaChronicle(createDefaultMetaProgress()));
      const chronEscTarget = activeDom.dispatchWindowKeyDown({
        key: 'Escape',
        code: 'Escape',
        target: el as unknown as EventTarget,
      });
      expect(chronEscTarget.defaultPrevented, `chronicle Escape with stale target=${label}`).toBe(true);
      expect(chronicle.isOpen()).toBe(false);
      expect(onChronicleClose).toHaveBeenCalledTimes(2);
      chronicle.destroy();
    }
  });

  it('[P1-4] codexModal: hidden-ancestor and detached <input>/<textarea> do NOT block / or ArrowRight/ArrowDown navigation', () => {
    activeDom = installFakeDom();

    const hiddenWrap = new FakeElement('div');
    hiddenWrap.hidden = true;
    const hiddenAncestorInput = new FakeElement('input');
    hiddenWrap.appendChild(hiddenAncestorInput);
    activeDom.host.appendChild(hiddenWrap);

    const selfHiddenTextarea = new FakeElement('textarea');
    selfHiddenTextarea.hidden = true;
    activeDom.host.appendChild(selfHiddenTextarea);

    const detachedInput = new FakeElement('input');
    expect(detachedInput.isConnected).toBe(false);

    const staleEditables = [
      { label: 'hidden-ancestor <input>', el: hiddenAncestorInput },
      { label: 'self-hidden <textarea>', el: selfHiddenTextarea },
      { label: 'detached <input>', el: detachedInput },
    ] as const;

    const threeEntryCodex = makeCodexView([
      makeCodexEntry({ speciesId: 'moss_gnawer', name: '苔蚀兽', boundCount: 1 }),
      makeCodexEntry({ speciesId: 'stone_seal', name: '石印兽', clan: 'seal', element: 'earth', boundCount: 1 }),
      makeCodexEntry({ speciesId: 'cinder_fox', name: '烛烬兽', clan: 'ember', element: 'fire', boundCount: 1 }),
    ]);

    for (const { label, el } of staleEditables) {
      const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, vi.fn(), {
        persistSkipState: false,
      });
      codex.open(threeEntryCodex);
      const searchInput = activeDom.host.findByClass('nc-codex-search-input')!;
      expect(searchInput).toBeTruthy();

      el.focus();
      const slashRes = activeDom.dispatchWindowKeyDown({
        key: '/',
        code: 'Slash',
        target: activeDom.host as unknown as EventTarget,
      });
      expect(slashRes.defaultPrevented, `codex '/' with activeElement=${label}`).toBe(true);
      expect(activeDom.doc.activeElement === searchInput, `codex '/' focuses searchInput for ${label}`).toBe(true);

      const cards = activeDom.host.findAll((node) => node.classList.contains('nc-codex-card'));
      expect(cards).toHaveLength(3);
      expect(cards[0]!.classList.contains('nc-codex-card--selected')).toBe(true);

      el.focus();
      const rightRes = activeDom.dispatchWindowKeyDown({
        key: 'ArrowRight',
        code: 'ArrowRight',
        target: activeDom.host as unknown as EventTarget,
      });
      expect(rightRes.defaultPrevented, `codex ArrowRight with activeElement=${label}`).toBe(true);
      expect(cards[1]!.classList.contains('nc-codex-card--selected'), `codex ArrowRight selects 2nd card for ${label}`).toBe(true);
      expect(activeDom.doc.activeElement === cards[1]).toBe(true);

      el.focus();
      const downRes = activeDom.dispatchWindowKeyDown({
        key: 'ArrowDown',
        code: 'ArrowDown',
        target: activeDom.host as unknown as EventTarget,
      });
      expect(downRes.defaultPrevented, `codex ArrowDown with activeElement=${label}`).toBe(true);
      expect(cards[2]!.classList.contains('nc-codex-card--selected'), `codex ArrowDown selects 3rd card for ${label}`).toBe(true);
      expect(activeDom.doc.activeElement === cards[2]).toBe(true);

      codex.destroy();
    }
  });

  it('[P1-4] genuine visible connected <input> (including codex searchInput) still yields chronicleModal Escape and codexModal / and Arrow/Home/End navigation', () => {
    activeDom = installFakeDom();

    const visibleInput = new FakeElement('input');
    activeDom.host.appendChild(visibleInput);

    // 1. chronicleModal yields Escape to visible connected external <input>
    const onChronicleClose = vi.fn();
    const chronicle = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onClose: onChronicleClose,
    });
    chronicle.open(summarizeMetaChronicle(createDefaultMetaProgress()));
    visibleInput.focus();
    expect(
      activeDom.dispatchWindowKeyDown({
        key: 'Escape',
        code: 'Escape',
        target: activeDom.host as unknown as EventTarget,
      }),
    ).toEqual(NOT_INTERCEPTED);
    expect(chronicle.isOpen()).toBe(true);
    expect(onChronicleClose).not.toHaveBeenCalled();

    // backupInput independent Escape path still blurs backupInput -> closeBtn without closing
    const backupInput = activeDom.host.findByClass('nc-chronicle-backup-input')!;
    const closeBtn = activeDom.host.findByClass('nc-chronicle-close-btn')!;
    backupInput.focus();
    const backupEsc = activeDom.dispatchWindowKeyDown({
      key: 'Escape',
      code: 'Escape',
      target: backupInput as unknown as EventTarget,
    });
    expect(backupEsc.defaultPrevented).toBe(true);
    expect(chronicle.isOpen()).toBe(true);
    expect(activeDom.doc.activeElement === closeBtn).toBe(true);
    chronicle.destroy();

    // 2. codexModal yields '/', Arrow*, Home, End to visible connected external <input> AND searchInput
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, vi.fn(), {
      persistSkipState: false,
    });
    codex.open(
      makeCodexView([
        makeCodexEntry({ speciesId: 'moss_gnawer', name: '苔蚀兽', boundCount: 1 }),
        makeCodexEntry({ speciesId: 'stone_seal', name: '石印兽', clan: 'seal', element: 'earth', boundCount: 1 }),
      ]),
    );
    const searchInput = activeDom.host.findByClass('nc-codex-search-input')!;
    const cards = activeDom.host.findAll((node) => node.classList.contains('nc-codex-card'));
    expect(cards[0]!.classList.contains('nc-codex-card--selected')).toBe(true);

    for (const activeEditable of [visibleInput, searchInput]) {
      activeEditable.focus();
      for (const ev of [
        { key: '/', code: 'Slash' },
        { key: 'ArrowRight', code: 'ArrowRight' },
        { key: 'ArrowDown', code: 'ArrowDown' },
        { key: 'Home', code: 'Home' },
        { key: 'End', code: 'End' },
      ]) {
        expect(
          activeDom.dispatchWindowKeyDown({
            ...ev,
            target: activeDom.host as unknown as EventTarget,
          }),
          `codex yields ${ev.key} when ${activeEditable === searchInput ? 'searchInput' : 'external input'} focused`,
        ).toEqual(NOT_INTERCEPTED);
        expect(activeDom.doc.activeElement === activeEditable).toBe(true);
        expect(cards[0]!.classList.contains('nc-codex-card--selected')).toBe(true);
      }
    }

    codex.destroy();
  });

  it('[P2-3b] codexModal.destroy() while open restores connected opener focus and blurs internal searchInput/card focus when opener is null/detached', () => {
    activeDom = installFakeDom();

    // 1. Connected external previouslyFocused restores focus on destroy() while open (perf-r2b-codex-focus / ui-modal-tab-focus-audio contract)
    const openerBtn = new FakeElement('button');
    activeDom.host.appendChild(openerBtn);
    openerBtn.focus();

    const codex1 = mountCodexModal(activeDom.host as unknown as HTMLElement, vi.fn(), {
      persistSkipState: false,
    });
    codex1.open(makeCodexView());
    const searchInput1 = activeDom.host.findByClass('nc-codex-search-input')!;
    searchInput1.focus();
    expect(activeDom.doc.activeElement === searchInput1).toBe(true);

    codex1.destroy();
    expect(codex1.isOpen()).toBe(false);
    expect(activeDom.doc.activeElement === openerBtn, 'destroy() while open restores focus to connected opener').toBe(true);

    // 2. null previouslyFocused -> destroy() blurs internal searchInput
    activeDom.doc.activeElement = null;
    const codex2 = mountCodexModal(activeDom.host as unknown as HTMLElement, vi.fn(), {
      persistSkipState: false,
    });
    codex2.open(makeCodexView());
    const searchInput2 = activeDom.host.findByClass('nc-codex-search-input')!;
    searchInput2.focus();
    expect(activeDom.doc.activeElement === searchInput2).toBe(true);

    codex2.destroy();
    expect(activeDom.doc.activeElement === null, 'destroy() with null previouslyFocused blurs searchInput').toBe(true);

    // 3. Detached previouslyFocused -> destroy() blurs internal searchInput rather than leaving detached focus
    const detachedOpener = new FakeElement('button');
    activeDom.host.appendChild(detachedOpener);
    detachedOpener.focus();

    const codex3 = mountCodexModal(activeDom.host as unknown as HTMLElement, vi.fn(), {
      persistSkipState: false,
    });
    codex3.open(makeCodexView());
    detachedOpener.remove();
    expect(detachedOpener.isConnected).toBe(false);
    const searchInput3 = activeDom.host.findByClass('nc-codex-search-input')!;
    searchInput3.focus();

    codex3.destroy();
    expect(activeDom.doc.activeElement === null, 'destroy() with detached previouslyFocused blurs searchInput').toBe(true);

    // 4. Card button inside gridContainer focused with null previouslyFocused -> destroy() blurs it before replaceChildren()
    activeDom.doc.activeElement = null;
    const codex4 = mountCodexModal(activeDom.host as unknown as HTMLElement, vi.fn(), {
      persistSkipState: false,
    });
    codex4.open(makeCodexView());
    const firstCard = activeDom.host.findByClass('nc-codex-card')!;
    expect(firstCard).toBeTruthy();
    firstCard.focus();
    expect(activeDom.doc.activeElement === firstCard).toBe(true);

    codex4.destroy();
    expect(activeDom.doc.activeElement === null, 'destroy() blurs focused grid card button before detaching children').toBe(true);
  });
});

describe('Audit b7a7ab7f [P1-3]: shared isVisibleConnectedEditable on event.target & chronicleModal destroy() teardown order', () => {
  it('[P1-3] codexModal: target=detachedInput and target=hiddenInput do NOT block / or Arrow*/Home/End navigation', () => {
    activeDom = installFakeDom();

    const detachedInput = new FakeElement('input');
    expect(detachedInput.isConnected).toBe(false);
    const hiddenWrap = new FakeElement('div');
    hiddenWrap.hidden = true;
    const hiddenInput = new FakeElement('input');
    hiddenWrap.appendChild(hiddenInput);
    activeDom.host.appendChild(hiddenWrap);

    const threeEntryCodex = makeCodexView([
      makeCodexEntry({ speciesId: 'moss_gnawer', name: '苔蚀兽', boundCount: 1 }),
      makeCodexEntry({ speciesId: 'stone_seal', name: '石印兽', clan: 'seal', element: 'earth', boundCount: 1 }),
      makeCodexEntry({ speciesId: 'cinder_fox', name: '烛烬兽', clan: 'ember', element: 'fire', boundCount: 1 }),
    ]);

    for (const [label, staleTarget] of [
      ['detachedInput', detachedInput],
      ['hiddenInput', hiddenInput],
    ] as const) {
      const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, vi.fn(), {
        persistSkipState: false,
      });
      codex.open(threeEntryCodex);

      const searchInput = activeDom.host.findByClass('nc-codex-search-input')!;
      const cards = activeDom.host.findAll((node) => node.classList.contains('nc-codex-card'));
      expect(searchInput).toBeTruthy();
      expect(cards).toHaveLength(3);
      expect(cards[0]!.classList.contains('nc-codex-card--selected')).toBe(true);

      // 1. '/' with stale target focuses searchInput
      cards[0]!.focus();
      const slashRes = activeDom.dispatchWindowKeyDown({
        key: '/',
        code: 'Slash',
        target: staleTarget as unknown as EventTarget,
      });
      expect(slashRes.defaultPrevented, `codex '/' with target=${label}`).toBe(true);
      expect(activeDom.doc.activeElement === searchInput).toBe(true);

      // 2. ArrowRight / ArrowDown / ArrowLeft / ArrowUp / End / Home with stale target
      cards[0]!.focus();
      const navSteps = [
        { key: 'ArrowRight', code: 'ArrowRight', expectedIdx: 1 },
        { key: 'ArrowDown', code: 'ArrowDown', expectedIdx: 2 },
        { key: 'ArrowLeft', code: 'ArrowLeft', expectedIdx: 1 },
        { key: 'ArrowUp', code: 'ArrowUp', expectedIdx: 0 },
        { key: 'End', code: 'End', expectedIdx: 2 },
        { key: 'Home', code: 'Home', expectedIdx: 0 },
      ] as const;

      for (const step of navSteps) {
        const res = activeDom.dispatchWindowKeyDown({
          key: step.key,
          code: step.code,
          target: staleTarget as unknown as EventTarget,
        });
        expect(res.defaultPrevented, `codex ${step.key} with target=${label}`).toBe(true);
        expect(
          cards[step.expectedIdx]!.classList.contains('nc-codex-card--selected'),
          `codex ${step.key} selects card[${step.expectedIdx}] (${label})`,
        ).toBe(true);
        expect(activeDom.doc.activeElement === cards[step.expectedIdx]).toBe(true);
      }

      codex.destroy();
    }
  });

  it('[P1-3] chronicleModal.destroy() blurs internal child nodes before detaching children and cleans up focus when wasOpen===false without stealing external focus', () => {
    activeDom = installFakeDom();
    const summary = summarizeMetaChronicle(createDefaultMetaProgress());

    // 1. wasOpen === true, null previouslyFocused, focus on child inside diffGridEl -> blurred BEFORE diffGridEl.replaceChildren()
    activeDom.doc.activeElement = null;
    const chron1 = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onClose: vi.fn(),
    });
    chron1.open(summary);
    const diffCard1 = activeDom.host.findByClass('nc-chronicle-diff-card')!;
    expect(diffCard1).toBeTruthy();
    diffCard1.focus();
    expect(activeDom.doc.activeElement === diffCard1).toBe(true);

    chron1.destroy();
    expect(chron1.isOpen()).toBe(false);
    expect(
      activeDom.doc.activeElement === null,
      'destroy() while open with null previouslyFocused blurs focused diffGridEl child before replaceChildren()',
    ).toBe(true);

    // 2. wasOpen === true, detached previouslyFocused, focus on child inside ledgerEl -> blurred BEFORE ledgerEl.replaceChildren()
    const detachedOpener = new FakeElement('button');
    activeDom.host.appendChild(detachedOpener);
    detachedOpener.focus();
    const chron2 = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onClose: vi.fn(),
    });
    chron2.open(summary);
    detachedOpener.remove();
    expect(detachedOpener.isConnected).toBe(false);
    const ledgerChild2 = activeDom.host.findByClass('nc-chronicle-empty')!;
    expect(ledgerChild2).toBeTruthy();
    ledgerChild2.focus();
    expect(activeDom.doc.activeElement === ledgerChild2).toBe(true);

    chron2.destroy();
    expect(
      activeDom.doc.activeElement === null,
      'destroy() while open with detached previouslyFocused blurs focused ledgerEl child before replaceChildren()',
    ).toBe(true);

    // 3. wasOpen === true, connected external previouslyFocused -> restores focus cleanly to external opener
    const connectedOpener = new FakeElement('button');
    activeDom.host.appendChild(connectedOpener);
    connectedOpener.focus();
    const chron3 = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onClose: vi.fn(),
    });
    chron3.open(summary);
    const diffCard3 = activeDom.host.findByClass('nc-chronicle-diff-card')!;
    diffCard3.focus();
    expect(activeDom.doc.activeElement === diffCard3).toBe(true);

    chron3.destroy();
    expect(
      activeDom.doc.activeElement === connectedOpener,
      'destroy() while open restores focus to connected external opener',
    ).toBe(true);

    // 4. wasOpen === false (closed), stale focus still inside modal (diffGridEl child & backupInput) -> blurred before replaceChildren() without stealing external focus
    const externalBtn = new FakeElement('button');
    activeDom.host.appendChild(externalBtn);
    const externalFocusSpy = vi.spyOn(externalBtn, 'focus');

    const chron4 = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onClose: vi.fn(),
    });
    externalBtn.focus();
    externalFocusSpy.mockClear();
    chron4.open(summary);
    chron4.close();
    expect(chron4.isOpen()).toBe(false);
    expect(externalFocusSpy).toHaveBeenCalledTimes(1);
    externalFocusSpy.mockClear();

    const diffCard4 = activeDom.host.findByClass('nc-chronicle-diff-card')!;
    expect(diffCard4).toBeTruthy();
    diffCard4.focus();
    expect(activeDom.doc.activeElement === diffCard4).toBe(true);

    chron4.destroy();
    expect(
      activeDom.doc.activeElement === null,
      'destroy() when wasOpen===false blurs stale internal diffGridEl child before replaceChildren()',
    ).toBe(true);
    expect(
      externalFocusSpy,
      'destroy() when wasOpen===false must not spuriously refocus external button',
    ).not.toHaveBeenCalled();

    // 5. wasOpen === false (never opened), stale focus on backupInput -> blurred; external focus untouched when activeElement is outside modal
    const chron5 = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onClose: vi.fn(),
    });
    const backupInput5 = activeDom.host.findByClass('nc-chronicle-backup-input')!;
    expect(backupInput5).toBeTruthy();
    backupInput5.focus();
    expect(activeDom.doc.activeElement === backupInput5).toBe(true);

    chron5.destroy();
    expect(
      activeDom.doc.activeElement === null,
      'destroy() on never-opened modal blurs stale internal backupInput',
    ).toBe(true);

    const chron6 = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onClose: vi.fn(),
    });
    externalBtn.focus();
    externalFocusSpy.mockClear();
    chron6.destroy();
    expect(
      activeDom.doc.activeElement === externalBtn,
      'destroy() when wasOpen===false preserves external activeElement untouched',
    ).toBe(true);
    expect(externalFocusSpy).not.toHaveBeenCalled();
  });

  it('[RedTeam 19aee2db R2-2 P2] all 6 remaining modals ignore hidden/detached editable event.target and dialogLayering/pactReplaceModal resist throwing tagName on contentEditable', () => {
    activeDom = installFakeDom();

    const selfHiddenInput = new FakeElement('input');
    selfHiddenInput.hidden = true;
    activeDom.host.appendChild(selfHiddenInput);

    const hiddenAncestor = new FakeElement('div');
    hiddenAncestor.hidden = true;
    const hiddenChildInput = new FakeElement('input');
    hiddenAncestor.appendChild(hiddenChildInput);
    activeDom.host.appendChild(hiddenAncestor);

    const detachedInput = new FakeElement('input');
    expect(detachedInput.isConnected).toBe(false);

    const staleTargets = [
      ['selfHiddenInput', selfHiddenInput],
      ['hiddenChildInput', hiddenChildInput],
      ['detachedInput', detachedInput],
    ] as const;

    // 1. All 6 modals MUST still handle Escape when event.target is a stale hidden/detached <input>
    for (const [label, staleTarget] of staleTargets) {
      // AltarOfferModal
      const altarChoose = vi.fn();
      const altar = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
        onChoose: altarChoose,
      });
      altar.update(makeAltarOffer());
      const altarEsc = activeDom.dispatchWindowKeyDown({
        key: 'Escape',
        code: 'Escape',
        target: staleTarget as unknown as EventTarget,
      });
      expect(altarEsc.defaultPrevented, `altar Escape with target=${label}`).toBe(true);
      expect(altarChoose, `altar onChoose('leave') with target=${label}`).toHaveBeenCalledWith('leave');
      altar.destroy();

      // EliteTrialModal
      const eliteChoose = vi.fn();
      const elite = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
        onChoose: eliteChoose,
      });
      elite.update(makeEliteTrial());
      const eliteEsc = activeDom.dispatchWindowKeyDown({
        key: 'Escape',
        code: 'Escape',
        target: staleTarget as unknown as EventTarget,
      });
      expect(eliteEsc.defaultPrevented, `elite Escape with target=${label}`).toBe(true);
      expect(eliteChoose, `elite onChoose('leave') with target=${label}`).toHaveBeenCalledWith('leave');
      elite.destroy();

      // PactReplaceModal
      const pactCancel = vi.fn();
      const pact = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
        onSelectSlot: vi.fn(),
        onCancel: pactCancel,
      });
      pact.open(makePactReplaceRequest());
      const pactEsc = activeDom.dispatchWindowKeyDown({
        key: 'Escape',
        code: 'Escape',
        target: staleTarget as unknown as EventTarget,
      });
      expect(pactEsc.defaultPrevented, `pact Escape with target=${label}`).toBe(true);
      expect(pactCancel, `pact onCancel with target=${label}`).toHaveBeenCalledTimes(1);
      pact.destroy();

      // SanctuaryModal
      const sancChoose = vi.fn();
      const sanc = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
        onChoose: sancChoose,
      });
      sanc.update(makeSanctuaryPrompt());
      const sancEsc = activeDom.dispatchWindowKeyDown({
        key: 'Escape',
        code: 'Escape',
        target: staleTarget as unknown as EventTarget,
      });
      expect(sancEsc.defaultPrevented, `sanctuary Escape with target=${label}`).toBe(true);
      expect(sancChoose, `sanctuary onChoose('leave') with target=${label}`).toHaveBeenCalledWith('leave');
      sanc.destroy();

      // ShrineOfferModal
      const shrineSkip = vi.fn();
      const shrine = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
        onPick: vi.fn(),
        onSkip: shrineSkip,
      });
      shrine.update(makeShrineOffer());
      const shrineEsc = activeDom.dispatchWindowKeyDown({
        key: 'Escape',
        code: 'Escape',
        target: staleTarget as unknown as EventTarget,
      });
      expect(shrineEsc.defaultPrevented, `shrine Escape with target=${label}`).toBe(true);
      expect(shrineSkip, `shrine onSkip with target=${label}`).toHaveBeenCalledTimes(1);
      shrine.destroy();

      // VaultOfferModal
      const vaultChoose = vi.fn();
      const vault = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
        onChoose: vaultChoose,
      });
      vault.update(makeVaultPrompt());
      const vaultEsc = activeDom.dispatchWindowKeyDown({
        key: 'Escape',
        code: 'Escape',
        target: staleTarget as unknown as EventTarget,
      });
      expect(vaultEsc.defaultPrevented, `vault Escape with target=${label}`).toBe(true);
      expect(vaultChoose, `vault onChoose('leave') with target=${label}`).toHaveBeenCalledWith('leave');
      vault.destroy();
    }

    // 2. dialogLayering.isVisibleConnectedEditable & PactReplaceModal resist throwing tagName getter on connected contentEditable
    const hostileEditable = new FakeElement('div');
    activeDom.host.appendChild(hostileEditable);
    Object.defineProperty(hostileEditable, 'tagName', {
      configurable: true,
      get() {
        throw new Error('hostile tagName getter');
      },
    });
    Object.defineProperty(hostileEditable, 'isContentEditable', {
      configurable: true,
      value: true,
    });
    expect(isVisibleConnectedEditable(hostileEditable)).toBe(true);

    const pactCancelHostile = vi.fn();
    const pactSelectHostile = vi.fn();
    const pactHostile = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot: pactSelectHostile,
      onCancel: pactCancelHostile,
    });
    pactHostile.open(makePactReplaceRequest());
    activeDom.doc.activeElement = hostileEditable;
    const escHostile = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
    const d1Hostile = activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
    expect(escHostile.defaultPrevented, 'pact Escape yields to throwing-tagName contentEditable').toBe(false);
    expect(d1Hostile.defaultPrevented, 'pact Digit1 yields to throwing-tagName contentEditable').toBe(false);
    expect(pactCancelHostile).not.toHaveBeenCalled();
    expect(pactSelectHostile).not.toHaveBeenCalled();
    activeDom.doc.activeElement = null;
    hostileEditable.remove();
    pactHostile.destroy();
  });

  it('[RedTeam 24b4ea97 P1 #3 & P2 #5] pactReplaceModal ignores Text nodes inside hidden contenteditable, chronicleModal survives window===null, and dialogLayering survives document===null', () => {
    activeDom = installFakeDom();

    // 1. [P1 #3] Connected Text node inside <div hidden><div contenteditable="true">hello</div></div>
    //    and <div contenteditable="true" hidden>hello</div> MUST NOT block PactReplaceModal Escape!
    const hiddenOuter = new FakeElement('div');
    hiddenOuter.hidden = true;
    const ceInner = new FakeElement('div');
    ceInner.setAttribute('contenteditable', 'true');
    ceInner.isContentEditable = true;
    hiddenOuter.appendChild(ceInner);
    activeDom.host.appendChild(hiddenOuter);

    const textInHiddenOuter = {
      nodeType: 3,
      isConnected: true,
      parentElement: ceInner,
      parentNode: ceInner,
    };

    const hiddenSelfCe = new FakeElement('div');
    hiddenSelfCe.hidden = true;
    hiddenSelfCe.setAttribute('contenteditable', 'true');
    hiddenSelfCe.isContentEditable = true;
    activeDom.host.appendChild(hiddenSelfCe);

    const textInHiddenSelf = {
      nodeType: 3,
      isConnected: true,
      parentElement: hiddenSelfCe,
      parentNode: hiddenSelfCe,
    };

    for (const [label, textTarget] of [
      ['textInHiddenOuter', textInHiddenOuter],
      ['textInHiddenSelf', textInHiddenSelf],
    ] as const) {
      const onCancel = vi.fn();
      const pact = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
        onSelectSlot: vi.fn(),
        onCancel,
      });
      pact.open(makePactReplaceRequest());
      const res = activeDom.dispatchWindowKeyDown({
        key: 'Escape',
        code: 'Escape',
        target: textTarget as unknown as EventTarget,
      });
      expect(res.defaultPrevented, `pact Escape with ${label}`).toBe(true);
      expect(onCancel, `pact onCancel with ${label}`).toHaveBeenCalledTimes(1);
      pact.destroy();
    }

    // 2. [P2 #5a] chronicleModal getComputedStyleSafe MUST NOT throw when globalThis.window === null
    const chronicle = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onClose: vi.fn(),
    });
    const otherDlg = new FakeElement('div');
    otherDlg.setAttribute('role', 'dialog');
    activeDom.host.appendChild(otherDlg);
    const summary = summarizeMetaChronicle(createDefaultMetaProgress());
    chronicle.open(summary);

    const origWin = globalThis.window;
    try {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        writable: true,
        value: null,
      });
      expect(() =>
        activeDom!.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' }),
      ).not.toThrow();
    } finally {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        writable: true,
        value: origWin,
      });
      chronicle.destroy();
    }

    // 3. [P2 #5b] dialogLayering.hasHigherVisibleDialog MUST NOT throw when globalThis.document === null
    const dlgA = new FakeElement('div');
    dlgA.setAttribute('role', 'dialog');
    activeDom.host.appendChild(dlgA);
    const origDoc = globalThis.document;
    try {
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        writable: true,
        value: null,
      });
      expect(() =>
        hasHigherVisibleDialog(
          dlgA as unknown as HTMLElement,
          activeDom!.host as unknown as ParentNode,
        ),
      ).not.toThrow();
    } finally {
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        writable: true,
        value: origDoc,
      });
    }
  });
});
