import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { findForbiddenTerm } from '../src/data/index';
import type { SanctuaryChoice } from '../src/sim/index';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import type { BaseCampView } from '../src/ui/baseCampView';
import {
  mountEliteTrialModal,
  type EliteTrialChoice,
  type EliteTrialModalView,
} from '../src/ui/eliteTrialModal';
import {
  mountPactReplaceModal,
  type PactReplaceRequest,
  type PactReplaceSlotOption,
} from '../src/ui/pactReplaceModal';
import { mountSanctuaryModal } from '../src/ui/sanctuaryModal';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type {
  RelicOfferSynergyPreview,
  SanctuaryPromptView,
  ShrineOfferOptionView,
  ShrineOfferView,
  UnitView,
} from '../src/ui/viewModel';

// =============================================================================
// Shared Copy Hygiene & WCAG 2.1 Contrast Helpers
// =============================================================================

const MODERN_SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENGLISH_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label} must contain zero forbidden terms`).toBeNull();
  expect(text, `${label} must contain zero modern slang`).not.toMatch(MODERN_SLANG_RE);
  expect(ENGLISH_STAT_RE.test(text), `${label} must contain zero English stat abbrevs`).toBe(false);
  expect(text, `${label} must not contain Western star ★`).not.toContain('★');
  expect(text, `${label} must not leak undefined`).not.toContain('undefined');
  expect(text, `${label} must not leak NaN`).not.toContain('NaN');
  expect(text, `${label} must not leak Infinity`).not.toContain('Infinity');
}

function resolveCssHexVar(css: string, varName: string): [number, number, number] {
  const escaped = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`${escaped}:\\s*#([0-9a-fA-F]{6})`).exec(css);
  if (!match?.[1]) {
    throw new Error(`Missing hex CSS variable ${varName}`);
  }
  const hex = match[1];
  return [
    Number.parseInt(hex.slice(0, 2), 16),
    Number.parseInt(hex.slice(2, 4), 16),
    Number.parseInt(hex.slice(4, 6), 16),
  ];
}

function relativeLuminance([r, g, b]: readonly [number, number, number]): number {
  const linearize = (ch: number): number => {
    const s = ch / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

function contrastRatio(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

// =============================================================================
// Configurable Headless DOM Harness
// =============================================================================

interface WindowListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

interface FakeDomOptions {
  readonly omitClassList?: boolean;
  readonly omitContains?: boolean;
  readonly omitStyle?: boolean;
}

class FakeElement {
  public readonly nodeType = 1;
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
  public scrollTop = 0;
  public scrollHeight = 0;
  public clientHeight = 0;
  public isContentEditable = false;
  public isConnected = true;
  public parentNode: FakeElement | FakeDocument | null = null;
  public parentElement: FakeElement | null = null;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> | undefined;
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: Array<{
    readonly type: string;
    readonly listener: (ev: unknown) => void;
  }> = [];
  public focusCount = 0;
  public blurCount = 0;
  public readonly classList?: {
    add: (...tokens: string[]) => void;
    remove: (...tokens: string[]) => void;
    toggle: (token: string, force?: boolean) => boolean;
    contains: (token: string) => boolean;
  };
  public contains?: (node: unknown) => boolean;
  private _textContent = '';
  private readonly ownerDoc: FakeDocument;

  constructor(tagName: string, ownerDoc: FakeDocument, options?: FakeDomOptions) {
    this.tagName = tagName.toUpperCase();
    this.ownerDoc = ownerDoc;
    this.style = options?.omitStyle ? undefined : {};
    if (!options?.omitClassList) {
      this.classList = {
        add: (...tokens: string[]): void => {
          for (const token of tokens) {
            if (token) this.classList!.toggle(token, true);
          }
        },
        remove: (...tokens: string[]): void => {
          for (const token of tokens) {
            if (token) this.classList!.toggle(token, false);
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
    }
    if (!options?.omitContains) {
      this.contains = (node: unknown): boolean => {
        let cur = node as { readonly parentNode?: unknown } | null;
        while (cur !== null && cur !== undefined) {
          if (cur === this) return true;
          cur = (cur.parentNode as { readonly parentNode?: unknown } | null) ?? null;
        }
        return false;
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
      child.remove();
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

  public remove(): void {
    if (this.parentNode instanceof FakeElement) {
      this.parentNode.removeChild(this);
    } else {
      this.parentNode = null;
      this.parentElement = null;
      this.setConnectedRecursive(false);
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

  public getContext(): null {
    return null;
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | FakeDocument | null = this;
    while (cur instanceof FakeElement) {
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

class FakeButtonElement extends FakeElement {
  constructor(ownerDoc: FakeDocument, options?: FakeDomOptions) {
    super('button', ownerDoc, options);
  }
}

class FakeDocument {
  public readonly nodeType = 9;
  public hidden = false;
  public activeElement: FakeElement | null = null;
  public body: FakeElement | null = null;
  private readonly options: FakeDomOptions | undefined;

  constructor(options?: FakeDomOptions) {
    this.options = options;
  }

  public createElement(tag: string): FakeElement {
    return tag.toLowerCase() === 'button'
      ? new FakeButtonElement(this, this.options)
      : new FakeElement(tag, this, this.options);
  }

  public addEventListener(): void {}
  public removeEventListener(): void {}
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
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search: '' },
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
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
  };

  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: winObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeButtonElement,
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
      target: init.target ?? (doc.activeElement as unknown as EventTarget | null) ?? null,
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

let activeDom: InstalledDom | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// Fixture Helpers
// =============================================================================

function createBaseCampView(
  selectedStarterIds: readonly string[],
  options?: { readonly reverseOrder?: boolean; readonly extraSpecies?: boolean },
): BaseCampView {
  const slotNum = (id: string): 1 | 2 | 3 | null => {
    const idx = selectedStarterIds.indexOf(id);
    if (idx === 0) return 1;
    if (idx === 1) return 2;
    if (idx === 2) return 3;
    return null;
  };
  const baseStarters: BaseCampView['starters'] = [
    {
      speciesId: 'echo_eave',
      name: '檐鸣兽',
      clan: 'echo',
      element: 'water',
      rarity: 'common',
      roleLabel: '蓄鸣·先手',
      habitatLabel: '第 1 层起',
      minFloor: 1,
      maxHp: 78,
      atk: 14,
      def: 10,
      spd: 15,
      state: selectedStarterIds.includes('echo_eave') ? 'selected' : 'unlocked',
      selectedSlotNumber: slotNum('echo_eave'),
      unlockConditionLabel: '初始首发',
      unlockProgressLabel: null,
      unlockedJustNow: false,
      discovered: true,
    },
    {
      speciesId: 'corrode_moss',
      name: '苔蚀兽',
      clan: 'corrode',
      element: 'wood',
      rarity: 'common',
      roleLabel: '侵蚀·削甲',
      habitatLabel: '第 1 层起',
      minFloor: 1,
      maxHp: 84,
      atk: 13,
      def: 11,
      spd: 12,
      state: selectedStarterIds.includes('corrode_moss') ? 'selected' : 'unlocked',
      selectedSlotNumber: slotNum('corrode_moss'),
      unlockConditionLabel: '初始首发',
      unlockProgressLabel: null,
      unlockedJustNow: false,
      discovered: true,
    },
    ...(options?.extraSpecies
      ? [
          {
            speciesId: 'seal_stele',
            name: '碑印兽',
            clan: 'seal' as const,
            element: 'earth' as const,
            rarity: 'common' as const,
            roleLabel: '叠印·厚盾',
            habitatLabel: '第 1 层起',
            minFloor: 1,
            maxHp: 104,
            atk: 11,
            def: 15,
            spd: 9,
            state: selectedStarterIds.includes('seal_stele') ? ('selected' as const) : ('unlocked' as const),
            selectedSlotNumber: slotNum('seal_stele'),
            unlockConditionLabel: '新解锁',
            unlockProgressLabel: null,
            unlockedJustNow: false,
            discovered: true,
          },
        ]
      : []),
  ];
  const starters = options?.reverseOrder ? [...baseStarters].reverse() : baseStarters;

  return {
    codexBoundCount: 6,
    codexTotalSpecies: 48,
    globalBonusPct: 1.2,
    globalBonusSummary: '已结契 6/48，全员属性 +1.2%',
    runsAttempted: 1,
    runsCompleted: 0,
    bestFloor: 2,
    maxPartySize: 3,
    defaultStarterIds: ['echo_eave', 'corrode_moss'],
    selectedStarterIds,
    unlockedCount: starters.length,
    lockedCount: 0,
    starters,
    lastRun: null,
  };
}

function makeRelicOption(
  id: string,
  name: string,
  synergyPreviews?: readonly RelicOfferSynergyPreview[],
): ShrineOfferOptionView {
  return {
    id,
    name,
    category: 'combat',
    upside: '全队技能与引爆伤害 +21%',
    downside: '最大气血上限 -12%',
    charges: null,
    active: true,
    ...(synergyPreviews !== undefined ? { synergyPreviews } : {}),
  };
}

function makeSanctuaryPrompt(overrides: Partial<SanctuaryPromptView> = {}): SanctuaryPromptView {
  return {
    sanctuaryId: 'sanctuary_r69_b6c',
    floor: 2,
    floorHostility: 18,
    livingCount: 2,
    faintedCount: 1,
    partyCount: 3,
    kindleLivingHealPct: 45,
    kindleRevivePct: 35,
    kindleHostilityDelta: 10,
    kindleTotalHeal: 62,
    meditateHostilityRelief: 15,
    meditateActualHostilityDelta: -15,
    meditateLivingHealPct: 15,
    meditateTotalHeal: 20,
    meditateChargeGain: 1,
    ...overrides,
  };
}

function makeEliteTrial(overrides: Partial<EliteTrialModalView> = {}): EliteTrialModalView {
  return {
    eliteTrialId: 'trial_r69_b6c',
    floor: 3,
    kind: 'ember_crucible',
    rewardKind: 'high_bond_sigil',
    floorHostility: 16,
    ...overrides,
  };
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

function makePactSlots(): readonly PactReplaceSlotOption[] {
  return [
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
        hp: 64,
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
        hp: 26,
        maxHp: 84,
      }),
      isLivingActive: false,
      isRecommended: true,
    },
  ];
}

function makePactRequest(overrides: Partial<PactReplaceRequest> = {}): PactReplaceRequest {
  return {
    targetIndex: 0,
    targetName: '碑印兽',
    targetSpeciesId: 'seal_stele',
    targetClan: 'seal',
    targetElement: 'earth',
    targetAlreadyInCodex: false,
    chancePct: 76,
    slots: makePactSlots(),
    recommendedSlotIndex: 2,
    ...overrides,
  };
}

// =============================================================================
// 1. [@mon-core R93-5][P2] baseCampOverlay.ts classList & shell.contains guards
// =============================================================================

describe('R69-B6C Fix 1: baseCampOverlay.ts guards .classList.contains & shell.contains on minimal DOM stubs', () => {
  it('restores starter card focus cleanly without throwing when DOM stub omits .classList', () => {
    activeDom = installFakeDom({ omitClassList: true });
    const overlay = mountBaseCampOverlay(activeDom.host as unknown as HTMLElement, {
      onStartRun: vi.fn(),
      onToggleStarter: vi.fn(),
    });

    try {
      overlay.update(createBaseCampView(['echo_eave']), { isPreview: false, reducedMotion: true });
      const starterCards = activeDom.host.findAllByClass('nc-starter-card');
      const mossCard = starterCards.find((el) => el.dataset.speciesId === 'corrode_moss')!;
      expect(mossCard).toBeDefined();
      mossCard.focus();
      expect(activeDom.doc.activeElement).toBe(mossCard);

      // Reordering starters moves the focused card in DOM (browsers blur moved focused nodes -> focusLost = true),
      // exercising the starter focus-restoration branch at L3566 without .classList!
      expect(() =>
        overlay.update(
          createBaseCampView(['echo_eave', 'corrode_moss'], { reverseOrder: true, extraSpecies: true }),
          { isPreview: false, reducedMotion: true },
        ),
      ).not.toThrow();

      const restoredMoss = activeDom.host
        .findAllByClass('nc-starter-card')
        .find((el) => el.dataset.speciesId === 'corrode_moss')!;
      expect(restoredMoss).toBeDefined();
      expect(activeDom.doc.activeElement).toBe(restoredMoss);
    } finally {
      overlay.destroy();
    }
  });

  it('survives minimal DOM stubs lacking both .classList and shell.contains() without throwing', () => {
    activeDom = installFakeDom({ omitClassList: true, omitContains: true });
    const overlay = mountBaseCampOverlay(activeDom.host as unknown as HTMLElement, {
      onStartRun: vi.fn(),
      onToggleStarter: vi.fn(),
    });

    try {
      overlay.update(createBaseCampView(['echo_eave']), { isPreview: false, reducedMotion: true });
      const mossCard = activeDom.host
        .findAllByClass('nc-starter-card')
        .find((el) => el.dataset.speciesId === 'corrode_moss')!;
      expect(mossCard).toBeDefined();
      mossCard.focus();

      // Re-render without moving card (must not throw on missing shell.contains at L3505 or L3548)
      expect(() =>
        overlay.update(createBaseCampView(['echo_eave', 'corrode_moss']), {
          isPreview: false,
          reducedMotion: true,
        }),
      ).not.toThrow();

      // Re-render while moving focused card (blurs on re-append -> focusLost = true -> restores focus without shell.contains or classList)
      expect(() =>
        overlay.update(
          createBaseCampView(['echo_eave', 'corrode_moss'], { reverseOrder: true, extraSpecies: true }),
          { isPreview: false, reducedMotion: true },
        ),
      ).not.toThrow();

      const restoredMoss = activeDom.host
        .findAllByClass('nc-starter-card')
        .find((el) => el.dataset.speciesId === 'corrode_moss')!;
      expect(activeDom.doc.activeElement).toBe(restoredMoss);

      // Browser-realistic fallback: when removing a focused node causes document.activeElement
      // to fall back to connected document.body (outside shell), !containsNodeSafe(shell, curActive)
      // must still detect focus loss and restore focus even when shell.contains is absent.
      const bodyEl = activeDom.doc.createElement('body');
      bodyEl.isConnected = true;
      activeDom.doc.body = bodyEl;
      const origRemoveChild = FakeElement.prototype.removeChild;
      FakeElement.prototype.removeChild = function patchedRemoveChild(this: FakeElement, child: FakeElement): void {
        const wasActive = activeDom?.doc.activeElement === child;
        origRemoveChild.call(this, child);
        if (wasActive && activeDom?.doc.body) {
          activeDom.doc.activeElement = activeDom.doc.body;
        }
      };
      try {
        restoredMoss.focus();
        expect(activeDom.doc.activeElement).toBe(restoredMoss);
        overlay.update(createBaseCampView(['echo_eave'], { reverseOrder: false, extraSpecies: false }), {
          isPreview: false,
          reducedMotion: true,
        });
        const reRestoredMoss = activeDom.host
          .findAllByClass('nc-starter-card')
          .find((el) => el.dataset.speciesId === 'corrode_moss')!;
        expect(activeDom.doc.activeElement).toBe(reRestoredMoss);
      } finally {
        FakeElement.prototype.removeChild = origRemoveChild;
      }

      // Minimal headless DOM stub where document.activeElement is undefined (and shell.contains is absent):
      // repeated overlay.update() must never throw TypeError inside containsNodeSafe().
      (activeDom.doc as unknown as { activeElement: unknown }).activeElement = undefined;
      expect(() =>
        overlay.update(createBaseCampView(['echo_eave', 'corrode_moss']), {
          isPreview: false,
          reducedMotion: true,
        }),
      ).not.toThrow();
    } finally {
      overlay.destroy();
    }
  });
});

// =============================================================================
// 2. [Audit 553d59b0 #8][P2] + [@mon-core R94-Play-1][P2] shrineOfferModal.ts
// =============================================================================

describe('R69-B6C Fix 2: shrineOfferModal threshold=0 / Tier-2 fallback label & multi-tag teaser clarity', () => {
  it('Part A: omits bogus 已极鸣 when threshold <= 0 / NaN, distinguishes 差N极鸣 vs 差N共鸣, and invalidates signature on currentTier change', () => {
    activeDom = installFakeDom();
    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });
    const stringifySpy = vi.spyOn(JSON, 'stringify');

    try {
      const zeroThresholdPreview = {
        tag: 'corrode',
        tagLabel: '蚀渊',
        currentCount: 0,
        nextCount: 1,
        currentTier: 0,
        nextTier: 0,
        willActivateTier: null,
        threshold: 0,
        chipLabel: '',
        bonusSummary: '引爆伤 +8%',
      } as unknown as RelicOfferSynergyPreview;

      const nanThresholdPreview = {
        ...zeroThresholdPreview,
        tag: 'ember',
        tagLabel: '残薪',
        threshold: Number.NaN,
      } as unknown as RelicOfferSynergyPreview;

      const pushingTier2Preview: RelicOfferSynergyPreview = {
        tag: 'echo',
        tagLabel: '幽鸣',
        currentCount: 2,
        nextCount: 2,
        currentTier: 1,
        nextTier: 1,
        willActivateTier: null,
        threshold: 3,
        chipLabel: '',
        bonusSummary: '鸣伤 +15%',
      };

      const nextTier2GapPreview = {
        tag: 'seal',
        tagLabel: '刻印',
        currentCount: 2,
        nextCount: 3,
        currentTier: 1,
        nextTier: 2,
        willActivateTier: null,
        threshold: 4,
        chipLabel: '',
        bonusSummary: '护盾 +10',
      } as unknown as RelicOfferSynergyPreview;

      const tier1CapPreview: RelicOfferSynergyPreview = {
        tag: 'bond',
        tagLabel: '灵契',
        currentCount: 2,
        nextCount: 2,
        currentTier: 1,
        nextTier: 1,
        willActivateTier: null,
        threshold: 2,
        chipLabel: '',
        bonusSummary: '结契率 +7%',
      };

      const offer: ShrineOfferView = {
        shrineId: 'shrine_r69_b6c_2a',
        options: [
          makeRelicOption('r_zero', '缺阈试匣', [zeroThresholdPreview, nanThresholdPreview]),
          makeRelicOption('r_t2', '二阶试匣', [pushingTier2Preview, nextTier2GapPreview, tier1CapPreview]),
        ],
      };
      modal.update(offer);

      const cards = activeDom.host.findAllByClass('nc-shrine-card');
      expect(cards).toHaveLength(2);

      // Card 0: threshold === 0 & NaN must NEVER falsely claim 已极鸣
      const card0Chips = cards[0]!.findAllByClass('nc-shrine-synergy-chip');
      expect(card0Chips[0]!.textContent).toBe('蚀渊 0→1');
      expect(card0Chips[0]!.textContent).not.toContain('已极鸣');
      expect(card0Chips[1]!.textContent).toBe('残薪 0→1');
      expect(card0Chips[1]!.textContent).not.toContain('已极鸣');

      // Card 1: Tier-1 -> Tier-2 gap uses 差1极鸣 (NOT 差1共鸣); Tier-1 cap uses 已共鸣 (NOT 已极鸣)
      const card1Chips = cards[1]!.findAllByClass('nc-shrine-synergy-chip');
      expect(card1Chips[0]!.textContent).toBe('幽鸣 2→2（差1极鸣）');
      expect(card1Chips[1]!.textContent).toBe('刻印 2→3（差1极鸣）');
      expect(card1Chips[2]!.textContent).toBe('灵契 2→2（已共鸣）');

      // Explicit tier-0 / threshold>=4 & rem===0 edge cases:
      // - threshold=4 with explicit currentTier=0 & nextTier=0 stays 共鸣 (never misclassified as 极鸣)
      // - rem===0 with nextTier=0 omits bogus 已极鸣
      // - rem===0 with nextTier=1 & threshold=3 stays 已共鸣
      const tier0HighThreshPreview = {
        tag: 'echo',
        tagLabel: '幽鸣',
        currentCount: 1,
        nextCount: 1,
        currentTier: 0,
        nextTier: 0,
        willActivateTier: null,
        threshold: 4,
        chipLabel: '',
        bonusSummary: '鸣伤 +10%',
      } as unknown as RelicOfferSynergyPreview;
      const remZeroTier0Preview: RelicOfferSynergyPreview = {
        tag: 'seal',
        tagLabel: '刻印',
        currentCount: 2,
        nextCount: 2,
        currentTier: 0,
        nextTier: 0,
        willActivateTier: null,
        threshold: 2,
        chipLabel: '',
        bonusSummary: '护盾 +6',
      };
      const remZeroTier1Thresh3Preview: RelicOfferSynergyPreview = {
        tag: 'bond',
        tagLabel: '灵契',
        currentCount: 3,
        nextCount: 3,
        currentTier: 1,
        nextTier: 1,
        willActivateTier: null,
        threshold: 3,
        chipLabel: '',
        bonusSummary: '结契率 +7%',
      };
      modal.update({
        shrineId: 'shrine_r69_b6c_2a',
        options: [
          makeRelicOption('r_zero', '缺阈试匣', [
            tier0HighThreshPreview,
            remZeroTier0Preview,
            remZeroTier1Thresh3Preview,
          ]),
          makeRelicOption('r_t2', '二阶试匣', [
            { ...pushingTier2Preview, currentTier: 0, nextTier: 0 },
            nextTier2GapPreview,
            tier1CapPreview,
          ]),
        ],
      });
      const edgeChips = activeDom.host.findAllByClass('nc-shrine-card')[0]!.findAllByClass('nc-shrine-synergy-chip');
      expect(edgeChips[0]!.textContent).toBe('幽鸣 1→1（差3共鸣）');
      expect(edgeChips[1]!.textContent).toBe('刻印 2→2');
      expect(edgeChips[2]!.textContent).toBe('灵契 3→3（已共鸣）');

      const baselineCard = activeDom.host.findAllByClass('nc-shrine-card')[1]!;
      expect(baselineCard.findAllByClass('nc-shrine-synergy-chip')[0]!.textContent).toBe(
        '幽鸣 2→2（差1共鸣）',
      );

      // Mutating ONLY currentTier (0 -> 1) while keeping nextTier=0 unchanged must STILL invalidate
      // flat signature without JSON.stringify and rebuild to 差1极鸣.
      modal.update({
        shrineId: 'shrine_r69_b6c_2a',
        options: [
          makeRelicOption('r_zero', '缺阈试匣', [
            tier0HighThreshPreview,
            remZeroTier0Preview,
            remZeroTier1Thresh3Preview,
          ]),
          makeRelicOption('r_t2', '二阶试匣', [
            { ...pushingTier2Preview, currentTier: 1, nextTier: 0 },
            nextTier2GapPreview,
            tier1CapPreview,
          ]),
        ],
      });
      expect(stringifySpy).not.toHaveBeenCalled();
      const afterUpdateCard = activeDom.host.findAllByClass('nc-shrine-card')[1]!;
      expect(afterUpdateCard).not.toBe(baselineCard);
      expect(afterUpdateCard.findAllByClass('nc-shrine-synergy-chip')[0]!.textContent).toBe(
        '幽鸣 2→2（差1极鸣）',
      );
    } finally {
      modal.destroy();
    }
  });

  it('Part B: prefixes multi-tag 0->1 teasers with visible tag labels, enforces compact single-line ellipsis for 2-teaser alignment, and preserves exact .nc-shrine-synergy-bonus--teaser contract', () => {
    activeDom = installFakeDom();
    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });

    try {
      const obsidianJadeOffer: ShrineOfferView = {
        shrineId: 'shrine_r69_b6c_2b',
        options: [
          makeRelicOption('relic_obsidian_jade', '墨玉剑珌', [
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
              bonusSummary: '破盾叠1虚弱 · 全伤 +4%',
              teaserBonusSummary: '破盾叠1虚弱 · 全伤 +4%',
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
              bonusSummary: '全伤 +7% · 开战全队充能 +1',
              teaserBonusSummary: '全伤 +7% · 开战全队充能 +1',
            },
          ]),
        ],
      };

      modal.update(obsidianJadeOffer);
      const card = activeDom.host.findByClass('nc-shrine-card')!;
      const teaserItems = card.findAllByClass('nc-shrine-synergy-teaser-item');
      const teaserTags = card.findAllByClass('nc-shrine-synergy-teaser-tag');
      const teaserBonuses = card.findAllByClass('nc-shrine-synergy-bonus--teaser');

      expect(teaserItems).toHaveLength(2);
      expect(teaserTags).toHaveLength(2);
      expect(teaserBonuses).toHaveLength(2);

      // Visible tag labels clearly identify each teaser's owning synergy tag
      expect(teaserTags[0]!.textContent).toBe('破盾');
      expect(teaserTags[1]!.textContent).toBe('迸发');
      expect(teaserItems[0]!.title).toBe('破盾 2件：破盾叠1虚弱 · 全伤 +4%');
      expect(teaserItems[1]!.title).toBe('迸发 2件：全伤 +7% · 开战全队充能 +1');

      // Backward-compatible exact 2件：... text on .nc-shrine-synergy-bonus--teaser (preserves r64/r65-b/r69-b4)
      expect(teaserBonuses[0]!.textContent).toBe('2件：破盾叠1虚弱 · 全伤 +4%');
      expect(teaserBonuses[1]!.textContent).toBe('2件：全伤 +7% · 开战全队充能 +1');

      // Multi-tag teasers stay compact single-line so sibling cards' ▲ 增益 alignment never shifts vertically
      expect(teaserBonuses[0]!.style?.whiteSpace).toBe('nowrap');
      expect(teaserBonuses[0]!.style?.textOverflow).toBe('ellipsis');
      expect(teaserBonuses[1]!.style?.whiteSpace).toBe('nowrap');
      expect(teaserBonuses[1]!.style?.textOverflow).toBe('ellipsis');

      // Full copy preserved in aria-label & clean copy hygiene
      const aria = card.getAttribute('aria-label') ?? '';
      expect(aria).toContain('破盾 0→1（差1共鸣）（2件：破盾叠1虚弱 · 全伤 +4%）');
      expect(aria).toContain('迸发 0→1（差1共鸣）（2件：全伤 +7% · 开战全队充能 +1）');
      assertCleanPlayerCopy(card.textContent, 'multi-tag shrine teaser card');
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 3. [Audit 5afcbf7e #4][P1] sanctuaryModal & eliteTrialModal z-index + <html> termination
// =============================================================================

describe('R69-B6C Fix 3: sanctuaryModal & eliteTrialModal sync with vaultOfferModal R3 z-index & <html>-safe visibility', () => {
  function wireRealBrowserChain(dom: InstalledDom): {
    readonly htmlEl: FakeElement;
    readonly bodyEl: FakeElement;
    readonly computedStyleCalls: unknown[];
  } {
    const htmlEl = dom.doc.createElement('html');
    htmlEl.parentElement = null;
    htmlEl.parentNode = dom.doc;
    const bodyEl = dom.doc.createElement('body');
    bodyEl.parentElement = htmlEl;
    htmlEl.appendChild(bodyEl);
    dom.host.parentElement = bodyEl;
    bodyEl.appendChild(dom.host);
    dom.doc.body = bodyEl;
    dom.doc.hidden = true; // Simulate background tab (Page Visibility API)

    const computedStyleCalls: unknown[] = [];
    dom.winObj.getComputedStyle = (el: unknown) => {
      computedStyleCalls.push(el);
      if (!(el instanceof FakeElement) || el.nodeType !== 1) {
        throw new TypeError("Failed to execute 'getComputedStyle' on 'Window': parameter 1 is not of type 'Element'.");
      }
      return {
        zIndex: el.style?.zIndex || 'auto',
        display: el.style?.display || 'block',
        visibility: el.style?.visibility || 'visible',
      };
    };
    return { htmlEl, bodyEl, computedStyleCalls };
  }

  it('sanctuaryModal respects z-index stacking, external portal root z-index, aria-hidden/display:none/visibility:hidden, <html> termination (doc.hidden), and undefined closest()', () => {
    activeDom = installFakeDom();
    const { bodyEl, computedStyleCalls } = wireRealBrowserChain(activeDom);
    const chosen: SanctuaryChoice[] = [];

    // 1. Earlier-mounted dialog with higher z-index (120 > 70) blocks sanctuaryModal EVEN when document.hidden === true
    const earlierHigherBackdrop = activeDom.doc.createElement('div');
    earlierHigherBackdrop.style!.zIndex = '120';
    const earlierHigherDialog = activeDom.doc.createElement('section');
    earlierHigherDialog.setAttribute('role', 'dialog');
    const earlierHigherBtn = activeDom.doc.createElement('button');
    earlierHigherDialog.appendChild(earlierHigherBtn);
    earlierHigherBackdrop.appendChild(earlierHigherDialog);
    activeDom.host.appendChild(earlierHigherBackdrop);

    const modal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (c) => chosen.push(c),
    });
    const sanctuaryBackdrop = activeDom.host.findByClass('nc-sanctuary-backdrop')!;
    sanctuaryBackdrop.style!.zIndex = '70';

    earlierHigherBtn.focus();
    const higherFocusStart = earlierHigherBtn.focusCount;
    modal.update(makeSanctuaryPrompt());
    expect(activeDom.doc.activeElement).toBe(earlierHigherBtn);
    expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(false);
    expect(chosen).toEqual([]);

    // Re-render & close yield to earlier higher-z dialog
    modal.update(makeSanctuaryPrompt({ floorHostility: 25 }));
    expect(activeDom.doc.activeElement).toBe(earlierHigherBtn);
    modal.update(null);
    expect(activeDom.doc.activeElement).toBe(earlierHigherBtn);
    expect(earlierHigherBtn.focusCount).toBe(higherFocusStart);

    // 1b. In-container equal-z earlier dialog yields keyboard input while focused (allowSameZEarlierActive)
    earlierHigherBackdrop.style!.zIndex = '70';
    modal.update(makeSanctuaryPrompt({ floorHostility: 18 }));
    earlierHigherBtn.focus();
    expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(false);
    expect(chosen).toEqual([]);
    activeDom.host.findAllByClass('nc-sanctuary-card')[0]!.focus();
    expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(true);
    expect(chosen).toEqual(['kindle']);
    chosen.length = 0;
    modal.update(null);
    earlierHigherBackdrop.style!.zIndex = '120';

    // 2. Hiding higher dialog via style.display='none' or aria-hidden='true' unblocks modal;
    //    getComputedStyle must NEVER be called with Document; stub closest() returning undefined works cleanly
    earlierHigherBackdrop.style!.display = 'none';
    const stubOpener = activeDom.doc.createElement('button');
    (stubOpener as unknown as { closest: (s: string) => unknown }).closest = () => undefined;
    activeDom.host.appendChild(stubOpener);
    stubOpener.focus();
    const stubFocusBefore = stubOpener.focusCount;

    modal.update(makeSanctuaryPrompt({ floorHostility: 14 }));
    expect(activeDom.doc.activeElement).toBe(activeDom.host.findAllByClass('nc-sanctuary-card')[0]);
    expect(activeDom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' }).defaultPrevented).toBe(true);
    expect(chosen).toEqual(['meditate']);

    // Closing restores focus to stubOpener even with document.hidden === true & closest() === undefined
    modal.update(null);
    expect(stubOpener.focusCount).toBe(stubFocusBefore + 1);

    // Hidden opener via visibility:hidden must NOT receive restored focus
    modal.update(makeSanctuaryPrompt({ floorHostility: 15 }));
    const focusBeforeVisHide = stubOpener.focusCount;
    stubOpener.style!.visibility = 'hidden';
    modal.update(null);
    expect(stubOpener.focusCount).toBe(focusBeforeVisHide);
    expect(computedStyleCalls.some((c) => c === activeDom!.doc)).toBe(false);
    modal.destroy();

    // 3. External portal dialog compared in root z-index context (container z=10 < portal z=20 blocks; container z=100 > portal z=60 does NOT block)
    activeDom.host.style!.zIndex = '10';
    const portalBackdrop = activeDom.doc.createElement('div');
    portalBackdrop.style!.zIndex = '20';
    const portalDialog = activeDom.doc.createElement('section');
    portalDialog.setAttribute('role', 'dialog');
    const portalBtn = activeDom.doc.createElement('button');
    portalDialog.appendChild(portalBtn);
    portalBackdrop.appendChild(portalDialog);
    bodyEl.appendChild(portalBackdrop);

    const modalPortal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (c) => chosen.push(c),
    });
    activeDom.host.findByClass('nc-sanctuary-backdrop')!.style!.zIndex = '56';
    portalBtn.focus();
    modalPortal.update(makeSanctuaryPrompt({ floorHostility: 16 }));
    expect(activeDom.doc.activeElement).toBe(portalBtn);
    expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(false);
    modalPortal.destroy();

    activeDom.host.style!.zIndex = '100';
    portalBackdrop.style!.zIndex = '60';
    const modalAbovePortal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (c) => chosen.push(c),
    });
    activeDom.host.findByClass('nc-sanctuary-backdrop')!.style!.zIndex = '56';
    portalBtn.focus();
    modalAbovePortal.update(makeSanctuaryPrompt({ floorHostility: 17 }));
    expect(activeDom.doc.activeElement).toBe(activeDom.host.findAllByClass('nc-sanctuary-card')[0]);
    expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(true);
    expect(chosen).toEqual(['meditate', 'kindle']);

    // Guard missing window.removeEventListener in destroy()
    delete activeDom.winObj.removeEventListener;
    expect(() => modalAbovePortal.destroy()).not.toThrow();
  });

  it('eliteTrialModal respects z-index stacking, external portal root z-index, aria-hidden/display:none/visibility:hidden, <html> termination (doc.hidden), and undefined closest()', () => {
    activeDom = installFakeDom();
    const { bodyEl, computedStyleCalls } = wireRealBrowserChain(activeDom);
    const chosen: EliteTrialChoice[] = [];

    // 1. Earlier-mounted higher-z dialog (z=120 > z=70) blocks eliteTrialModal EVEN when document.hidden === true
    const earlierHigherBackdrop = activeDom.doc.createElement('div');
    earlierHigherBackdrop.style!.zIndex = '120';
    const earlierHigherDialog = activeDom.doc.createElement('section');
    earlierHigherDialog.setAttribute('role', 'dialog');
    const earlierHigherBtn = activeDom.doc.createElement('button');
    earlierHigherDialog.appendChild(earlierHigherBtn);
    earlierHigherBackdrop.appendChild(earlierHigherDialog);
    activeDom.host.appendChild(earlierHigherBackdrop);

    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (c) => chosen.push(c),
    });
    const trialBackdrop = activeDom.host.findByClass('nc-elite-trial-backdrop')!;
    trialBackdrop.style!.zIndex = '70';

    earlierHigherBtn.focus();
    const higherFocusStart = earlierHigherBtn.focusCount;
    modal.update(makeEliteTrial());
    expect(activeDom.doc.activeElement).toBe(earlierHigherBtn);
    expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(false);
    expect(chosen).toEqual([]);

    modal.update(makeEliteTrial({ floorHostility: 22 }));
    expect(activeDom.doc.activeElement).toBe(earlierHigherBtn);
    modal.update(null);
    expect(activeDom.doc.activeElement).toBe(earlierHigherBtn);
    expect(earlierHigherBtn.focusCount).toBe(higherFocusStart);

    // 1b. In-container equal-z earlier dialog yields keyboard input while focused (allowSameZEarlierActive)
    earlierHigherBackdrop.style!.zIndex = '70';
    modal.update(makeEliteTrial({ floorHostility: 18 }));
    earlierHigherBtn.focus();
    expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(false);
    expect(chosen).toEqual([]);
    activeDom.host.findByClass('nc-elite-trial-option--accept')!.focus();
    expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(true);
    expect(chosen).toEqual(['accept']);
    chosen.length = 0;
    modal.update(null);
    earlierHigherBackdrop.style!.zIndex = '120';

    // 2. aria-hidden='true' on earlier higher dialog unblocks modal; later LOWER-z dialog (20 < 70) does NOT block
    earlierHigherBackdrop.setAttribute('aria-hidden', 'true');
    const laterLowerBackdrop = activeDom.doc.createElement('div');
    laterLowerBackdrop.style!.zIndex = '20';
    const laterLowerDialog = activeDom.doc.createElement('section');
    laterLowerDialog.setAttribute('role', 'dialog');
    laterLowerBackdrop.appendChild(laterLowerDialog);
    activeDom.host.appendChild(laterLowerBackdrop);

    const stubOpener = activeDom.doc.createElement('button');
    (stubOpener as unknown as { closest: (s: string) => unknown }).closest = () => undefined;
    activeDom.host.appendChild(stubOpener);
    stubOpener.focus();
    const stubFocusBefore = stubOpener.focusCount;

    modal.update(makeEliteTrial({ floorHostility: 14 }));
    expect(activeDom.doc.activeElement).toBe(activeDom.host.findByClass('nc-elite-trial-option--accept'));
    expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(true);
    expect(chosen).toEqual(['accept']);

    modal.update(null);
    expect(stubOpener.focusCount).toBe(stubFocusBefore + 1);
    expect(computedStyleCalls.some((c) => c === activeDom!.doc)).toBe(false);
    modal.destroy();

    // 3. External portal root z-index comparison + equal-z earlier active dialog yielding while open
    activeDom.host.style!.zIndex = '10';
    const portalBackdrop = activeDom.doc.createElement('div');
    portalBackdrop.style!.zIndex = '20';
    const portalDialog = activeDom.doc.createElement('section');
    portalDialog.setAttribute('role', 'dialog');
    const portalBtn = activeDom.doc.createElement('button');
    portalDialog.appendChild(portalBtn);
    portalBackdrop.appendChild(portalDialog);
    bodyEl.appendChild(portalBackdrop);

    const modalPortal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (c) => chosen.push(c),
    });
    activeDom.host.findByClass('nc-elite-trial-backdrop')!.style!.zIndex = '56';
    portalBtn.focus();
    modalPortal.update(makeEliteTrial({ floorHostility: 15 }));
    expect(activeDom.doc.activeElement).toBe(portalBtn);
    expect(activeDom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' }).defaultPrevented).toBe(false);
    modalPortal.destroy();

    activeDom.host.style!.zIndex = '100';
    portalBackdrop.style!.zIndex = '60';
    const modalAbovePortal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (c) => chosen.push(c),
    });
    activeDom.host.findByClass('nc-elite-trial-backdrop')!.style!.zIndex = '56';
    portalBtn.focus();
    modalAbovePortal.update(makeEliteTrial({ floorHostility: 16 }));
    expect(activeDom.doc.activeElement).toBe(activeDom.host.findByClass('nc-elite-trial-option--accept'));
    expect(activeDom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' }).defaultPrevented).toBe(true);
    expect(chosen).toEqual(['accept', 'leave']);

    // Guard missing window.removeEventListener in destroy()
    delete activeDom.winObj.removeEventListener;
    expect(() => modalAbovePortal.destroy()).not.toThrow();
  });
});

// =============================================================================
// 4. [Top Visual #4][P1] pactReplaceModal.ts primary action CTA on slot cards
// =============================================================================

describe('R69-B6C Fix 4: pactReplaceModal.ts clear primary action CTA on slot cards with WCAG AA contrast', () => {
  it('renders clear aligned .nc-pact-replace-slot-cta on every slot card (locked, selectable, recommended, and 4th slot without phantom [4]), supports nested CTA clicks & styleless stubs, and passes WCAG AA >= 4.5:1', () => {
    activeDom = installFakeDom();
    const onSelectSlot = vi.fn();
    const modal = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot,
      onCancel: vi.fn(),
    });

    try {
      // Standard 3/3 request (slot 0 locked, slot 1 selectable, slot 2 recommended)
      modal.open(makePactRequest());
      const slotButtons = activeDom.host.findAllByClass('nc-pact-replace-slot');
      expect(slotButtons).toHaveLength(3);

      const cta0 = slotButtons[0]!.findByClass('nc-pact-replace-slot-cta');
      const cta1 = slotButtons[1]!.findByClass('nc-pact-replace-slot-cta');
      const cta2 = slotButtons[2]!.findByClass('nc-pact-replace-slot-cta');

      expect(cta0, 'Locked slot must render clear footer cue').not.toBeNull();
      expect(cta1, 'Selectable bench slot must render clear primary CTA').not.toBeNull();
      expect(cta2, 'Recommended slot must render highlighted primary CTA').not.toBeNull();

      expect(cta0!.hasToken('nc-pact-replace-slot-cta--locked')).toBe(true);
      expect(cta0!.textContent).toBe('主战锁定 · 请选其他席位');
      expect(cta1!.hasToken('nc-pact-replace-slot-cta--selectable')).toBe(true);
      expect(cta1!.textContent).toBe('按 [2] 或点击确认替换');
      expect(cta2!.hasToken('nc-pact-replace-slot-cta--recommended')).toBe(true);
      expect(cta2!.textContent).toBe('▸ 按 [3] 或点击确认替换');

      // All 3 CTA bars pin to the bottom baseline via marginTop: auto & meet >= 12px font floor
      for (const cta of [cta0!, cta1!, cta2!]) {
        expect(cta.style?.marginTop).toBe('auto');
        expect(cta.style?.fontSize).toBe('var(--nc-fs-xs)');
        expect(cta.style?.background).toBe('var(--nc-ink-deep)');
        assertCleanPlayerCopy(cta.textContent, 'pactReplaceModal slot CTA');
      }
      expect(cta0!.style?.color).toBe('var(--nc-text-secondary)');
      expect(cta1!.style?.color).toBe('var(--nc-jade-bright)');
      expect(cta2!.style?.color).toBe('var(--nc-amber-bright)');

      // Clicking nested CTA element bubbles and selects that exact slot
      cta1!.click();
      expect(onSelectSlot).toHaveBeenCalledTimes(1);
      expect(onSelectSlot).toHaveBeenLastCalledWith(0, 1);

      // 4-slot array: slots 1..3 show [1]/[2]/[3] CTAs; 4th slot shows click CTA with ZERO phantom [4]
      const fourthSlot: PactReplaceSlotOption = {
        slotIndex: 3,
        unit: makeUnit({ speciesId: 'seal_stele', name: '碑印兽', clan: 'seal', element: 'earth', row: 'back' }),
        isLivingActive: false,
        isRecommended: false,
      };
      modal.open(
        makePactRequest({
          slots: [
            { ...makePactSlots()[0]!, isLivingActive: false },
            makePactSlots()[1]!,
            makePactSlots()[2]!,
            fourthSlot,
          ],
        }),
      );
      const fourSlots = activeDom.host.findAllByClass('nc-pact-replace-slot');
      expect(fourSlots).toHaveLength(4);
      expect(fourSlots[0]!.findByClass('nc-pact-replace-slot-cta')?.textContent).toBe('按 [1] 或点击确认替换');
      expect(fourSlots[1]!.findByClass('nc-pact-replace-slot-cta')?.textContent).toBe('按 [2] 或点击确认替换');
      expect(fourSlots[2]!.findByClass('nc-pact-replace-slot-cta')?.textContent).toBe('▸ 按 [3] 或点击确认替换');
      expect(fourSlots[3]!.findByClass('nc-pact-replace-slot-cta')?.textContent).toBe('点击卡片确认替换');
      expect(fourSlots[3]!.findByClass('nc-pact-replace-slot-cta')?.title).toBe('点击卡片立即替换');
      expect(activeDom.host.textContent).not.toContain('[4]');

      // 4th slot when recommended: preserves no phantom [4], highlights recommended CTA & exposes [Enter]/[P] tooltip
      modal.open(
        makePactRequest({
          recommendedSlotIndex: 3,
          slots: [
            { ...makePactSlots()[0]!, isLivingActive: false, isRecommended: false },
            { ...makePactSlots()[1]!, isRecommended: false },
            { ...makePactSlots()[2]!, isRecommended: false },
            { ...fourthSlot, isRecommended: true },
          ],
        }),
      );
      const recFourCta = activeDom.host.findAllByClass('nc-pact-replace-slot')[3]!.findByClass('nc-pact-replace-slot-cta')!;
      expect(recFourCta.textContent).toBe('▸ 点击卡片确认替换');
      expect(recFourCta.title).toBe('推荐替换席位：按 [Enter]、[P] 或点击卡片立即替换');
      expect(activeDom.host.textContent).not.toContain('[4]');
    } finally {
      modal.destroy();
    }

    // Verify real WCAG 2.1 AA contrast ratios (>= 4.5:1 text, >= 3.0:1 borders) from styles.css tokens
    const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    const inkDeep = resolveCssHexVar(css, '--nc-ink-deep');
    const amberBright = resolveCssHexVar(css, '--nc-amber-bright');
    const amberPrimary = resolveCssHexVar(css, '--nc-amber-primary');
    const jadeBright = resolveCssHexVar(css, '--nc-jade-bright');
    const allyTeal = resolveCssHexVar(css, '--nc-ally-teal');
    const textSecondary = resolveCssHexVar(css, '--nc-text-secondary');
    const borderStrong = resolveCssHexVar(css, '--nc-border-strong');

    expect(contrastRatio(amberBright, inkDeep)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(jadeBright, inkDeep)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(textSecondary, inkDeep)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(amberPrimary, inkDeep)).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio(allyTeal, inkDeep)).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio(borderStrong, inkDeep)).toBeGreaterThanOrEqual(3.0);
  });

  it('renders pactReplaceModal slot CTA safely on minimal styleless DOM stubs', () => {
    activeDom = installFakeDom({ omitStyle: true });
    const modal = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
    });
    try {
      expect(() => modal.open(makePactRequest())).not.toThrow();
      expect(activeDom.host.findAllByClass('nc-pact-replace-slot-cta')).toHaveLength(3);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 5. Hard Redlines Across All Modified Files
// =============================================================================

describe('R69-B6C Hard Redlines', () => {
  it('enforces zero any, @ts-ignore, eslint-disable, #000/#FFF, forbidden terms, Math.random, or JSON.stringify across all 5 owned UI files', () => {
    const root = path.resolve(__dirname, '..');
    const files = [
      'src/ui/baseCampOverlay.ts',
      'src/ui/shrineOfferModal.ts',
      'src/ui/sanctuaryModal.ts',
      'src/ui/eliteTrialModal.ts',
      'src/ui/pactReplaceModal.ts',
    ] as const;

    for (const rel of files) {
      const src = fs.readFileSync(path.resolve(root, rel), 'utf8');
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
      expect(src, `explicit any in ${rel}`).not.toMatch(/:\s*any\b|\bas\s+any\b/);
      expect(src, `@ts-ignore in ${rel}`).not.toContain('@ts-ignore');
      expect(src, `eslint-disable in ${rel}`).not.toContain('eslint-disable');
      expect(src, `pure black #000 in ${rel}`).not.toMatch(/#000(?:000)?\b/i);
      expect(src, `pure white #FFF in ${rel}`).not.toMatch(/#FFF(?:FFF)?\b/i);
      expect(src, `Math.random in ${rel}`).not.toContain('Math.' + 'random');
      expect(src, `JSON.stringify in ${rel}`).not.toContain('JSON.stringify');
    }
  });
});
