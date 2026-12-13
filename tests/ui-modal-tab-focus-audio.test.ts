import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { summarizeMetaChronicle, type MetaChronicleSummary } from '../src/save/chronicle';
import { createDefaultMetaProgress } from '../src/save/progression';
import {
  mountAltarOfferModal,
  type AltarOfferModalView,
} from '../src/ui/altarOfferModal';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import type { BaseCampView } from '../src/ui/baseCampView';
import { mountChronicleModal } from '../src/ui/chronicleModal';
import { mountCodexModal } from '../src/ui/codexModal';
import {
  mountEliteTrialModal,
  type EliteTrialModalView,
} from '../src/ui/eliteTrialModal';
import {
  mountPactReplaceModal,
  type PactReplaceRequest,
} from '../src/ui/pactReplaceModal';
import type { CodexView, UnitView } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM Harness
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly fn: (ev: unknown) => void;
  readonly capture: boolean;
}

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public type = '';
  public title = '';
  public rows = 0;
  public tabIndex = -1;
  public hidden = false;
  public disabled = false;
  public readOnly = false;
  public value = '';
  public placeholder = '';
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

  public insertBefore<T extends FakeElement>(child: T, ref: FakeElement | null): T {
    if (child.parentNode !== null) {
      const prevIdx = child.parentNode.children.indexOf(child);
      if (prevIdx >= 0) child.parentNode.children.splice(prevIdx, 1);
    }
    child.parentNode = this;
    const idx = ref !== null ? this.children.indexOf(ref) : -1;
    if (idx >= 0) {
      this.children.splice(idx, 0, child);
    } else {
      this.children.push(child);
    }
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
    if (activeDoc) activeDoc.activeElement = this;
    this.dispatchEvent({ type: 'focus', target: this });
  }

  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) activeDoc.activeElement = null;
    this.dispatchEvent({ type: 'blur', target: this });
  }

  public select(): void {}
  public scrollIntoView(): void {}

  public getClientRects(): readonly { readonly width: number; readonly height: number }[] {
    if (this.hidden || this.closest('[hidden]') !== null) {
      return [];
    }
    return [{ width: 64, height: 28 }];
  }

  public getBoundingClientRect(): {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  } {
    return { left: 0, top: 0, width: 64, height: 28 };
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (selector === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') return cur;
      if (selector === '[hidden]' && cur.hidden) return cur;
      if (
        selector === 'button[data-slot-index]' &&
        cur.tagName === 'BUTTON' &&
        cur.dataset.slotIndex !== undefined
      ) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    if (selector === '[role="dialog"]') {
      return this.findAll((el) => el.getAttribute('role') === 'dialog');
    }
    if (selector === 'button') {
      return this.findAll((el) => el.tagName === 'BUTTON');
    }
    if (selector === 'button:not([disabled]), [tabindex]:not([tabindex="-1"])') {
      return this.findAll(
        (el) => (el.tagName === 'BUTTON' && !el.disabled) || el.tabIndex >= 0,
      );
    }
    if (selector.includes('input:not([disabled])')) {
      return this.findAll((el) => {
        if (el.disabled) return false;
        if (
          el.tagName === 'BUTTON' ||
          el.tagName === 'INPUT' ||
          el.tagName === 'SELECT' ||
          el.tagName === 'TEXTAREA'
        ) {
          return true;
        }
        if (el.getAttribute('href') !== null) return true;
        return el.tabIndex >= 0;
      });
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

interface SyntheticKeyEvent {
  readonly key: string;
  readonly code: string;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
  readonly repeat?: boolean;
  readonly isComposing?: boolean;
  readonly target?: EventTarget | null;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  immediatePropagationStopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
  stopImmediatePropagation(): void;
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
    readonly defaultPrevented?: boolean;
    readonly target?: EventTarget | null;
  }): SyntheticKeyEvent;
  restore(): void;
}

let activeDom: InstalledDom | null = null;

function installFakeDom(): InstalledDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const host = new FakeElement('div');
  const winListeners: ListenerEntry[] = [];
  const doc = {
    activeElement: null as FakeElement | null,
    body: new FakeElement('body'),
    addEventListener() {},
    removeEventListener() {},
    createElement: (tag: string) => new FakeElement(tag),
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
      options?: boolean | { readonly capture?: boolean },
    ) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      winListeners.push({ type, fn, capture });
    },
    removeEventListener(
      type: string,
      fn: (ev: unknown) => void,
      options?: boolean | { readonly capture?: boolean },
    ) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      const idx = winListeners.findIndex(
        (l) => l.type === type && l.fn === fn && l.capture === capture,
      );
      if (idx >= 0) winListeners.splice(idx, 1);
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
  };

  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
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
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });

  return {
    host,
    doc,
    dispatchWindowKeyDown(init) {
      const ev: SyntheticKeyEvent = {
        key: init.key,
        code: init.code ?? init.key,
        shiftKey: init.shiftKey ?? false,
        ctrlKey: init.ctrlKey ?? false,
        metaKey: init.metaKey ?? false,
        altKey: init.altKey ?? false,
        repeat: init.repeat ?? false,
        isComposing: init.isComposing ?? false,
        target: init.target !== undefined ? init.target : (doc.activeElement as unknown as EventTarget | null),
        defaultPrevented: init.defaultPrevented ?? false,
        propagationStopped: false,
        immediatePropagationStopped: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          this.propagationStopped = true;
        },
        stopImmediatePropagation() {
          this.propagationStopped = true;
          this.immediatePropagationStopped = true;
        },
      };
      for (const l of [...winListeners]) {
        if (l.type === 'keydown') {
          l.fn(ev);
          if (ev.immediatePropagationStopped) break;
        }
      }
      return ev;
    },
    restore() {
      activeHost = null;
      activeDoc = null;
      for (const key of DOM_KEYS) {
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

// =============================================================================
// Minimal Fixtures
// =============================================================================

function createAltarFixture(): AltarOfferModalView {
  return {
    altarId: 'altar_tab_test',
    floor: 2,
    kind: 'charge_pact',
    hpCostPct: 20,
    livingCount: 2,
    totalHpSacrificed: 24,
    anyClampedToOneHp: false,
    memberPreviews: [
      { name: '苔蚀兽', currentHp: 60, maxHp: 60, hpLoss: 12, hpAfter: 48 },
      { name: '竹影兽', currentHp: 60, maxHp: 60, hpLoss: 12, hpAfter: 48 },
    ],
    blessingHeadline: '全员战初充能 +1',
    blessingDetail: '本局每战开场全队存活异兽额外获得 1 点充能。',
  };
}

function createEliteTrialFixture(): EliteTrialModalView {
  return {
    eliteTrialId: 'trial_tab_test',
    floor: 3,
    kind: 'ember_crucible',
    rewardKind: 'rare_relic',
    floorHostility: 25,
    enemyPreviewNames: ['烬角兽', '炉心兽'],
  };
}

function createCodexFixture(): CodexView {
  return {
    totalSpecies: 36,
    discoveredCount: 2,
    boundSpeciesCount: 1,
    completionPct: 3,
    globalBonusSummary: '已结契 1/36，全员属性 +0.5%',
    globalBonusPct: 0.5,
    nextTarget: null,
    entries: [
      {
        speciesId: 'corrode_moss',
        name: '苔蚀兽',
        clan: 'corrode',
        element: 'wood',
        discovered: true,
        boundCount: 1,
        rarity: 'common',
        lore: '潜行苔隙，以蚀雾软化甲壳。',
        signatureAffixes: [],
        bondHint: '叠虚弱后按 [P] 结契',
        minFloor: 1,
        floors: [1],
        habitatLabel: '第 1 层',
      },
      {
        speciesId: 'seal_bamboo',
        name: '简印兽',
        clan: 'seal',
        element: 'wood',
        discovered: true,
        boundCount: 0,
        rarity: 'common',
        lore: '竹简刻印护体，稳守前排。',
        signatureAffixes: [],
        bondHint: '破盾后结契率更高',
        minFloor: 1,
        floors: [1, 2],
        habitatLabel: '第 1–2 层',
      },
    ],
  };
}

function createBaseCampFixture(): BaseCampView {
  const chronicle = summarizeMetaChronicle(createDefaultMetaProgress());
  return {
    codexBoundCount: 3,
    codexTotalSpecies: CONTENT_PACK.species.length,
    globalBonusPct: 1.5,
    globalBonusSummary: '已结契 3/36，全员气血/攻/防 +1.5%',
    runsAttempted: 1,
    runsCompleted: 0,
    bestFloor: 2,
    maxPartySize: 3,
    defaultStarterIds: ['corrode_moss', 'seal_bamboo'],
    selectedStarterIds: ['corrode_moss', 'seal_bamboo'],
    unlockedCount: 2,
    lockedCount: 0,
    starters: [
      {
        speciesId: 'corrode_moss',
        name: '苔蚀兽',
        clan: 'corrode',
        element: 'wood',
        rarity: 'common',
        roleLabel: '侵蚀·削甲',
        habitatLabel: '第 1 层',
        minFloor: 1,
        maxHp: 58,
        atk: 12,
        def: 8,
        spd: 11,
        state: 'selected',
        selectedSlotNumber: 1,
        unlockConditionLabel: '初始首发',
        unlockProgressLabel: null,
        unlockedJustNow: false,
        discovered: true,
      },
      {
        speciesId: 'seal_bamboo',
        name: '简印兽',
        clan: 'seal',
        element: 'wood',
        rarity: 'common',
        roleLabel: '叠印·厚盾',
        habitatLabel: '第 1 层',
        minFloor: 1,
        maxHp: 64,
        atk: 10,
        def: 12,
        spd: 9,
        state: 'selected',
        selectedSlotNumber: 2,
        unlockConditionLabel: '初始首发',
        unlockProgressLabel: null,
        unlockedJustNow: false,
        discovered: true,
      },
    ],
    lastRun: null,
    selectedDifficultyId: 'standard',
    selectedStartingRelicId: null,
    chronicle,
  };
}

function createChronicleFixture(withRecentRun = true): MetaChronicleSummary {
  const base = summarizeMetaChronicle(createDefaultMetaProgress());
  if (!withRecentRun) {
    return base;
  }
  return {
    ...base,
    totalRuns: 1,
    totalVictories: 1,
    winRateBp: 10000,
    bestFloor: 5,
    bestWinStreak: 1,
    currentBestStreak: 1,
    fastestVictoryTurns: 18,
    recentRuns: [
      {
        runNumber: 1,
        seed: 202604,
        outcome: 'victory',
        difficulty: 'standard',
        maxFloor: 5,
        turns: 18,
        defeatedCount: 10,
        bondedCount: 3,
        partySpeciesIds: ['corrode_moss', 'seal_bamboo'],
        relicIds: [],
      },
    ],
  };
}

function makeUnitView(
  instanceId: string,
  speciesId: string,
  name: string,
  hp: number,
  maxHp: number,
  isActive: boolean,
): UnitView {
  return {
    instanceId,
    speciesId,
    name,
    clan: 'corrode',
    element: 'wood',
    side: 'ally',
    row: isActive ? 'front' : 'back',
    isActive,
    isBoss: false,
    hp,
    maxHp,
    shield: 0,
    weakness: 0,
    hostility: 0,
    charge: 0,
    maxCharge: 4,
    spd: 10,
    affixes: [],
  };
}

function createPactReplaceFixture(allLocked = false): PactReplaceRequest {
  return {
    targetIndex: 0,
    targetName: '幽铃兽',
    targetSpeciesId: 'echo_chime',
    targetClan: 'echo',
    targetElement: 'metal',
    targetAlreadyInCodex: false,
    chancePct: 72,
    recommendedSlotIndex: allLocked ? -1 : 1,
    slots: [
      {
        slotIndex: 0,
        unit: makeUnitView('u0', 'corrode_moss', '苔蚀兽', 50, 58, true),
        isLivingActive: true,
        isRecommended: false,
      },
      {
        slotIndex: 1,
        unit: makeUnitView('u1', 'seal_bamboo', '简印兽', 32, 64, false),
        isLivingActive: allLocked,
        isRecommended: !allLocked,
      },
      {
        slotIndex: 2,
        unit: makeUnitView('u2', 'ember_candle', '残烛兽', 45, 52, false),
        isLivingActive: allLocked,
        isRecommended: false,
      },
    ],
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// 1. AltarOfferModal Tab/Shift+Tab Focus Audio
// =============================================================================

describe('AltarOfferModal Tab/Shift+Tab focus audio parity', () => {
  it('fires onUiSound("focus") on wrapping & non-wrapping Tab/Shift+Tab and stays silent on closed/single/zero focusables', () => {
    activeDom = installFakeDom();
    const onChoose = vi.fn();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose,
      onUiSound,
    });

    try {
      // Closed modal: Tab/Shift+Tab stay silent
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(onUiSound).not.toHaveBeenCalled();

      modal.update(createAltarFixture());
      const dialog = activeDom.host.findByClass('nc-altar-card')!;
      const options = activeDom.host.findAllByClass('nc-altar-option');
      const leaveBtn = activeDom.host.findByClass('nc-altar-leave-btn')!;
      expect(options).toHaveLength(2);
      expect(activeDom.doc.activeElement).toBe(options[0]);
      expect(onUiSound).not.toHaveBeenCalled();

      // Non-wrapping forward Tab from options[0] -> stops propagation, does not preventDefault, fires focus
      const nonWrapFwd = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(nonWrapFwd.defaultPrevented).toBe(false);
      expect(nonWrapFwd.propagationStopped).toBe(true);
      expect(nonWrapFwd.immediatePropagationStopped).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // Non-wrapping Shift+Tab from options[1] -> stops propagation, does not preventDefault, fires focus
      options[1]!.focus();
      const nonWrapBack = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(nonWrapBack.defaultPrevented).toBe(false);
      expect(nonWrapBack.propagationStopped).toBe(true);
      expect(nonWrapBack.immediatePropagationStopped).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(2);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // Wrapping Shift+Tab from options[0] -> prevents default, focuses leaveBtn, fires focus
      options[0]!.focus();
      const wrapBack = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(wrapBack.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(leaveBtn);
      expect(onUiSound).toHaveBeenCalledTimes(3);

      // Wrapping forward Tab from leaveBtn -> prevents default, focuses options[0], fires focus
      const wrapFwd = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(wrapFwd.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(options[0]);
      expect(onUiSound).toHaveBeenCalledTimes(4);
      expect(onUiSound.mock.calls.every(([v]) => v === 'focus')).toBe(true);

      // Single focusable already focused -> stays silent
      options[0]!.disabled = true;
      options[1]!.disabled = true;
      leaveBtn.focus();
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(onUiSound).not.toHaveBeenCalled();

      // Single focusable when focus starts on dialog or outside -> moving into sole button fires focus
      dialog.focus();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(onUiSound).toHaveBeenCalledTimes(1);
      dialog.focus();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(activeDom.doc.activeElement).toBe(leaveBtn);
      expect(onUiSound).toHaveBeenCalledTimes(2);

      // Zero focusables -> focuses dialog & stays silent
      leaveBtn.disabled = true;
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(activeDom.doc.activeElement).toBe(dialog);
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      modal.destroy();
    }
  });

  it('stays silent under defaultPrevented, IME isComposing/Process, modifiers, higher dialog, omitted onUiSound, and headless DOM', () => {
    activeDom = installFakeDom();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
      onUiSound,
    });

    try {
      modal.update(createAltarFixture());
      onUiSound.mockClear();

      for (const init of [
        { key: 'Tab', code: 'Tab', defaultPrevented: true },
        { key: 'Tab', code: 'Tab', isComposing: true },
        { key: 'Process', code: 'Tab' },
        { key: 'Tab', code: 'Tab', ctrlKey: true },
        { key: 'Tab', code: 'Tab', metaKey: true },
        { key: 'Tab', code: 'Tab', altKey: true },
      ]) {
        const res = activeDom.dispatchWindowKeyDown(init);
        expect(res.propagationStopped).toBe(false);
      }
      expect(onUiSound).not.toHaveBeenCalled();

      const higherDialog = new FakeElement('section');
      higherDialog.setAttribute('role', 'dialog');
      activeDom.host.appendChild(higherDialog);
      const resHigher = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(resHigher.propagationStopped).toBe(false);
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      modal.destroy();
    }

    Reflect.deleteProperty(globalThis, 'HTMLElement');
    const bareModal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      bareModal.update(createAltarFixture());
      expect(() => {
        activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      }).not.toThrow();
    } finally {
      bareModal.destroy();
    }
  });
});

// =============================================================================
// 2. EliteTrialModal Tab/Shift+Tab Focus Audio
// =============================================================================

describe('EliteTrialModal Tab/Shift+Tab focus audio parity', () => {
  it('fires onUiSound("focus") on wrapping & non-wrapping Tab/Shift+Tab and stays silent on closed/single/zero focusables', () => {
    activeDom = installFakeDom();
    const onChoose = vi.fn();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose,
      onUiSound,
    });

    try {
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(onUiSound).not.toHaveBeenCalled();

      modal.update(createEliteTrialFixture());
      const dialog = activeDom.host.findByClass('nc-elite-trial-card')!;
      const options = activeDom.host.findAllByClass('nc-elite-trial-option');
      const leaveBtn = activeDom.host.findByClass('nc-elite-trial-leave-btn')!;
      expect(options).toHaveLength(2);
      expect(activeDom.doc.activeElement).toBe(options[0]);
      expect(onUiSound).not.toHaveBeenCalled();

      // Non-wrapping forward Tab
      const nonWrapFwd = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(nonWrapFwd.defaultPrevented).toBe(false);
      expect(nonWrapFwd.propagationStopped).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // Non-wrapping Shift+Tab
      options[1]!.focus();
      const nonWrapBack = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(nonWrapBack.defaultPrevented).toBe(false);
      expect(nonWrapBack.propagationStopped).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(2);

      // Wrapping Shift+Tab from options[0] -> focuses leaveBtn
      options[0]!.focus();
      const wrapBack = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(wrapBack.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(leaveBtn);
      expect(onUiSound).toHaveBeenCalledTimes(3);

      // Wrapping forward Tab from leaveBtn -> focuses options[0]
      const wrapFwd = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(wrapFwd.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(options[0]);
      expect(onUiSound).toHaveBeenCalledTimes(4);
      expect(onUiSound.mock.calls.every(([v]) => v === 'focus')).toBe(true);

      // Single focusable already focused -> silent
      options[0]!.disabled = true;
      options[1]!.disabled = true;
      leaveBtn.focus();
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(onUiSound).not.toHaveBeenCalled();

      // Single focusable when focus starts on dialog -> fires focus
      dialog.focus();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(onUiSound).toHaveBeenCalledTimes(1);
      dialog.focus();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(activeDom.doc.activeElement).toBe(leaveBtn);
      expect(onUiSound).toHaveBeenCalledTimes(2);

      // Zero focusables -> focuses dialog & stays silent
      leaveBtn.disabled = true;
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(activeDom.doc.activeElement).toBe(dialog);
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      modal.destroy();
    }
  });

  it('stays silent under defaultPrevented, IME isComposing/Process, modifiers, higher dialog, omitted onUiSound, and headless DOM', () => {
    activeDom = installFakeDom();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
      onUiSound,
    });

    try {
      modal.update(createEliteTrialFixture());
      onUiSound.mockClear();

      for (const init of [
        { key: 'Tab', code: 'Tab', defaultPrevented: true },
        { key: 'Tab', code: 'Tab', isComposing: true },
        { key: 'Process', code: 'Tab' },
        { key: 'Tab', code: 'Tab', ctrlKey: true },
        { key: 'Tab', code: 'Tab', metaKey: true },
        { key: 'Tab', code: 'Tab', altKey: true },
      ]) {
        const res = activeDom.dispatchWindowKeyDown(init);
        expect(res.propagationStopped).toBe(false);
      }
      expect(onUiSound).not.toHaveBeenCalled();

      const higherDialog = new FakeElement('section');
      higherDialog.setAttribute('role', 'dialog');
      activeDom.host.appendChild(higherDialog);
      const resHigher = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(resHigher.propagationStopped).toBe(false);
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      modal.destroy();
    }

    Reflect.deleteProperty(globalThis, 'HTMLElement');
    const bareModal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      bareModal.update(createEliteTrialFixture());
      expect(() => {
        activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      }).not.toThrow();
    } finally {
      bareModal.destroy();
    }
  });
});

// =============================================================================
// 3. CodexModal Tab/Shift+Tab Focus Audio + '/' Quick-Search Focus Audio
// =============================================================================

describe('CodexModal Tab/Shift+Tab and "/" quick-search focus audio parity', () => {
  it('fires onUiSound("focus") on wrapping & non-wrapping Tab/Shift+Tab (including leaving searchInput without trapping text editing)', () => {
    activeDom = installFakeDom();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      onUiSound,
      persistSkipState: false,
    });

    try {
      // Closed codex: Tab stays silent
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(onUiSound).not.toHaveBeenCalled();

      codex.open(createCodexFixture());
      const modal = activeDom.host.findByClass('nc-codex-modal')!;
      const searchInput = activeDom.host.findByClass('nc-codex-search-input')!;
      const focusables = modal
        .querySelectorAll(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        )
        .filter((el) => !el.hidden && el.getClientRects().length > 0);
      expect(focusables.length).toBeGreaterThan(2);
      expect(focusables.includes(searchInput)).toBe(true);

      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      onUiSound.mockClear();

      // Non-wrapping forward Tab from first -> does NOT preventDefault, stops propagation, fires focus
      first.focus();
      const nonWrapFwd = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(nonWrapFwd.defaultPrevented).toBe(false);
      expect(nonWrapFwd.propagationStopped).toBe(true);
      expect(nonWrapFwd.immediatePropagationStopped).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // Non-wrapping Tab / Shift+Tab OUT of searchInput -> never traps editing (defaultPrevented: false), fires focus
      searchInput.focus();
      const tabOutSearch = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(tabOutSearch.defaultPrevented).toBe(false);
      expect(tabOutSearch.propagationStopped).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(2);

      const shiftTabOutSearch = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(shiftTabOutSearch.defaultPrevented).toBe(false);
      expect(shiftTabOutSearch.propagationStopped).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(3);

      // Wrapping Shift+Tab from first -> prevents default, focuses last, fires focus
      first.focus();
      const wrapBack = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(wrapBack.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(last);
      expect(onUiSound).toHaveBeenCalledTimes(4);

      // Wrapping forward Tab from last -> prevents default, focuses first, fires focus
      const wrapFwd = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(wrapFwd.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(first);
      expect(onUiSound).toHaveBeenCalledTimes(5);
      expect(onUiSound.mock.calls.every(([v]) => v === 'focus')).toBe(true);

      // Single focusable already focused -> silent; moving from modal into sole focusable -> fires focus
      for (let i = 1; i < focusables.length; i += 1) {
        focusables[i]!.hidden = true;
      }
      first.focus();
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(onUiSound).not.toHaveBeenCalled();

      modal.focus();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(onUiSound).toHaveBeenCalledTimes(1);
      modal.focus();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(activeDom.doc.activeElement).toBe(first);
      expect(onUiSound).toHaveBeenCalledTimes(2);

      // Zero focusables -> focuses modal & stays silent
      first.hidden = true;
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(activeDom.doc.activeElement).toBe(modal);
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      codex.destroy();
    }
  });

  it('fires onUiSound("focus") once when "/" jumps focus onto searchInput and stays silent when already focused, closed, IME, modifier, or behind higher dialog', () => {
    activeDom = installFakeDom();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      onUiSound,
      persistSkipState: false,
    });

    try {
      // Closed -> silent
      const closedSlash = activeDom.dispatchWindowKeyDown({ key: '/', code: 'Slash' });
      expect(closedSlash.defaultPrevented).toBe(false);
      expect(onUiSound).not.toHaveBeenCalled();

      codex.open(createCodexFixture());
      const closeBtn = activeDom.host.findAll((el) => el.getAttribute('aria-label') === '关闭兽谱')[0]!;
      const searchInput = activeDom.host.findByClass('nc-codex-search-input')!;
      closeBtn.focus();
      onUiSound.mockClear();

      // Modifiers / IME / defaultPrevented on '/' -> silent
      for (const init of [
        { key: '/', code: 'Slash', ctrlKey: true },
        { key: '/', code: 'Slash', metaKey: true },
        { key: '/', code: 'Slash', altKey: true },
        { key: '/', code: 'Slash', isComposing: true },
        { key: 'Process', code: 'Slash' },
        { key: '/', code: 'Slash', defaultPrevented: true },
      ]) {
        const res = activeDom.dispatchWindowKeyDown(init);
        expect(res.propagationStopped).toBe(false);
      }
      expect(onUiSound).not.toHaveBeenCalled();
      expect(activeDom.doc.activeElement).toBe(closeBtn);

      // External editable target -> silent (mounted so isConnected === true)
      const extTextarea = new FakeElement('textarea');
      activeDom.host.appendChild(extTextarea);
      const resExt = activeDom.dispatchWindowKeyDown({ key: '/', code: 'Slash', target: extTextarea as unknown as EventTarget });
      expect(resExt.defaultPrevented).toBe(false);
      expect(onUiSound).not.toHaveBeenCalled();
      extTextarea.remove();

      // Pressing '/' from closeBtn moves focus to searchInput & fires 'focus' once
      const slashMove = activeDom.dispatchWindowKeyDown({ key: '/', code: 'Slash' });
      expect(slashMove.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(searchInput);
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // Pressing '/' again while already focused on searchInput -> does NOT preventDefault & stays silent
      const slashRepeat = activeDom.dispatchWindowKeyDown({ key: '/', code: 'Slash' });
      expect(slashRepeat.defaultPrevented).toBe(false);
      expect(onUiSound).toHaveBeenCalledTimes(1);

      // Higher visible dialog open above Codex -> '/' yields & stays silent
      closeBtn.focus();
      const higherDialog = new FakeElement('section');
      higherDialog.setAttribute('role', 'dialog');
      activeDom.host.appendChild(higherDialog);
      const slashBehind = activeDom.dispatchWindowKeyDown({ key: '/', code: 'Slash' });
      expect(slashBehind.defaultPrevented).toBe(false);
      expect(onUiSound).toHaveBeenCalledTimes(1);
    } finally {
      codex.destroy();
    }
  });

  it('stays silent on Tab under defaultPrevented, IME isComposing/Process, modifiers, higher dialog, omitted onUiSound, and headless DOM', () => {
    activeDom = installFakeDom();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      onUiSound,
      persistSkipState: false,
    });

    try {
      codex.open(createCodexFixture());
      onUiSound.mockClear();

      for (const init of [
        { key: 'Tab', code: 'Tab', defaultPrevented: true },
        { key: 'Tab', code: 'Tab', isComposing: true },
        { key: 'Process', code: 'Tab' },
        { key: 'Tab', code: 'Tab', ctrlKey: true },
        { key: 'Tab', code: 'Tab', metaKey: true },
        { key: 'Tab', code: 'Tab', altKey: true },
      ]) {
        const res = activeDom.dispatchWindowKeyDown(init);
        expect(res.propagationStopped).toBe(false);
      }
      expect(onUiSound).not.toHaveBeenCalled();

      const higherDialog = new FakeElement('section');
      higherDialog.setAttribute('role', 'dialog');
      activeDom.host.appendChild(higherDialog);
      const resHigher = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(resHigher.propagationStopped).toBe(false);
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      codex.destroy();
    }

    Reflect.deleteProperty(globalThis, 'HTMLElement');
    const bareCodex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      bareCodex.open(createCodexFixture());
      expect(() => {
        activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
        activeDom!.dispatchWindowKeyDown({ key: '/', code: 'Slash' });
      }).not.toThrow();
    } finally {
      bareCodex.destroy();
    }
  });
});

// =============================================================================
// 4. BaseCampOverlay Tab/Shift+Tab Focus Audio
// =============================================================================

describe('BaseCampOverlay Tab/Shift+Tab focus audio parity', () => {
  it('fires onUiSound("focus") on wrapping & non-wrapping Tab/Shift+Tab and stays silent on closed/single/zero focusables', () => {
    activeDom = installFakeDom();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const overlay = mountBaseCampOverlay(activeDom.host as unknown as HTMLElement, {
      onUiSound,
    });

    try {
      // Closed -> silent
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(onUiSound).not.toHaveBeenCalled();

      overlay.update(createBaseCampFixture(), { reducedMotion: true });
      const shell = activeDom.host.findByClass('nc-basecamp-shell')!;
      const focusables = shell
        .querySelectorAll('button:not([disabled]), [tabindex]:not([tabindex="-1"])')
        .filter((el) => el !== shell && !el.hidden && el.closest('[hidden]') === null);
      expect(focusables.length).toBeGreaterThan(2);

      const first = focusables[0]!;
      const second = focusables[1]!;
      const last = focusables[focusables.length - 1]!;
      onUiSound.mockClear();

      // Non-wrapping forward Tab from first -> does not preventDefault, stops propagation, fires focus
      first.focus();
      const nonWrapFwd = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(nonWrapFwd.defaultPrevented).toBe(false);
      expect(nonWrapFwd.propagationStopped).toBe(true);
      expect(nonWrapFwd.immediatePropagationStopped).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // Non-wrapping Shift+Tab from second -> does not preventDefault, stops propagation, fires focus
      second.focus();
      const nonWrapBack = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(nonWrapBack.defaultPrevented).toBe(false);
      expect(nonWrapBack.propagationStopped).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(2);

      // Wrapping Shift+Tab from first -> prevents default, focuses last, fires focus
      first.focus();
      const wrapBack = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(wrapBack.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(last);
      expect(onUiSound).toHaveBeenCalledTimes(3);

      // Wrapping forward Tab from last -> prevents default, focuses first, fires focus
      const wrapFwd = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(wrapFwd.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(first);
      expect(onUiSound).toHaveBeenCalledTimes(4);
      expect(onUiSound.mock.calls.every(([v]) => v === 'focus')).toBe(true);

      // Single focusable already focused -> silent; moving from shell into sole focusable -> fires focus
      for (let i = 1; i < focusables.length; i += 1) {
        focusables[i]!.hidden = true;
      }
      first.focus();
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(onUiSound).not.toHaveBeenCalled();

      shell.focus();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(onUiSound).toHaveBeenCalledTimes(1);
      shell.focus();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(activeDom.doc.activeElement).toBe(first);
      expect(onUiSound).toHaveBeenCalledTimes(2);

      // Zero focusables -> focuses shell & stays silent
      first.hidden = true;
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(activeDom.doc.activeElement).toBe(shell);
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      overlay.destroy();
    }
  });

  it('stays silent on Tab under defaultPrevented, IME isComposing/Process, modifiers, higher dialog, omitted handlers, and headless DOM', () => {
    activeDom = installFakeDom();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const overlay = mountBaseCampOverlay(activeDom.host as unknown as HTMLElement, {
      onUiSound,
    });

    try {
      overlay.update(createBaseCampFixture(), { reducedMotion: true });
      onUiSound.mockClear();

      for (const init of [
        { key: 'Tab', code: 'Tab', defaultPrevented: true },
        { key: 'Tab', code: 'Tab', isComposing: true },
        { key: 'Process', code: 'Tab' },
        { key: 'Tab', code: 'Tab', ctrlKey: true },
        { key: 'Tab', code: 'Tab', metaKey: true },
        { key: 'Tab', code: 'Tab', altKey: true },
      ]) {
        const res = activeDom.dispatchWindowKeyDown(init);
        expect(res.propagationStopped).toBe(false);
        expect(res.defaultPrevented).toBe(Boolean(init.defaultPrevented));
      }
      expect(onUiSound).not.toHaveBeenCalled();

      const higherDialog = new FakeElement('section');
      higherDialog.setAttribute('role', 'dialog');
      activeDom.host.appendChild(higherDialog);
      const resHigher = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(resHigher.propagationStopped).toBe(false);
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      overlay.destroy();
    }

    Reflect.deleteProperty(globalThis, 'HTMLElement');
    const bareOverlay = mountBaseCampOverlay(activeDom.host as unknown as HTMLElement);
    try {
      bareOverlay.update(createBaseCampFixture(), { reducedMotion: true });
      expect(() => {
        activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      }).not.toThrow();
    } finally {
      bareOverlay.destroy();
    }
  });
});

// =============================================================================
// 5. ChronicleModal Tab/Shift+Tab Focus Audio
// =============================================================================

describe('ChronicleModal Tab/Shift+Tab focus audio parity', () => {
  it('fires onUiSound("focus") on wrapping & non-wrapping Tab/Shift+Tab (including leaving backup textarea) and stays silent on closed/single/zero focusables', () => {
    activeDom = installFakeDom();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onExportBackup: () => ({ ok: true, code: 'NC1-TEST-CODE' }),
      onImportBackup: (_code, mode) => ({ ok: true, mode }),
      onUiSound,
    });

    try {
      // Closed -> silent
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(onUiSound).not.toHaveBeenCalled();

      modal.open(createChronicleFixture(true), { isPreview: false });
      const dialog = activeDom.host.findByClass('nc-chronicle-card')!;
      const closeBtn = activeDom.host.findByClass('nc-chronicle-close-btn')!;
      const backupInput = activeDom.host.findByClass('nc-chronicle-backup-input')!;
      const exportBtn = activeDom.host.findByClass('nc-chronicle-export-btn')!;
      const replaceBtn = activeDom.host.findByClass('nc-chronicle-import-replace-btn')!;
      expect(activeDom.doc.activeElement).toBe(closeBtn);
      expect(onUiSound).not.toHaveBeenCalled();

      // Non-wrapping forward Tab from closeBtn
      const nonWrapFwd = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(nonWrapFwd.defaultPrevented).toBe(false);
      expect(nonWrapFwd.propagationStopped).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // Non-wrapping Tab out of backupInput textarea (never traps editing)
      backupInput.focus();
      const tabOutTextarea = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(tabOutTextarea.defaultPrevented).toBe(false);
      expect(tabOutTextarea.propagationStopped).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(2);

      // Non-wrapping Shift+Tab from exportBtn
      exportBtn.focus();
      const nonWrapBack = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(nonWrapBack.defaultPrevented).toBe(false);
      expect(nonWrapBack.propagationStopped).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(3);

      // Wrapping Shift+Tab from closeBtn -> focuses replaceBtn
      closeBtn.focus();
      const wrapBack = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(wrapBack.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(replaceBtn);
      expect(onUiSound).toHaveBeenCalledTimes(4);

      // Wrapping forward Tab from replaceBtn -> focuses closeBtn
      const wrapFwd = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(wrapFwd.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(closeBtn);
      expect(onUiSound).toHaveBeenCalledTimes(5);
      expect(onUiSound.mock.calls.every(([v]) => v === 'focus')).toBe(true);

      // Single focusable (preview mode + empty runs -> only closeBtn)
      modal.update(createChronicleFixture(false), { isPreview: true });
      closeBtn.focus();
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(onUiSound).not.toHaveBeenCalled();

      // Single focusable when focus starts on dialog -> moving into sole button fires focus
      dialog.focus();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(onUiSound).toHaveBeenCalledTimes(1);
      dialog.focus();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(activeDom.doc.activeElement).toBe(closeBtn);
      expect(onUiSound).toHaveBeenCalledTimes(2);

      // Zero focusables -> focuses dialog & stays silent
      closeBtn.disabled = true;
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(activeDom.doc.activeElement).toBe(dialog);
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      modal.destroy();
    }
  });

  it('stays silent on Tab under defaultPrevented, IME isComposing/Process, modifiers, higher dialog, omitted onUiSound, and headless DOM', () => {
    activeDom = installFakeDom();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onExportBackup: () => ({ ok: true, code: 'NC1-TEST-CODE' }),
      onImportBackup: (_code, mode) => ({ ok: true, mode }),
      onUiSound,
    });

    try {
      modal.open(createChronicleFixture(true), { isPreview: false });
      onUiSound.mockClear();

      for (const init of [
        { key: 'Tab', code: 'Tab', defaultPrevented: true },
        { key: 'Tab', code: 'Tab', isComposing: true },
        { key: 'Process', code: 'Tab' },
        { key: 'Tab', code: 'Tab', ctrlKey: true },
        { key: 'Tab', code: 'Tab', metaKey: true },
        { key: 'Tab', code: 'Tab', altKey: true },
      ]) {
        const res = activeDom.dispatchWindowKeyDown(init);
        expect(res.propagationStopped).toBe(false);
      }
      expect(onUiSound).not.toHaveBeenCalled();

      const higherDialog = new FakeElement('section');
      higherDialog.setAttribute('role', 'dialog');
      activeDom.host.appendChild(higherDialog);
      const resHigher = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(resHigher.propagationStopped).toBe(false);
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      modal.destroy();
    }

    Reflect.deleteProperty(globalThis, 'HTMLElement');
    const bareModal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {});
    try {
      bareModal.open(createChronicleFixture(true), { isPreview: false });
      expect(() => {
        activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      }).not.toThrow();
    } finally {
      bareModal.destroy();
    }
  });
});

// =============================================================================
// 6. PactReplaceModal Tab/Shift+Tab Focus Audio
// =============================================================================

describe('PactReplaceModal Tab/Shift+Tab focus audio parity', () => {
  it('fires onUiSound("focus") on wrapping & non-wrapping Tab/Shift+Tab and stays silent on closed/single/zero focusables', () => {
    activeDom = installFakeDom();
    const onSelectSlot = vi.fn();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const modal = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot,
      onCancel: vi.fn(),
      onUiSound,
    });

    try {
      // Closed -> silent
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(onUiSound).not.toHaveBeenCalled();

      modal.open(createPactReplaceFixture(false));
      const card = activeDom.host.findByClass('nc-pact-replace-card')!;
      const selectableSlots = activeDom.host
        .findAllByClass('nc-pact-replace-slot')
        .filter((btn) => !btn.disabled);
      const codexOnlyBtn = activeDom.host.findByClass('nc-pact-replace-codex-btn')!;
      const cancelBtn = activeDom.host.findByClass('nc-pact-replace-cancel')!;
      expect(selectableSlots).toHaveLength(2);
      expect(activeDom.doc.activeElement).toBe(selectableSlots[0]);
      expect(onUiSound).not.toHaveBeenCalled();

      // Non-wrapping forward Tab from selectableSlots[0] -> stops propagation, does not preventDefault, fires focus
      const nonWrapFwd = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(nonWrapFwd.defaultPrevented).toBe(false);
      expect(nonWrapFwd.propagationStopped).toBe(true);
      expect(nonWrapFwd.immediatePropagationStopped).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // Non-wrapping Shift+Tab from codexOnlyBtn -> stops propagation, does not preventDefault, fires focus
      codexOnlyBtn.focus();
      const nonWrapBack = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(nonWrapBack.defaultPrevented).toBe(false);
      expect(nonWrapBack.propagationStopped).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(2);

      // Wrapping Shift+Tab from selectableSlots[0] -> prevents default, focuses cancelBtn, fires focus
      selectableSlots[0]!.focus();
      const wrapBack = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(wrapBack.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(cancelBtn);
      expect(onUiSound).toHaveBeenCalledTimes(3);

      // Wrapping forward Tab from cancelBtn -> prevents default, focuses selectableSlots[0], fires focus
      const wrapFwd = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(wrapFwd.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(selectableSlots[0]);
      expect(onUiSound).toHaveBeenCalledTimes(4);
      expect(onUiSound.mock.calls.every(([v]) => v === 'focus')).toBe(true);

      // Single focusable (all slots locked + codexOnlyBtn disabled -> only cancelBtn)
      modal.open(createPactReplaceFixture(true));
      codexOnlyBtn.disabled = true;
      cancelBtn.focus();
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
      expect(onUiSound).not.toHaveBeenCalled();

      // Single focusable when focus starts on card -> moving into cancelBtn fires focus
      card.focus();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(activeDom.doc.activeElement).toBe(cancelBtn);
      expect(onUiSound).toHaveBeenCalledTimes(1);
      card.focus();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(activeDom.doc.activeElement).toBe(cancelBtn);
      expect(onUiSound).toHaveBeenCalledTimes(2);

      // Zero focusables -> focuses card & stays silent
      cancelBtn.disabled = true;
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(activeDom.doc.activeElement).toBe(card);
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      modal.destroy();
    }
  });

  it('stays silent on Tab under defaultPrevented, IME isComposing/Process, modifiers, higher dialog, omitted onUiSound, and headless DOM', () => {
    activeDom = installFakeDom();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const modal = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel: vi.fn(),
      onUiSound,
    });

    try {
      modal.open(createPactReplaceFixture(false));
      onUiSound.mockClear();

      for (const init of [
        { key: 'Tab', code: 'Tab', defaultPrevented: true },
        { key: 'Tab', code: 'Tab', isComposing: true },
        { key: 'Process', code: 'Tab' },
        { key: 'Tab', code: 'Tab', ctrlKey: true },
        { key: 'Tab', code: 'Tab', metaKey: true },
        { key: 'Tab', code: 'Tab', altKey: true },
      ]) {
        const res = activeDom.dispatchWindowKeyDown(init);
        expect(res.propagationStopped).toBe(false);
      }
      expect(onUiSound).not.toHaveBeenCalled();

      const higherDialog = new FakeElement('section');
      higherDialog.setAttribute('role', 'dialog');
      activeDom.host.appendChild(higherDialog);
      const resHigher = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(resHigher.propagationStopped).toBe(false);
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      modal.destroy();
    }

    Reflect.deleteProperty(globalThis, 'HTMLElement');
    const bareModal = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
    });
    try {
      bareModal.open(createPactReplaceFixture(false));
      expect(() => {
        activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      }).not.toThrow();
    } finally {
      bareModal.destroy();
    }
  });
});

// =============================================================================
// 6b. R15 Modal Hardening Regressions (#3, #4, #5)
// =============================================================================

describe('R15 #3: stub closest() returning undefined and CSS z-index stacking in CodexModal & PactReplaceModal', () => {
  it('#3a: detects a visible higher dialog whose stub closest() returns undefined (both codexModal and pactReplaceModal yield & stay silent)', () => {
    activeDom = installFakeDom();
    const codexSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      onUiSound: codexSound,
      persistSkipState: false,
    });

    try {
      codex.open(createCodexFixture());
      codexSound.mockClear();

      const stubHigher = new FakeElement('section');
      stubHigher.setAttribute('role', 'dialog');
      stubHigher.hidden = false;
      stubHigher.closest = () => undefined as unknown as FakeElement | null;
      activeDom.host.appendChild(stubHigher);

      const tabEv = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      const slashEv = activeDom.dispatchWindowKeyDown({ key: '/', code: 'Slash' });
      const escEv = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });

      expect(tabEv.propagationStopped).toBe(false);
      expect(tabEv.defaultPrevented).toBe(false);
      expect(slashEv.defaultPrevented).toBe(false);
      expect(escEv.defaultPrevented).toBe(false);
      expect(codex.isOpen()).toBe(true);
      expect(codexSound).not.toHaveBeenCalled();
    } finally {
      codex.destroy();
    }

    const pactSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const onSelectSlot = vi.fn();
    const onCancel = vi.fn();
    const pact = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot,
      onCancel,
      onUiSound: pactSound,
    });

    try {
      pact.open(createPactReplaceFixture(false));
      pactSound.mockClear();

      const stubHigher = new FakeElement('section');
      stubHigher.setAttribute('role', 'dialog');
      stubHigher.hidden = false;
      stubHigher.closest = () => undefined as unknown as FakeElement | null;
      activeDom.host.appendChild(stubHigher);

      const tabEv = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      const digitEv = activeDom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' });
      const escEv = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });

      expect(tabEv.propagationStopped).toBe(false);
      expect(tabEv.defaultPrevented).toBe(false);
      expect(digitEv.defaultPrevented).toBe(false);
      expect(escEv.defaultPrevented).toBe(false);
      expect(pact.isOpen()).toBe(true);
      expect(onSelectSlot).not.toHaveBeenCalled();
      expect(onCancel).not.toHaveBeenCalled();
      expect(pactSound).not.toHaveBeenCalled();
    } finally {
      pact.destroy();
    }
  });

  it('#3b: CodexModal (z-index 90) mounted before a lower-z dialog (z-index 85) stays responsive, while a higher-z dialog (z-index 95) blocks it', () => {
    activeDom = installFakeDom();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      onUiSound,
      persistSkipState: false,
    });

    try {
      codex.open(createCodexFixture());
      const codexBackdrop = activeDom.host.findByClass('nc-codex-backdrop')!;
      const searchInput = activeDom.host.findByClass('nc-codex-search-input')!;
      const closeBtn = activeDom.host.findAll((el) => el.getAttribute('aria-label') === '关闭兽谱')[0]!;
      codexBackdrop.style.zIndex = '90';

      // Mount a lower-z dialog (chronicleModal style: z-index 85) AFTER codexModal in DOM
      const lowerBackdrop = new FakeElement('div');
      lowerBackdrop.className = 'nc-chronicle-backdrop';
      lowerBackdrop.style.zIndex = '85';
      const lowerDialog = new FakeElement('section');
      lowerDialog.setAttribute('role', 'dialog');
      lowerBackdrop.appendChild(lowerDialog);
      activeDom.host.appendChild(lowerBackdrop);

      closeBtn.focus();
      onUiSound.mockClear();

      // CodexModal (z=90) must NOT deadlock behind lower-z chronicle dialog (z=85)
      const tabEv = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(tabEv.propagationStopped).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      closeBtn.focus();
      const slashEv = activeDom.dispatchWindowKeyDown({ key: '/', code: 'Slash' });
      expect(slashEv.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(searchInput);
      expect(onUiSound).toHaveBeenCalledTimes(2);

      // Now mount a higher-z dialog (z-index 95) BEFORE codexModal in DOM (tests CSS z-index > DOM order)
      const higherBackdrop = new FakeElement('div');
      higherBackdrop.style.zIndex = '95';
      const higherDialog = new FakeElement('section');
      higherDialog.setAttribute('role', 'dialog');
      higherBackdrop.appendChild(higherDialog);
      activeDom.host.insertBefore(higherBackdrop, codexBackdrop);

      closeBtn.focus();
      onUiSound.mockClear();
      const blockedTab = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      const blockedSlash = activeDom.dispatchWindowKeyDown({ key: '/', code: 'Slash' });
      const blockedEsc = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(blockedTab.propagationStopped).toBe(false);
      expect(blockedSlash.defaultPrevented).toBe(false);
      expect(blockedEsc.defaultPrevented).toBe(false);
      expect(codex.isOpen()).toBe(true);
      expect(onUiSound).not.toHaveBeenCalled();

      // Hide higher dialog -> Escape closes CodexModal cleanly even while z=85 dialog remains open after it
      higherBackdrop.hidden = true;
      const escClose = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(escClose.defaultPrevented).toBe(true);
      expect(codex.isOpen()).toBe(false);
    } finally {
      codex.destroy();
    }
  });

  it('#3b (pactReplaceModal + getComputedStyle): respects computed z-index when mounted before a lower-z dialog and yields to a higher-z dialog', () => {
    activeDom = installFakeDom();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const onCancel = vi.fn();
    const pact = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel,
      onUiSound,
    });

    try {
      pact.open(createPactReplaceFixture(false));
      const pactBackdrop = activeDom.host.findByClass('nc-pact-replace-backdrop')!;

      const lowerBackdrop = new FakeElement('div');
      lowerBackdrop.className = 'nc-lower-backdrop';
      const lowerDialog = new FakeElement('section');
      lowerDialog.setAttribute('role', 'dialog');
      lowerBackdrop.appendChild(lowerDialog);
      activeDom.host.appendChild(lowerBackdrop);

      const higherBackdrop = new FakeElement('div');
      higherBackdrop.className = 'nc-higher-backdrop';
      higherBackdrop.hidden = true;
      const higherDialog = new FakeElement('section');
      higherDialog.setAttribute('role', 'dialog');
      higherBackdrop.appendChild(higherDialog);
      activeDom.host.insertBefore(higherBackdrop, pactBackdrop);

      const zMap = new Map<unknown, string>([
        [pactBackdrop, '75'],
        [lowerBackdrop, '50'],
        [higherBackdrop, '90'],
      ]);
      (globalThis.window as unknown as { getComputedStyle?: (el: unknown) => { zIndex: string } }).getComputedStyle =
        (el: unknown) => ({ zIndex: zMap.get(el) ?? 'auto' });

      onUiSound.mockClear();
      // Lower-z dialog (50) mounted AFTER pactReplaceModal (75) must NOT block pactReplaceModal
      const tabActive = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(tabActive.propagationStopped).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(1);

      // Showing higher-z dialog (90) mounted BEFORE pactReplaceModal (75) MUST block pactReplaceModal
      higherBackdrop.hidden = false;
      onUiSound.mockClear();
      const tabBlocked = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      const escBlocked = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(tabBlocked.propagationStopped).toBe(false);
      expect(escBlocked.defaultPrevented).toBe(false);
      expect(onCancel).not.toHaveBeenCalled();
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      pact.destroy();
    }
  });
});

describe('R15 #4: CodexModal insideModal focus trap & headless undefined document guards', () => {
  it('#4a: traps Shift+Tab onto last and forward Tab onto first when activeElement is a non-focusable or hidden child inside modal', () => {
    activeDom = installFakeDom();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      onUiSound,
      persistSkipState: false,
    });

    try {
      codex.open(createCodexFixture());
      const modal = activeDom.host.findByClass('nc-codex-modal')!;
      const titleEl = activeDom.host.findByClass('nc-codex-title')!;
      const focusables = modal
        .querySelectorAll(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        )
        .filter((el) => !el.hidden && el.getClientRects().length > 0);
      expect(focusables.length).toBeGreaterThan(2);
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;

      // 1. Non-focusable child inside modal (titleEl)
      activeDom.doc.activeElement = titleEl;
      onUiSound.mockClear();
      const shiftFromNonFocusable = activeDom.dispatchWindowKeyDown({
        key: 'Tab',
        code: 'Tab',
        shiftKey: true,
      });
      expect(shiftFromNonFocusable.defaultPrevented).toBe(true);
      expect(shiftFromNonFocusable.propagationStopped).toBe(true);
      expect(activeDom.doc.activeElement).toBe(last);
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      activeDom.doc.activeElement = titleEl;
      onUiSound.mockClear();
      const fwdFromNonFocusable = activeDom.dispatchWindowKeyDown({
        key: 'Tab',
        code: 'Tab',
        shiftKey: false,
      });
      expect(fwdFromNonFocusable.defaultPrevented).toBe(true);
      expect(fwdFromNonFocusable.propagationStopped).toBe(true);
      expect(activeDom.doc.activeElement).toBe(first);
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // 2. Newly-hidden child button inside modal
      const middleBtn = focusables[1]!;
      middleBtn.hidden = true;
      activeDom.doc.activeElement = middleBtn;
      onUiSound.mockClear();

      const shiftFromHidden = activeDom.dispatchWindowKeyDown({
        key: 'Tab',
        code: 'Tab',
        shiftKey: true,
      });
      expect(shiftFromHidden.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(last);
      expect(onUiSound).toHaveBeenCalledTimes(1);

      activeDom.doc.activeElement = middleBtn;
      onUiSound.mockClear();
      const fwdFromHidden = activeDom.dispatchWindowKeyDown({
        key: 'Tab',
        code: 'Tab',
        shiftKey: false,
      });
      expect(fwdFromHidden.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(first);
      expect(onUiSound).toHaveBeenCalledTimes(1);
    } finally {
      codex.destroy();
    }
  });

  it('#4b: handles "/", ArrowRight, and Escape (search-clear + close) without throwing when globalThis.document is deleted', () => {
    activeDom = installFakeDom();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      onUiSound,
      persistSkipState: false,
    });

    try {
      codex.open(createCodexFixture());
      const searchInput = activeDom.host.findByClass('nc-codex-search-input')!;

      Reflect.deleteProperty(globalThis, 'document');

      expect(() => {
        activeDom!.dispatchWindowKeyDown({ key: '/', code: 'Slash', target: null });
        activeDom!.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight', target: null });
        searchInput.value = '苔';
        activeDom!.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape', target: null });
        activeDom!.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape', target: null });
      }).not.toThrow();
      expect(codex.isOpen()).toBe(false);
    } finally {
      codex.destroy();
    }
  });
});

describe('R15 #5: O(1) handled-key pre-check avoids container.querySelectorAll on unhandled keystrokes', () => {
  it('#5: typing 20 non-handled keys in CodexModal searchInput and PactReplaceModal triggers 0 container.querySelectorAll calls', () => {
    activeDom = installFakeDom();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });

    try {
      codex.open(createCodexFixture());
      const searchInput = activeDom.host.findByClass('nc-codex-search-input')!;
      searchInput.focus();

      const qsaSpy = vi.spyOn(activeDom.host, 'querySelectorAll');
      const codexUnhandled = [
        { key: 'a', code: 'KeyA' },
        { key: 'b', code: 'KeyB' },
        { key: 'Backspace', code: 'Backspace' },
        { key: ' ', code: 'Space' },
      ] as const;

      for (let i = 0; i < 20; i += 1) {
        const entry = codexUnhandled[i % codexUnhandled.length]!;
        const ev = activeDom.dispatchWindowKeyDown({
          key: entry.key,
          code: entry.code,
          target: searchInput as unknown as EventTarget,
        });
        expect(ev.defaultPrevented).toBe(false);
      }
      expect(qsaSpy).toHaveBeenCalledTimes(0);

      // Sanity check: handled keys still work normally
      const escEv = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(escEv.defaultPrevented).toBe(true);
      expect(codex.isOpen()).toBe(false);
      qsaSpy.mockRestore();
    } finally {
      codex.destroy();
    }

    const onSelectSlot = vi.fn();
    const pact = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot,
      onCancel: vi.fn(),
    });

    try {
      pact.open(createPactReplaceFixture(false));
      const qsaSpy = vi.spyOn(activeDom.host, 'querySelectorAll');
      const pactUnhandled = [
        { key: 'a', code: 'KeyA' },
        { key: 'b', code: 'KeyB' },
        { key: 'Backspace', code: 'Backspace' },
        { key: 'x', code: 'KeyX' },
      ] as const;

      for (let i = 0; i < 20; i += 1) {
        const entry = pactUnhandled[i % pactUnhandled.length]!;
        const ev = activeDom.dispatchWindowKeyDown({
          key: entry.key,
          code: entry.code,
        });
        expect(ev.defaultPrevented).toBe(false);
      }
      expect(qsaSpy).toHaveBeenCalledTimes(0);

      // Sanity check: handled key KeyP still confirms recommended slot
      const pEv = activeDom.dispatchWindowKeyDown({ key: 'p', code: 'KeyP' });
      expect(pEv.defaultPrevented).toBe(true);
      expect(onSelectSlot).toHaveBeenCalledWith(0, 1);
      qsaSpy.mockRestore();
    } finally {
      pact.destroy();
    }
  });
});

// =============================================================================
// 6c. R16 Modal Hardening Regressions (#2, #3, #4)
// =============================================================================

describe('R16 #2: z-index: auto (null -> 0) stacking parity in CodexModal & PactReplaceModal', () => {
  it('#2a: codexModal (z-index 90) and pactReplaceModal (z-index 75) do NOT deadlock behind a later z-index: auto sibling dialog', () => {
    activeDom = installFakeDom();
    const codexSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      onUiSound: codexSound,
      persistSkipState: false,
    });

    try {
      codex.open(createCodexFixture());
      const codexBackdrop = activeDom.host.findByClass('nc-codex-backdrop')!;
      codexBackdrop.style.zIndex = '90';

      // Mount a later sibling dialog with z-index: auto (empty inline style, no computed z-index)
      const autoSibling = new FakeElement('section');
      autoSibling.setAttribute('role', 'dialog');
      autoSibling.style.zIndex = '';
      activeDom.host.appendChild(autoSibling);

      codexSound.mockClear();
      const tabEv = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(tabEv.propagationStopped).toBe(true);
      expect(codexSound).toHaveBeenCalledWith('focus');

      const escEv = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(escEv.defaultPrevented).toBe(true);
      expect(codex.isOpen()).toBe(false);
    } finally {
      codex.destroy();
    }

    // Clear host children before mounting pactReplaceModal
    activeDom.host.replaceChildren();
    const pactSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const onCancel = vi.fn();
    const pact = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel,
      onUiSound: pactSound,
    });

    try {
      pact.open(createPactReplaceFixture(false));
      const pactBackdrop = activeDom.host.findByClass('nc-pact-replace-backdrop')!;
      pactBackdrop.style.zIndex = '75';

      const autoSibling = new FakeElement('section');
      autoSibling.setAttribute('role', 'dialog');
      autoSibling.style.zIndex = '';
      activeDom.host.appendChild(autoSibling);

      pactSound.mockClear();
      const tabEv = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(tabEv.propagationStopped).toBe(true);
      expect(pactSound).toHaveBeenCalledWith('focus');

      const escEv = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(escEv.defaultPrevented).toBe(true);
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(pact.isOpen()).toBe(false);
    } finally {
      pact.destroy();
    }
  });

  it('#2b: z-index: auto codexModal and pactReplaceModal mounted AFTER a z-index: 95 dialog yield cleanly', () => {
    activeDom = installFakeDom();
    const highBackdrop = new FakeElement('div');
    highBackdrop.style.zIndex = '95';
    const highDialog = new FakeElement('section');
    highDialog.setAttribute('role', 'dialog');
    highBackdrop.appendChild(highDialog);
    activeDom.host.appendChild(highBackdrop);

    const codexSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      onUiSound: codexSound,
      persistSkipState: false,
    });

    try {
      codex.open(createCodexFixture());
      const codexBackdrop = activeDom.host.findByClass('nc-codex-backdrop')!;
      codexBackdrop.style.zIndex = '';
      codexSound.mockClear();

      const tabEv = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      const escEv = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(tabEv.propagationStopped).toBe(false);
      expect(escEv.defaultPrevented).toBe(false);
      expect(codex.isOpen()).toBe(true);
      expect(codexSound).not.toHaveBeenCalled();
    } finally {
      codex.destroy();
    }

    const pactSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const onCancel = vi.fn();
    const pact = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel,
      onUiSound: pactSound,
    });

    try {
      pact.open(createPactReplaceFixture(false));
      const pactBackdrop = activeDom.host.findByClass('nc-pact-replace-backdrop')!;
      pactBackdrop.style.zIndex = '';
      pactSound.mockClear();

      const tabEv = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      const escEv = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(tabEv.propagationStopped).toBe(false);
      expect(escEv.defaultPrevented).toBe(false);
      expect(pact.isOpen()).toBe(true);
      expect(onCancel).not.toHaveBeenCalled();
      expect(pactSound).not.toHaveBeenCalled();
    } finally {
      pact.destroy();
    }
  });

  it('#2c: external z-index: auto activeDialog outside container does NOT deadlock a z-index: 90 codexModal or z-index: 75 pactReplaceModal', () => {
    activeDom = installFakeDom();
    const extBackdrop = new FakeElement('div');
    extBackdrop.style.zIndex = '';
    const extDialog = new FakeElement('section');
    extDialog.setAttribute('role', 'dialog');
    const extBtn = new FakeElement('button');
    extDialog.appendChild(extBtn);
    extBackdrop.appendChild(extDialog);
    // Mounted outside activeDom.host (e.g. directly on document.body)
    (activeDom.doc as unknown as { body: FakeElement }).body.appendChild(extBackdrop);

    const codexSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      onUiSound: codexSound,
      persistSkipState: false,
    });

    try {
      codex.open(createCodexFixture());
      const codexBackdrop = activeDom.host.findByClass('nc-codex-backdrop')!;
      codexBackdrop.style.zIndex = '90';
      extBtn.focus();
      codexSound.mockClear();

      // External activeDialog has z-index: auto (0) < 90 -> codexModal must stay responsive
      const tabEv = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(tabEv.propagationStopped).toBe(true);
      expect(codexSound).toHaveBeenCalledWith('focus');

      // Raise external activeDialog to z-index: 90 (>= 90) -> codexModal yields cleanly
      extBackdrop.style.zIndex = '90';
      extBtn.focus();
      codexSound.mockClear();
      const blockedEsc = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(blockedEsc.defaultPrevented).toBe(false);
      expect(codex.isOpen()).toBe(true);

      // Lower external activeDialog back to auto (0) -> Escape closes codexModal
      extBackdrop.style.zIndex = '';
      extBtn.focus();
      const closeEsc = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(closeEsc.defaultPrevented).toBe(true);
      expect(codex.isOpen()).toBe(false);
    } finally {
      codex.destroy();
    }

    const pactSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const onCancel = vi.fn();
    const pact = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel,
      onUiSound: pactSound,
    });

    try {
      pact.open(createPactReplaceFixture(false));
      const pactBackdrop = activeDom.host.findByClass('nc-pact-replace-backdrop')!;
      pactBackdrop.style.zIndex = '75';
      extBackdrop.style.zIndex = '';
      extBtn.focus();
      pactSound.mockClear();

      const tabEv = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(tabEv.propagationStopped).toBe(true);
      expect(pactSound).toHaveBeenCalledWith('focus');

      extBtn.focus();
      const closeEsc = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(closeEsc.defaultPrevented).toBe(true);
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(pact.isOpen()).toBe(false);
    } finally {
      pact.destroy();
    }
  });
});

describe('R16 #3: zero getComputedStyle storm when alone & zero DOM queries in editable/pane pre-exits', () => {
  it('#3a: open alone with CSS-only z-index (backdrop.style.zIndex === ""): 20 ArrowRight/Tab keydowns trigger 0 window.getComputedStyle calls', () => {
    activeDom = installFakeDom();
    const codexSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      onUiSound: codexSound,
      persistSkipState: false,
    });

    try {
      codex.open(createCodexFixture());
      const codexBackdrop = activeDom.host.findByClass('nc-codex-backdrop')!;
      expect(codexBackdrop.style.zIndex ?? '').toBe('');

      // Also include closed sibling dialogs hidden via hidden/inline style (still 0 computed style reads)
      const hiddenSibling = new FakeElement('div');
      hiddenSibling.hidden = true;
      const hiddenSiblingDlg = new FakeElement('section');
      hiddenSiblingDlg.setAttribute('role', 'dialog');
      hiddenSibling.appendChild(hiddenSiblingDlg);
      activeDom.host.appendChild(hiddenSibling);

      const displayNoneSibling = new FakeElement('div');
      displayNoneSibling.style.display = 'none';
      const displayNoneDlg = new FakeElement('section');
      displayNoneDlg.setAttribute('role', 'dialog');
      displayNoneSibling.appendChild(displayNoneDlg);
      activeDom.host.appendChild(displayNoneSibling);

      const getComputedStyleSpy = vi.fn((el: unknown) => ({
        display: 'flex',
        visibility: 'visible',
        zIndex: el === codexBackdrop ? '90' : 'auto',
      }));
      (globalThis.window as unknown as { getComputedStyle?: typeof getComputedStyleSpy }).getComputedStyle =
        getComputedStyleSpy;

      const closeBtn = activeDom.host.findAll((el) => el.getAttribute('aria-label') === '关闭兽谱')[0]!;
      closeBtn.focus();
      getComputedStyleSpy.mockClear();

      for (let i = 0; i < 20; i += 1) {
        if (i % 2 === 0) {
          activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
        } else {
          activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        }
      }
      expect(getComputedStyleSpy).toHaveBeenCalledTimes(0);

      // Verify single-pass container-bounded visibility+z-index when another visible dialog exists
      const visibleSiblingBackdrop = new FakeElement('div');
      const visibleSiblingDlg = new FakeElement('section');
      visibleSiblingDlg.setAttribute('role', 'dialog');
      visibleSiblingBackdrop.appendChild(visibleSiblingDlg);
      activeDom.host.appendChild(visibleSiblingBackdrop);
      getComputedStyleSpy.mockClear();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      // Must NOT walk above container (host) and must read each sibling ancestor at most once
      const queriedEls = getComputedStyleSpy.mock.calls.map(([el]) => el);
      expect(queriedEls).not.toContain(activeDom.host);
      expect(queriedEls.filter((el) => el === visibleSiblingDlg)).toHaveLength(1);
      expect(queriedEls.filter((el) => el === visibleSiblingBackdrop)).toHaveLength(1);
    } finally {
      codex.destroy();
    }

    activeDom.host.replaceChildren();
    const pactSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const pact = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel: vi.fn(),
      onUiSound: pactSound,
    });

    try {
      pact.open(createPactReplaceFixture(false));
      const pactBackdrop = activeDom.host.findByClass('nc-pact-replace-backdrop')!;
      expect(pactBackdrop.style.zIndex ?? '').toBe('');

      const getComputedStyleSpy = vi.fn((el: unknown) => ({
        display: 'flex',
        visibility: 'visible',
        zIndex: el === pactBackdrop ? '75' : 'auto',
      }));
      (globalThis.window as unknown as { getComputedStyle?: typeof getComputedStyleSpy }).getComputedStyle =
        getComputedStyleSpy;
      getComputedStyleSpy.mockClear();

      for (let i = 0; i < 20; i += 1) {
        if (i % 2 === 0) {
          activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
        } else {
          activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        }
      }
      expect(getComputedStyleSpy).toHaveBeenCalledTimes(0);
    } finally {
      pact.destroy();
    }
  });

  it('#3b: focused searchInput (and detailPane/filterBar pre-exits) in codexModal triggers 0 container.querySelectorAll AND 0 window.getComputedStyle calls across 20 Arrow/Home/End/"/" keydowns', () => {
    activeDom = installFakeDom();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });

    try {
      codex.open(createCodexFixture());
      const searchInput = activeDom.host.findByClass('nc-codex-search-input')!;
      const detailPane = activeDom.host.findByClass('nc-codex-detail-pane')!;
      const filterChip = activeDom.host.findByClass('nc-filter-chip')!;

      const getComputedStyleSpy = vi.fn(() => ({
        display: 'flex',
        visibility: 'visible',
        zIndex: 'auto',
      }));
      (globalThis.window as unknown as { getComputedStyle?: typeof getComputedStyleSpy }).getComputedStyle =
        getComputedStyleSpy;
      const qsaSpy = vi.spyOn(activeDom.host, 'querySelectorAll');

      searchInput.focus();
      qsaSpy.mockClear();
      getComputedStyleSpy.mockClear();

      const searchKeys = [
        { key: 'ArrowLeft', code: 'ArrowLeft' },
        { key: 'ArrowRight', code: 'ArrowRight' },
        { key: 'Home', code: 'Home' },
        { key: 'End', code: 'End' },
        { key: '/', code: 'Slash' },
      ] as const;

      for (let i = 0; i < 20; i += 1) {
        const k = searchKeys[i % searchKeys.length]!;
        const ev = activeDom.dispatchWindowKeyDown({
          key: k.key,
          code: k.code,
          target: searchInput as unknown as EventTarget,
        });
        expect(ev.defaultPrevented).toBe(false);
      }
      expect(qsaSpy).toHaveBeenCalledTimes(0);
      expect(getComputedStyleSpy).toHaveBeenCalledTimes(0);

      // detailPane ArrowDown/Home/End pre-exit
      detailPane.focus();
      for (const k of ['ArrowDown', 'ArrowUp', 'Home', 'End'] as const) {
        const ev = activeDom.dispatchWindowKeyDown({
          key: k,
          code: k,
          target: detailPane as unknown as EventTarget,
        });
        expect(ev.defaultPrevented).toBe(false);
      }
      expect(qsaSpy).toHaveBeenCalledTimes(0);
      expect(getComputedStyleSpy).toHaveBeenCalledTimes(0);

      // filterBar Home/End pre-exit
      filterChip.focus();
      for (const k of ['Home', 'End'] as const) {
        const ev = activeDom.dispatchWindowKeyDown({
          key: k,
          code: k,
          target: filterChip as unknown as EventTarget,
        });
        expect(ev.defaultPrevented).toBe(false);
      }
      expect(qsaSpy).toHaveBeenCalledTimes(0);
      expect(getComputedStyleSpy).toHaveBeenCalledTimes(0);
      qsaSpy.mockRestore();
    } finally {
      codex.destroy();
    }
  });
});

describe('R16 #4: throwing/null stub DOM boundaries & invalid container.ownerDocument fallback', () => {
  it('#4a: stub container querySelectorAll returning undefined or throwing, and stub dialog throwing from closest()/getAttribute()/style -> Escape and Tab work with 0 uncaught exceptions', () => {
    activeDom = installFakeDom();
    const origHostQsa = activeDom.host.querySelectorAll.bind(activeDom.host);

    const codexSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      onUiSound: codexSound,
      persistSkipState: false,
    });

    try {
      // 1. querySelectorAll returning undefined
      codex.open(createCodexFixture());
      activeDom.host.querySelectorAll = (() => undefined) as unknown as typeof activeDom.host.querySelectorAll;
      codexSound.mockClear();
      expect(() => {
        const tabEv = activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(tabEv.propagationStopped).toBe(true);
        const escEv = activeDom!.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
        expect(escEv.defaultPrevented).toBe(true);
      }).not.toThrow();
      expect(codex.isOpen()).toBe(false);

      // 2. querySelectorAll throwing
      codex.open(createCodexFixture());
      activeDom.host.querySelectorAll = () => {
        throw new Error('stub qsa failure');
      };
      expect(() => {
        const tabEv = activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(tabEv.propagationStopped).toBe(true);
        const escEv = activeDom!.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
        expect(escEv.defaultPrevented).toBe(true);
      }).not.toThrow();
      expect(codex.isOpen()).toBe(false);

      // 3. stub dialog throwing from closest()/getAttribute()/style getter, plus activeElement with throwing closest()
      activeDom.host.querySelectorAll = origHostQsa;
      codex.open(createCodexFixture());
      const codexBackdrop = activeDom.host.findByClass('nc-codex-backdrop')!;
      codexBackdrop.style.zIndex = '90';

      const hostileStub = new FakeElement('section');
      hostileStub.setAttribute('role', 'dialog');
      hostileStub.closest = () => {
        throw new Error('closest boom');
      };
      hostileStub.getAttribute = (name: string) => {
        if (name === 'role') return 'dialog';
        throw new Error('getAttribute boom');
      };
      Object.defineProperty(hostileStub, 'style', {
        get() {
          throw new Error('style getter boom');
        },
        configurable: true,
      });
      activeDom.host.appendChild(hostileStub);

      const hostileActive = new FakeElement('button');
      hostileActive.closest = () => {
        throw new Error('active closest boom');
      };
      activeDom.doc.activeElement = hostileActive;

      expect(() => {
        const tabEv = activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(tabEv.propagationStopped).toBe(true);
        const escEv = activeDom!.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
        expect(escEv.defaultPrevented).toBe(true);
      }).not.toThrow();
      expect(codex.isOpen()).toBe(false);
    } finally {
      activeDom.host.querySelectorAll = origHostQsa;
      codex.destroy();
    }

    activeDom.host.replaceChildren();
    const pactSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const onCancel = vi.fn();
    const pact = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel,
      onUiSound: pactSound,
    });

    try {
      // 1. querySelectorAll returning undefined
      pact.open(createPactReplaceFixture(false));
      activeDom.host.querySelectorAll = (() => undefined) as unknown as typeof activeDom.host.querySelectorAll;
      expect(() => {
        const tabEv = activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(tabEv.propagationStopped).toBe(true);
        const escEv = activeDom!.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
        expect(escEv.defaultPrevented).toBe(true);
      }).not.toThrow();
      expect(pact.isOpen()).toBe(false);

      // 2. querySelectorAll throwing
      pact.open(createPactReplaceFixture(false));
      activeDom.host.querySelectorAll = () => {
        throw new Error('stub qsa failure');
      };
      expect(() => {
        const tabEv = activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(tabEv.propagationStopped).toBe(true);
        const escEv = activeDom!.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
        expect(escEv.defaultPrevented).toBe(true);
      }).not.toThrow();
      expect(pact.isOpen()).toBe(false);

      // 3. stub dialog throwing from closest()/getAttribute()/style getter, plus activeElement with throwing closest()
      activeDom.host.querySelectorAll = origHostQsa;
      pact.open(createPactReplaceFixture(false));
      const pactBackdrop = activeDom.host.findByClass('nc-pact-replace-backdrop')!;
      pactBackdrop.style.zIndex = '75';

      const hostileStub = new FakeElement('section');
      hostileStub.setAttribute('role', 'dialog');
      hostileStub.closest = () => {
        throw new Error('closest boom');
      };
      hostileStub.getAttribute = (name: string) => {
        if (name === 'role') return 'dialog';
        throw new Error('getAttribute boom');
      };
      Object.defineProperty(hostileStub, 'style', {
        get() {
          throw new Error('style getter boom');
        },
        configurable: true,
      });
      activeDom.host.appendChild(hostileStub);

      const hostileActive = new FakeElement('button');
      hostileActive.closest = () => {
        throw new Error('active closest boom');
      };
      activeDom.doc.activeElement = hostileActive;

      expect(() => {
        const tabEv = activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(tabEv.propagationStopped).toBe(true);
        const escEv = activeDom!.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
        expect(escEv.defaultPrevented).toBe(true);
      }).not.toThrow();
      expect(pact.isOpen()).toBe(false);
      expect(onCancel).toHaveBeenCalledTimes(3);
    } finally {
      activeDom.host.querySelectorAll = origHostQsa;
      pact.destroy();
    }
  });

  it('#4b: codexModal mounted on stub container with ownerDocument: {} clears search on Escape without throwing TypeError after globalThis.document is deleted', () => {
    activeDom = installFakeDom();
    Object.defineProperty(activeDom.host, 'ownerDocument', {
      value: {} as Document,
      configurable: true,
      writable: true,
    });

    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });

    try {
      codex.open(createCodexFixture());
      const searchInput = activeDom.host.findByClass('nc-codex-search-input')!;
      // Set a query that yields 0 matches so Escape forces detail/grid DOM creation via createEl()
      searchInput.value = '不存在的异兽名称';
      searchInput.dispatchEvent({ type: 'input', target: searchInput });

      Reflect.deleteProperty(globalThis, 'document');

      expect(() => {
        const escClear = activeDom!.dispatchWindowKeyDown({
          key: 'Escape',
          code: 'Escape',
          target: searchInput as unknown as EventTarget,
        });
        expect(escClear.defaultPrevented).toBe(true);
      }).not.toThrow();
      expect(searchInput.value).toBe('');
      expect(codex.isOpen()).toBe(true);

      expect(() => {
        const escClose = activeDom!.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
        expect(escClose.defaultPrevented).toBe(true);
      }).not.toThrow();
      expect(codex.isOpen()).toBe(false);
    } finally {
      codex.destroy();
    }
  });
});

// =============================================================================
// 6d. R17 Modal Hardening Regressions (#1, #2, #3, #5)
// =============================================================================

describe('R17 #1: throwing property getters in dialog-stacking guards', () => {
  it('#1: hostile sibling [role="dialog"] with throwing getters on hidden/closest/getAttribute/nodeType/computed, plus throwing container.querySelectorAll & dialogs.length/index getters -> Escape and Tab succeed with 0 uncaught throws in CodexModal & PactReplaceModal', () => {
    activeDom = installFakeDom();
    const origHostQsaDesc = Object.getOwnPropertyDescriptor(activeDom.host, 'querySelectorAll');

    const makeHostileGetterDialogs = () => {
      const hostileHidden = new FakeElement('section');
      Object.defineProperty(hostileHidden, 'hidden', {
        get() {
          throw new Error('hidden getter boom');
        },
        configurable: true,
      });

      const hostileClosest = new FakeElement('section');
      Object.defineProperty(hostileClosest, 'closest', {
        get() {
          throw new Error('closest getter boom');
        },
        configurable: true,
      });

      const hostileGetAttr = new FakeElement('section');
      Object.defineProperty(hostileGetAttr, 'getAttribute', {
        get() {
          throw new Error('getAttribute getter boom');
        },
        configurable: true,
      });

      const hostileNodeType = new FakeElement('section');
      Object.defineProperty(hostileNodeType, 'nodeType', {
        get() {
          throw new Error('nodeType getter boom');
        },
        configurable: true,
      });

      const hostileComputedDisplay = new FakeElement('section');
      const hostileComputedVisibility = new FakeElement('section');
      const hostileComputedZIndex = new FakeElement('section');
      const hostileComputedPosition = new FakeElement('section');
      hostileComputedPosition.style.zIndex = '50';

      return {
        list: [
          hostileHidden,
          hostileClosest,
          hostileGetAttr,
          hostileNodeType,
          hostileComputedDisplay,
          hostileComputedVisibility,
          hostileComputedZIndex,
          hostileComputedPosition,
        ],
        hostileComputedDisplay,
        hostileComputedVisibility,
        hostileComputedZIndex,
        hostileComputedPosition,
      };
    };

    const installSplitHostileComputedStyle = (
      hostile: ReturnType<typeof makeHostileGetterDialogs>,
    ) => {
      const hits = { display: 0, visibility: 0, zIndex: 0, position: 0 };
      (globalThis.window as unknown as { getComputedStyle?: (el: unknown) => unknown }).getComputedStyle =
        (el: unknown) => {
          if (el === hostile.hostileComputedDisplay) {
            return {
              get display() {
                hits.display += 1;
                throw new Error('computed.display getter boom');
              },
              visibility: 'visible',
              zIndex: 'auto',
              position: 'fixed',
            };
          }
          if (el === hostile.hostileComputedVisibility) {
            return {
              display: 'flex',
              get visibility() {
                hits.visibility += 1;
                throw new Error('computed.visibility getter boom');
              },
              zIndex: 'auto',
              position: 'fixed',
            };
          }
          if (el === hostile.hostileComputedZIndex) {
            return {
              display: 'flex',
              visibility: 'visible',
              get zIndex() {
                hits.zIndex += 1;
                throw new Error('computed.zIndex getter boom');
              },
              position: 'fixed',
            };
          }
          if (el === hostile.hostileComputedPosition) {
            return {
              display: 'flex',
              visibility: 'visible',
              zIndex: '50',
              get position() {
                hits.position += 1;
                throw new Error('computed.position getter boom');
              },
            };
          }
          return { display: 'flex', visibility: 'visible', zIndex: 'auto', position: 'fixed' };
        };
      return hits;
    };

    const origGetComputedStyle = (
      globalThis.window as unknown as { getComputedStyle?: unknown }
    ).getComputedStyle;

    const codexSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      onUiSound: codexSound,
      persistSkipState: false,
    });

    try {
      // 1a. Hostile sibling property getters (hidden, closest, getAttribute, nodeType, split computed getters)
      codex.open(createCodexFixture());
      const codexBackdrop = activeDom.host.findByClass('nc-codex-backdrop')!;
      const codexDialog = activeDom.host.findByClass('nc-codex-modal')!;
      codexBackdrop.style.zIndex = '90';
      const hostile = makeHostileGetterDialogs();
      for (const el of hostile.list) {
        activeDom.host.appendChild(el);
      }
      const codexComputedHits = installSplitHostileComputedStyle(hostile);

      const hostileDialogList: Record<number, unknown> & { length: number } = {
        0: codexDialog,
        1: hostile.list[0],
        2: hostile.list[1],
        3: hostile.list[2],
        4: hostile.list[3],
        5: hostile.list[4],
        6: hostile.list[5],
        7: hostile.list[6],
        8: hostile.list[7],
        length: 10,
      };
      Object.defineProperty(hostileDialogList, 9, {
        get() {
          throw new Error('dialogs[9] getter boom');
        },
        configurable: true,
      });
      activeDom.host.querySelectorAll = (() =>
        hostileDialogList) as unknown as typeof activeDom.host.querySelectorAll;

      expect(() => {
        const tabEv = activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(tabEv.propagationStopped).toBe(true);
        const escEv = activeDom!.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
        expect(escEv.defaultPrevented).toBe(true);
      }).not.toThrow();
      expect(codex.isOpen()).toBe(false);
      expect(codexComputedHits.display).toBeGreaterThan(0);
      expect(codexComputedHits.visibility).toBeGreaterThan(0);
      expect(codexComputedHits.zIndex).toBeGreaterThan(0);
      expect(codexComputedHits.position).toBeGreaterThan(0);

      // 1b. Throwing dialogs.length getter
      codex.open(createCodexFixture());
      activeDom.host.querySelectorAll = (() => ({
        get length() {
          throw new Error('dialogs.length getter boom');
        },
      })) as unknown as typeof activeDom.host.querySelectorAll;
      expect(() => {
        const tabEv = activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(tabEv.propagationStopped).toBe(true);
        const escEv = activeDom!.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
        expect(escEv.defaultPrevented).toBe(true);
      }).not.toThrow();
      expect(codex.isOpen()).toBe(false);

      // 1c. Throwing property getter on container.querySelectorAll
      codex.open(createCodexFixture());
      Object.defineProperty(activeDom.host, 'querySelectorAll', {
        get() {
          throw new Error('container.querySelectorAll getter boom');
        },
        configurable: true,
      });
      expect(() => {
        const tabEv = activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(tabEv.propagationStopped).toBe(true);
        const escEv = activeDom!.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
        expect(escEv.defaultPrevented).toBe(true);
      }).not.toThrow();
      expect(codex.isOpen()).toBe(false);
    } finally {
      (globalThis.window as unknown as { getComputedStyle?: unknown }).getComputedStyle =
        origGetComputedStyle;
      if (origHostQsaDesc) {
        Object.defineProperty(activeDom.host, 'querySelectorAll', origHostQsaDesc);
      } else {
        Reflect.deleteProperty(activeDom.host, 'querySelectorAll');
      }
      codex.destroy();
    }

    activeDom.host.replaceChildren();
    const pactSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const onCancel = vi.fn();
    const pact = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel,
      onUiSound: pactSound,
    });

    try {
      // 2a. Hostile sibling property getters (hidden, closest, getAttribute, nodeType, split computed getters)
      pact.open(createPactReplaceFixture(false));
      const pactBackdrop = activeDom.host.findByClass('nc-pact-replace-backdrop')!;
      const pactCard = activeDom.host.findByClass('nc-pact-replace-card')!;
      pactBackdrop.style.zIndex = '75';
      const hostile = makeHostileGetterDialogs();
      for (const el of hostile.list) {
        activeDom.host.appendChild(el);
      }
      const pactComputedHits = installSplitHostileComputedStyle(hostile);

      const hostileDialogList: Record<number, unknown> & { length: number } = {
        0: pactCard,
        1: hostile.list[0],
        2: hostile.list[1],
        3: hostile.list[2],
        4: hostile.list[3],
        5: hostile.list[4],
        6: hostile.list[5],
        7: hostile.list[6],
        8: hostile.list[7],
        length: 10,
      };
      Object.defineProperty(hostileDialogList, 9, {
        get() {
          throw new Error('dialogs[9] getter boom');
        },
        configurable: true,
      });
      activeDom.host.querySelectorAll = (() =>
        hostileDialogList) as unknown as typeof activeDom.host.querySelectorAll;

      expect(() => {
        const tabEv = activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(tabEv.propagationStopped).toBe(true);
        const escEv = activeDom!.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
        expect(escEv.defaultPrevented).toBe(true);
      }).not.toThrow();
      expect(pact.isOpen()).toBe(false);
      expect(pactComputedHits.display).toBeGreaterThan(0);
      expect(pactComputedHits.visibility).toBeGreaterThan(0);
      expect(pactComputedHits.zIndex).toBeGreaterThan(0);
      expect(pactComputedHits.position).toBeGreaterThan(0);

      // 2b. Throwing dialogs.length getter
      pact.open(createPactReplaceFixture(false));
      activeDom.host.querySelectorAll = (() => ({
        get length() {
          throw new Error('dialogs.length getter boom');
        },
      })) as unknown as typeof activeDom.host.querySelectorAll;
      expect(() => {
        const tabEv = activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(tabEv.propagationStopped).toBe(true);
        const escEv = activeDom!.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
        expect(escEv.defaultPrevented).toBe(true);
      }).not.toThrow();
      expect(pact.isOpen()).toBe(false);

      // 2c. Throwing property getter on container.querySelectorAll
      pact.open(createPactReplaceFixture(false));
      Object.defineProperty(activeDom.host, 'querySelectorAll', {
        get() {
          throw new Error('container.querySelectorAll getter boom');
        },
        configurable: true,
      });
      expect(() => {
        const tabEv = activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(tabEv.propagationStopped).toBe(true);
        const escEv = activeDom!.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
        expect(escEv.defaultPrevented).toBe(true);
      }).not.toThrow();
      expect(pact.isOpen()).toBe(false);
      expect(onCancel).toHaveBeenCalledTimes(3);
    } finally {
      (globalThis.window as unknown as { getComputedStyle?: unknown }).getComputedStyle =
        origGetComputedStyle;
      if (origHostQsaDesc) {
        Object.defineProperty(activeDom.host, 'querySelectorAll', origHostQsaDesc);
      } else {
        Reflect.deleteProperty(activeDom.host, 'querySelectorAll');
      }
      pact.destroy();
    }
  });
});

describe('R17 #2: globalThis.document = null and globalThis.window = null resilience', () => {
  it('#2a: globalThis.document = null with valid container.ownerDocument succeeds across CodexModal search clear/close/Tab and PactReplaceModal Tab/Escape with 0 TypeErrors', () => {
    activeDom = installFakeDom();
    const validOwnerDoc = activeDom.doc;
    Object.defineProperty(activeDom.host, 'ownerDocument', {
      value: validOwnerDoc,
      configurable: true,
      writable: true,
    });

    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });

    try {
      codex.open(createCodexFixture());
      const searchInput = activeDom.host.findByClass('nc-codex-search-input')!;
      searchInput.value = '不存在的异兽名称';
      searchInput.dispatchEvent({ type: 'input', target: searchInput });

      (globalThis as unknown as { document: Document | null }).document = null;

      expect(() => {
        const tabEv = activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(tabEv.propagationStopped).toBe(true);
        const escClear = activeDom!.dispatchWindowKeyDown({
          key: 'Escape',
          code: 'Escape',
          target: searchInput as unknown as EventTarget,
        });
        expect(escClear.defaultPrevented).toBe(true);
        expect(searchInput.value).toBe('');
        expect(codex.isOpen()).toBe(true);

        const escClose = activeDom!.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
        expect(escClose.defaultPrevented).toBe(true);
      }).not.toThrow();
      expect(codex.isOpen()).toBe(false);
    } finally {
      (globalThis as unknown as { document: unknown }).document = validOwnerDoc;
      codex.destroy();
    }

    activeDom.host.replaceChildren();
    const onCancel = vi.fn();
    const pact = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel,
    });

    try {
      pact.open(createPactReplaceFixture(false));
      (globalThis as unknown as { document: Document | null }).document = null;

      expect(() => {
        const tabEv = activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(tabEv.propagationStopped).toBe(true);
        const escEv = activeDom!.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
        expect(escEv.defaultPrevented).toBe(true);
      }).not.toThrow();
      expect(pact.isOpen()).toBe(false);
      expect(onCancel).toHaveBeenCalledTimes(1);
    } finally {
      (globalThis as unknown as { document: unknown }).document = validOwnerDoc;
      pact.destroy();
    }
  });

  it('#2b: globalThis.window = null with a visible sibling dialog causes 0 TypeErrors on Tab/Escape/destroy in CodexModal & PactReplaceModal', () => {
    activeDom = installFakeDom();
    const savedWindow = globalThis.window;

    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });

    try {
      codex.open(createCodexFixture());
      const codexBackdrop = activeDom.host.findByClass('nc-codex-backdrop')!;
      codexBackdrop.style.zIndex = '90';

      const visibleSibling = new FakeElement('section');
      visibleSibling.setAttribute('role', 'dialog');
      visibleSibling.style.zIndex = '20';
      activeDom.host.appendChild(visibleSibling);

      (globalThis as unknown as { window: Window | null }).window = null;

      expect(() => {
        const tabEv = activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(tabEv.propagationStopped).toBe(true);
        const escEv = activeDom!.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
        expect(escEv.defaultPrevented).toBe(true);
      }).not.toThrow();
      expect(codex.isOpen()).toBe(false);
      expect(() => codex.destroy()).not.toThrow();
    } finally {
      (globalThis as unknown as { window: unknown }).window = savedWindow;
      codex.destroy();
    }

    activeDom.host.replaceChildren();
    const onCancel = vi.fn();
    const pact = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel,
    });

    try {
      pact.open(createPactReplaceFixture(false));
      const pactBackdrop = activeDom.host.findByClass('nc-pact-replace-backdrop')!;
      pactBackdrop.style.zIndex = '75';

      const visibleSibling = new FakeElement('section');
      visibleSibling.setAttribute('role', 'dialog');
      visibleSibling.style.zIndex = '20';
      activeDom.host.appendChild(visibleSibling);

      (globalThis as unknown as { window: Window | null }).window = null;

      expect(() => {
        const tabEv = activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(tabEv.propagationStopped).toBe(true);
        const escEv = activeDom!.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
        expect(escEv.defaultPrevented).toBe(true);
      }).not.toThrow();
      expect(pact.isOpen()).toBe(false);
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(() => pact.destroy()).not.toThrow();
    } finally {
      (globalThis as unknown as { window: unknown }).window = savedWindow;
      pact.destroy();
    }
  });
});

describe('R17 #3: LCA-relative z-index comparison for external activeDialog under shared positioned ancestor', () => {
  it('#3: shared <div style="z-index: 10"> wrapping host and external dialog (z-index: "" / "20" / "-1") does NOT deadlock CodexModal (90) or PactReplaceModal (75), while z-index: "95" DOES block cleanly', () => {
    activeDom = installFakeDom();
    const appShell = new FakeElement('div');
    appShell.id = 'app-shell';
    appShell.style.position = 'relative';
    appShell.style.zIndex = '10';
    (activeDom.doc as unknown as { body: FakeElement }).body.appendChild(appShell);
    appShell.appendChild(activeDom.host);

    const extBackdrop = new FakeElement('div');
    const extDialog = new FakeElement('section');
    extDialog.setAttribute('role', 'dialog');
    const extBtn = new FakeElement('button');
    extDialog.appendChild(extBtn);
    extBackdrop.appendChild(extDialog);
    appShell.appendChild(extBackdrop);

    const codexSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      onUiSound: codexSound,
      persistSkipState: false,
    });

    try {
      codex.open(createCodexFixture());
      const codexBackdrop = activeDom.host.findByClass('nc-codex-backdrop')!;
      codexBackdrop.style.zIndex = '90';

      for (const lowZ of ['', '20', '-1'] as const) {
        extBackdrop.style.zIndex = lowZ;
        extBtn.focus();
        codexSound.mockClear();
        const tabEv = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(tabEv.propagationStopped, `codex Tab with external z="${lowZ}"`).toBe(true);
        expect(codexSound).toHaveBeenCalledWith('focus');
      }

      // Higher external dialog (z=95) inside the same shared wrapper MUST block
      extBackdrop.style.zIndex = '95';
      extBtn.focus();
      codexSound.mockClear();
      const blockedTab = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      const blockedEsc = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(blockedTab.propagationStopped).toBe(false);
      expect(blockedEsc.defaultPrevented).toBe(false);
      expect(codex.isOpen()).toBe(true);
      expect(codexSound).not.toHaveBeenCalled();

      // Lower external dialog back to z=20 -> Escape closes CodexModal cleanly
      extBackdrop.style.zIndex = '20';
      extBtn.focus();
      const closeEsc = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(closeEsc.defaultPrevented).toBe(true);
      expect(codex.isOpen()).toBe(false);
    } finally {
      codex.destroy();
    }

    activeDom.host.replaceChildren();
    const pactSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const onCancel = vi.fn();
    const pact = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel,
      onUiSound: pactSound,
    });

    try {
      pact.open(createPactReplaceFixture(false));
      const pactBackdrop = activeDom.host.findByClass('nc-pact-replace-backdrop')!;
      pactBackdrop.style.zIndex = '75';

      for (const lowZ of ['', '20', '-1'] as const) {
        extBackdrop.style.zIndex = lowZ;
        extBtn.focus();
        pactSound.mockClear();
        const tabEv = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(tabEv.propagationStopped, `pact Tab with external z="${lowZ}"`).toBe(true);
        expect(pactSound).toHaveBeenCalledWith('focus');
      }

      // Higher external dialog (z=95) inside the same shared wrapper MUST block
      extBackdrop.style.zIndex = '95';
      extBtn.focus();
      pactSound.mockClear();
      const blockedTab = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      const blockedEsc = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(blockedTab.propagationStopped).toBe(false);
      expect(blockedEsc.defaultPrevented).toBe(false);
      expect(pact.isOpen()).toBe(true);
      expect(onCancel).not.toHaveBeenCalled();
      expect(pactSound).not.toHaveBeenCalled();

      // Lower external dialog back to z=-1 -> Escape cancels PactReplaceModal cleanly
      extBackdrop.style.zIndex = '-1';
      extBtn.focus();
      const closeEsc = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(closeEsc.defaultPrevented).toBe(true);
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(pact.isOpen()).toBe(false);
    } finally {
      pact.destroy();
    }
  });
});

describe('R17 #5: ignore explicit position: static non-flex/grid ancestor z-index while honoring flex/grid items', () => {
  it('#5: static z-index: 999 wrapper over lower sibling (50) and static z-index: 0 wrapper over modal backdrop (90/75) do NOT deadlock, while flex parent + static z-index: 99 child DOES block', () => {
    activeDom = installFakeDom();

    const codexSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      onUiSound: codexSound,
      persistSkipState: false,
    });

    try {
      codex.open(createCodexFixture());
      const codexBackdrop = activeDom.host.findByClass('nc-codex-backdrop')!;
      codexBackdrop.style.position = 'fixed';
      codexBackdrop.style.zIndex = '90';

      // Wrap codexBackdrop in <div style="position: static; z-index: 0"> (must NOT collapse selfZ to 0)
      const staticZeroWrap = new FakeElement('div');
      staticZeroWrap.style.position = 'static';
      staticZeroWrap.style.zIndex = '0';
      staticZeroWrap.appendChild(codexBackdrop);
      activeDom.host.appendChild(staticZeroWrap);

      // Wrap lower sibling (fixed z=50) in <div style="position: static; z-index: 999"> (must NOT elevate to 999)
      const staticHighWrap = new FakeElement('div');
      staticHighWrap.style.position = 'static';
      staticHighWrap.style.zIndex = '999';
      const lowerSibling = new FakeElement('section');
      lowerSibling.setAttribute('role', 'dialog');
      lowerSibling.style.position = 'fixed';
      lowerSibling.style.zIndex = '50';
      staticHighWrap.appendChild(lowerSibling);
      activeDom.host.appendChild(staticHighWrap);

      codexSound.mockClear();
      const tabEv = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(tabEv.propagationStopped).toBe(true);
      expect(codexSound).toHaveBeenCalledWith('focus');

      // Flex parent with static child z-index: 99 DOES create stacking context (99 > 90 -> blocks)
      const flexParent = new FakeElement('div');
      flexParent.style.display = 'flex';
      const flexStaticChild = new FakeElement('div');
      flexStaticChild.style.position = 'static';
      flexStaticChild.style.zIndex = '99';
      const flexDialog = new FakeElement('section');
      flexDialog.setAttribute('role', 'dialog');
      flexStaticChild.appendChild(flexDialog);
      flexParent.appendChild(flexStaticChild);
      activeDom.host.appendChild(flexParent);

      codexSound.mockClear();
      const blockedEsc = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(blockedEsc.defaultPrevented).toBe(false);
      expect(codex.isOpen()).toBe(true);

      // Remove flex dialog -> Escape now closes codexModal cleanly (static 999 & static 0 do not interfere)
      flexParent.remove();
      const closeEsc = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(closeEsc.defaultPrevented).toBe(true);
      expect(codex.isOpen()).toBe(false);
    } finally {
      codex.destroy();
    }

    activeDom.host.replaceChildren();
    const pactSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const onCancel = vi.fn();
    const pact = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel,
      onUiSound: pactSound,
    });

    try {
      pact.open(createPactReplaceFixture(false));
      const pactBackdrop = activeDom.host.findByClass('nc-pact-replace-backdrop')!;
      pactBackdrop.style.position = 'fixed';
      pactBackdrop.style.zIndex = '75';

      // Wrap pactBackdrop in <div style="position: static; z-index: 0">
      const staticZeroWrap = new FakeElement('div');
      staticZeroWrap.style.position = 'static';
      staticZeroWrap.style.zIndex = '0';
      staticZeroWrap.appendChild(pactBackdrop);
      activeDom.host.appendChild(staticZeroWrap);

      // Wrap lower sibling (fixed z=50) in <div style="position: static; z-index: 999">
      const staticHighWrap = new FakeElement('div');
      staticHighWrap.style.position = 'static';
      staticHighWrap.style.zIndex = '999';
      const lowerSibling = new FakeElement('section');
      lowerSibling.setAttribute('role', 'dialog');
      lowerSibling.style.position = 'fixed';
      lowerSibling.style.zIndex = '50';
      staticHighWrap.appendChild(lowerSibling);
      activeDom.host.appendChild(staticHighWrap);

      pactSound.mockClear();
      const tabEv = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(tabEv.propagationStopped).toBe(true);
      expect(pactSound).toHaveBeenCalledWith('focus');

      // Flex parent with static child z-index: 99 DOES create stacking context (99 > 75 -> blocks)
      const flexParent = new FakeElement('div');
      flexParent.style.display = 'flex';
      const flexStaticChild = new FakeElement('div');
      flexStaticChild.style.position = 'static';
      flexStaticChild.style.zIndex = '99';
      const flexDialog = new FakeElement('section');
      flexDialog.setAttribute('role', 'dialog');
      flexStaticChild.appendChild(flexDialog);
      flexParent.appendChild(flexStaticChild);
      activeDom.host.appendChild(flexParent);

      pactSound.mockClear();
      const blockedEsc = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(blockedEsc.defaultPrevented).toBe(false);
      expect(pact.isOpen()).toBe(true);
      expect(onCancel).not.toHaveBeenCalled();

      // Remove flex dialog -> Escape cancels pactReplaceModal cleanly
      flexParent.remove();
      const closeEsc = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(closeEsc.defaultPrevented).toBe(true);
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(pact.isOpen()).toBe(false);
    } finally {
      pact.destroy();
    }
  });
});

// =============================================================================
// 6e. R17 P2 Polish Regressions (isNodeInside hostile getters + ancestor activeDialog)
// =============================================================================

describe('R17 P2: isNodeInside throwing getters when globalThis.Node is undefined & ancestor external activeDialog', () => {
  it('P2 #1: globalThis.Node === undefined + document.activeElement with throwing nodeType/tagName getter does NOT throw on Escape (clear/close) or Arrow in CodexModal & PactReplaceModal', () => {
    activeDom = installFakeDom();
    Reflect.deleteProperty(globalThis, 'Node');
    Reflect.deleteProperty(globalThis, 'HTMLButtonElement');

    const hostileNodeTypeActive = {
      get nodeType(): number {
        throw new Error('activeElement.nodeType getter boom');
      },
      tagName: 'DIV',
      parentNode: null,
    } as unknown as FakeElement;

    const hostileTagNameActive = {
      nodeType: undefined,
      get tagName(): string {
        throw new Error('activeElement.tagName getter boom');
      },
      parentNode: null,
    } as unknown as FakeElement;

    const codexSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      onUiSound: codexSound,
      persistSkipState: false,
    });

    try {
      for (const [label, hostileActive] of [
        ['throwing nodeType', hostileNodeTypeActive],
        ['throwing tagName', hostileTagNameActive],
      ] as const) {
        codex.open(createCodexFixture());
        const searchInput = activeDom.host.findByClass('nc-codex-search-input')!;

        activeDom.doc.activeElement = hostileActive;
        expect(() => {
          const arrowEv = activeDom!.dispatchWindowKeyDown({
            key: 'ArrowRight',
            code: 'ArrowRight',
          });
          expect(arrowEv.defaultPrevented, `codex ArrowRight (${label})`).toBe(true);
        }, `codex ArrowRight should not throw (${label})`).not.toThrow();

        searchInput.value = '不存在的异兽名称';
        searchInput.dispatchEvent({ type: 'input', target: searchInput });
        activeDom.doc.activeElement = hostileActive;
        expect(() => {
          const escClear = activeDom!.dispatchWindowKeyDown({
            key: 'Escape',
            code: 'Escape',
          });
          expect(escClear.defaultPrevented, `codex Escape clear (${label})`).toBe(true);
        }, `codex Escape clear should not throw (${label})`).not.toThrow();
        expect(searchInput.value).toBe('');
        expect(codex.isOpen()).toBe(true);

        activeDom.doc.activeElement = hostileActive;
        expect(() => {
          const escClose = activeDom!.dispatchWindowKeyDown({
            key: 'Escape',
            code: 'Escape',
          });
          expect(escClose.defaultPrevented, `codex Escape close (${label})`).toBe(true);
        }, `codex Escape close should not throw (${label})`).not.toThrow();
        expect(codex.isOpen()).toBe(false);
      }
    } finally {
      codex.destroy();
    }

    activeDom.host.replaceChildren();
    const pactSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const onCancel = vi.fn();
    const pact = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel,
      onUiSound: pactSound,
    });

    try {
      for (const [label, hostileActive] of [
        ['throwing nodeType', hostileNodeTypeActive],
        ['throwing tagName', hostileTagNameActive],
      ] as const) {
        pact.open(createPactReplaceFixture(false));

        activeDom.doc.activeElement = hostileActive;
        expect(() => {
          const arrowEv = activeDom!.dispatchWindowKeyDown({
            key: 'ArrowRight',
            code: 'ArrowRight',
          });
          expect(arrowEv.defaultPrevented, `pact ArrowRight (${label})`).toBe(true);
        }, `pact ArrowRight should not throw (${label})`).not.toThrow();

        activeDom.doc.activeElement = hostileActive;
        expect(() => {
          const escClose = activeDom!.dispatchWindowKeyDown({
            key: 'Escape',
            code: 'Escape',
          });
          expect(escClose.defaultPrevented, `pact Escape close (${label})`).toBe(true);
        }, `pact Escape close should not throw (${label})`).not.toThrow();
        expect(pact.isOpen()).toBe(false);
      }
      expect(onCancel).toHaveBeenCalledTimes(2);
    } finally {
      pact.destroy();
    }
  });

  it('P2 #2: ancestor external activeDialog wrapping CodexModal / PactReplaceModal does NOT deadlock child modal with z-index: auto (selfRelZ = 0), while selfRelZ = -1 still yields', () => {
    activeDom = installFakeDom();
    const outerDialog = new FakeElement('section');
    outerDialog.setAttribute('role', 'dialog');
    outerDialog.style.position = 'relative';
    outerDialog.style.zIndex = '10';
    const outerBtn = new FakeElement('button');
    outerDialog.appendChild(outerBtn);
    outerDialog.appendChild(activeDom.host);
    (activeDom.doc as unknown as { body: FakeElement }).body.appendChild(outerDialog);

    const codexSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      onUiSound: codexSound,
      persistSkipState: false,
    });

    try {
      codex.open(createCodexFixture());
      const codexBackdrop = activeDom.host.findByClass('nc-codex-backdrop')!;

      // z-index: auto (selfRelZ = 0) and z-index: 0 (selfRelZ = 0) paint above ancestor dialog -> NO deadlock
      for (const nonNegZ of ['', '0'] as const) {
        codexBackdrop.style.position = nonNegZ === '' ? '' : 'fixed';
        codexBackdrop.style.zIndex = nonNegZ;
        outerBtn.focus();
        codexSound.mockClear();
        const tabEv = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(tabEv.propagationStopped, `codex Tab under ancestor dialog with z="${nonNegZ}"`).toBe(
          true,
        );
        expect(codexSound).toHaveBeenCalledWith('focus');
      }

      // Negative selfRelZ (-1) paints behind ancestor dialog -> child yields cleanly
      codexBackdrop.style.position = 'fixed';
      codexBackdrop.style.zIndex = '-1';
      outerBtn.focus();
      codexSound.mockClear();
      const blockedTab = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      const blockedEsc = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(blockedTab.propagationStopped).toBe(false);
      expect(blockedEsc.defaultPrevented).toBe(false);
      expect(codex.isOpen()).toBe(true);
      expect(codexSound).not.toHaveBeenCalled();

      // Restoring z-index: auto (selfRelZ = 0) -> Escape closes child modal cleanly
      codexBackdrop.style.position = '';
      codexBackdrop.style.zIndex = '';
      outerBtn.focus();
      const closeEsc = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(closeEsc.defaultPrevented).toBe(true);
      expect(codex.isOpen()).toBe(false);
    } finally {
      codex.destroy();
    }

    activeDom.host.replaceChildren();
    const pactSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const onCancel = vi.fn();
    const pact = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel,
      onUiSound: pactSound,
    });

    try {
      pact.open(createPactReplaceFixture(false));
      const pactBackdrop = activeDom.host.findByClass('nc-pact-replace-backdrop')!;

      // z-index: auto (selfRelZ = 0) and z-index: 0 (selfRelZ = 0) paint above ancestor dialog -> NO deadlock
      for (const nonNegZ of ['', '0'] as const) {
        pactBackdrop.style.position = nonNegZ === '' ? '' : 'fixed';
        pactBackdrop.style.zIndex = nonNegZ;
        outerBtn.focus();
        pactSound.mockClear();
        const tabEv = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(tabEv.propagationStopped, `pact Tab under ancestor dialog with z="${nonNegZ}"`).toBe(
          true,
        );
        expect(pactSound).toHaveBeenCalledWith('focus');
      }

      // Negative selfRelZ (-1) paints behind ancestor dialog -> child yields cleanly
      pactBackdrop.style.position = 'fixed';
      pactBackdrop.style.zIndex = '-1';
      outerBtn.focus();
      pactSound.mockClear();
      const blockedTab = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      const blockedEsc = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(blockedTab.propagationStopped).toBe(false);
      expect(blockedEsc.defaultPrevented).toBe(false);
      expect(pact.isOpen()).toBe(true);
      expect(onCancel).not.toHaveBeenCalled();
      expect(pactSound).not.toHaveBeenCalled();

      // Restoring z-index: auto (selfRelZ = 0) -> Escape cancels child modal cleanly
      pactBackdrop.style.position = '';
      pactBackdrop.style.zIndex = '';
      outerBtn.focus();
      const closeEsc = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(closeEsc.defaultPrevented).toBe(true);
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(pact.isOpen()).toBe(false);
    } finally {
      pact.destroy();
    }
  });
});

// =============================================================================
// 6f. R18 Deep 4-Axis Audit Regression Tests (P1-1, P1-2, P1-3, P2-1, P2-2, P2-3)
// =============================================================================

describe('R18 Deep 4-Axis Audit Fixes (CodexModal & PactReplaceModal)', () => {
  it('R18 P1-1: in-container dialogs loop compares z-index relative to LCA (shared positioned wrapper & nested ancestor/child negative-z dialogs inside container)', () => {
    const dom = installFakeDom();
    activeDom = dom;
    const { host } = dom;

    // --- Part A: Shared positioned wrapper inside host (CodexModal) ---
    {
      const wrapper = new FakeElement('div');
      wrapper.style.position = 'relative';
      wrapper.style.zIndex = '10';
      host.appendChild(wrapper);

      const codexSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
      const codex = mountCodexModal(host as unknown as HTMLElement, undefined, {
        onUiSound: codexSound,
        persistSkipState: false,
      });
      const codexBackdrop = host.findByClass('nc-codex-backdrop')!;
      wrapper.appendChild(codexBackdrop);

      const lowerDlg = new FakeElement('section');
      lowerDlg.setAttribute('role', 'dialog');
      lowerDlg.style.position = 'fixed';
      lowerDlg.style.zIndex = '20';
      wrapper.appendChild(lowerDlg);

      try {
        codex.open(createCodexFixture());
        codexBackdrop.style.position = 'fixed';
        codexBackdrop.style.zIndex = '90';
        codexSound.mockClear();

        // (a) codex (90, earlier) MUST NOT deadlock behind lowerDlg (20, later) inside wrapper (z=10)
        const tabEv = dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(tabEv.propagationStopped, 'codex Tab with lower sibling inside positioned wrapper').toBe(true);
        expect(codexSound).toHaveBeenCalledWith('focus');

        // (b) higherDlg (200, earlier) inside same wrapper -> codex (90, later) MUST yield
        const higherDlg = new FakeElement('section');
        higherDlg.setAttribute('role', 'dialog');
        higherDlg.style.position = 'fixed';
        higherDlg.style.zIndex = '200';
        wrapper.removeChild(codexBackdrop);
        wrapper.removeChild(lowerDlg);
        wrapper.appendChild(higherDlg);
        wrapper.appendChild(codexBackdrop);
        codexSound.mockClear();

        const blockedTab = dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        const blockedEsc = dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
        expect(blockedTab.propagationStopped, 'codex yields to earlier higher sibling inside wrapper').toBe(false);
        expect(blockedEsc.defaultPrevented).toBe(false);
        expect(codex.isOpen()).toBe(true);
        expect(codexSound).not.toHaveBeenCalled();

        // (c) Nested negative-z child dialog inside codex modal MUST NOT deadlock parent modal
        wrapper.removeChild(higherDlg);
        const codexModalEl = host.findByClass('nc-codex-modal')!;
        const negChildDlg = new FakeElement('div');
        negChildDlg.setAttribute('role', 'dialog');
        negChildDlg.style.position = 'relative';
        negChildDlg.style.zIndex = '-1';
        codexModalEl.appendChild(negChildDlg);
        codexSound.mockClear();

        const parentTab = dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(parentTab.propagationStopped, 'codex parent NOT deadlocked by z=-1 child dialog').toBe(true);
        expect(codexSound).toHaveBeenCalledWith('focus');
        codexModalEl.removeChild(negChildDlg);

        // (d) In-container ancestor dialog (z=10) wrapping codex with z=-1 -> child MUST yield
        const ancestorDlg = new FakeElement('div');
        ancestorDlg.setAttribute('role', 'dialog');
        ancestorDlg.style.position = 'relative';
        ancestorDlg.style.zIndex = '10';
        host.appendChild(ancestorDlg);
        ancestorDlg.appendChild(codexBackdrop);
        codexBackdrop.style.zIndex = '-1';
        codexSound.mockClear();

        const negChildTab = dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(negChildTab.propagationStopped, 'codex z=-1 yields to in-container ancestor dialog').toBe(false);
        expect(codexSound).not.toHaveBeenCalled();
      } finally {
        codex.destroy();
      }
    }

    // --- Part B: PactReplaceModal parity under shared positioned wrapper & nested dialogs ---
    {
      host.replaceChildren();
      const wrapper = new FakeElement('div');
      wrapper.style.position = 'relative';
      wrapper.style.zIndex = '10';
      host.appendChild(wrapper);

      const pactSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
      const onCancel = vi.fn();
      const pact = mountPactReplaceModal(host as unknown as HTMLElement, {
        onSelectSlot: vi.fn(),
        onCancel,
        onUiSound: pactSound,
      });
      const pactBackdrop = host.findByClass('nc-pact-replace-backdrop')!;
      wrapper.appendChild(pactBackdrop);

      const lowerDlg = new FakeElement('section');
      lowerDlg.setAttribute('role', 'dialog');
      lowerDlg.style.position = 'fixed';
      lowerDlg.style.zIndex = '20';
      wrapper.appendChild(lowerDlg);

      try {
        pact.open(createPactReplaceFixture(false));
        pactBackdrop.style.position = 'fixed';
        pactBackdrop.style.zIndex = '75';
        pactSound.mockClear();

        // (a) pact (75, earlier) MUST NOT deadlock behind lowerDlg (20, later) inside wrapper (z=10)
        const tabEv = dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(tabEv.propagationStopped, 'pact Tab with lower sibling inside positioned wrapper').toBe(true);
        expect(pactSound).toHaveBeenCalledWith('focus');

        // (b) higherDlg (200, earlier) inside same wrapper -> pact (75, later) MUST yield
        const higherDlg = new FakeElement('section');
        higherDlg.setAttribute('role', 'dialog');
        higherDlg.style.position = 'fixed';
        higherDlg.style.zIndex = '200';
        wrapper.removeChild(pactBackdrop);
        wrapper.removeChild(lowerDlg);
        wrapper.appendChild(higherDlg);
        wrapper.appendChild(pactBackdrop);
        pactSound.mockClear();

        const blockedTab = dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(blockedTab.propagationStopped, 'pact yields to earlier higher sibling inside wrapper').toBe(false);
        expect(onCancel).not.toHaveBeenCalled();
        expect(pactSound).not.toHaveBeenCalled();

        // (c) Nested negative-z child dialog inside pact card MUST NOT deadlock parent modal
        wrapper.removeChild(higherDlg);
        const pactCard = host.findByClass('nc-pact-replace-card')!;
        const negChildDlg = new FakeElement('div');
        negChildDlg.setAttribute('role', 'dialog');
        negChildDlg.style.position = 'relative';
        negChildDlg.style.zIndex = '-1';
        pactCard.appendChild(negChildDlg);
        pactSound.mockClear();

        const parentTab = dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(parentTab.propagationStopped, 'pact parent NOT deadlocked by z=-1 child dialog').toBe(true);
        expect(pactSound).toHaveBeenCalledWith('focus');
        pactCard.removeChild(negChildDlg);

        // (d) In-container ancestor dialog (z=10) wrapping pact with z=-1 -> child MUST yield
        const ancestorDlg = new FakeElement('div');
        ancestorDlg.setAttribute('role', 'dialog');
        ancestorDlg.style.position = 'relative';
        ancestorDlg.style.zIndex = '10';
        host.appendChild(ancestorDlg);
        ancestorDlg.appendChild(pactBackdrop);
        pactBackdrop.style.zIndex = '-1';
        pactSound.mockClear();

        const negChildTab = dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        expect(negChildTab.propagationStopped, 'pact z=-1 yields to in-container ancestor dialog').toBe(false);
        expect(pactSound).not.toHaveBeenCalled();
      } finally {
        pact.destroy();
      }
    }
  });

  it('R18 P1-2: throwing .focus and .isConnected getters on activeElement / previouslyFocused never throw or abort open/close/onClose/onCancel/onSelectSlot callbacks', () => {
    const dom = installFakeDom();
    activeDom = dom;
    const { doc, host } = dom;

    const hostileFocusActive: Record<string, unknown> = {};
    Object.defineProperty(hostileFocusActive, 'focus', {
      configurable: true,
      get() {
        throw new Error('hostile focus getter boom');
      },
    });

    const hostileIsConnectedBtn = new FakeElement('button');
    host.appendChild(hostileIsConnectedBtn);
    let throwIsConnected = false;
    Object.defineProperty(hostileIsConnectedBtn, 'isConnected', {
      configurable: true,
      get() {
        if (throwIsConnected) {
          throw new Error('hostile isConnected getter boom');
        }
        return true;
      },
    });

    // 1. CodexModal: hostile activeElement.focus on open + hostile previouslyFocused.isConnected on close
    const codexOnClose = vi.fn();
    const codex = mountCodexModal(host as unknown as HTMLElement, codexOnClose, {
      onUiSound: vi.fn(),
      persistSkipState: false,
    });
    try {
      (doc as unknown as { activeElement: unknown }).activeElement = hostileFocusActive;
      expect(() => codex.open(createCodexFixture())).not.toThrow();
      expect(codex.isOpen()).toBe(true);
      codex.close();

      throwIsConnected = false;
      hostileIsConnectedBtn.focus();
      codex.open(createCodexFixture());
      throwIsConnected = true;
      codexOnClose.mockClear();
      expect(() => codex.close()).not.toThrow();
      expect(codex.isOpen()).toBe(false);
      expect(codexOnClose).toHaveBeenCalledTimes(1);
    } finally {
      throwIsConnected = false;
      codex.destroy();
    }

    // 2. PactReplaceModal: hostile activeElement.focus on open + hostile previouslyFocused.isConnected on cancel & confirmSlot
    const pactOnCancel = vi.fn();
    const pactOnSelect = vi.fn();
    const pactSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const pact = mountPactReplaceModal(host as unknown as HTMLElement, {
      onSelectSlot: pactOnSelect,
      onCancel: pactOnCancel,
      onUiSound: pactSound,
    });
    try {
      (doc as unknown as { activeElement: unknown }).activeElement = hostileFocusActive;
      expect(() => pact.open(createPactReplaceFixture(false))).not.toThrow();
      expect(pact.isOpen()).toBe(true);
      pact.close();

      // Cancel via Escape with throwing isConnected on previouslyFocused -> onCancel still fires
      throwIsConnected = false;
      hostileIsConnectedBtn.focus();
      pact.open(createPactReplaceFixture(false));
      throwIsConnected = true;
      pactOnCancel.mockClear();
      pactSound.mockClear();
      expect(() => dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' })).not.toThrow();
      expect(pact.isOpen()).toBe(false);
      expect(pactOnCancel).toHaveBeenCalledTimes(1);

      // Select bench slot 1 via Digit2 with throwing isConnected on previouslyFocused -> onSelectSlot & onUiSound('confirm') still fire
      throwIsConnected = false;
      hostileIsConnectedBtn.focus();
      pact.open(createPactReplaceFixture(false));
      throwIsConnected = true;
      pactOnSelect.mockClear();
      pactSound.mockClear();
      expect(() => dom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' })).not.toThrow();
      expect(pact.isOpen()).toBe(false);
      expect(pactOnSelect).toHaveBeenCalledTimes(1);
      expect(pactSound).toHaveBeenCalledWith('confirm');
    } finally {
      throwIsConnected = false;
      pact.destroy();
    }
  });

  it('R18 P1-3: isDocumentRootElement & getActiveElement fall back to containerOwnerDoc even when global document is non-null (throwing activeElement or {} stub)', () => {
    const dom = installFakeDom();
    activeDom = dom;
    const { doc: ownerDoc, host } = dom;
    (host as unknown as { ownerDocument: unknown }).ownerDocument = ownerDoc;
    const origGlobalDoc = globalThis.document;
    const ownerBody = (ownerDoc as unknown as { body: FakeElement }).body;

    try {
      // Case A: non-null global document with throwing activeElement getter, while containerOwnerDoc.activeElement === ownerDoc.body
      const prevBtn = new FakeElement('button');
      const prevFocusSpy = vi.spyOn(prevBtn, 'focus');
      host.appendChild(prevBtn);

      const throwingGlobalDoc = {};
      Object.defineProperty(throwingGlobalDoc, 'activeElement', {
        configurable: true,
        get() {
          throw new Error('global document.activeElement boom');
        },
      });
      Object.defineProperty(throwingGlobalDoc, 'body', {
        configurable: true,
        value: { tagName: 'BODY' },
      });
      Object.defineProperty(throwingGlobalDoc, 'documentElement', {
        configurable: true,
        value: { tagName: 'HTML' },
      });

      const codex = mountCodexModal(host as unknown as HTMLElement, undefined, {
        onUiSound: vi.fn(),
        persistSkipState: false,
      });
      const pact = mountPactReplaceModal(host as unknown as HTMLElement, {
        onSelectSlot: vi.fn(),
        onCancel: vi.fn(),
        onUiSound: vi.fn(),
      });

      try {
        prevBtn.focus();
        codex.open(createCodexFixture());
        prevFocusSpy.mockClear();
        (globalThis as unknown as { document: unknown }).document = throwingGlobalDoc;
        (ownerDoc as unknown as { activeElement: unknown }).activeElement = ownerBody;

        codex.close();
        expect(
          prevFocusSpy,
          'codex.close() restores focus when ownerDoc.activeElement === ownerDoc.body under throwing global document',
        ).toHaveBeenCalledTimes(1);

        // R19 #4 Gap A: exercise PactReplaceModal's isDocumentRootElement branch directly at runtime
        (globalThis as unknown as { document: unknown }).document = origGlobalDoc;
        prevBtn.focus();
        const samePactReq = createPactReplaceFixture(false);
        pact.open(samePactReq);
        prevFocusSpy.mockClear();

        (globalThis as unknown as { document: unknown }).document = throwingGlobalDoc;
        (ownerDoc as unknown as { activeElement: unknown }).activeElement = ownerBody;
        // (1) Re-entrant pact.open(sameReq) (wasOpen === true, same signature -> pactReplaceModal.ts:2263)
        pact.open(samePactReq);
        const pactCard = host.findByClass('nc-pact-replace-card')!;
        const pactActive = (ownerDoc as unknown as { activeElement: FakeElement | null }).activeElement;
        expect(
          pactActive !== null && pactActive !== ownerBody && pactCard.contains(pactActive),
          're-entrant pact.open(sameReq) focuses inside modal card when ownerDoc.activeElement === ownerDoc.body under throwing global document',
        ).toBe(true);

        // (2) Reset ownerDoc.activeElement = ownerBody -> pact.close() exercises captureShouldRestoreFocusBeforeClose -> isDocumentRootElement(active, ownerDoc)
        (ownerDoc as unknown as { activeElement: unknown }).activeElement = ownerBody;
        pact.close();
        expect(
          prevFocusSpy,
          'pact.close() restores focus when ownerDoc.activeElement === ownerDoc.body under throwing global document',
        ).toHaveBeenCalledTimes(1);

        // Case B: globalThis.document = {} (non-null empty stub) while ownerDoc.activeElement is inside external higher dialog (z=200)
        const extDlg = new FakeElement('div');
        extDlg.setAttribute('role', 'dialog');
        extDlg.style.position = 'fixed';
        extDlg.style.zIndex = '200';
        const extBtn = new FakeElement('button');
        extDlg.appendChild(extBtn);
        ownerBody.appendChild(extDlg);

        (globalThis as unknown as { document: unknown }).document = {};

        codex.open(createCodexFixture());
        (ownerDoc as unknown as { activeElement: unknown }).activeElement = extBtn;
        const codexEsc = dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
        expect(codexEsc.defaultPrevented, 'codex detects ownerDoc external dialog under global document={}').toBe(false);
        expect(codex.isOpen()).toBe(true);
        codex.close();

        pact.open(createPactReplaceFixture(false));
        (ownerDoc as unknown as { activeElement: unknown }).activeElement = extBtn;
        const pactEsc = dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
        expect(pactEsc.defaultPrevented, 'pact detects ownerDoc external dialog under global document={}').toBe(false);
        expect(pact.isOpen()).toBe(true);
        pact.close();
      } finally {
        (globalThis as unknown as { document: unknown }).document = origGlobalDoc;
        codex.destroy();
        pact.destroy();
      }
    } finally {
      (globalThis as unknown as { document: unknown }).document = origGlobalDoc;
    }
  });

  it('R18 P2-1/P2-2/P2-3: independent display/visibility & tagName/isContentEditable guards, throwing devicePixelRatio, and whitespace-trimmed computed position/display', () => {
    const dom = installFakeDom();
    activeDom = dom;
    const { doc, host } = dom;
    const origGetComputedStyle = window.getComputedStyle;
    const origDprDesc = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');

    const codexSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const pactSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const codex = mountCodexModal(host as unknown as HTMLElement, undefined, {
      onUiSound: codexSound,
      persistSkipState: false,
    });
    const pact = mountPactReplaceModal(host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel: vi.fn(),
      onUiSound: pactSound,
    });

    try {
      // P2-2: hostile throwing window.devicePixelRatio must not crash codex.open() or pact.open()
      Object.defineProperty(window, 'devicePixelRatio', {
        configurable: true,
        get() {
          throw new Error('devicePixelRatio getter boom');
        },
      });
      expect(() => codex.open(createCodexFixture())).not.toThrow();
      expect(() => pact.open(createPactReplaceFixture(false))).not.toThrow();
      pact.close();
      if (origDprDesc) {
        Object.defineProperty(window, 'devicePixelRatio', origDprDesc);
      } else {
        Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1, writable: true });
      }

      // P2-1a: sibling dialog whose computed.display throws while computed.visibility === 'hidden' MUST be treated as hidden
      const computedThrowHiddenDlg = new FakeElement('section');
      computedThrowHiddenDlg.setAttribute('role', 'dialog');
      computedThrowHiddenDlg.style.position = 'fixed';
      computedThrowHiddenDlg.style.zIndex = '999';
      host.appendChild(computedThrowHiddenDlg);

      // P2-1b: sibling dialog whose inline style.display throws while style.visibility === 'hidden' MUST be treated as hidden
      const inlineThrowHiddenDlg = new FakeElement('section');
      inlineThrowHiddenDlg.setAttribute('role', 'dialog');
      Object.defineProperty(inlineThrowHiddenDlg, 'style', {
        configurable: true,
        value: {
          get display() {
            throw new Error('inline style.display boom');
          },
          visibility: 'hidden',
          zIndex: '999',
          position: 'fixed',
        },
      });
      host.appendChild(inlineThrowHiddenDlg);

      // P2-3: whitespace-only computed.position ('   ') falls back to inline style.position = 'static' (ignoring zIndex 999 on non-flex/grid ancestor)
      const staticNonFlexParent = new FakeElement('div');
      staticNonFlexParent.style.display = 'block';
      const whitespaceStaticDlg = new FakeElement('section');
      whitespaceStaticDlg.setAttribute('role', 'dialog');
      whitespaceStaticDlg.style.position = 'static';
      whitespaceStaticDlg.style.zIndex = '999';
      staticNonFlexParent.appendChild(whitespaceStaticDlg);

      const codexBackdrop = host.findByClass('nc-codex-backdrop')!;
      codexBackdrop.style.position = 'fixed';
      codexBackdrop.style.zIndex = '90';
      const pactBackdrop = host.findByClass('nc-pact-replace-backdrop')!;
      pactBackdrop.style.position = 'fixed';
      pactBackdrop.style.zIndex = '75';
      host.removeChild(codexBackdrop);
      host.removeChild(pactBackdrop);
      host.appendChild(staticNonFlexParent);
      host.appendChild(codexBackdrop);
      host.appendChild(pactBackdrop);

      window.getComputedStyle = ((el: Element) => {
        if ((el as unknown) === computedThrowHiddenDlg) {
          return {
            get display() {
              throw new Error('computed.display boom');
            },
            visibility: 'hidden',
            zIndex: '999',
            position: 'fixed',
          } as unknown as CSSStyleDeclaration;
        }
        if ((el as unknown) === whitespaceStaticDlg) {
          return {
            display: 'block',
            visibility: 'visible',
            zIndex: '999',
            position: '   ',
          } as unknown as CSSStyleDeclaration;
        }
        if ((el as unknown) === staticNonFlexParent) {
          return {
            display: '   ',
            visibility: 'visible',
            zIndex: 'auto',
            position: 'static',
          } as unknown as CSSStyleDeclaration;
        }
        return origGetComputedStyle(el);
      }) as typeof window.getComputedStyle;

      // With all 3 decoy dialogs ignored (2 hidden + 1 static z=999 normalized to 0), codex Tab MUST work!
      codexSound.mockClear();
      const codexTab = dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(codexTab.propagationStopped, 'codex ignores hidden throwing-display & whitespace-static dialogs').toBe(true);
      expect(codexSound).toHaveBeenCalledWith('focus');

      // P2-1c: CodexModal isEditableElement: throwing tagName getter + isContentEditable: true -> MUST still treat as editable
      const hostileEditable = new FakeElement('div');
      dom.host.appendChild(hostileEditable);
      Object.defineProperty(hostileEditable, 'tagName', {
        configurable: true,
        get() {
          throw new Error('tagName getter boom');
        },
      });
      Object.defineProperty(hostileEditable, 'isContentEditable', {
        configurable: true,
        value: true,
      });
      (doc as unknown as { activeElement: unknown }).activeElement = hostileEditable;
      codexSound.mockClear();
      const slashEv = dom.dispatchWindowKeyDown({
        key: '/',
        code: 'Slash',
        target: hostileEditable as unknown as EventTarget,
      });
      const arrowEv = dom.dispatchWindowKeyDown({
        key: 'ArrowRight',
        code: 'ArrowRight',
        target: hostileEditable as unknown as EventTarget,
      });
      expect(slashEv.defaultPrevented, 'slash does not hijack throwing-tagName contentEditable').toBe(false);
      expect(arrowEv.defaultPrevented, 'ArrowRight does not hijack throwing-tagName contentEditable').toBe(false);
      expect(codexSound).not.toHaveBeenCalled();
      hostileEditable.remove();

      // Verify PactReplaceModal parity on P2-1a/P2-1b/P2-3 too
      codex.close();
      (doc as unknown as { activeElement: unknown }).activeElement = (doc as unknown as { body: FakeElement }).body;
      pact.open(createPactReplaceFixture(false));
      pactSound.mockClear();
      const pactTab = dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(pactTab.propagationStopped, 'pact ignores hidden throwing-display & whitespace-static dialogs').toBe(true);
      expect(pactSound).toHaveBeenCalledWith('focus');

      // R19 #4 Gap B (P2-3 flex-item fallback): staticFlexParent.style.display = 'flex' with whitespace-only
      // computed display ('   ') wrapping flexItemStaticDlg (position: 'static', zIndex: '999', computed.position: '   ')
      // mounted BEFORE codexBackdrop & pactBackdrop -> BOTH modals MUST honor flex-item z-index: 999 and YIELD Tab & Escape!
      const staticFlexParent = new FakeElement('div');
      staticFlexParent.style.display = 'flex';
      const flexItemStaticDlg = new FakeElement('section');
      flexItemStaticDlg.setAttribute('role', 'dialog');
      flexItemStaticDlg.style.position = 'static';
      flexItemStaticDlg.style.zIndex = '999';
      staticFlexParent.appendChild(flexItemStaticDlg);
      host.insertBefore(staticFlexParent, codexBackdrop);

      const prevComputed = window.getComputedStyle;
      window.getComputedStyle = ((el: Element) => {
        if ((el as unknown) === staticFlexParent) {
          return {
            display: '   ',
            visibility: 'visible',
            zIndex: 'auto',
            position: 'static',
          } as unknown as CSSStyleDeclaration;
        }
        if ((el as unknown) === flexItemStaticDlg) {
          return {
            display: 'block',
            visibility: 'visible',
            zIndex: '999',
            position: '   ',
          } as unknown as CSSStyleDeclaration;
        }
        return prevComputed(el);
      }) as typeof window.getComputedStyle;

      // PactReplaceModal yields Tab & Escape to flex-item z-index: 999
      pactSound.mockClear();
      const pactFlexTab = dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(pactFlexTab.defaultPrevented, 'pact yields Tab to flex-item static dialog (z=999)').toBe(false);
      expect(pactFlexTab.propagationStopped, 'pact does not stop Tab for flex-item static dialog (z=999)').toBe(false);
      const pactFlexEsc = dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(pactFlexEsc.defaultPrevented, 'pact yields Escape to flex-item static dialog (z=999)').toBe(false);
      expect(pactFlexEsc.propagationStopped, 'pact does not stop Escape for flex-item static dialog (z=999)').toBe(false);
      expect(pact.isOpen(), 'pact stays open when yielding Escape to flex-item static dialog').toBe(true);
      expect(pactSound).not.toHaveBeenCalled();
      pact.close();

      // CodexModal yields Tab & Escape to flex-item z-index: 999
      (doc as unknown as { activeElement: unknown }).activeElement = (doc as unknown as { body: FakeElement }).body;
      codex.open(createCodexFixture());
      codexSound.mockClear();
      const codexFlexTab = dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(codexFlexTab.defaultPrevented, 'codex yields Tab to flex-item static dialog (z=999)').toBe(false);
      expect(codexFlexTab.propagationStopped, 'codex does not stop Tab for flex-item static dialog (z=999)').toBe(false);
      const codexFlexEsc = dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(codexFlexEsc.defaultPrevented, 'codex yields Escape to flex-item static dialog (z=999)').toBe(false);
      expect(codexFlexEsc.propagationStopped, 'codex does not stop Escape for flex-item static dialog (z=999)').toBe(false);
      expect(codex.isOpen(), 'codex stays open when yielding Escape to flex-item static dialog').toBe(true);
      expect(codexSound).not.toHaveBeenCalled();
      codex.close();
    } finally {
      window.getComputedStyle = origGetComputedStyle;
      if (origDprDesc) {
        Object.defineProperty(window, 'devicePixelRatio', origDprDesc);
      } else {
        Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1, writable: true });
      }
      codex.destroy();
      pact.destroy();
    }
  });

  it('R20 #3 & #4 (P2): focusElementSafely checks target.ownerDocument.activeElement when global document is null/throwing, and isInlineHidden/isComputedHidden trim/lowercase hidden CSS keywords in both modals', () => {
    const dom = installFakeDom();
    const { host, doc } = dom;
    const origDoc = globalThis.document;
    const origGetComputedStyle = window.getComputedStyle;

    const prevBtn = new FakeElement('button');
    (prevBtn as unknown as { ownerDocument: unknown }).ownerDocument = doc;
    host.appendChild(prevBtn);

    const codexSound = vi.fn();
    const pactSound = vi.fn();
    const codex = mountCodexModal(host as unknown as HTMLElement, vi.fn(), { onUiSound: codexSound });
    const pact = mountPactReplaceModal(host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel: vi.fn(),
      onUiSound: pactSound,
    });

    try {
      // --- R20 #3: ownerDocument.activeElement short-circuit under document = null & throwing document ---
      (doc as unknown as { activeElement: unknown }).activeElement = prevBtn;
      codex.open(createCodexFixture());
      // Simulate focus moving back to prevBtn on ownerDoc while global document is null -> close() restoreFocus MUST NOT re-call focus()
      (doc as unknown as { activeElement: unknown }).activeElement = prevBtn;
      const prevFocusSpy = vi.spyOn(prevBtn, 'focus');
      (globalThis as unknown as { document: unknown }).document = null;
      codex.close();
      expect(
        prevFocusSpy,
        'CodexModal focusElementSafely short-circuits via target.ownerDocument.activeElement when document === null',
      ).not.toHaveBeenCalled();

      (globalThis as unknown as { document: unknown }).document = origDoc;
      (doc as unknown as { activeElement: unknown }).activeElement = prevBtn;
      pact.open(createPactReplaceFixture(false));
      (doc as unknown as { activeElement: unknown }).activeElement = prevBtn;
      prevFocusSpy.mockClear();
      (globalThis as unknown as { document: unknown }).document = {
        get activeElement() {
          throw new Error('global document.activeElement boom');
        },
      };
      pact.close();
      expect(
        prevFocusSpy,
        'PactReplaceModal focusElementSafely short-circuits via target.ownerDocument.activeElement when global document.activeElement throws',
      ).not.toHaveBeenCalled();
      (globalThis as unknown as { document: unknown }).document = origDoc;
      prevFocusSpy.mockRestore();

      // --- R20 #4: whitespace / mixed-case inline & computed display:none / visibility:hidden sibling dialogs must be treated as hidden ---
      const inlineSpacesHiddenDlg = new FakeElement('section');
      inlineSpacesHiddenDlg.setAttribute('role', 'dialog');
      inlineSpacesHiddenDlg.style.position = 'fixed';
      inlineSpacesHiddenDlg.style.zIndex = '999';
      inlineSpacesHiddenDlg.style.display = '  NONE  ';
      host.appendChild(inlineSpacesHiddenDlg);

      const computedSpacesHiddenDlg = new FakeElement('section');
      computedSpacesHiddenDlg.setAttribute('role', 'dialog');
      computedSpacesHiddenDlg.style.position = 'fixed';
      computedSpacesHiddenDlg.style.zIndex = '999';
      host.appendChild(computedSpacesHiddenDlg);

      window.getComputedStyle = ((el: Element) => {
        if ((el as unknown) === computedSpacesHiddenDlg) {
          return {
            display: 'block',
            visibility: '  Hidden ',
            zIndex: '999',
            position: 'fixed',
          } as unknown as CSSStyleDeclaration;
        }
        return origGetComputedStyle(el);
      }) as typeof window.getComputedStyle;

      (doc as unknown as { activeElement: unknown }).activeElement = (doc as unknown as { body: FakeElement }).body;
      codex.open(createCodexFixture());
      codexSound.mockClear();
      const codexTab = dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(
        codexTab.propagationStopped,
        'CodexModal ignores whitespace/uppercase inline display:"  NONE  " and computed visibility:"  Hidden " sibling dialogs',
      ).toBe(true);
      expect(codexSound).toHaveBeenCalledWith('focus');
      codex.close();

      (doc as unknown as { activeElement: unknown }).activeElement = (doc as unknown as { body: FakeElement }).body;
      pact.open(createPactReplaceFixture(false));
      pactSound.mockClear();
      const pactTab = dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(
        pactTab.propagationStopped,
        'PactReplaceModal ignores whitespace/uppercase inline display:"  NONE  " and computed visibility:"  Hidden " sibling dialogs',
      ).toBe(true);
      expect(pactSound).toHaveBeenCalledWith('focus');
      pact.close();
    } finally {
      (globalThis as unknown as { document: unknown }).document = origDoc;
      window.getComputedStyle = origGetComputedStyle;
      codex.destroy();
      pact.destroy();
    }
  });

  it('R21-1 (P1) & R103-4: CodexModal & PactReplaceModal destroy() detach global listeners, cancel timers/RAFs, release canvases, remove backdrop via parentNode.removeChild fallback, and ALWAYS restoreFocus in finally despite throwing stubs', () => {
    const dom = installFakeDom();
    const { host, doc } = dom;
    const origRaf = window.requestAnimationFrame;
    const origCancelRaf = window.cancelAnimationFrame;
    const cancelledRafs: number[] = [];
    let rafSeq = 500;
    window.requestAnimationFrame = (() => {
      rafSeq += 1;
      return rafSeq;
    }) as typeof window.requestAnimationFrame;
    window.cancelAnimationFrame = ((id: number) => {
      cancelledRafs.push(id);
    }) as typeof window.cancelAnimationFrame;

    try {
      // --- 1. CodexModal teardown under hostile DOM stubs ---
      const codexOpener = new FakeElement('button');
      host.appendChild(codexOpener);
      codexOpener.focus();
      expect(doc.activeElement).toBe(codexOpener);

      const onCodexClose = vi.fn();
      const onCodexSound = vi.fn();
      const codex = mountCodexModal(host as unknown as HTMLElement, onCodexClose, {
        onUiSound: onCodexSound,
        persistSkipState: false,
      });
      codex.open(createCodexFixture());
      const codexBackdrop = host.findByClass('nc-codex-backdrop')!;
      const filterBar = host.findByClass('nc-codex-filters')!;
      const detailPane = host.findByClass('nc-codex-detail-pane')!;
      const gridContainer = host.findByClass('nc-codex-grid-pane')!.children[0]!;
      const closeBtn = codexBackdrop
        .findAll((el) => el.tagName === 'BUTTON')
        .find((b) => b.textContent.includes('关闭'))!;
      expect(closeBtn).toBeDefined();
      // Select an unbound entry ('seal_bamboo') so the detail pane renders a skip button
      const sealCard = gridContainer
        .findAll((el) => el.tagName === 'BUTTON')
        .find((b) => b.dataset.speciesId === 'seal_bamboo')!;
      expect(sealCard).toBeDefined();
      gridContainer.dispatchEvent({ type: 'click', target: sealCard });
      const fireFilterBtn = filterBar
        .findAll((el) => el.tagName === 'BUTTON')
        .find((b) => b.dataset.filterKind === 'element' && b.dataset.filterValue === 'fire')!;
      const skipBtn = detailPane
        .findAll((el) => el.tagName === 'BUTTON')
        .find((b) => Boolean(b.dataset.skipSpeciesId))!;
      expect(fireFilterBtn).toBeDefined();
      expect(skipBtn).toBeDefined();
      expect(host.children).toContain(codexBackdrop);

      // Sabotage child removeEventListener, replaceChildren, and backdrop.remove
      filterBar.removeEventListener = () => {
        throw new Error('filterBar.removeEventListener boom');
      };
      detailPane.removeEventListener = () => {
        throw new Error('detailPane.removeEventListener boom');
      };
      closeBtn.removeEventListener = () => {
        throw new Error('closeBtn.removeEventListener boom');
      };
      detailPane.replaceChildren = () => {
        throw new Error('detailPane.replaceChildren boom');
      };
      codexBackdrop.remove = () => {
        throw new Error('codexBackdrop.remove boom');
      };

      expect(() => codex.destroy()).not.toThrow();
      // Global keydown listener must be gone
      const afterCodexDestroyKey = dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(afterCodexDestroyKey.defaultPrevented).toBe(false);
      expect(afterCodexDestroyKey.propagationStopped).toBe(false);
      // Pending portrait/scroll RAFs cancelled
      expect(cancelledRafs.length).toBeGreaterThan(0);
      // Grid cleared & backdrop detached via parentNode.removeChild fallback
      expect(gridContainer.children).toHaveLength(0);
      expect(host.children).not.toContain(codexBackdrop);
      // restoreFocus guaranteed in finally
      expect(doc.activeElement).toBe(codexOpener);

      // R22-2 / R22-6: sabotaged child listeners that failed to detach MUST be strict no-ops after destroy()
      onCodexSound.mockClear();
      onCodexClose.mockClear();
      filterBar.dispatchEvent({ type: 'click', target: fireFilterBtn });
      detailPane.dispatchEvent({ type: 'click', target: skipBtn });
      closeBtn.dispatchEvent({ type: 'click', target: closeBtn });
      expect(
        onCodexSound,
        'R22-2: sabotaged CodexModal filter/detail listeners must not fire after destroy()',
      ).not.toHaveBeenCalled();
      expect(onCodexClose).not.toHaveBeenCalled();
      expect(
        gridContainer.children,
        'R22-2: sabotaged filter click must not re-render destroyed CodexModal grid',
      ).toHaveLength(0);
      expect(doc.activeElement).toBe(codexOpener);

      // Also verify missing backdrop.remove (undefined) falls back to parentNode.removeChild
      const codex2 = mountCodexModal(host as unknown as HTMLElement, vi.fn());
      const codexBackdrop2 = host.findByClass('nc-codex-backdrop')!;
      (codexBackdrop2 as unknown as { remove?: unknown }).remove = undefined;
      expect(() => codex2.destroy()).not.toThrow();
      expect(host.children).not.toContain(codexBackdrop2);

      // --- 2. PactReplaceModal teardown under hostile DOM stubs ---
      const pactOpener = new FakeElement('button');
      host.appendChild(pactOpener);
      pactOpener.focus();
      expect(doc.activeElement).toBe(pactOpener);

      const onPactSelect = vi.fn();
      const onPactCancel = vi.fn();
      const onPactSound = vi.fn();
      const pact = mountPactReplaceModal(host as unknown as HTMLElement, {
        onSelectSlot: onPactSelect,
        onCancel: onPactCancel,
        onUiSound: onPactSound,
      });
      pact.open(createPactReplaceFixture(false));
      const pactBackdrop = host.findByClass('nc-pact-replace-backdrop')!;
      const slotsGrid = host.findByClass('nc-pact-replace-slots')!;
      const codexOnlyBtn = host.findByClass('nc-pact-replace-codex-btn')!;
      const cancelBtn = pactBackdrop
        .findAll((el) => el.tagName === 'BUTTON')
        .find((b) => b.textContent.includes('取消'))!;
      const selectableSlotBtn = slotsGrid.findAll((el) => el.tagName === 'BUTTON')[1]!;
      const targetCanvas = host.findAll((el) => el.tagName === 'CANVAS')[0]!;
      expect(host.children).toContain(pactBackdrop);
      expect(codexOnlyBtn).toBeDefined();
      expect(cancelBtn).toBeDefined();
      expect(selectableSlotBtn).toBeDefined();

      // Sabotage canvas width setter (runs early in old destroy!), child removeEventListener, and backdrop.remove
      Object.defineProperty(targetCanvas, 'width', {
        configurable: true,
        get() {
          return 64;
        },
        set() {
          throw new Error('targetSpriteCanvas.width boom');
        },
      });
      for (const el of [slotsGrid, codexOnlyBtn, cancelBtn, pactBackdrop]) {
        el.removeEventListener = () => {
          throw new Error('pact removeEventListener boom');
        };
      }
      pactBackdrop.remove = () => {
        throw new Error('pactBackdrop.remove boom');
      };

      expect(() => pact.destroy()).not.toThrow();
      // Global capture-phase keydown listener must be detached
      const afterPactDestroyKey = dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(afterPactDestroyKey.defaultPrevented).toBe(false);
      expect(afterPactDestroyKey.propagationStopped).toBe(false);
      // Backdrop detached via parentNode.removeChild fallback
      expect(host.children).not.toContain(pactBackdrop);
      // restoreFocus guaranteed in finally
      expect(doc.activeElement).toBe(pactOpener);

      // R23-6: sabotaged PactReplaceModal click listeners must be strict no-ops after destroy()
      onPactSelect.mockClear();
      onPactCancel.mockClear();
      onPactSound.mockClear();
      slotsGrid.dispatchEvent({ type: 'click', target: selectableSlotBtn });
      codexOnlyBtn.dispatchEvent({ type: 'click', target: codexOnlyBtn });
      cancelBtn.dispatchEvent({ type: 'click', target: cancelBtn });
      pactBackdrop.dispatchEvent({ type: 'click', target: pactBackdrop });
      expect(onPactSelect).not.toHaveBeenCalled();
      expect(onPactCancel).not.toHaveBeenCalled();
      expect(onPactSound).not.toHaveBeenCalled();

      // Also verify missing backdrop.remove (undefined) falls back to parentNode.removeChild
      const pact2 = mountPactReplaceModal(host as unknown as HTMLElement, {
        onSelectSlot: vi.fn(),
        onCancel: vi.fn(),
      });
      const pactBackdrop2 = host.findByClass('nc-pact-replace-backdrop')!;
      (pactBackdrop2 as unknown as { remove?: unknown }).remove = undefined;
      expect(() => pact2.destroy()).not.toThrow();
      expect(host.children).not.toContain(pactBackdrop2);
    } finally {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancelRaf;
      dom.restore();
    }
  });

  it('R21-2 (P1) & R103-6: PactReplaceModal & CodexModal click delegation handle HTMLElement=null, HTMLButtonElement=null, throwing Symbol.hasInstance, cross-realm buttons, <svg> children, and Text nodes without throwing or dropping clicks', () => {
    const dom = installFakeDom();
    const { host } = dom;
    const origEl = (globalThis as unknown as { Element?: unknown }).Element;
    const origHtml = (globalThis as unknown as { HTMLElement?: unknown }).HTMLElement;
    const origBtn = (globalThis as unknown as { HTMLButtonElement?: unknown }).HTMLButtonElement;

    const onSelectSlot = vi.fn();
    const onPactSound = vi.fn();
    const pact = mountPactReplaceModal(host as unknown as HTMLElement, {
      onSelectSlot,
      onCancel: vi.fn(),
      onUiSound: onPactSound,
    });
    const onCodexSound = vi.fn();
    const codex = mountCodexModal(host as unknown as HTMLElement, vi.fn(), {
      onUiSound: onCodexSound,
      persistSkipState: false,
    });

    try {
      // === A. PactReplaceModal click delegation ===
      // 1) HTMLElement = null, HTMLButtonElement = null, Element = null -> direct click works without TypeError
      pact.open(createPactReplaceFixture(false));
      const slotsGrid = host.findByClass('nc-pact-replace-slots')!;
      const slotButtons1 = slotsGrid.findAll((el) => el.tagName === 'BUTTON');
      expect(slotButtons1).toHaveLength(3);

      (globalThis as unknown as { Element: unknown }).Element = null;
      (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = null;
      (globalThis as unknown as { HTMLButtonElement: unknown }).HTMLButtonElement = null;

      expect(() =>
        slotsGrid.dispatchEvent({ type: 'click', target: slotButtons1[1] }),
      ).not.toThrow();
      expect(onSelectSlot).toHaveBeenCalledTimes(1);
      expect(onSelectSlot).toHaveBeenLastCalledWith(0, 1);

      // 2) Throwing callable [Symbol.hasInstance] + Text node inside slot button
      class ThrowingCtor {
        public static [Symbol.hasInstance](): boolean {
          throw new Error('hasInstance boom');
        }
      }
      const throwingCtor = ThrowingCtor;
      (globalThis as unknown as { Element: unknown }).Element = throwingCtor;
      (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = throwingCtor;
      (globalThis as unknown as { HTMLButtonElement: unknown }).HTMLButtonElement = throwingCtor;

      pact.open(createPactReplaceFixture(false));
      const slotButtons2 = slotsGrid.findAll((el) => el.tagName === 'BUTTON');
      const textNodeInSlot = {
        nodeType: 3,
        parentElement: slotButtons2[2],
        parentNode: slotButtons2[2],
      };
      expect(() =>
        slotsGrid.dispatchEvent({ type: 'click', target: textNodeInSlot }),
      ).not.toThrow();
      expect(onSelectSlot).toHaveBeenCalledTimes(2);
      expect(onSelectSlot).toHaveBeenLastCalledWith(0, 2);

      // 3) Cross-realm HTMLElement/HTMLButtonElement/Element + nested <svg><path> child (without .closest)
      class OtherRealmEl {}
      class OtherRealmHtml {}
      class OtherRealmBtn {}
      (globalThis as unknown as { Element: unknown }).Element = OtherRealmEl;
      (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = OtherRealmHtml;
      (globalThis as unknown as { HTMLButtonElement: unknown }).HTMLButtonElement = OtherRealmBtn;

      pact.open(createPactReplaceFixture(false));
      const slotButtons3 = slotsGrid.findAll((el) => el.tagName === 'BUTTON');
      const svgChild = { tagName: 'svg', nodeType: 1, parentNode: slotButtons3[1] };
      const pathChild = { tagName: 'path', nodeType: 1, parentNode: svgChild };
      expect(() =>
        slotsGrid.dispatchEvent({ type: 'click', target: pathChild }),
      ).not.toThrow();
      expect(onSelectSlot).toHaveBeenCalledTimes(3);
      expect(onSelectSlot).toHaveBeenLastCalledWith(0, 1);

      // 4) Cross-realm slot button whose .dataset throws and only getAttribute('data-slot-index') works
      pact.open(createPactReplaceFixture(false));
      const crossRealmBtnWithThrowingDataset = {
        tagName: 'BUTTON',
        nodeType: 1,
        disabled: false,
        get dataset() {
          throw new Error('dataset boom');
        },
        getAttribute(name: string) {
          return name === 'data-slot-index' ? '2' : null;
        },
        blur() {},
      };
      expect(() =>
        slotsGrid.dispatchEvent({ type: 'click', target: crossRealmBtnWithThrowingDataset }),
      ).not.toThrow();
      expect(onSelectSlot).toHaveBeenCalledTimes(4);
      expect(onSelectSlot).toHaveBeenLastCalledWith(0, 2);

      // === B. CodexModal click delegation (filterBar, gridContainer, detailPane) ===
      codex.open(createCodexFixture());
      const filterBar = host.findByClass('nc-codex-filters')!;
      const gridContainer = host.findByClass('nc-codex-grid-pane')!.children[0]!;
      const detailPane = host.findByClass('nc-codex-detail-pane')!;

      // Test under HTMLElement = null, HTMLButtonElement = null, Element = null
      (globalThis as unknown as { Element: unknown }).Element = null;
      (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = null;
      (globalThis as unknown as { HTMLButtonElement: unknown }).HTMLButtonElement = null;

      // 1) Grid card click via <svg> child (no .closest) selects 'seal_bamboo'
      const sealCard = gridContainer
        .findAll((el) => el.tagName === 'BUTTON')
        .find((b) => b.dataset.speciesId === 'seal_bamboo')!;
      expect(sealCard).toBeDefined();
      const cardSvgChild = { tagName: 'svg', nodeType: 1, parentNode: sealCard };
      onCodexSound.mockClear();
      expect(() =>
        gridContainer.dispatchEvent({ type: 'click', target: cardSvgChild }),
      ).not.toThrow();
      expect(onCodexSound).toHaveBeenCalledWith('focus');

      // 2) Detail skip button click via Text node under throwing Symbol.hasInstance toggles skip state
      (globalThis as unknown as { Element: unknown }).Element = throwingCtor;
      (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = throwingCtor;
      (globalThis as unknown as { HTMLButtonElement: unknown }).HTMLButtonElement = throwingCtor;

      const skipBtn = detailPane
        .findAll((el) => el.tagName === 'BUTTON')
        .find((b) => b.dataset.skipSpeciesId === 'seal_bamboo')!;
      expect(skipBtn).toBeDefined();
      const skipTextNode = { nodeType: 3, parentElement: skipBtn, parentNode: skipBtn };
      onCodexSound.mockClear();
      expect(() =>
        detailPane.dispatchEvent({ type: 'click', target: skipTextNode }),
      ).not.toThrow();
      expect(onCodexSound).toHaveBeenCalledWith('confirm');

      // 3) Filter button click via Text node under cross-realm Element/HTMLElement/HTMLButtonElement
      (globalThis as unknown as { Element: unknown }).Element = OtherRealmEl;
      (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = OtherRealmHtml;
      (globalThis as unknown as { HTMLButtonElement: unknown }).HTMLButtonElement = OtherRealmBtn;

      const fireFilterBtn = filterBar
        .findAll((el) => el.tagName === 'BUTTON')
        .find((b) => b.dataset.filterKind === 'element' && b.dataset.filterValue === 'fire')!;
      expect(fireFilterBtn).toBeDefined();
      const filterTextNode = { nodeType: 3, parentElement: fireFilterBtn, parentNode: fireFilterBtn };
      onCodexSound.mockClear();
      expect(() =>
        filterBar.dispatchEvent({ type: 'click', target: filterTextNode }),
      ).not.toThrow();
      expect(onCodexSound).toHaveBeenCalledWith('focus');
      expect(fireFilterBtn.getAttribute('aria-pressed')).toBe('true');

      // 4) Reset filters button (now visible because fire filter matches 0 wood entries) clicked via <svg> child
      const resetBtn = gridContainer
        .findAll((el) => el.tagName === 'BUTTON')
        .find((b) => b.dataset.resetFilters === '1')!;
      expect(resetBtn).toBeDefined();
      const resetSvgChild = { tagName: 'svg', nodeType: 1, parentNode: resetBtn };
      onCodexSound.mockClear();
      expect(() =>
        gridContainer.dispatchEvent({ type: 'click', target: resetSvgChild }),
      ).not.toThrow();
      expect(onCodexSound).toHaveBeenCalledWith('focus');
      expect(fireFilterBtn.getAttribute('aria-pressed')).toBe('false');
    } finally {
      (globalThis as unknown as { Element: unknown }).Element = origEl;
      (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = origHtml;
      (globalThis as unknown as { HTMLButtonElement: unknown }).HTMLButtonElement = origBtn;
      codex.destroy();
      pact.destroy();
      dom.restore();
    }
  });

  it('R22-4 (P1): findAncestorButtonWithAttr never escapes boundary and CodexModal.onGridClick resolves card clicks in a single walk without redundant closest()/parent walks', () => {
    const dom = installFakeDom();
    const { host } = dom;
    const onSelectSlot = vi.fn();
    const onCodexSound = vi.fn();
    const pact = mountPactReplaceModal(host as unknown as HTMLElement, {
      onSelectSlot,
      onCancel: vi.fn(),
      onUiSound: vi.fn(),
    });
    const codex = mountCodexModal(host as unknown as HTMLElement, vi.fn(), {
      onUiSound: onCodexSound,
      persistSkipState: false,
    });

    try {
      // 1. PactReplaceModal boundary escape guard: outer <button data-slot-index="1"> wrapping slotsGrid
      pact.open(createPactReplaceFixture(false));
      const slotsGrid = host.findByClass('nc-pact-replace-slots')!;
      const outerSlotBtn = new FakeElement('button');
      outerSlotBtn.dataset.slotIndex = '1';
      outerSlotBtn.setAttribute('data-slot-index', '1');
      const origSlotsParent = slotsGrid.parentNode;
      slotsGrid.parentNode = outerSlotBtn;
      const spacer = new FakeElement('div');
      slotsGrid.appendChild(spacer);

      slotsGrid.dispatchEvent({ type: 'click', target: spacer });
      expect(
        onSelectSlot,
        'R22-4: clicking non-button inside slotsGrid must NOT escape boundary to outer <button data-slot-index>',
      ).not.toHaveBeenCalled();

      // Also test a detached target whose closest() returns the out-of-boundary button
      const detachedStub = {
        tagName: 'SPAN',
        nodeType: 1,
        closest: () => outerSlotBtn,
      };
      slotsGrid.dispatchEvent({ type: 'click', target: detachedStub });
      expect(
        onSelectSlot,
        'R22-4: closest() returning a button outside slotsGrid boundary must be rejected',
      ).not.toHaveBeenCalled();
      slotsGrid.parentNode = origSlotsParent;
      pact.close();

      // 2. CodexModal boundary escape guard: outer <button data-reset-filters="1"> wrapping gridContainer
      codex.open(createCodexFixture());
      const filterBar = host.findByClass('nc-codex-filters')!;
      const gridContainer = host.findByClass('nc-codex-grid-pane')!.children[0]!;
      const woodFilterBtn = filterBar
        .findAll((el) => el.tagName === 'BUTTON')
        .find((b) => b.dataset.filterKind === 'element' && b.dataset.filterValue === 'wood')!;
      expect(woodFilterBtn).toBeDefined();
      filterBar.dispatchEvent({ type: 'click', target: woodFilterBtn });
      expect(woodFilterBtn.getAttribute('aria-pressed')).toBe('true');

      const outerResetBtn = new FakeElement('button');
      outerResetBtn.dataset.resetFilters = '1';
      outerResetBtn.setAttribute('data-reset-filters', '1');
      const origGridParent = gridContainer.parentNode;
      gridContainer.parentNode = outerResetBtn;
      const gridSpacer = new FakeElement('div');
      gridContainer.appendChild(gridSpacer);

      onCodexSound.mockClear();
      gridContainer.dispatchEvent({ type: 'click', target: gridSpacer });
      expect(
        woodFilterBtn.getAttribute('aria-pressed'),
        'R22-4: clicking non-button inside gridContainer must NOT escape boundary to outer reset button',
      ).toBe('true');
      expect(onCodexSound).not.toHaveBeenCalled();

      const detachedGridStub = {
        tagName: 'SPAN',
        nodeType: 1,
        closest: () => outerResetBtn,
      };
      gridContainer.dispatchEvent({ type: 'click', target: detachedGridStub });
      expect(woodFilterBtn.getAttribute('aria-pressed')).toBe('true');
      expect(onCodexSound).not.toHaveBeenCalled();
      gridContainer.parentNode = origGridParent;

      // 3. CodexModal.onGridClick single-walk efficiency: clicking <span> inside a card does 0 closest() calls
      //    and reads parent chain once (not 3 repeated walks for reset -> toggle -> speciesId)
      const allElementBtn = filterBar
        .findAll((el) => el.tagName === 'BUTTON')
        .find((b) => b.dataset.filterKind === 'element' && b.dataset.filterValue === 'all')!;
      filterBar.dispatchEvent({ type: 'click', target: allElementBtn });

      const sealCard = gridContainer
        .findAll((el) => el.tagName === 'BUTTON')
        .find((b) => b.dataset.speciesId === 'seal_bamboo')!;
      expect(sealCard).toBeDefined();
      const labelSpan = new FakeElement('span');
      sealCard.appendChild(labelSpan);
      let closestCalls = 0;
      let parentReads = 0;
      const origClosest = labelSpan.closest.bind(labelSpan);
      labelSpan.closest = (sel: string) => {
        closestCalls += 1;
        return origClosest(sel);
      };
      Object.defineProperty(labelSpan, 'parentElement', {
        configurable: true,
        get() {
          parentReads += 1;
          return sealCard;
        },
      });
      onCodexSound.mockClear();
      gridContainer.dispatchEvent({ type: 'click', target: labelSpan });
      expect(onCodexSound).toHaveBeenCalledWith('focus');
      expect(
        closestCalls,
        'R22-4: normal in-tree card click must resolve via direct parent walk without calling closest()',
      ).toBe(0);
      expect(
        parentReads,
        'R22-4: onGridClick must walk up from event.target once, not 3 sequential times',
      ).toBe(1);
    } finally {
      codex.destroy();
      pact.destroy();
      dom.restore();
    }
  });

  it('R23-3 (P2) & R23-4 (P2): non-card grid/slot clicks hitting boundary skip O(N) fallback contains() scan, and releaseClosedCache() survives throwing/absent replaceChildren', () => {
    const dom = installFakeDom();
    const { host } = dom;
    const codex = mountCodexModal(host as unknown as HTMLElement, vi.fn(), {
      onUiSound: vi.fn(),
      persistSkipState: false,
    });
    const pact = mountPactReplaceModal(host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel: vi.fn(),
      onUiSound: vi.fn(),
    });

    try {
      // 1. R23-3 CodexModal: clicking empty spacer inside gridContainer hits boundary -> 0 card.contains() calls
      codex.open(createCodexFixture());
      const gridContainer = host.findByClass('nc-codex-grid-pane')!.children[0]!;
      const detailPane = host.findByClass('nc-codex-detail-pane')!;
      const cardBtns = gridContainer.findAll((el) => el.tagName === 'BUTTON');
      expect(cardBtns.length).toBeGreaterThan(0);
      let cardContainsCalls = 0;
      for (const btn of cardBtns) {
        const origContains = btn.contains.bind(btn);
        btn.contains = (node: FakeElement | null) => {
          cardContainsCalls += 1;
          return origContains(node);
        };
      }
      const gridMissDiv = new FakeElement('div');
      gridContainer.appendChild(gridMissDiv);
      gridContainer.dispatchEvent({ type: 'click', target: gridMissDiv });
      expect(
        cardContainsCalls,
        'R23-3: non-card click inside gridContainer hitting boundary must skip O(N) renderedCardButtons scan',
      ).toBe(0);

      // 2. R23-3 PactReplaceModal: clicking empty spacer inside slotsGrid hits boundary -> 0 slotBtn.contains() calls
      pact.open(createPactReplaceFixture(false));
      const slotsGrid = host.findByClass('nc-pact-replace-slots')!;
      const slotBtns = slotsGrid.findAll((el) => el.tagName === 'BUTTON');
      expect(slotBtns.length).toBeGreaterThan(0);
      let slotContainsCalls = 0;
      for (const btn of slotBtns) {
        const origContains = btn.contains.bind(btn);
        btn.contains = (node: FakeElement | null) => {
          slotContainsCalls += 1;
          return origContains(node);
        };
      }
      const slotMissDiv = new FakeElement('div');
      slotsGrid.appendChild(slotMissDiv);
      slotsGrid.dispatchEvent({ type: 'click', target: slotMissDiv });
      expect(
        slotContainsCalls,
        'R23-3: non-slot click inside slotsGrid hitting boundary must skip renderedSlotButtons scan',
      ).toBe(0);
      pact.close();

      // 3. R23-4 CodexModal.releaseClosedCache() uses clearChildrenSafe when replaceChildren throws or is absent
      detailPane.replaceChildren = () => {
        throw new Error('detailPane.replaceChildren boom');
      };
      (gridContainer as unknown as { replaceChildren?: unknown }).replaceChildren = undefined;
      codex.close();
      expect(() => codex.releaseClosedCache?.()).not.toThrow();
      expect(gridContainer.children).toHaveLength(0);
    } finally {
      codex.destroy();
      pact.destroy();
      dom.restore();
    }
  });
});

// =============================================================================
// 7. Static Hygiene & Architecture Guardrails Across All 6 Owned Modal Files
// =============================================================================

describe('Modal Tab focus audio static hygiene guardrails', () => {
  it('enforces zero banned terms, zero Math.random, zero pure-white/black hex, zero shadowBlur, zero star glyph, and zero deep ../sim/* imports across all 6 modal files', () => {
    const worktreeRoot = path.resolve(__dirname, '..');
    const files = [
      'src/ui/altarOfferModal.ts',
      'src/ui/eliteTrialModal.ts',
      'src/ui/codexModal.ts',
      'src/ui/baseCampOverlay.ts',
      'src/ui/chronicleModal.ts',
      'src/ui/pactReplaceModal.ts',
    ] as const;

    const whiteHex = '#' + 'ffffff';
    const blackHex = '#' + '000000';
    const shadowBlurToken = 'shadow' + 'Blur';
    const starGlyph = String.fromCharCode(0x2605);

    for (const rel of files) {
      const src = fs.readFileSync(path.resolve(worktreeRoot, rel), 'utf8');
      const lower = src.toLowerCase();
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
      expect(src, `Math.random forbidden in ${rel}`).not.toContain('Math.' + 'random');
      expect(lower, `Pure white hex forbidden in ${rel}`).not.toContain(whiteHex);
      expect(lower, `Pure black hex forbidden in ${rel}`).not.toContain(blackHex);
      expect(src, `shadowBlur forbidden in ${rel}`).not.toContain(shadowBlurToken);
      expect(src, `U+2605 star glyph forbidden in ${rel}`).not.toContain(starGlyph);
      expect(src, `Deep ../sim/* import forbidden in ${rel}`).not.toMatch(
        /from\s+['"]\.\.\/sim\/(?!index['"])[^'"]+['"]/,
      );
    }
  });
});
