import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  mountAltarOfferModal,
  type AltarOfferModalView,
} from '../src/ui/altarOfferModal';
import {
  mountEliteTrialModal,
  type EliteTrialModalView,
} from '../src/ui/eliteTrialModal';
import {
  mountPactReplaceModal,
  type PactReplaceRequest,
} from '../src/ui/pactReplaceModal';
import { mountSanctuaryModal } from '../src/ui/sanctuaryModal';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import { mountVaultOfferModal } from '../src/ui/vaultOfferModal';
import type {
  SanctuaryPromptView,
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
  public tabIndex = -1;
  public width = 0;
  public height = 0;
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

  public getContext(): null {
    return null;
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

function installFakeDom(): InstalledDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
  activeHost = host;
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

    // Also guard <input>, <select>, and contentEditable targets directly
    const input = new FakeElement('input');
    const select = new FakeElement('select');
    const editableDiv = new FakeElement('div');
    editableDiv.isContentEditable = true;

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
