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
import {
  mountEliteTrialModal,
  type EliteTrialModalView,
} from '../src/ui/eliteTrialModal';
import { mountSanctuaryModal } from '../src/ui/sanctuaryModal';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import { mountVaultOfferModal } from '../src/ui/vaultOfferModal';
import type {
  CodexView,
  SanctuaryPromptView,
  SettlementView,
  ShrineOfferView,
  VaultPromptView,
} from '../src/ui/viewModel';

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

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (selector === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') return cur;
      if (selector === '[hidden]' && cur.hidden) return cur;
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
      let stoppedImmediate = false;
      const ev: SyntheticKeyEvent = {
        key: init.key,
        code: init.code ?? init.key,
        shiftKey: init.shiftKey ?? false,
        ctrlKey: init.ctrlKey ?? false,
        metaKey: init.metaKey ?? false,
        altKey: init.altKey ?? false,
        repeat: init.repeat ?? false,
        isComposing: init.isComposing ?? false,
        target: init.target ?? (doc.activeElement as unknown as EventTarget | null) ?? null,
        defaultPrevented: init.defaultPrevented ?? false,
        propagationStopped: false,
        immediatePropagationStopped: false,
        preventDefault() {
          ev.defaultPrevented = true;
        },
        stopPropagation() {
          ev.propagationStopped = true;
        },
        stopImmediatePropagation() {
          stoppedImmediate = true;
          ev.immediatePropagationStopped = true;
        },
      };
      for (const l of [...winListeners]) {
        if (l.type !== 'keydown') continue;
        l.fn(ev);
        if (stoppedImmediate) break;
      }
      return ev;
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

// =============================================================================
// Fixture Builders
// =============================================================================

function createBaseCampFixture(): BaseCampView {
  return {
    codexBoundCount: 6,
    codexTotalSpecies: 48,
    globalBonusPct: 1.2,
    globalBonusSummary: '已结契 6/48，全员属性 +1.2%',
    runsAttempted: 2,
    runsCompleted: 0,
    bestFloor: 3,
    maxPartySize: 3,
    defaultStarterIds: ['echo_eave', 'corrode_moss'],
    selectedStarterIds: ['echo_eave', 'corrode_moss'],
    unlockedCount: 3,
    lockedCount: 1,
    starters: [
      {
        speciesId: 'echo_eave',
        name: '檐鸣兽',
        clan: 'echo',
        element: 'water',
        rarity: 'common',
        roleLabel: '控场',
        habitatLabel: '第 1 层',
        minFloor: 1,
        maxHp: 40,
        atk: 11,
        def: 8,
        spd: 12,
        state: 'selected',
        selectedSlotNumber: 1,
        unlockConditionLabel: '初始解锁',
        unlockProgressLabel: null,
        unlockedJustNow: false,
        discovered: true,
      },
      {
        speciesId: 'corrode_moss',
        name: '蚀苔兽',
        clan: 'corrode',
        element: 'wood',
        rarity: 'common',
        roleLabel: '减益',
        habitatLabel: '第 1 层',
        minFloor: 1,
        maxHp: 44,
        atk: 10,
        def: 9,
        spd: 9,
        state: 'selected',
        selectedSlotNumber: 2,
        unlockConditionLabel: '初始解锁',
        unlockProgressLabel: null,
        unlockedJustNow: false,
        discovered: true,
      },
      {
        speciesId: 'ember_candle',
        name: '残烛兽',
        clan: 'ember',
        element: 'fire',
        rarity: 'common',
        roleLabel: '强攻',
        habitatLabel: '第 1 层',
        minFloor: 1,
        maxHp: 38,
        atk: 13,
        def: 7,
        spd: 11,
        state: 'unlocked',
        selectedSlotNumber: null,
        unlockConditionLabel: '初始解锁',
        unlockProgressLabel: null,
        unlockedJustNow: false,
        discovered: true,
      },
      {
        speciesId: 'seal_stele',
        name: '刻碑兽',
        clan: 'seal',
        element: 'earth',
        rarity: 'rare',
        roleLabel: '承伤',
        habitatLabel: '第 3 层',
        minFloor: 3,
        maxHp: 56,
        atk: 9,
        def: 14,
        spd: 6,
        state: 'locked',
        selectedSlotNumber: null,
        unlockConditionLabel: '抵达第 4 层后解锁',
        unlockProgressLabel: '3/4',
        unlockedJustNow: false,
        discovered: true,
      },
    ],
    lastRun: null,
    selectedDifficultyId: 'standard',
    difficultyOptions: [
      {
        id: 'standard',
        name: '常规夜行',
        description: '标准五层夜墟试炼',
        badgeLabel: '常规',
        unlocked: true,
        selected: true,
        conditionLabel: '初始解锁',
        progressLabel: null,
      },
      {
        id: 'ashen',
        name: '灰烬深夜',
        description: '敌阵强化，高阶奖励',
        badgeLabel: '灰烬',
        unlocked: false,
        selected: false,
        conditionLabel: '通关常规夜行后解锁',
        progressLabel: '0/1',
      },
    ],
    selectedStartingRelicId: null,
    startingRelicOptions: [
      {
        id: 'ember_lantern',
        name: '余烬提灯',
        upside: '开局全队护盾 +4',
        downside: '首回合速度 -1',
        unlocked: true,
        selected: false,
        conditionLabel: '初始解锁',
        progressLabel: null,
      },
      {
        id: 'seal_mirror',
        name: '古印铜镜',
        upside: '结契率 +8%',
        downside: '初始气血 -6%',
        unlocked: false,
        selected: false,
        conditionLabel: '累计结契 10 只夜兽后解锁',
        progressLabel: '6/10',
      },
    ],
    chronicle: null,
  };
}

function createAltarFixture(): AltarOfferModalView {
  return {
    altarId: 'altar_f2_1',
    floor: 2,
    kind: 'charge_pact',
    hpCostPct: 15,
    livingCount: 2,
    totalHpSacrificed: 12,
    anyClampedToOneHp: false,
    memberPreviews: [
      { name: '檐鸣兽', currentHp: 40, maxHp: 40, hpLoss: 6, hpAfter: 34 },
      { name: '蚀苔兽', currentHp: 40, maxHp: 40, hpLoss: 6, hpAfter: 34 },
    ],
    blessingHeadline: '本局开战全队充能 +1',
    blessingDetail: '后续每场战斗开局全队立即获得 1 点充能。',
  };
}

function createEliteTrialFixture(): EliteTrialModalView {
  return {
    eliteTrialId: 'trial_f3_1',
    floor: 3,
    kind: 'echo_duel',
    rewardKind: 'rare_relic',
    floorHostility: 18,
    enemyPreviewNames: ['幽铃兽', '刻碑兽'],
  };
}

function createChronicleFixture(): MetaChronicleSummary {
  return summarizeMetaChronicle(createDefaultMetaProgress(CONTENT_PACK), CONTENT_PACK);
}

function createSanctuaryFixture(): SanctuaryPromptView {
  return {
    sanctuaryId: 'sanctuary_audio_1',
    floor: 2,
    floorHostility: 18,
    livingCount: 2,
    faintedCount: 1,
    partyCount: 3,
    kindleLivingHealPct: 45,
    kindleRevivePct: 35,
    kindleHostilityDelta: 10,
    kindleTotalHeal: 48,
    meditateHostilityRelief: 15,
    meditateActualHostilityDelta: -15,
    meditateLivingHealPct: 15,
    meditateTotalHeal: 16,
    meditateChargeGain: 1,
  };
}

function createVaultFixture(): VaultPromptView {
  return {
    vaultId: 'vault_audio_1',
    floor: 2,
    floorHostility: 12,
    plunderHostilityAfter: 24,
    alertRadius: 4,
    nearbyAlertableCount: 2,
    hasUnownedHighTierRelic: true,
    hasUnownedUncommonRelic: true,
    hasUnownedCommonRelic: true,
    plunderFallbackTotalHeal: 24,
    skimFallbackHeal: 12,
  };
}

function createShrineFixture(): ShrineOfferView {
  return {
    shrineId: 'shrine_audio_1',
    source: 'shrine',
    options: [
      {
        id: 'relic_a',
        name: '寒泉玉佩',
        category: 'combat',
        upside: '全队攻势 +10%',
        downside: '敌意 +3',
        charges: null,
        active: true,
      },
      {
        id: 'relic_b',
        name: '古铜铎',
        category: 'dungeon',
        upside: '视野 +1 格',
        downside: '初始气血 -4%',
        charges: null,
        active: true,
      },
    ],
  };
}

function createSettlementFixture(): SettlementView {
  return {
    outcome: 'defeat',
    floorReached: 3,
    maxFloor: 5,
    turnsElapsed: 42,
    battlesWon: 5,
    pactsSucceeded: 2,
    pactsAttempted: 3,
    newlyBoundSpecies: ['檐鸣兽'],
    relicsCollected: 2,
    codexBoundCount: 7,
    previousCodexBoundCount: 6,
    codexDiscoveredCount: 10,
    codexTotalSpecies: 48,
    nextRunBonusPct: 1.4,
    nextRunBonusLabel: '+1.4%',
    runBonusDeltaLabel: '+0.2%',
  };
}

function createCodexFixture(): CodexView {
  return {
    totalSpecies: 48,
    discoveredCount: 10,
    boundSpeciesCount: 7,
    completionPct: 15,
    globalBonusSummary: '已结契 7/48，全员属性 +1.4%',
    globalBonusPct: 1.4,
    nextTarget: null,
    entries: [],
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// 1. BaseCampOverlay onUiSound callbacks
// =============================================================================

describe('BaseCampOverlay onUiSound callbacks', () => {
  it('fires onUiSound("focus") when availability or clan filter changes and suppresses no-op repeat clicks', () => {
    activeDom = installFakeDom();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const overlay = mountBaseCampOverlay(activeDom.host as unknown as HTMLElement, {
      onUiSound,
    });

    try {
      overlay.update(createBaseCampFixture(), { reducedMotion: true });

      const availBtn = (val: string) =>
        activeDom!.host.findAll(
          (el) => el.dataset.filterKind === 'availability' && el.dataset.filterValue === val,
        )[0]!;
      const clanBtn = (val: string) =>
        activeDom!.host.findAll(
          (el) => el.dataset.filterKind === 'clan' && el.dataset.filterValue === val,
        )[0]!;

      // Clicking already-active default filters ('all' availability & 'all' clan) -> no-op, 0 sounds
      availBtn('all').click();
      clanBtn('all').click();
      expect(onUiSound).not.toHaveBeenCalled();

      // Switch availability 'all' -> 'unlocked' -> fires once
      availBtn('unlocked').click();
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // Re-clicking 'unlocked' -> no-op
      availBtn('unlocked').click();
      expect(onUiSound).toHaveBeenCalledTimes(1);

      // Switch availability 'unlocked' -> 'locked' -> fires once
      availBtn('locked').click();
      expect(onUiSound).toHaveBeenCalledTimes(2);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // Switch clan 'all' -> 'corrode' -> fires once
      clanBtn('corrode').click();
      expect(onUiSound).toHaveBeenCalledTimes(3);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // Re-clicking 'corrode' -> no-op
      clanBtn('corrode').click();
      expect(onUiSound).toHaveBeenCalledTimes(3);

      // Switch clan 'corrode' -> 'seal' -> 'echo' -> 'ember' -> 'all'
      clanBtn('seal').click();
      clanBtn('echo').click();
      clanBtn('ember').click();
      clanBtn('all').click();
      expect(onUiSound).toHaveBeenCalledTimes(7);
      expect(onUiSound.mock.calls.every(([v]) => v === 'focus')).toBe(true);
    } finally {
      overlay.destroy();
    }
  });

  it('fires onUiSound("focus") when clicking locked difficulty or locked relic chips, and never double-fires on unlocked clicks', () => {
    activeDom = installFakeDom();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const onSelectDifficulty = vi.fn();
    const onSelectStartingRelic = vi.fn();
    const onToggleStarter = vi.fn();
    const onPromoteLead = vi.fn();
    const onResetDefaultSquad = vi.fn();
    const onStartRun = vi.fn();
    const onOpenCodex = vi.fn();
    const onOpenChronicle = vi.fn();

    const overlay = mountBaseCampOverlay(activeDom.host as unknown as HTMLElement, {
      onUiSound,
      onSelectDifficulty,
      onSelectStartingRelic,
      onToggleStarter,
      onPromoteLead,
      onResetDefaultSquad,
      onStartRun,
      onOpenCodex,
      onOpenChronicle,
    });

    try {
      overlay.update(createBaseCampFixture(), { reducedMotion: true });

      const lockedDiffBtn = activeDom.host.findAll((el) => el.dataset.difficultyId === 'ashen')[0]!;
      const unlockedDiffBtn = activeDom.host.findAll((el) => el.dataset.difficultyId === 'standard')[0]!;
      const lockedRelicBtn = activeDom.host.findAll((el) => el.dataset.relicId === 'seal_mirror')[0]!;
      const unlockedRelicBtn = activeDom.host.findAll((el) => el.dataset.relicId === 'ember_lantern')[0]!;
      const noneRelicBtn = activeDom.host.findAll((el) => el.dataset.relicId === '')[0]!;
      const detailEl = activeDom.host.findByClass('nc-basecamp-loadout-detail')!;

      // Hover/focus on locked chip inspects detail without firing onUiSound
      lockedDiffBtn.dispatchEvent({ type: 'mouseenter' });
      lockedRelicBtn.dispatchEvent({ type: 'mouseenter' });
      expect(onUiSound).not.toHaveBeenCalled();

      // Clicking locked difficulty pins detail & fires 'focus', does NOT call onSelectDifficulty
      lockedDiffBtn.click();
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');
      expect(onSelectDifficulty).not.toHaveBeenCalled();
      expect(detailEl.classList.contains('nc-basecamp-loadout-detail--locked')).toBe(true);
      expect(detailEl.textContent).toContain('未解锁');
      expect(detailEl.textContent).toContain('灰烬深夜');

      // Clicking locked relic pins detail & fires 'focus', does NOT call onSelectStartingRelic
      lockedRelicBtn.click();
      expect(onUiSound).toHaveBeenCalledTimes(2);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');
      expect(onSelectStartingRelic).not.toHaveBeenCalled();
      expect(detailEl.classList.contains('nc-basecamp-loadout-detail--locked')).toBe(true);
      expect(detailEl.textContent).toContain('古印铜镜');

      // Unlocked clicks MUST NOT trigger extra onUiSound (caller handlers own their sounds)
      onUiSound.mockClear();
      unlockedDiffBtn.click();
      expect(onSelectDifficulty).toHaveBeenCalledWith('standard');

      unlockedRelicBtn.click();
      expect(onSelectStartingRelic).toHaveBeenCalledWith('ember_lantern');

      noneRelicBtn.click();
      expect(onSelectStartingRelic).toHaveBeenCalledWith(null);

      const unlockedStarterBtn = activeDom.host.findAll(
        (el) => el.tagName === 'BUTTON' && el.dataset.speciesId === 'ember_candle',
      )[0]!;
      unlockedStarterBtn.click();
      expect(onToggleStarter).toHaveBeenCalledWith('ember_candle');

      const promoteBtn = activeDom.host.findByClass('nc-basecamp-promote-btn')!;
      promoteBtn.click();
      expect(onPromoteLead).toHaveBeenCalledWith('corrode_moss');

      activeDom.host.findByClass('nc-basecamp-reset-btn')!.click();
      expect(onResetDefaultSquad).toHaveBeenCalledTimes(1);

      activeDom.host.findByClass('nc-basecamp-start-btn')!.click();
      expect(onStartRun).toHaveBeenCalledTimes(1);

      activeDom.host.findByClass('nc-basecamp-codex-btn')!.click();
      expect(onOpenCodex).toHaveBeenCalledTimes(1);

      activeDom.host.findByClass('nc-basecamp-chronicle-btn')!.click();
      expect(onOpenChronicle).toHaveBeenCalledTimes(1);

      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      overlay.destroy();
    }
  });

  it('remains 100% safe when onUiSound (or all handlers) is omitted', () => {
    activeDom = installFakeDom();
    const overlay = mountBaseCampOverlay(activeDom.host as unknown as HTMLElement);

    try {
      overlay.update(createBaseCampFixture(), { reducedMotion: true });
      const lockedAvail = activeDom.host.findAll(
        (el) => el.dataset.filterKind === 'availability' && el.dataset.filterValue === 'locked',
      )[0]!;
      const corrodeClan = activeDom.host.findAll(
        (el) => el.dataset.filterKind === 'clan' && el.dataset.filterValue === 'corrode',
      )[0]!;
      const lockedDiff = activeDom.host.findAll((el) => el.dataset.difficultyId === 'ashen')[0]!;
      const lockedRelic = activeDom.host.findAll((el) => el.dataset.relicId === 'seal_mirror')[0]!;

      expect(() => {
        lockedAvail.click();
        corrodeClan.click();
        lockedDiff.click();
        lockedRelic.click();
      }).not.toThrow();
    } finally {
      overlay.destroy();
    }
  });
});

// =============================================================================
// 2. AltarOfferModal onUiSound callbacks
// =============================================================================

describe('AltarOfferModal onUiSound callbacks', () => {
  it('fires onUiSound("focus") on arrow-key navigation across modal buttons without double-firing on choices', () => {
    activeDom = installFakeDom();
    const onChoose = vi.fn();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose,
      onUiSound,
    });

    try {
      // Closed modal: arrow keys do nothing
      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
      expect(onUiSound).not.toHaveBeenCalled();

      modal.update(createAltarFixture());
      const optionBtns = activeDom.host.findAllByClass('nc-altar-option');
      const leaveBtn = activeDom.host.findByClass('nc-altar-leave-btn')!;
      expect(optionBtns).toHaveLength(2);
      expect(activeDom.doc.activeElement).toBe(optionBtns[0]);
      expect(onUiSound).not.toHaveBeenCalled();

      // ArrowRight -> moves to option 2
      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
      expect(activeDom.doc.activeElement).toBe(optionBtns[1]);
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // ArrowDown -> moves to footer leave button
      activeDom.dispatchWindowKeyDown({ key: 'ArrowDown', code: 'ArrowDown' });
      expect(activeDom.doc.activeElement).toBe(leaveBtn);
      expect(onUiSound).toHaveBeenCalledTimes(2);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // ArrowLeft -> moves back to option 2
      activeDom.dispatchWindowKeyDown({ key: 'ArrowLeft', code: 'ArrowLeft' });
      expect(activeDom.doc.activeElement).toBe(optionBtns[1]);
      expect(onUiSound).toHaveBeenCalledTimes(3);

      // ArrowUp -> moves back to option 1
      activeDom.dispatchWindowKeyDown({ key: 'ArrowUp', code: 'ArrowUp' });
      expect(activeDom.doc.activeElement).toBe(optionBtns[0]);
      expect(onUiSound).toHaveBeenCalledTimes(4);
      expect(onUiSound.mock.calls.every(([v]) => v === 'focus')).toBe(true);

      // Single focusable already focused -> does not fire extra focus sound
      optionBtns[0]!.disabled = true;
      optionBtns[1]!.disabled = true;
      leaveBtn.focus();
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
      expect(onUiSound).not.toHaveBeenCalled();

      // Re-enable options & verify Digit1/Digit2/Escape/clicks do NOT trigger extra onUiSound
      optionBtns[0]!.disabled = false;
      optionBtns[1]!.disabled = false;
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
      activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      optionBtns[0]!.click();
      leaveBtn.click();
      expect(onChoose).toHaveBeenCalledTimes(4);
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      modal.destroy();
    }
  });

  it('remains 100% safe when onUiSound is omitted', () => {
    activeDom = installFakeDom();
    const onChoose = vi.fn();
    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose,
    });

    try {
      modal.update(createAltarFixture());
      expect(() => {
        activeDom!.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
        activeDom!.dispatchWindowKeyDown({ key: 'ArrowLeft', code: 'ArrowLeft' });
      }).not.toThrow();
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 3. EliteTrialModal onUiSound callbacks
// =============================================================================

describe('EliteTrialModal onUiSound callbacks', () => {
  it('fires onUiSound("focus") on arrow-key navigation across modal buttons without double-firing on choices', () => {
    activeDom = installFakeDom();
    const onChoose = vi.fn();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose,
      onUiSound,
    });

    try {
      // Closed modal: arrow keys do nothing
      activeDom.dispatchWindowKeyDown({ key: 'ArrowDown', code: 'ArrowDown' });
      expect(onUiSound).not.toHaveBeenCalled();

      modal.update(createEliteTrialFixture());
      const optionBtns = activeDom.host.findAllByClass('nc-elite-trial-option');
      const leaveBtn = activeDom.host.findByClass('nc-elite-trial-leave-btn')!;
      expect(optionBtns).toHaveLength(2);
      expect(activeDom.doc.activeElement).toBe(optionBtns[0]);
      expect(onUiSound).not.toHaveBeenCalled();

      // ArrowRight -> moves to leave card
      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
      expect(activeDom.doc.activeElement).toBe(optionBtns[1]);
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // ArrowDown -> moves to footer leave button
      activeDom.dispatchWindowKeyDown({ key: 'ArrowDown', code: 'ArrowDown' });
      expect(activeDom.doc.activeElement).toBe(leaveBtn);
      expect(onUiSound).toHaveBeenCalledTimes(2);

      // ArrowLeft -> moves to leave card
      activeDom.dispatchWindowKeyDown({ key: 'ArrowLeft', code: 'ArrowLeft' });
      expect(activeDom.doc.activeElement).toBe(optionBtns[1]);
      expect(onUiSound).toHaveBeenCalledTimes(3);

      // ArrowUp -> moves back to accept card
      activeDom.dispatchWindowKeyDown({ key: 'ArrowUp', code: 'ArrowUp' });
      expect(activeDom.doc.activeElement).toBe(optionBtns[0]);
      expect(onUiSound).toHaveBeenCalledTimes(4);
      expect(onUiSound.mock.calls.every(([v]) => v === 'focus')).toBe(true);

      // Single focusable already focused -> does not fire extra focus sound
      optionBtns[0]!.disabled = true;
      optionBtns[1]!.disabled = true;
      leaveBtn.focus();
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: 'ArrowLeft', code: 'ArrowLeft' });
      expect(onUiSound).not.toHaveBeenCalled();

      // Re-enable & confirm shortcuts/clicks do NOT double-fire onUiSound
      optionBtns[0]!.disabled = false;
      optionBtns[1]!.disabled = false;
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
      activeDom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' });
      optionBtns[0]!.click();
      leaveBtn.click();
      expect(onChoose).toHaveBeenCalledTimes(4);
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      modal.destroy();
    }
  });

  it('remains 100% safe when onUiSound is omitted', () => {
    activeDom = installFakeDom();
    const onChoose = vi.fn();
    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose,
    });

    try {
      modal.update(createEliteTrialFixture());
      expect(() => {
        activeDom!.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
        activeDom!.dispatchWindowKeyDown({ key: 'ArrowUp', code: 'ArrowUp' });
      }).not.toThrow();
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 4. ChronicleModal onUiSound callbacks
// =============================================================================

describe('ChronicleModal onUiSound callbacks', () => {
  it('fires onUiSound("focus") on empty/whitespace import and delegates non-empty imports without double-firing', () => {
    activeDom = installFakeDom();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const onExportBackup = vi.fn(() => ({ ok: true as const, code: 'NC1-TEST-CODE' }));
    const onImportBackup = vi.fn((code: string, mode: 'merge' | 'replace') => {
      if (code === 'NC1-BAD') {
        return { ok: false as const, reason: 'checksum_mismatch' };
      }
      return { ok: true as const, mode };
    });
    const onClose = vi.fn();

    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onExportBackup,
      onImportBackup,
      onClose,
      onUiSound,
    });

    try {
      const summary = createChronicleFixture();
      modal.open(summary, { isPreview: false });

      const backupInput = activeDom.host.findByClass('nc-chronicle-backup-input')!;
      const exportBtn = activeDom.host.findByClass('nc-chronicle-export-btn')!;
      const mergeBtn = activeDom.host.findByClass('nc-chronicle-import-merge-btn')!;
      const replaceBtn = activeDom.host.findByClass('nc-chronicle-import-replace-btn')!;
      const statusEl = activeDom.host.findByClass('nc-chronicle-backup-status')!;

      // Empty merge import -> error status + onUiSound('focus'), onImportBackup NOT called
      backupInput.value = '';
      mergeBtn.click();
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');
      expect(onImportBackup).not.toHaveBeenCalled();
      expect(statusEl.classList.contains('nc-chronicle-backup-status--error')).toBe(true);

      // Whitespace-only replace import -> error status + onUiSound('focus'), onImportBackup NOT called
      backupInput.value = '   \t\n  ';
      replaceBtn.click();
      expect(onUiSound).toHaveBeenCalledTimes(2);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');
      expect(onImportBackup).not.toHaveBeenCalled();

      // Non-empty valid import -> delegates to onImportBackup WITHOUT firing onUiSound
      onUiSound.mockClear();
      backupInput.value = 'NC1-VALID-CODE';
      mergeBtn.click();
      expect(onImportBackup).toHaveBeenCalledWith('NC1-VALID-CODE', 'merge');
      expect(onUiSound).not.toHaveBeenCalled();

      // Non-empty invalid import -> delegates to onImportBackup WITHOUT double-firing onUiSound
      backupInput.value = 'NC1-BAD';
      replaceBtn.click();
      expect(onImportBackup).toHaveBeenCalledWith('NC1-BAD', 'replace');
      expect(onUiSound).not.toHaveBeenCalled();

      // Export does not double-fire onUiSound
      exportBtn.click();
      expect(onExportBackup).toHaveBeenCalledTimes(1);
      expect(onUiSound).not.toHaveBeenCalled();

      // Preview mode blocks empty import silently (no sound)
      modal.update(summary, { isPreview: true });
      backupInput.value = '';
      mergeBtn.click();
      replaceBtn.click();
      expect(onUiSound).not.toHaveBeenCalled();

      // Close does not double-fire onUiSound
      modal.close();
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      modal.destroy();
    }
  });

  it('remains 100% safe when onUiSound is omitted', () => {
    activeDom = installFakeDom();
    const onImportBackup = vi.fn((_code: string, mode: 'merge' | 'replace') => ({
      ok: true as const,
      mode,
    }));
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onImportBackup,
    });

    try {
      modal.open(createChronicleFixture(), { isPreview: false });
      const mergeBtn = activeDom.host.findByClass('nc-chronicle-import-merge-btn')!;
      expect(() => {
        mergeBtn.click();
      }).not.toThrow();
      expect(onImportBackup).not.toHaveBeenCalled();
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 5. SanctuaryModal onUiSound callbacks
// =============================================================================

describe('SanctuaryModal onUiSound callbacks', () => {
  it('fires onUiSound("focus") on Tab/Shift+Tab (wrapping & non-wrapping) and Arrow navigation without double-firing on choices', () => {
    activeDom = installFakeDom();
    const onChoose = vi.fn();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const modal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose,
      onUiSound,
    });

    try {
      // Closed modal: Tab and Arrow keys stay silent
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
      expect(onUiSound).not.toHaveBeenCalled();

      modal.update(createSanctuaryFixture());
      const dialog = activeDom.host.findByClass('nc-sanctuary-modal')!;
      const cards = activeDom.host.findAllByClass('nc-sanctuary-card');
      const leaveBtn = activeDom.host.findByClass('nc-sanctuary-leave-btn')!;
      expect(cards).toHaveLength(2);
      expect(activeDom.doc.activeElement).toBe(cards[0]);
      expect(onUiSound).not.toHaveBeenCalled();

      // Non-wrapping forward Tab from cards[0] -> stops propagation (no preventDefault) & fires focus
      const nonWrapFwd = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(nonWrapFwd.defaultPrevented).toBe(false);
      expect(nonWrapFwd.propagationStopped).toBe(true);
      expect(nonWrapFwd.immediatePropagationStopped).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // Non-wrapping Shift+Tab from cards[1] -> stops propagation (no preventDefault) & fires focus
      cards[1]!.focus();
      const nonWrapBack = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(nonWrapBack.defaultPrevented).toBe(false);
      expect(nonWrapBack.propagationStopped).toBe(true);
      expect(nonWrapBack.immediatePropagationStopped).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(2);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // Wrapping Shift+Tab from cards[0] -> prevents default, focuses leaveBtn & fires focus
      cards[0]!.focus();
      const wrapBack = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(wrapBack.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(leaveBtn);
      expect(onUiSound).toHaveBeenCalledTimes(3);

      // Wrapping forward Tab from leaveBtn -> prevents default, focuses cards[0] & fires focus
      const wrapFwd = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(wrapFwd.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(cards[0]);
      expect(onUiSound).toHaveBeenCalledTimes(4);

      // ArrowRight / ArrowDown / ArrowLeft / ArrowUp traversal -> each fires focus
      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
      expect(activeDom.doc.activeElement).toBe(cards[1]);
      expect(onUiSound).toHaveBeenCalledTimes(5);

      activeDom.dispatchWindowKeyDown({ key: 'ArrowDown', code: 'ArrowDown' });
      expect(activeDom.doc.activeElement).toBe(leaveBtn);
      expect(onUiSound).toHaveBeenCalledTimes(6);

      activeDom.dispatchWindowKeyDown({ key: 'ArrowLeft', code: 'ArrowLeft' });
      expect(activeDom.doc.activeElement).toBe(cards[1]);
      expect(onUiSound).toHaveBeenCalledTimes(7);

      activeDom.dispatchWindowKeyDown({ key: 'ArrowUp', code: 'ArrowUp' });
      expect(activeDom.doc.activeElement).toBe(cards[0]);
      expect(onUiSound).toHaveBeenCalledTimes(8);
      expect(onUiSound.mock.calls.every(([v]) => v === 'focus')).toBe(true);

      // Single focusable already focused -> Tab, Shift+Tab, ArrowRight stay silent
      cards[0]!.disabled = true;
      cards[1]!.disabled = true;
      leaveBtn.focus();
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
      expect(onUiSound).not.toHaveBeenCalled();

      // Single focusable when focus starts on dialog -> moving into sole button DOES fire focus
      dialog.focus();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      dialog.focus();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(activeDom.doc.activeElement).toBe(leaveBtn);
      expect(onUiSound).toHaveBeenCalledTimes(2);

      // Zero focusables -> stays silent
      leaveBtn.disabled = true;
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
      expect(onUiSound).not.toHaveBeenCalled();

      // Re-enable & verify choice shortcuts/clicks NEVER double-fire onUiSound
      cards[0]!.disabled = false;
      cards[1]!.disabled = false;
      leaveBtn.disabled = false;
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
      activeDom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' });
      activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      cards[0]!.click();
      leaveBtn.click();
      expect(onChoose).toHaveBeenCalledTimes(5);
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      modal.destroy();
    }
  });

  it('stays silent and safe under higher dialog, defaultPrevented, IME isComposing/Process, omitted onUiSound, and undefined HTMLElement', () => {
    activeDom = installFakeDom();
    const onChoose = vi.fn();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const modal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose,
      onUiSound,
    });

    try {
      modal.update(createSanctuaryFixture());
      onUiSound.mockClear();

      // defaultPrevented & IME guards
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', defaultPrevented: true });
      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight', defaultPrevented: true });
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', isComposing: true });
      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight', isComposing: true });
      activeDom.dispatchWindowKeyDown({ key: 'Process', code: 'Tab' });
      activeDom.dispatchWindowKeyDown({ key: 'Process', code: 'ArrowRight' });
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', ctrlKey: true });
      expect(onUiSound).not.toHaveBeenCalled();

      // Higher visible dialog yields cleanly and stays silent
      const higherDialog = new FakeElement('section');
      higherDialog.setAttribute('role', 'dialog');
      activeDom.host.appendChild(higherDialog);
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      modal.destroy();
    }

    // Omitted onUiSound & undefined HTMLElement headless safety
    Reflect.deleteProperty(globalThis, 'HTMLElement');
    const bareModal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      bareModal.update(createSanctuaryFixture());
      expect(() => {
        activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
        activeDom!.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
      }).not.toThrow();
    } finally {
      bareModal.destroy();
    }
  });
});

// =============================================================================
// 6. VaultOfferModal onUiSound callbacks
// =============================================================================

describe('VaultOfferModal onUiSound callbacks', () => {
  it('fires onUiSound("focus") on Tab/Shift+Tab (wrapping & non-wrapping) and Arrow navigation without double-firing on choices', () => {
    activeDom = installFakeDom();
    const onChoose = vi.fn();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const modal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose,
      onUiSound,
    });

    try {
      // Closed modal: Tab and Arrow keys stay silent
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
      activeDom.dispatchWindowKeyDown({ key: 'ArrowLeft', code: 'ArrowLeft' });
      expect(onUiSound).not.toHaveBeenCalled();

      modal.update(createVaultFixture());
      const dialog = activeDom.host.findByClass('nc-vault-card')!;
      const options = activeDom.host.findAllByClass('nc-vault-option');
      const leaveBtn = activeDom.host.findByClass('nc-vault-leave-btn')!;
      expect(options).toHaveLength(2);
      expect(activeDom.doc.activeElement).toBe(options[0]);
      expect(onUiSound).not.toHaveBeenCalled();

      // Non-wrapping forward Tab from options[0]
      const nonWrapFwd = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(nonWrapFwd.defaultPrevented).toBe(false);
      expect(nonWrapFwd.propagationStopped).toBe(true);
      expect(nonWrapFwd.immediatePropagationStopped).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // Non-wrapping Shift+Tab from options[1]
      options[1]!.focus();
      const nonWrapBack = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(nonWrapBack.defaultPrevented).toBe(false);
      expect(nonWrapBack.propagationStopped).toBe(true);
      expect(nonWrapBack.immediatePropagationStopped).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(2);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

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

      // ArrowRight / ArrowDown / ArrowLeft / ArrowUp traversal -> each fires focus once
      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
      expect(activeDom.doc.activeElement).toBe(options[1]);
      expect(onUiSound).toHaveBeenCalledTimes(5);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      activeDom.dispatchWindowKeyDown({ key: 'ArrowDown', code: 'ArrowDown' });
      expect(activeDom.doc.activeElement).toBe(leaveBtn);
      expect(onUiSound).toHaveBeenCalledTimes(6);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      activeDom.dispatchWindowKeyDown({ key: 'ArrowLeft', code: 'ArrowLeft' });
      expect(activeDom.doc.activeElement).toBe(options[1]);
      expect(onUiSound).toHaveBeenCalledTimes(7);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      activeDom.dispatchWindowKeyDown({ key: 'ArrowUp', code: 'ArrowUp' });
      expect(activeDom.doc.activeElement).toBe(options[0]);
      expect(onUiSound).toHaveBeenCalledTimes(8);
      expect(onUiSound.mock.calls.every(([v]) => v === 'focus')).toBe(true);

      // Single focusable already focused -> Tab, Shift+Tab, and Arrow* stay silent
      options[0]!.disabled = true;
      options[1]!.disabled = true;
      leaveBtn.focus();
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
      activeDom.dispatchWindowKeyDown({ key: 'ArrowDown', code: 'ArrowDown' });
      activeDom.dispatchWindowKeyDown({ key: 'ArrowLeft', code: 'ArrowLeft' });
      activeDom.dispatchWindowKeyDown({ key: 'ArrowUp', code: 'ArrowUp' });
      expect(onUiSound).not.toHaveBeenCalled();

      // Single focusable when focus starts outside / on dialog -> moving into sole button fires focus
      activeDom.doc.activeElement = null;
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(activeDom.doc.activeElement).toBe(leaveBtn);
      expect(onUiSound).toHaveBeenCalledTimes(1);

      dialog.focus();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(activeDom.doc.activeElement).toBe(leaveBtn);
      expect(onUiSound).toHaveBeenCalledTimes(2);

      activeDom.doc.activeElement = null;
      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
      expect(activeDom.doc.activeElement).toBe(leaveBtn);
      expect(onUiSound).toHaveBeenCalledTimes(3);

      dialog.focus();
      activeDom.dispatchWindowKeyDown({ key: 'ArrowLeft', code: 'ArrowLeft' });
      expect(activeDom.doc.activeElement).toBe(leaveBtn);
      expect(onUiSound).toHaveBeenCalledTimes(4);

      // Zero focusables -> Tab and Arrow* stay silent
      leaveBtn.disabled = true;
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
      activeDom.dispatchWindowKeyDown({ key: 'ArrowLeft', code: 'ArrowLeft' });
      expect(activeDom.doc.activeElement).toBe(dialog);
      expect(onUiSound).not.toHaveBeenCalled();

      // Re-enable & verify choice shortcuts/clicks NEVER double-fire onUiSound
      options[0]!.disabled = false;
      options[1]!.disabled = false;
      leaveBtn.disabled = false;
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
      activeDom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' });
      activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      options[0]!.click();
      leaveBtn.click();
      expect(onChoose).toHaveBeenCalledTimes(5);
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      modal.destroy();
    }
  });

  it('stays silent and safe under higher dialog, defaultPrevented, IME isComposing/Process, modifiers, omitted onUiSound, and undefined HTMLElement', () => {
    activeDom = installFakeDom();
    const onChoose = vi.fn();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const modal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose,
      onUiSound,
    });

    try {
      modal.update(createVaultFixture());
      onUiSound.mockClear();

      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', defaultPrevented: true });
      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight', defaultPrevented: true });
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', isComposing: true });
      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight', isComposing: true });
      activeDom.dispatchWindowKeyDown({ key: 'Process', code: 'Tab' });
      activeDom.dispatchWindowKeyDown({ key: 'Process', code: 'ArrowRight' });
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', altKey: true });
      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight', ctrlKey: true });
      activeDom.dispatchWindowKeyDown({ key: 'ArrowLeft', code: 'ArrowLeft', metaKey: true });
      activeDom.dispatchWindowKeyDown({ key: 'ArrowDown', code: 'ArrowDown', altKey: true });
      expect(onUiSound).not.toHaveBeenCalled();

      const higherDialog = new FakeElement('section');
      higherDialog.setAttribute('role', 'dialog');
      activeDom.host.appendChild(higherDialog);
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
      activeDom.dispatchWindowKeyDown({ key: 'ArrowUp', code: 'ArrowUp' });
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      modal.destroy();
    }

    Reflect.deleteProperty(globalThis, 'HTMLElement');
    const bareModal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      bareModal.update(createVaultFixture());
      expect(() => {
        activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
        activeDom!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
        activeDom!.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
        activeDom!.dispatchWindowKeyDown({ key: 'ArrowLeft', code: 'ArrowLeft' });
      }).not.toThrow();
    } finally {
      bareModal.destroy();
    }
  });
});

// =============================================================================
// 7. ShrineOfferModal onUiSound callbacks
// =============================================================================

describe('ShrineOfferModal onUiSound callbacks', () => {
  it('fires onUiSound("focus") on Tab/Shift+Tab (wrapping & non-wrapping) without double-firing on pick/skip', () => {
    activeDom = installFakeDom();
    const onPick = vi.fn();
    const onSkip = vi.fn();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick,
      onSkip,
      onUiSound,
    });

    try {
      // Closed modal: Tab stays silent
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(onUiSound).not.toHaveBeenCalled();

      modal.update(createShrineFixture());
      const dialog = activeDom.host.findByClass('nc-shrine-modal')!;
      const cards = activeDom.host.findAllByClass('nc-shrine-card');
      const skipBtn = activeDom.host.findByClass('nc-shrine-skip-btn')!;
      expect(cards).toHaveLength(2);
      expect(activeDom.doc.activeElement).toBe(cards[0]);
      expect(onUiSound).not.toHaveBeenCalled();

      // Non-wrapping forward Tab from cards[0]
      const nonWrapFwd = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(nonWrapFwd.defaultPrevented).toBe(false);
      expect(nonWrapFwd.propagationStopped).toBe(true);
      expect(nonWrapFwd.immediatePropagationStopped).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // Non-wrapping Shift+Tab from cards[1]
      cards[1]!.focus();
      const nonWrapBack = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(nonWrapBack.defaultPrevented).toBe(false);
      expect(nonWrapBack.propagationStopped).toBe(true);
      expect(nonWrapBack.immediatePropagationStopped).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(2);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // Wrapping Shift+Tab from cards[0] -> focuses skipBtn
      cards[0]!.focus();
      const wrapBack = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(wrapBack.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(skipBtn);
      expect(onUiSound).toHaveBeenCalledTimes(3);

      // Wrapping forward Tab from skipBtn -> focuses cards[0]
      const wrapFwd = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(wrapFwd.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(cards[0]);
      expect(onUiSound).toHaveBeenCalledTimes(4);
      expect(onUiSound.mock.calls.every(([v]) => v === 'focus')).toBe(true);

      // Single focusable already focused -> stays silent
      cards[0]!.disabled = true;
      cards[1]!.disabled = true;
      skipBtn.focus();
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
      expect(activeDom.doc.activeElement).toBe(skipBtn);
      expect(onUiSound).toHaveBeenCalledTimes(2);

      // Zero focusables -> stays silent
      skipBtn.disabled = true;
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(onUiSound).not.toHaveBeenCalled();

      // Re-enable & verify pick/skip shortcuts and clicks NEVER double-fire onUiSound
      cards[0]!.disabled = false;
      cards[1]!.disabled = false;
      skipBtn.disabled = false;
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
      activeDom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' });
      activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      cards[0]!.click();
      skipBtn.click();
      expect(onPick).toHaveBeenCalledTimes(3);
      expect(onSkip).toHaveBeenCalledTimes(2);
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      modal.destroy();
    }
  });

  it('stays silent and safe under higher dialog, defaultPrevented, IME isComposing/Process, omitted onUiSound, and undefined HTMLElement', () => {
    activeDom = installFakeDom();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
      onUiSound,
    });

    try {
      modal.update(createShrineFixture());
      onUiSound.mockClear();

      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', defaultPrevented: true });
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', isComposing: true });
      activeDom.dispatchWindowKeyDown({ key: 'Process', code: 'Tab' });
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', metaKey: true });
      expect(onUiSound).not.toHaveBeenCalled();

      const higherDialog = new FakeElement('section');
      higherDialog.setAttribute('role', 'dialog');
      activeDom.host.appendChild(higherDialog);
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      modal.destroy();
    }

    Reflect.deleteProperty(globalThis, 'HTMLElement');
    const bareModal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });
    try {
      bareModal.update(createShrineFixture());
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
// 8. SettlementOverlay onUiSound callbacks
// =============================================================================

describe('SettlementOverlay onUiSound callbacks', () => {
  it('fires onUiSound("focus") on Tab/Shift+Tab (wrapping & non-wrapping) without double-firing on action clicks', () => {
    activeDom = installFakeDom();
    const onReturnToBaseCamp = vi.fn();
    const onRestartRun = vi.fn();
    const onOpenCodex = vi.fn();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const overlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onReturnToBaseCamp,
      onRestartRun,
      onOpenCodex,
      onUiSound,
    });

    try {
      // Closed overlay: Tab stays silent
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(onUiSound).not.toHaveBeenCalled();

      overlay.update(createSettlementFixture(), createCodexFixture(), false, {
        reducedMotion: true,
      });
      const card = activeDom.host.findByClass('nc-settlement-card')!;
      const baseCampBtn = activeDom.host.findByClass('nc-settlement-basecamp-btn')!;
      const restartBtn = activeDom.host.findByClass('nc-settlement-restart-btn')!;
      const codexBtn = activeDom.host.findByClass('nc-settlement-codex-btn')!;
      expect(activeDom.doc.activeElement).toBe(baseCampBtn);
      expect(onUiSound).not.toHaveBeenCalled();

      // Non-wrapping forward Tab from baseCampBtn
      const nonWrapFwd = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(nonWrapFwd.defaultPrevented).toBe(false);
      expect(nonWrapFwd.propagationStopped).toBe(true);
      expect(nonWrapFwd.immediatePropagationStopped).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // Non-wrapping Shift+Tab from restartBtn
      restartBtn.focus();
      const nonWrapBack = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(nonWrapBack.defaultPrevented).toBe(false);
      expect(nonWrapBack.propagationStopped).toBe(true);
      expect(nonWrapBack.immediatePropagationStopped).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(2);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // Wrapping Shift+Tab from baseCampBtn -> focuses codexBtn
      baseCampBtn.focus();
      const wrapBack = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(wrapBack.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(codexBtn);
      expect(onUiSound).toHaveBeenCalledTimes(3);

      // Wrapping forward Tab from codexBtn -> focuses baseCampBtn
      const wrapFwd = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(wrapFwd.defaultPrevented).toBe(true);
      expect(activeDom.doc.activeElement).toBe(baseCampBtn);
      expect(onUiSound).toHaveBeenCalledTimes(4);
      expect(onUiSound.mock.calls.every(([v]) => v === 'focus')).toBe(true);

      // Single focusable (preview disables baseCampBtn & restartBtn, leaving only codexBtn)
      overlay.update(createSettlementFixture(), createCodexFixture(), true, {
        reducedMotion: true,
      });
      codexBtn.focus();
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(onUiSound).not.toHaveBeenCalled();

      // Single focusable when focus starts on card -> moving into codexBtn fires focus
      card.focus();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
      expect(onUiSound).toHaveBeenCalledTimes(1);

      card.focus();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(activeDom.doc.activeElement).toBe(codexBtn);
      expect(onUiSound).toHaveBeenCalledTimes(2);

      // Zero focusables -> focuses card and stays silent
      codexBtn.hidden = true;
      onUiSound.mockClear();
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(activeDom.doc.activeElement).toBe(card);
      expect(onUiSound).not.toHaveBeenCalled();

      // Restore live mode & verify action clicks NEVER double-fire onUiSound
      codexBtn.hidden = false;
      overlay.update(createSettlementFixture(), createCodexFixture(), false, {
        reducedMotion: true,
      });
      onUiSound.mockClear();
      baseCampBtn.click();
      restartBtn.click();
      codexBtn.click();
      expect(onReturnToBaseCamp).toHaveBeenCalledTimes(1);
      expect(onRestartRun).toHaveBeenCalledTimes(1);
      expect(onOpenCodex).toHaveBeenCalledTimes(1);
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      overlay.destroy();
    }
  });

  it('stays silent and safe under higher dialog, defaultPrevented, IME isComposing/Process, omitted handlers, and undefined HTMLElement', () => {
    activeDom = installFakeDom();
    const onUiSound = vi.fn<(variant: 'focus' | 'confirm') => void>();
    const overlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
      onUiSound,
    });

    try {
      overlay.update(createSettlementFixture(), createCodexFixture(), false, {
        reducedMotion: true,
      });
      onUiSound.mockClear();

      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', defaultPrevented: true });
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', isComposing: true });
      activeDom.dispatchWindowKeyDown({ key: 'Process', code: 'Tab' });
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', ctrlKey: true });
      expect(onUiSound).not.toHaveBeenCalled();

      const higherDialog = new FakeElement('section');
      higherDialog.setAttribute('role', 'dialog');
      activeDom.host.appendChild(higherDialog);
      activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      overlay.destroy();
    }

    Reflect.deleteProperty(globalThis, 'HTMLElement');
    const bareOverlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement);
    try {
      bareOverlay.update(createSettlementFixture(), createCodexFixture(), false, {
        reducedMotion: true,
      });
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
// 9. Architecture & Redline Guardrails Across Owned Modal Files
// =============================================================================

describe('Modal audio callback guardrails', () => {
  it('enforces zero forbidden terms, zero Math.random, and zero deep ../sim/* imports across all 8 modal files', () => {
    const worktreeRoot = path.resolve(__dirname, '..');
    const files = [
      'src/ui/baseCampOverlay.ts',
      'src/ui/altarOfferModal.ts',
      'src/ui/eliteTrialModal.ts',
      'src/ui/chronicleModal.ts',
      'src/ui/sanctuaryModal.ts',
      'src/ui/vaultOfferModal.ts',
      'src/ui/shrineOfferModal.ts',
      'src/ui/settlementOverlay.ts',
    ] as const;

    for (const rel of files) {
      const src = fs.readFileSync(path.resolve(worktreeRoot, rel), 'utf8');
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
      expect(src, `Math.random forbidden in ${rel}`).not.toContain('Math.' + 'random');
      expect(src, `Deep ../sim/* import forbidden in ${rel}`).not.toMatch(
        /from\s+['"]\.\.\/sim\/(?!index['"])[^'"]+['"]/,
      );
      expect(src, `Expected optional onUiSound callback signature in ${rel}`).toContain(
        "readonly onUiSound?: (variant: 'focus' | 'confirm') => void;",
      );
    }
  });
});
