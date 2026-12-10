import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { findForbiddenTerm } from '../src/data/index';
import type { SanctuaryChoice } from '../src/sim/index';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import type { BaseCampLastRunView, BaseCampView } from '../src/ui/baseCampView';
import {
  mountEliteTrialModal,
  type EliteTrialChoice,
  type EliteTrialModalView,
} from '../src/ui/eliteTrialModal';
import { mountSanctuaryModal } from '../src/ui/sanctuaryModal';
import type { SanctuaryPromptView } from '../src/ui/viewModel';

// =============================================================================
// Headless DOM Harness (realistic focusability & optional stub-DOM .dataset)
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly fn: (ev: unknown) => void;
  readonly capture: boolean;
}

const NATIVELY_FOCUSABLE_TAGS = new Set(['BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'A']);

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;

interface FakeElementOptions {
  readonly omitDataset?: boolean;
  readonly omitRemoveAttribute?: boolean;
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public type = '';
  public title = '';
  public hidden = false;
  public disabled = false;
  public value = '';
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollHeight = 0;
  public clientHeight = 0;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public dataset: Record<string, string | undefined> | undefined;
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  public focusCalls = 0;
  private _text = '';
  private _tabIndex: number | undefined = undefined;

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

  public setAttribute?: (name: string, value: string) => void;
  public getAttribute?: (name: string) => string | null;
  public removeAttribute?: (name: string) => void;

  constructor(tagName: string, options?: FakeElementOptions) {
    this.tagName = tagName.toUpperCase();
    this.dataset = options?.omitDataset ? undefined : {};
    this.setAttribute = (name: string, value: string): void => {
      this.attributes.set(name, String(value));
      if (name === 'id') this.id = String(value);
      if (name === 'tabindex') {
        const parsed = Number.parseInt(value, 10);
        if (Number.isFinite(parsed)) this._tabIndex = parsed;
      }
    };
    this.getAttribute = (name: string): string | null => this.attributes.get(name) ?? null;
    if (!options?.omitRemoveAttribute) {
      this.removeAttribute = (name: string): void => {
        this.attributes.delete(name);
      };
    }
  }

  public get tabIndex(): number {
    if (this._tabIndex !== undefined) return this._tabIndex;
    return NATIVELY_FOCUSABLE_TAGS.has(this.tagName) ? 0 : -1;
  }

  public set tabIndex(v: number) {
    this._tabIndex = v;
    this.attributes.set('tabindex', String(v));
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(v: string) {
    this._text = v;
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

  public contains(node: unknown): boolean {
    let cur = node as FakeElement | null;
    while (cur !== null && cur !== undefined) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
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
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode !== null) this.parentNode.removeChild(this);
  }

  public addEventListener(
    type: string,
    fn: (ev: unknown) => void,
    options?: boolean | { readonly capture?: boolean; readonly passive?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    this.listeners.push({ type, fn, capture });
  }

  public removeEventListener(
    type: string,
    fn: (ev: unknown) => void,
    options?: boolean | { readonly capture?: boolean; readonly passive?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const idx = this.listeners.findIndex(
      (l) => l.type === type && l.fn === fn && l.capture === capture,
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public dispatchEvent(ev: { type: string; target?: unknown }): void {
    const eventObj = ev.target === undefined ? { ...ev, target: this } : ev;
    for (const l of [...this.listeners]) {
      if (l.type === ev.type) l.fn(eventObj);
    }
  }

  public click(): void {
    this.dispatchEvent({ type: 'click', target: this });
  }

  public focus(): void {
    this.focusCalls += 1;
    // Match real HTML focusability: natively focusable (not disabled) OR explicit tabindex attribute
    const nativelyFocusable = NATIVELY_FOCUSABLE_TAGS.has(this.tagName) && !this.disabled;
    const explicitlyFocusable = this.attributes.has('tabindex');
    if (!nativelyFocusable && !explicitlyFocusable) {
      return;
    }
    if (activeDoc) activeDoc.activeElement = this;
    this.dispatchEvent({ type: 'focus', target: this });
  }

  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) activeDoc.activeElement = null;
    this.dispatchEvent({ type: 'blur', target: this });
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (selector === '[role="dialog"]' && cur.attributes.get('role') === 'dialog') return cur;
      if (selector === '[hidden]' && cur.hidden) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    if (selector === '[role="dialog"]') {
      return this.findAll((el) => el.attributes.get('role') === 'dialog');
    }
    if (selector === 'button') {
      return this.findAll((el) => el.tagName === 'BUTTON');
    }
    return [];
  }

  public getContext(): CanvasRenderingContext2D | null {
    return null;
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    if (pred(this)) out.push(this);
    for (const c of this.children) out.push(...c.findAll(pred));
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }

  public findAllByClass(token: string): FakeElement[] {
    return this.findAll((el) => el.classList.contains(token));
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

interface KeyDispatchResult {
  readonly defaultPrevented: boolean;
  readonly propagationStopped: boolean;
  readonly immediatePropagationStopped: boolean;
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly doc: { activeElement: FakeElement | null };
  dispatchWindowKeyDown(init: {
    readonly key: string;
    readonly code?: string;
    readonly shiftKey?: boolean;
    readonly ctrlKey?: boolean;
    readonly metaKey?: boolean;
    readonly altKey?: boolean;
    readonly repeat?: boolean;
    readonly isComposing?: boolean;
    readonly target?: EventTarget | null;
  }): KeyDispatchResult;
  restore(): void;
}

let activeDom: InstalledDom | null = null;

function installFakeDom(options?: FakeElementOptions): InstalledDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const host = new FakeElement('div', options);
  const winListeners: ListenerEntry[] = [];
  const doc = {
    activeElement: null as FakeElement | null,
    body: new FakeElement('body', options),
    addEventListener() {},
    removeEventListener() {},
    createElement: (tag: string) => new FakeElement(tag, options),
  };

  activeHost = host;
  activeDoc = doc;

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search: '' },
    addEventListener(
      type: string,
      fn: (ev: unknown) => void,
      opts?: boolean | { readonly capture?: boolean },
    ) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      winListeners.push({ type, fn, capture });
    },
    removeEventListener(
      type: string,
      fn: (ev: unknown) => void,
      opts?: boolean | { readonly capture?: boolean },
    ) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const idx = winListeners.findIndex(
        (l) => l.type === type && l.fn === fn && l.capture === capture,
      );
      if (idx >= 0) winListeners.splice(idx, 1);
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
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
    dispatchWindowKeyDown(init) {
      let prevented = false;
      let stopped = false;
      let immediateStopped = false;
      const ev = {
        key: init.key,
        code: init.code ?? init.key,
        shiftKey: init.shiftKey ?? false,
        ctrlKey: init.ctrlKey ?? false,
        metaKey: init.metaKey ?? false,
        altKey: init.altKey ?? false,
        repeat: init.repeat ?? false,
        isComposing: init.isComposing ?? false,
        target: init.target ?? (doc.activeElement as unknown as EventTarget | null) ?? null,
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
      for (const l of [...winListeners]) {
        if (l.type !== 'keydown') continue;
        l.fn(ev);
        if (immediateStopped) break;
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

function createSanctuaryPrompt(overrides: Partial<SanctuaryPromptView> = {}): SanctuaryPromptView {
  return {
    sanctuaryId: 'sanctuary_r69_b2',
    floor: 2,
    floorHostility: 20,
    livingCount: 2,
    faintedCount: 1,
    partyCount: 3,
    kindleLivingHealPct: 45,
    kindleRevivePct: 35,
    kindleHostilityDelta: 10,
    kindleTotalHeal: 64,
    meditateHostilityRelief: 15,
    meditateActualHostilityDelta: -15,
    meditateLivingHealPct: 15,
    meditateTotalHeal: 22,
    meditateChargeGain: 1,
    ...overrides,
  };
}

function createBaseCampFixture(lastRun: BaseCampLastRunView | null): BaseCampView {
  return {
    codexBoundCount: 6,
    codexTotalSpecies: 48,
    globalBonusPct: 1.2,
    globalBonusSummary: '已结契 6/48，全员属性 +1.2%',
    runsAttempted: 2,
    runsCompleted: 0,
    bestFloor: 3,
    maxPartySize: 3,
    defaultStarterIds: ['echo_eave'],
    selectedStarterIds: ['echo_eave'],
    unlockedCount: 1,
    lockedCount: 0,
    starters: [
      {
        speciesId: 'echo_eave',
        name: '檐鸣兽',
        clan: 'echo',
        element: 'metal',
        rarity: 'common',
        roleLabel: '速攻回声',
        habitatLabel: '第 1 层 · 残灯外庭',
        minFloor: 1,
        maxHp: 78,
        atk: 18,
        def: 12,
        spd: 15,
        state: 'selected',
        selectedSlotNumber: 1,
        unlockConditionLabel: '初始首发',
        unlockProgressLabel: null,
        unlockedJustNow: false,
        discovered: true,
      },
    ],
    lastRun,
  };
}

// =============================================================================
// Fix 1 (53ac41a8 [P1-4] + [P1-5] + [P2-3]): sanctuaryModal.ts
// =============================================================================

describe('R69-B2 Fix 1: sanctuaryModal hostility math, safeInt sanitization, focus trap, IME guard, Arrow cycling & higher-dialog focus guard', () => {
  it('[P1-4] computes meditateAfterHostility from actualDrop (meditateActualHostilityDelta) and separates floorHostility === 0 from floorHostility > 0 && actualDrop === 0', () => {
    activeDom = installFakeDom();
    const modal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });

    try {
      // Case 1: actual drop (-8) differs from nominal meditateHostilityRelief (15) -> 20 -> 12 (NEVER 20 -> 5!)
      modal.update(
        createSanctuaryPrompt({
          floorHostility: 20,
          meditateHostilityRelief: 15,
          meditateActualHostilityDelta: -8,
        }),
      );
      const status1 = activeDom.host.findByClass('nc-sanctuary-status')!.textContent;
      const med1 = activeDom.host.findByClass('nc-sanctuary-card--meditate')!.textContent;
      expect(status1).toContain('当前本层敌意 20');
      expect(med1).toContain('本层敌意 -8（20 → 12）');
      expect(med1).not.toContain('20 → 5');

      // Case 2: floorHostility > 0 but meditateActualHostilityDelta === 0 -> NEVER contradicts statusEl with "已为 0"!
      modal.update(
        createSanctuaryPrompt({
          floorHostility: 20,
          meditateHostilityRelief: 15,
          meditateActualHostilityDelta: 0,
        }),
      );
      const status2 = activeDom.host.findByClass('nc-sanctuary-status')!.textContent;
      const med2 = activeDom.host.findByClass('nc-sanctuary-card--meditate')!.textContent;
      expect(status2).toContain('当前本层敌意 20');
      expect(med2).toContain('本层敌意维持 20（当前效果受限，不降低）');
      expect(med2).not.toContain('本层敌意已为 0');

      // Case 3: floorHostility === 0 && actualDrop === 0 -> preserves canonical "已为 0" copy
      modal.update(
        createSanctuaryPrompt({
          floorHostility: 0,
          meditateHostilityRelief: 15,
          meditateActualHostilityDelta: 0,
        }),
      );
      const med3 = activeDom.host.findByClass('nc-sanctuary-card--meditate')!.textContent;
      expect(med3).toContain('本层敌意已为 0（至多减 15）');

      // Case 4: Overshoot negative delta (-15 on floorHostility 6) clamps actualDrop to 6 -> -6 (6 -> 0)
      modal.update(
        createSanctuaryPrompt({
          floorHostility: 6,
          meditateHostilityRelief: 15,
          meditateActualHostilityDelta: -15,
        }),
      );
      const med4 = activeDom.host.findByClass('nc-sanctuary-card--meditate')!.textContent;
      expect(med4).toContain('本层敌意 -6（6 → 0）');

      // Case 5: Malformed positive meditateActualHostilityDelta (+5) is NOT treated as a drop
      modal.update(
        createSanctuaryPrompt({
          floorHostility: 20,
          meditateHostilityRelief: 15,
          meditateActualHostilityDelta: 5,
        }),
      );
      const med5 = activeDom.host.findByClass('nc-sanctuary-card--meditate')!.textContent;
      expect(med5).toContain('本层敌意维持 20（当前效果受限，不降低）');
      expect(med5).not.toContain('本层敌意 -5');
    } finally {
      modal.destroy();
    }
  });

  it('[P1-4] sanitizes NaN / Infinity / -Infinity across all SanctuaryPromptView numeric fields without rendering NaN/Infinity or falsely claiming full HP', () => {
    activeDom = installFakeDom();
    const modal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });

    try {
      modal.update(
        createSanctuaryPrompt({
          floor: Number.NaN,
          floorHostility: Number.POSITIVE_INFINITY,
          livingCount: Number.NaN,
          faintedCount: Number.NEGATIVE_INFINITY,
          partyCount: Number.NaN,
          kindleLivingHealPct: Number.NaN,
          kindleRevivePct: Number.POSITIVE_INFINITY,
          kindleHostilityDelta: Number.NaN,
          kindleTotalHeal: Number.NaN,
          meditateHostilityRelief: Number.POSITIVE_INFINITY,
          meditateActualHostilityDelta: Number.NaN,
          meditateLivingHealPct: Number.NaN,
          meditateTotalHeal: Number.POSITIVE_INFINITY,
          meditateChargeGain: Number.NaN,
        }),
      );

      const allText = activeDom.host.textContent;
      expect(allText).not.toContain('NaN');
      expect(allText).not.toContain('Infinity');
      expect(activeDom.host.findByClass('nc-sanctuary-title')!.textContent).toBe('第 1 层 · 憩息火盆');
      expect(activeDom.host.findByClass('nc-sanctuary-card--kindle')!.textContent).not.toContain(
        '当前全队已满血',
      );
      expect(activeDom.host.findByClass('nc-sanctuary-card--meditate')!.textContent).not.toContain(
        '存活成员已满血',
      );

      // Transition from NaN heal -> genuine finite 0 heal with 0 fainted updates DOM to truthful full-HP note
      modal.update(
        createSanctuaryPrompt({
          faintedCount: 0,
          livingCount: 3,
          partyCount: 3,
          kindleTotalHeal: 0,
          meditateTotalHeal: 0,
        }),
      );
      expect(activeDom.host.findByClass('nc-sanctuary-card--kindle')!.textContent).toContain(
        '当前全队已满血',
      );
      expect(activeDom.host.findByClass('nc-sanctuary-card--meditate')!.textContent).toContain(
        '存活成员已满血',
      );

      // Finite 0 kindleTotalHeal with faintedCount > 0 still never claims "当前全队已满血"
      modal.update(
        createSanctuaryPrompt({
          faintedCount: 1,
          livingCount: 2,
          partyCount: 3,
          kindleTotalHeal: 0,
        }),
      );
      expect(activeDom.host.findByClass('nc-sanctuary-card--kindle')!.textContent).not.toContain(
        '当前全队已满血',
      );
    } finally {
      modal.destroy();
    }
  });

  it('[P1-5] sets dialog.tabIndex = -1 for empty focus trap, guards IME (isComposing / Process), and supports ArrowLeft/Right/Up/Down focus cycling', () => {
    activeDom = installFakeDom();
    const chosen: SanctuaryChoice[] = [];
    const modal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (c) => chosen.push(c),
    });

    try {
      modal.update(createSanctuaryPrompt());
      const dialog = activeDom.host.findByClass('nc-sanctuary-modal')!;
      const cards = activeDom.host.findAllByClass('nc-sanctuary-card');
      const leaveBtn = activeDom.host.findByClass('nc-sanctuary-leave-btn')!;
      expect(cards).toHaveLength(2);

      // 1. dialog has explicit tabindex="-1" so focus trap works when focusables.length === 0
      expect(dialog.getAttribute?.('tabindex')).toBe('-1');
      expect(dialog.tabIndex).toBe(-1);

      cards[0]!.disabled = true;
      cards[1]!.disabled = true;
      leaveBtn.disabled = true;
      activeDom.doc.activeElement = null;
      const emptyTab = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(emptyTab).toEqual({
        defaultPrevented: true,
        propagationStopped: true,
        immediatePropagationStopped: true,
      });
      expect(activeDom.doc.activeElement).toBe(dialog);

      // Restore enabled buttons
      cards[0]!.disabled = false;
      cards[1]!.disabled = false;
      leaveBtn.disabled = false;
      cards[0]!.focus();

      // 2. IME guard: isComposing === true and key === 'Process' must be ignored cleanly
      for (const imeInit of [
        { key: '1', code: 'Digit1', isComposing: true },
        { key: '2', code: 'Digit2', isComposing: true },
        { key: 'Escape', code: 'Escape', isComposing: true },
        { key: 'ArrowRight', code: 'ArrowRight', isComposing: true },
        { key: 'Process', code: 'Digit1' },
        { key: 'Process', code: 'Digit2' },
        { key: 'Process', code: 'ArrowRight' },
      ]) {
        const res = activeDom.dispatchWindowKeyDown(imeInit);
        expect(res.defaultPrevented).toBe(false);
        expect(res.immediatePropagationStopped).toBe(false);
      }
      expect(chosen).toEqual([]);
      expect(activeDom.doc.activeElement).toBe(cards[0]);

      // 3. ArrowRight / ArrowDown / ArrowLeft / ArrowUp focus cycling
      const arRight = activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
      expect(arRight).toEqual({
        defaultPrevented: true,
        propagationStopped: true,
        immediatePropagationStopped: true,
      });
      expect(activeDom.doc.activeElement).toBe(cards[1]);

      activeDom.dispatchWindowKeyDown({ key: 'ArrowDown', code: 'ArrowDown' });
      expect(activeDom.doc.activeElement).toBe(leaveBtn);

      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
      expect(activeDom.doc.activeElement).toBe(cards[0]);

      activeDom.dispatchWindowKeyDown({ key: 'ArrowLeft', code: 'ArrowLeft' });
      expect(activeDom.doc.activeElement).toBe(leaveBtn);

      activeDom.dispatchWindowKeyDown({ key: 'ArrowUp', code: 'ArrowUp' });
      expect(activeDom.doc.activeElement).toBe(cards[1]);

      expect(chosen).toEqual([]);
    } finally {
      modal.destroy();
    }
  });

  it('[P2-3] guards sanctuaryModal open, re-render, and close focus against stealing focus from a higher open dialog', () => {
    activeDom = installFakeDom();
    const modal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });

    const higherDialog = new FakeElement('section');
    higherDialog.setAttribute?.('role', 'dialog');
    const higherBtn = new FakeElement('button');
    higherDialog.appendChild(higherBtn);
    activeDom.host.appendChild(higherDialog);
    higherBtn.focus();

    try {
      // Initial open while higher dialog is visible -> must NOT steal focus
      modal.update(createSanctuaryPrompt({ floorHostility: 16 }));
      expect(modal.isOpen()).toBe(true);
      expect(activeDom.doc.activeElement).toBe(higherBtn);

      // Re-render while higher dialog is visible -> must NOT steal focus
      modal.update(createSanctuaryPrompt({ floorHostility: 22 }));
      expect(activeDom.doc.activeElement).toBe(higherBtn);

      // Close while higher dialog is visible -> must NOT steal focus
      modal.update(null);
      expect(modal.isOpen()).toBe(false);
      expect(activeDom.doc.activeElement).toBe(higherBtn);

      // [P2-1] Open while higher dialog visible (must not capture higherBtn), hide higher dialog, then close -> must NOT refocus hidden higherBtn
      modal.update(createSanctuaryPrompt({ floorHostility: 24 }));
      higherDialog.hidden = true;
      activeDom.doc.activeElement = null;
      modal.update(null);
      expect(activeDom.doc.activeElement).not.toBe(higherBtn);

      // Once higher dialog hides, opening sanctuaryModal focuses first card normally
      modal.update(createSanctuaryPrompt({ floorHostility: 18 }));
      expect(activeDom.doc.activeElement).toBe(activeDom.host.findAllByClass('nc-sanctuary-card')[0]);

      // Modifier-key ArrowRight must NOT cycle focus
      const firstCard = activeDom.host.findAllByClass('nc-sanctuary-card')[0]!;
      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight', ctrlKey: true });
      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight', altKey: true });
      expect(activeDom.doc.activeElement).toBe(firstCard);

      // [P1-1] destroy() while higher dialog is visible & activeElement is null must NOT restore focus to prevBtn underneath
      const prevBtn = new FakeElement('button');
      activeDom.host.appendChild(prevBtn);
      modal.update(null);
      prevBtn.focus();
      modal.update(createSanctuaryPrompt({ floorHostility: 19 }));
      higherDialog.hidden = false;
      activeDom.doc.activeElement = null;
      modal.destroy();
      expect(activeDom.doc.activeElement).not.toBe(prevBtn);
    } finally {
      modal.destroy();
    }
  });

  it('[P1-2] opening sanctuaryModal above an earlier/lower focused dialog focuses topmost modal and keeps keyboard active', () => {
    activeDom = installFakeDom();
    const lowerDialog = new FakeElement('section');
    lowerDialog.setAttribute?.('role', 'dialog');
    const lowerBtn = new FakeElement('button');
    lowerDialog.appendChild(lowerBtn);
    activeDom.host.appendChild(lowerDialog);
    lowerBtn.focus();

    const chosen: SanctuaryChoice[] = [];
    const modal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (c) => chosen.push(c),
    });
    try {
      modal.update(createSanctuaryPrompt({ floorHostility: 14 }));
      const firstCard = activeDom.host.findAllByClass('nc-sanctuary-card')[0]!;
      expect(activeDom.doc.activeElement).toBe(firstCard);
      activeDom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' });
      expect(chosen).toEqual(['meditate']);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// Fix 2 (53ac41a8 [P1-3] + [P2-2] + [P2-3]): eliteTrialModal.ts
// =============================================================================

describe('R69-B2 Fix 2: eliteTrialModal canonical terminology (结契率), leave copy clarity & higher-dialog focus guard', () => {
  const highBondTrial: EliteTrialModalView = {
    eliteTrialId: 'trial_r69_b2',
    floor: 3,
    kind: 'ember_crucible',
    rewardKind: 'high_bond_sigil',
    floorHostility: 18,
  };

  it('[P1-3] + [P2-2] renders canonical 结契率 +15% (zero 缔契率) and clarifies [2] vs [0]/[S]/[Esc] leave equivalence without breaking R54/R63 contracts', () => {
    activeDom = installFakeDom();
    const chosen: EliteTrialChoice[] = [];
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (c) => chosen.push(c),
      onUiSound,
    });

    try {
      modal.update(highBondTrial);
      const acceptBtn = activeDom.host.findByClass('nc-elite-trial-option--accept')!;
      const leaveCard = activeDom.host.findByClass('nc-elite-trial-option--leave')!;
      const footerLeaveBtn = activeDom.host.findByClass('nc-elite-trial-leave-btn')!;

      // Canonical terminology per DESIGN.md:30-33
      expect(acceptBtn.textContent).toContain('战中结契率 +15%');
      expect(activeDom.host.textContent).not.toContain('缔契率');

      // Concise leave-card downside clarifies equivalence with bottom hotkey bar
      const leaveDetail = leaveCard.findByClass('nc-elite-trial-modifier-detail')!;
      expect(leaveDetail.textContent).toContain('等效');
      expect(leaveDetail.textContent).toContain('[E]');
      expect(footerLeaveBtn.title).toContain('[2]');

      // Preserves onUiSound audio contract (focus only on Arrow keys, zero double-fire on choices)
      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' });
      expect(chosen).toEqual(['leave']);
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      modal.destroy();
    }
  });

  it('[P2-3] guards eliteTrialModal open, re-render, and close focus against stealing focus from a higher open dialog', () => {
    activeDom = installFakeDom();
    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });

    const higherDialog = new FakeElement('section');
    higherDialog.setAttribute?.('role', 'dialog');
    const higherInput = new FakeElement('input');
    higherDialog.appendChild(higherInput);
    activeDom.host.appendChild(higherDialog);
    higherInput.focus();

    try {
      // Open while higher dialog visible -> must NOT steal focus
      modal.update(highBondTrial);
      expect(modal.isOpen()).toBe(true);
      expect(activeDom.doc.activeElement).toBe(higherInput);

      // Re-render while higher dialog visible -> must NOT steal focus
      modal.update({ ...highBondTrial, floorHostility: 24 });
      expect(activeDom.doc.activeElement).toBe(higherInput);

      // Close while higher dialog visible -> must NOT steal focus
      modal.update(null);
      expect(modal.isOpen()).toBe(false);
      expect(activeDom.doc.activeElement).toBe(higherInput);

      // Hide higher dialog -> subsequent open focuses accept card normally
      higherDialog.hidden = true;
      modal.update(highBondTrial);
      expect(activeDom.doc.activeElement).toBe(
        activeDom.host.findByClass('nc-elite-trial-option--accept'),
      );

      // [P1-1] destroy() while higher dialog is visible & activeElement is null must NOT steal focus back
      const prevBtn = new FakeElement('button');
      activeDom.host.appendChild(prevBtn);
      modal.update(null);
      prevBtn.focus();
      modal.update(highBondTrial);
      higherDialog.hidden = false;
      activeDom.doc.activeElement = null;
      modal.destroy();
      expect(activeDom.doc.activeElement).not.toBe(prevBtn);
    } finally {
      modal.destroy();
    }
  });

  it('[P1-2] opening eliteTrialModal above an earlier/lower focused dialog focuses accept card and keeps keyboard active', () => {
    activeDom = installFakeDom();
    const lowerDialog = new FakeElement('section');
    lowerDialog.setAttribute?.('role', 'dialog');
    const lowerBtn = new FakeElement('button');
    lowerDialog.appendChild(lowerBtn);
    activeDom.host.appendChild(lowerDialog);
    lowerBtn.focus();

    const chosen: EliteTrialChoice[] = [];
    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (c) => chosen.push(c),
    });
    try {
      modal.update(highBondTrial);
      expect(activeDom.doc.activeElement).toBe(
        activeDom.host.findByClass('nc-elite-trial-option--accept'),
      );
      activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
      expect(chosen).toEqual(['accept']);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// Fix 3 (8b0f9d04 #5 [P2]): baseCampOverlay.ts .dataset stub-DOM guard
// =============================================================================

describe('R69-B2 Fix 3: baseCampOverlay guards unlockStripEl.dataset for minimal stub DOMs lacking .dataset', () => {
  const sampleLastRun: BaseCampLastRunView = {
    outcome: 'defeat',
    floorReached: 2,
    maxFloor: 5,
    battlesWon: 3,
    relicsCollected: 1,
    codexBoundBefore: 3,
    codexBoundAfter: 4,
    codexTotal: 48,
    bonusPctAfter: 1.2,
    bonusDeltaLabel: '+0.4%',
    newlyBoundBeasts: [
      { speciesId: 'seal_stele', name: '碑印兽', clan: 'seal', element: 'earth' },
    ],
    unlockNotices: [
      {
        id: 'u_stub_1',
        kind: 'starter',
        title: '✦ 首发·碑印兽',
        detail: '刻印族·土·普通：开场 22 点厚盾与回合末续盾',
        speciesId: 'seal_stele',
      },
      {
        id: 'u_stub_2',
        kind: 'milestone',
        title: '◈ 秘宝·引路灯',
        detail: '探索视野 +1、撤退敌意增幅减半',
      },
    ],
  };

  it('falls back to setAttribute/removeAttribute on unlockStripEl when unlockStripEl.dataset is undefined', () => {
    activeDom = installFakeDom();
    const ctrl = mountBaseCampOverlay(activeDom.host as unknown as HTMLElement, {
      onStartRun: vi.fn(),
    });
    const unlockStrip = activeDom.host.findByClass('nc-basecamp-unlock-strip')!;
    unlockStrip.dataset = undefined;

    try {
      expect(() =>
        ctrl.update(createBaseCampFixture(sampleLastRun), { isPreview: false, reducedMotion: true }),
      ).not.toThrow();
      expect(unlockStrip.getAttribute?.('data-unlock-count')).toBe('2');

      // Clearing harvest removes data-unlock-count cleanly without throwing TypeError
      expect(() =>
        ctrl.update(createBaseCampFixture(null), { isPreview: false, reducedMotion: true }),
      ).not.toThrow();
      expect(unlockStrip.getAttribute?.('data-unlock-count')).toBeNull();

      // Re-rendering then destroying also succeeds cleanly
      expect(() =>
        ctrl.update(createBaseCampFixture(sampleLastRun), { isPreview: false, reducedMotion: true }),
      ).not.toThrow();
      expect(unlockStrip.getAttribute?.('data-unlock-count')).toBe('2');
      expect(() => ctrl.destroy()).not.toThrow();
      expect(unlockStrip.getAttribute?.('data-unlock-count')).toBeNull();
    } finally {
      ctrl.destroy();
    }
  });

  it('survives minimal stub DOM where NO element has .dataset or removeAttribute (and unlockStrip lacks setAttribute too)', () => {
    activeDom = installFakeDom({ omitDataset: true, omitRemoveAttribute: true });
    const ctrl = mountBaseCampOverlay(activeDom.host as unknown as HTMLElement, {
      onStartRun: vi.fn(),
    });
    const unlockStrip = activeDom.host.findByClass('nc-basecamp-unlock-strip')!;
    unlockStrip.setAttribute = undefined;

    try {
      expect(() =>
        ctrl.update(createBaseCampFixture(sampleLastRun), { isPreview: false, reducedMotion: true }),
      ).not.toThrow();
      expect(() => ctrl.update(null)).not.toThrow();
      expect(() => ctrl.destroy()).not.toThrow();
    } finally {
      ctrl.destroy();
    }
  });
});

// =============================================================================
// Hard Redlines Across All Owned Files
// =============================================================================

describe('R69-B2 Hard Redlines', () => {
  it('enforces zero forbidden terms, zero 缔契率, zero any/@ts-ignore/eslint-disable, zero Math.random & zero JSON.stringify', () => {
    const root = path.resolve(__dirname, '..');
    const files = [
      'src/ui/sanctuaryModal.ts',
      'src/ui/eliteTrialModal.ts',
      'src/ui/baseCampOverlay.ts',
    ] as const;

    for (const rel of files) {
      const src = fs.readFileSync(path.resolve(root, rel), 'utf8');
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
      expect(src, `缔契率 drift in ${rel}`).not.toContain('缔契率');
      expect(src, `Math.random in ${rel}`).not.toContain('Math.' + 'random');
      expect(src, `JSON.stringify in ${rel}`).not.toContain('JSON.stringify');
      expect(src, `@ts-ignore in ${rel}`).not.toContain('@ts-ignore');
      expect(src, `eslint-disable in ${rel}`).not.toContain('eslint-disable');
      expect(src, `explicit any in ${rel}`).not.toMatch(/:\s*any\b|\bas\s+any\b/);
    }
  });
});
