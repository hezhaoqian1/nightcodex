/**
 * R69-B9F (Push #52 — Core [R151-4][P1/P2] & Audit R158 #1/#2/#3 Closure across 6 Modals):
 * Strictly RED -> GREEN adversarial hardening suite covering:
 * 1. [R158-#1][P0] chronicleModal.ts:
 *    - open(null/undefined/revokedProxy/primitive/array/throwingTopLevel) fails closed (0 throws, never wedges openState/backdrop)
 *    - renderSummary() DOM throw rolls back openState, previouslyFocused, currentSummary, lastRenderSignature & backdrop.hidden
 *    - Bounds difficulties <= 16, recentRuns <= 64, partySpeciesIds <= 16 (hasOwnProperty + safeBoundedLength; 5e6 sparse < 50ms)
 *    - Guards revoked Proxy / Symbol / throwing getters across open() & update() (including options?.speciesNameById)
 * 2. [R158-#2/#3][P0] pactReplaceModal.ts:
 *    - open(revokedProxy/null/primitive/throwingTopLevel) both cold & while open fails closed with 0 uncaught throws
 *    - Bounds slots <= 16 and u.affixes <= 16 across buildPactRequestSignature, render, keyboard/focus & guidance helpers (5e6 sparse < 50ms)
 *    - Guards nested revoked Proxies / throwing getters / Symbol values in slots, unit, affixes, targetBaseStats
 * 3. [R158-#2/#3][P0] altarOfferModal.ts:
 *    - update(revokedProxy) / throwing getters / Symbol values fail closed cleanly (closing modal if open, 0 throws, clean rollback)
 *    - Bounds memberPreviews <= 16 across computeTotalDesiredLoss, computeVitalityPactHealTotal, buildOfferSignature & render loops (5e6 sparse < 50ms)
 * 4. [R158-#2/#3][P0] vaultOfferModal.ts:
 *    - update(revokedProxy) / throwing getters / Symbol values fail closed cleanly (closing modal if open, 0 throws, clean rollback)
 * 5. [R158-#2/#3][P0] sanctuaryModal.ts:
 *    - update(revokedProxy) / throwing getters / Symbol values fail closed cleanly (closing modal if open, 0 throws, clean rollback)
 * 6. [R158-#2/#3][P0] eliteTrialModal.ts:
 *    - update(revokedProxy) / throwing getters / Symbol values fail closed cleanly (closing modal if open, 0 throws, clean rollback)
 *    - Bounds enemyPreviewNames <= 16 across buildTrialSignature & render loops (5e6 sparse < 50ms)
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';

import type {
  DifficultySummaryItem,
  MetaChronicleSummary,
  RunChronicleEntry,
} from '../src/save/chronicle';
import {
  mountAltarOfferModal,
  type AltarOfferMemberCostPreview,
  type AltarOfferModalView,
} from '../src/ui/altarOfferModal';
import {
  mountChronicleModal,
  type ChronicleModalOpenOptions,
} from '../src/ui/chronicleModal';
import {
  mountEliteTrialModal,
  type EliteTrialModalView,
} from '../src/ui/eliteTrialModal';
import {
  mountPactReplaceModal,
  resolvePactReplaceGuidanceNote,
  type PactReplaceRequest,
  type PactReplaceSlotOption,
} from '../src/ui/pactReplaceModal';
import { mountSanctuaryModal } from '../src/ui/sanctuaryModal';
import { mountVaultOfferModal } from '../src/ui/vaultOfferModal';
import type {
  SanctuaryPromptView,
  UnitView,
  VaultPromptView,
} from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM Harness
// =============================================================================

type Listener = (ev?: Record<string, unknown>) => void;

class FakeClassList {
  private readonly el: FakeElement;
  constructor(el: FakeElement) {
    this.el = el;
  }
  private tokens(): string[] {
    return this.el.className
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  add(...names: string[]): void {
    const set = new Set(this.tokens());
    for (const n of names) if (n) set.add(n);
    this.el.className = [...set].join(' ');
  }
  remove(...names: string[]): void {
    const rm = new Set(names);
    this.el.className = this.tokens().filter((t) => !rm.has(t)).join(' ');
  }
  contains(name: string): boolean {
    return this.tokens().includes(name);
  }
  toggle(name: string, force?: boolean): boolean {
    const next = force ?? !this.contains(name);
    if (next) this.add(name);
    else this.remove(name);
    return next;
  }
}

class FakeElement {
  public readonly nodeType = 1;
  public readonly tagName: string;
  public readonly ownerDocument: FakeDocument;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public readOnly = false;
  public tabIndex = -1;
  public title = '';
  public type = '';
  public value = '';
  public placeholder = '';
  public rows = 0;
  public width = 0;
  public height = 0;
  public isConnected = true;
  public parentNode: FakeElement | null = null;
  public parentElement: FakeElement | null = null;
  public readonly children: FakeElement[] = [];
  public readonly attributes = new Map<string, string>();
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly classList: FakeClassList;
  public readonly listeners = new Map<string, Listener[]>();
  public focusCalls = 0;
  private _text = '';

  constructor(tag: string, ownerDocument: FakeDocument) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.classList = new FakeClassList(this);
  }

  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    this._text = v ?? '';
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
      c.isConnected = false;
    }
    this.children.length = 0;
  }
  appendChild(child: FakeElement): FakeElement {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.parentElement = this;
    child.isConnected = this.isConnected;
    this.children.push(child);
    return child;
  }
  removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
      child.isConnected = false;
    }
    return child;
  }
  replaceChildren(...nodes: FakeElement[]): void {
    this._text = '';
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
      c.isConnected = false;
    }
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  remove(): void {
    this.parentNode?.removeChild(this);
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
  contains(other: unknown): boolean {
    let cur = other as FakeElement | null;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  focus(): void {
    this.focusCalls += 1;
    this.ownerDocument.activeElement = this;
  }
  blur(): void {
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }
  select(): void {}
  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (selector === '[hidden]' && cur.hidden) return cur;
      if (selector === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  getContext(): Record<string, unknown> {
    return {
      setTransform() {},
      clearRect() {},
      save() {},
      restore() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      fill() {},
      stroke() {},
      fillRect() {},
      strokeRect() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      translate() {},
      rotate() {},
      scale() {},
      clip() {},
      setLineDash() {},
      createLinearGradient() {
        return { addColorStop() {} };
      },
      createRadialGradient() {
        return { addColorStop() {} };
      },
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
    };
  }
  findAll(pred: (el: FakeElement) => boolean, out: FakeElement[] = []): FakeElement[] {
    for (const c of this.children) {
      if (pred(c)) out.push(c);
      c.findAll(pred, out);
    }
    return out;
  }
  findByClass(cls: string): FakeElement | null {
    return this.findAll((e) => e.classList.contains(cls))[0] ?? null;
  }
  findAllByClass(cls: string): FakeElement[] {
    return this.findAll((e) => e.classList.contains(cls));
  }
  querySelectorAll(selector: string): FakeElement[] {
    if (selector === '[role="dialog"]') {
      return this.findAll((el) => el.getAttribute('role') === 'dialog');
    }
    if (selector.startsWith('.')) {
      return this.findAllByClass(selector.slice(1));
    }
    return [];
  }
}

class FakeDocument {
  public readonly documentElement: FakeElement;
  public readonly body: FakeElement;
  public activeElement: FakeElement | null = null;

  constructor() {
    this.documentElement = new FakeElement('html', this);
    this.body = new FakeElement('body', this);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }
  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }
  querySelectorAll(selector: string): FakeElement[] {
    return this.body.querySelectorAll(selector);
  }
}

interface FakeEnv {
  readonly doc: FakeDocument;
  readonly host: FakeElement;
  readonly opener: FakeElement;
  readonly dispatchKeyDown: (
    key: string,
    code?: string,
  ) => { readonly defaultPrevented: boolean };
  readonly restore: () => void;
}

function installFakeDom(): FakeEnv {
  const doc = new FakeDocument();
  const host = doc.createElement('div');
  const opener = doc.createElement('button');
  doc.body.appendChild(opener);
  doc.body.appendChild(host);
  opener.focus();

  const winListeners = new Map<string, Listener[]>();
  const g = globalThis as Record<string, unknown>;
  const saved = {
    document: g.document,
    window: g.window,
    HTMLElement: g.HTMLElement,
  };

  g.document = doc;
  g.window = {
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener(type: string, fn: Listener): void {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener(type: string, fn: Listener): void {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    getComputedStyle(): Record<string, string> {
      return { display: 'block', visibility: 'visible', position: 'relative', zIndex: 'auto' };
    },
  };
  g.HTMLElement = FakeElement;

  const dispatchKeyDown = (key: string, code = key): { readonly defaultPrevented: boolean } => {
    let defaultPrevented = false;
    const ev = {
      type: 'keydown',
      key,
      code,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      isComposing: false,
      target: doc.activeElement ?? doc.body,
      preventDefault() {
        defaultPrevented = true;
      },
      stopPropagation() {},
      stopImmediatePropagation() {},
    };
    const list = [...(winListeners.get('keydown') ?? [])];
    for (const fn of list) fn(ev);
    return { defaultPrevented };
  };

  return {
    doc,
    host,
    opener,
    dispatchKeyDown,
    restore() {
      g.document = saved.document;
      g.window = saved.window;
      g.HTMLElement = saved.HTMLElement;
    },
  };
}

// =============================================================================
// Adversarial Input Factories & Fixtures
// =============================================================================

function makeRevokedObject<T extends object>(): T {
  const { proxy, revoke } = Proxy.revocable({} as T, {});
  revoke();
  return proxy;
}

function makeRevokedArray<T>(): T[] {
  const { proxy, revoke } = Proxy.revocable([] as T[], {});
  revoke();
  return proxy;
}

function makeAllThrowingProxy<T extends object>(): T {
  return new Proxy({} as T, {
    get() {
      throw new Error('hostile proxy get');
    },
  });
}

function makeThrowingToString(): unknown {
  return {
    toString(): string {
      throw new Error('hostile toString');
    },
    valueOf(): number {
      throw new Error('hostile valueOf');
    },
  };
}

function makeValidRun(runNumber = 1): RunChronicleEntry {
  return {
    runNumber,
    seed: 1001,
    difficulty: 'standard',
    outcome: runNumber % 2 === 1 ? 'victory' : 'defeat',
    maxFloor: 5,
    turns: 24,
    defeatedCount: 8,
    bondedCount: 2,
    partySpeciesIds: ['corrode_moss_turtle', 'ember_lantern_moth'],
    relicIds: ['relic_ember_hearth'],
    finalFoeSpeciesId: 'seal_jade_sentinel',
  };
}

function makeValidChronicleSummary(overrides: Partial<MetaChronicleSummary> = {}): MetaChronicleSummary {
  const difficulties: DifficultySummaryItem[] = [
    {
      difficulty: 'standard',
      unlocked: true,
      cleared: true,
      runs: 3,
      victories: 2,
      winRateBp: 6667,
      currentStreak: 2,
      bestStreak: 2,
      bestFloor: 5,
      fastestVictoryTurns: 24,
    },
    {
      difficulty: 'ashen',
      unlocked: true,
      cleared: false,
      runs: 1,
      victories: 0,
      winRateBp: 0,
      currentStreak: 0,
      bestStreak: 0,
      bestFloor: 3,
      fastestVictoryTurns: null,
    },
    {
      difficulty: 'abyssal',
      unlocked: false,
      cleared: false,
      runs: 0,
      victories: 0,
      winRateBp: 0,
      currentStreak: 0,
      bestStreak: 0,
      bestFloor: 0,
      fastestVictoryTurns: null,
    },
  ];
  return {
    totalRuns: 4,
    totalVictories: 2,
    winRateBp: 5000,
    bestFloor: 5,
    bestWinStreak: 2,
    currentBestStreak: 1,
    fastestVictoryTurns: 24,
    clearedDifficultyCount: 1,
    totalDifficultyCount: 3,
    difficulties,
    recentRuns: [makeValidRun(1), makeValidRun(2)],
    ...overrides,
  };
}

function makeUnitView(overrides: Partial<UnitView> = {}): UnitView {
  return {
    instanceId: 'ally_1',
    speciesId: 'corrode_moss_turtle',
    name: '冷苔龟',
    clan: 'corrode',
    element: 'water',
    side: 'ally',
    hp: 64,
    maxHp: 80,
    shield: 4,
    hostility: 0,
    charge: 2,
    maxCharge: 4,
    spd: 11,
    weakness: 0,
    statuses: [],
    affixes: [
      {
        id: 'affix_shell',
        name: '厚壳',
        polarity: 'positive',
        summary: '防+3',
      },
    ],
    isActive: false,
    row: 'front',
    isBoss: false,
    ...overrides,
  };
}

function makeValidPactRequest(overrides: Partial<PactReplaceRequest> = {}): PactReplaceRequest {
  const slots: PactReplaceSlotOption[] = [
    {
      slotIndex: 0,
      unit: makeUnitView({ instanceId: 'a0', name: '主战苔龟', isActive: true }),
      isLivingActive: true,
      isRecommended: false,
    },
    {
      slotIndex: 1,
      unit: makeUnitView({
        instanceId: 'a1',
        speciesId: 'ember_lantern_moth',
        name: '残灯蛾',
        clan: 'ember',
        element: 'fire',
        hp: 40,
        maxHp: 70,
      }),
      isLivingActive: false,
      isRecommended: true,
    },
    {
      slotIndex: 2,
      unit: makeUnitView({
        instanceId: 'a2',
        speciesId: 'seal_jade_sentinel',
        name: '玉印卫',
        clan: 'seal',
        element: 'earth',
        hp: 0,
        maxHp: 90,
      }),
      isLivingActive: false,
      isRecommended: false,
    },
  ];
  return {
    targetIndex: 0,
    targetName: '檐鸣兽',
    targetSpeciesId: 'echo_eave',
    targetClan: 'echo',
    targetElement: 'metal',
    targetAlreadyInCodex: false,
    targetRoleLabel: '蓄鸣·先手',
    targetBaseStats: { maxHp: 76, atk: 22, def: 12, spd: 16 },
    chancePct: 72,
    slots,
    recommendedSlotIndex: 1,
    ...overrides,
  };
}

function makeValidAltarOffer(overrides: Partial<AltarOfferModalView> = {}): AltarOfferModalView {
  return {
    altarId: 'altar_f2_1',
    floor: 2,
    kind: 'vitality_pact',
    hpCostPct: 20,
    livingCount: 2,
    totalHpSacrificed: 30,
    anyClampedToOneHp: false,
    memberPreviews: [
      { name: '冷苔龟', currentHp: 80, maxHp: 80, hpLoss: 16, hpAfter: 64 },
      { name: '残灯蛾', currentHp: 70, maxHp: 70, hpLoss: 14, hpAfter: 56 },
    ],
    blessingHeadline: '全队最大气血 +15%',
    blessingDetail: '全队最大气血提升并回复半额气血',
    fallbackNote: null,
    offerBlockedReason: null,
    ...overrides,
  };
}

function makeValidVaultPrompt(overrides: Partial<VaultPromptView> = {}): VaultPromptView {
  return {
    vaultId: 'vault_f2_1',
    floor: 2,
    floorHostility: 15,
    plunderHostilityAfter: 35,
    alertRadius: 6,
    nearbyAlertableCount: 2,
    nearbyChasingCount: 0,
    nearbyChasingHasBoss: false,
    hasUnownedHighTierRelic: true,
    hasUnownedUncommonRelic: true,
    hasUnownedCommonRelic: true,
    plunderFallbackTotalHeal: 40,
    skimFallbackHeal: 18,
    ...overrides,
  };
}

function makeValidSanctuaryPrompt(
  overrides: Partial<SanctuaryPromptView> = {},
): SanctuaryPromptView {
  return {
    sanctuaryId: 'sanc_f2_1',
    floor: 2,
    floorHostility: 25,
    livingCount: 2,
    faintedCount: 1,
    partyCount: 3,
    kindleLivingHealPct: 45,
    kindleRevivePct: 35,
    kindleHostilityDelta: 15,
    kindleTotalHeal: 66,
    meditateHostilityRelief: 20,
    meditateActualHostilityDelta: -20,
    meditateLivingHealPct: 15,
    meditateTotalHeal: 22,
    meditateChargeGain: 1,
    ...overrides,
  };
}

function makeValidEliteTrial(overrides: Partial<EliteTrialModalView> = {}): EliteTrialModalView {
  return {
    eliteTrialId: 'trial_f3_1',
    floor: 3,
    kind: 'iron_gauntlet',
    rewardKind: 'rare_relic',
    floorHostility: 20,
    enemyPreviewNames: ['玄甲碑灵', '铸印石狮'],
    ...overrides,
  };
}

let activeEnv: FakeEnv | null = null;
afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. [R158-#1][P0] chronicleModal.ts
// =============================================================================

describe('[R69-B9F / R158-#1][P0] chronicleModal.ts fail-closed, rollback, sparse bounds & Symbol/Proxy guards', () => {
  it('open(null/undefined/revokedProxy/primitive/array/throwingTopLevel) never throws and never wedges openState or backdrop.hidden', () => {
    activeEnv = installFakeDom();
    const modal = mountChronicleModal(activeEnv.host as unknown as HTMLElement, {});
    const backdrop = activeEnv.host.findByClass('nc-chronicle-backdrop')!;
    try {
      const throwingSummary = { ...makeValidChronicleSummary() };
      Object.defineProperty(throwingSummary, 'totalRuns', {
        enumerable: true,
        get() {
          throw new Error('chronicle totalRuns getter boom');
        },
      });
      const hostileInputs: unknown[] = [
        null,
        undefined,
        makeRevokedObject<MetaChronicleSummary>(),
        makeAllThrowingProxy<MetaChronicleSummary>(),
        42,
        'corrupt-summary',
        true,
        Symbol('bad-summary'),
        [],
        throwingSummary,
      ];

      for (const bad of hostileInputs) {
        expect(() => modal.open(bad as MetaChronicleSummary)).not.toThrow();
        expect(modal.isOpen()).toBe(false);
        expect(backdrop.hidden).toBe(true);
        expect(activeEnv.dispatchKeyDown('Escape').defaultPrevented).toBe(false);
      }

      // Open cleanly, then update() / open() with revoked Proxy & throwing getter -> closes cleanly with 0 throws
      modal.open(makeValidChronicleSummary());
      expect(modal.isOpen()).toBe(true);
      expect(backdrop.hidden).toBe(false);

      expect(() => modal.update(makeRevokedObject<MetaChronicleSummary>())).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect(backdrop.hidden).toBe(true);

      modal.open(makeValidChronicleSummary());
      expect(modal.isOpen()).toBe(true);
      expect(() => modal.update(throwingSummary as MetaChronicleSummary)).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect(backdrop.hidden).toBe(true);

      modal.open(makeValidChronicleSummary());
      expect(modal.isOpen()).toBe(true);
      expect(() => modal.open(makeRevokedObject<MetaChronicleSummary>())).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect(backdrop.hidden).toBe(true);
    } finally {
      modal.destroy();
    }
  });

  it('rolls back openState, previouslyFocused, currentSummary, lastRenderSignature, and backdrop.hidden cleanly if renderSummary() DOM write throws', () => {
    activeEnv = installFakeDom();
    const modal = mountChronicleModal(activeEnv.host as unknown as HTMLElement, {});
    const backdrop = activeEnv.host.findByClass('nc-chronicle-backdrop')!;
    const ledger = activeEnv.host.findByClass('nc-chronicle-ledger')!;
    const origAppend = ledger.appendChild.bind(ledger);
    try {
      const openerFocusBefore = activeEnv.opener.focusCalls;
      ledger.appendChild = () => {
        throw new Error('simulated chronicle DOM failure');
      };

      expect(() => modal.open(makeValidChronicleSummary())).toThrow(
        'simulated chronicle DOM failure',
      );
      expect(modal.isOpen(), 'openState must roll back to false').toBe(false);
      expect(backdrop.hidden, 'backdrop must stay hidden after rollback').toBe(true);
      expect(
        activeEnv.dispatchKeyDown('Escape').defaultPrevented,
        'rolled-back modal must not swallow Escape',
      ).toBe(false);

      // Recover DOM and verify identical summary opens cleanly (lastRenderSignature was rolled back)
      ledger.appendChild = origAppend;
      expect(() => modal.open(makeValidChronicleSummary())).not.toThrow();
      expect(modal.isOpen()).toBe(true);
      expect(backdrop.hidden).toBe(false);

      // Also verify update() while open rolls back cleanly on DOM failure without leaving wedged state
      ledger.appendChild = () => {
        throw new Error('simulated chronicle update DOM failure');
      };
      expect(() =>
        modal.update(makeValidChronicleSummary({ totalRuns: 99, totalVictories: 50 })),
      ).toThrow('simulated chronicle update DOM failure');
      expect(modal.isOpen()).toBe(false);
      expect(backdrop.hidden).toBe(true);

      // Closing after rollback must NOT spuriously restore focus to stale previouslyFocused
      const focusAfterRollback = activeEnv.opener.focusCalls;
      modal.close();
      expect(activeEnv.opener.focusCalls).toBe(focusAfterRollback);
      expect(openerFocusBefore).toBeGreaterThanOrEqual(1);
    } finally {
      ledger.appendChild = origAppend;
      modal.destroy();
    }
  });

  it('bounds difficulties <= 16, recentRuns <= 64, partySpeciesIds <= 16 on 5e6 sparse & oversized dense arrays in < 50ms', () => {
    activeEnv = installFakeDom();
    const modal = mountChronicleModal(activeEnv.host as unknown as HTMLElement, {});
    try {
      const sparseDiffs = new Array(5_000_000) as DifficultySummaryItem[];
      sparseDiffs[0] = {
        difficulty: 'standard',
        unlocked: true,
        cleared: true,
        runs: 7,
        victories: 5,
        winRateBp: 7142,
        currentStreak: 3,
        bestStreak: 4,
        bestFloor: 5,
        fastestVictoryTurns: 19,
      };
      const sparseParty = new Array(5_000_000) as string[];
      sparseParty[0] = 'corrode_moss_turtle';
      const sparseRuns = new Array(5_000_000) as RunChronicleEntry[];
      sparseRuns[0] = {
        ...makeValidRun(1),
        partySpeciesIds: sparseParty,
      };

      const t0 = performance.now();
      expect(() =>
        modal.open(
          makeValidChronicleSummary({
            difficulties: sparseDiffs,
            recentRuns: sparseRuns,
          }),
        ),
      ).not.toThrow();
      const elapsedSparseMs = performance.now() - t0;
      expect(elapsedSparseMs).toBeLessThan(50);
      expect(modal.isOpen()).toBe(true);
      expect(activeEnv.host.findAllByClass('nc-chronicle-run-row')).toHaveLength(1);

      // Oversized dense arrays are strictly capped: recentRuns <= 64, partySpeciesIds <= 16
      const denseParty = Array.from({ length: 40 }, (_, i) => `sp_${i}`);
      const denseRuns = Array.from({ length: 100 }, (_, i) => ({
        ...makeValidRun(i + 1),
        partySpeciesIds: denseParty,
      }));
      const denseDiffs = Array.from({ length: 40 }, (_, i) => ({
        difficulty: (i === 25 ? 'ashen' : 'standard') as DifficultySummaryItem['difficulty'],
        unlocked: true,
        cleared: i === 25,
        runs: i + 1,
        victories: 1,
        winRateBp: 5000,
        currentStreak: 1,
        bestStreak: 1,
        bestFloor: 5,
        fastestVictoryTurns: 20,
      }));
      modal.update(
        makeValidChronicleSummary({
          difficulties: denseDiffs,
          recentRuns: denseRuns,
        }),
      );
      const renderedRows = activeEnv.host.findAllByClass('nc-chronicle-run-row');
      expect(renderedRows.length).toBeLessThanOrEqual(64);
      const firstPartyText = renderedRows[0]!.findByClass('nc-chronicle-run-party')!.textContent;
      expect(firstPartyText).toContain('sp_15');
      expect(firstPartyText).not.toContain('sp_16');
      // Index 25 in denseDiffs is beyond cap 16, so ashen stays default locked/0 runs
      const ashenCard = activeEnv.host
        .findAllByClass('nc-chronicle-diff-card')
        .find((c) => c.dataset.difficulty === 'ashen')!;
      expect(ashenCard.textContent).toContain('0/0');
    } finally {
      modal.destroy();
    }
  });

  it('guards revoked Proxy / Symbol / throwing getters in nested items and options?.speciesNameById with single-read semantics', () => {
    activeEnv = installFakeDom();
    const modal = mountChronicleModal(activeEnv.host as unknown as HTMLElement, {});
    try {
      // 1. Revoked options Proxy & throwing options getters
      expect(() =>
        modal.open(
          makeValidChronicleSummary(),
          makeRevokedObject<ChronicleModalOpenOptions>(),
        ),
      ).not.toThrow();
      expect(modal.isOpen()).toBe(true);

      const throwingOpts: ChronicleModalOpenOptions = {};
      Object.defineProperty(throwingOpts, 'isPreview', {
        get() {
          throw new Error('isPreview boom');
        },
      });
      Object.defineProperty(throwingOpts, 'speciesNameById', {
        get() {
          throw new Error('speciesNameById boom');
        },
      });
      expect(() => modal.update(makeValidChronicleSummary({ totalRuns: 8 }), throwingOpts)).not.toThrow();

      // 2. Revoked Map / throwing .get() / Symbol-returning .get() for speciesNameById
      const revokedMap = makeRevokedObject<ReadonlyMap<string, string>>();
      const throwingGetMap = {
        get(): string {
          throw new Error('map.get boom');
        },
      } as unknown as ReadonlyMap<string, string>;
      const symbolGetMap = {
        get(): unknown {
          return Symbol('bad-species-name');
        },
      } as unknown as ReadonlyMap<string, string>;

      expect(() =>
        modal.update(makeValidChronicleSummary({ totalRuns: 9 }), { speciesNameById: revokedMap }),
      ).not.toThrow();
      expect(() =>
        modal.update(makeValidChronicleSummary({ totalRuns: 10 }), { speciesNameById: throwingGetMap }),
      ).not.toThrow();
      expect(() =>
        modal.update(makeValidChronicleSummary({ totalRuns: 11 }), { speciesNameById: symbolGetMap }),
      ).not.toThrow();

      // 3. Symbol values & nested revoked Proxies inside difficulties & recentRuns
      const symbolRun = {
        runNumber: Symbol('rn'),
        seed: Symbol('seed'),
        difficulty: Symbol('diff'),
        outcome: Symbol('out'),
        maxFloor: Symbol('fl'),
        turns: Symbol('t'),
        defeatedCount: Symbol('dc'),
        bondedCount: Symbol('bc'),
        partySpeciesIds: [Symbol('sp'), 'corrode_moss_turtle'],
        relicIds: [],
        finalFoeSpeciesId: Symbol('foe'),
        deathCause: Symbol('cause'),
      } as unknown as RunChronicleEntry;

      const hostileSummary = makeValidChronicleSummary({
        totalRuns: Symbol('tr') as unknown as number,
        difficulties: [
          makeRevokedObject<DifficultySummaryItem>(),
          makeAllThrowingProxy<DifficultySummaryItem>(),
        ],
        recentRuns: [
          makeRevokedObject<RunChronicleEntry>(),
          makeAllThrowingProxy<RunChronicleEntry>(),
          symbolRun,
          makeValidRun(5),
        ],
      });
      expect(() => modal.open(hostileSummary)).not.toThrow();
      expect(modal.isOpen()).toBe(true);

      // 4. Single-read verification on top-level summary getter
      let totalRunsReads = 0;
      const singleReadSummary = { ...makeValidChronicleSummary() };
      Object.defineProperty(singleReadSummary, 'totalRuns', {
        enumerable: true,
        get() {
          totalRunsReads += 1;
          return 12;
        },
      });
      modal.update(singleReadSummary);
      expect(totalRunsReads).toBe(1);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 2. [R158-#2/#3][P0] pactReplaceModal.ts
// =============================================================================

describe('[R69-B9F / R158-#2/#3][P0] pactReplaceModal.ts fail-closed, sparse bounds & nested Proxy/Symbol guards', () => {
  it('open(revokedProxy/null/primitive/throwingTopLevel) cold & while open fails closed with 0 throws', () => {
    activeEnv = installFakeDom();
    const modal = mountPactReplaceModal(activeEnv.host as unknown as HTMLElement, {
      onSelectSlot() {},
      onCancel() {},
    });
    const backdrop = activeEnv.host.findByClass('nc-pact-replace-backdrop')!;
    try {
      const throwingReq = { ...makeValidPactRequest() };
      Object.defineProperty(throwingReq, 'slots', {
        enumerable: true,
        get() {
          throw new Error('pact slots getter boom');
        },
      });

      const hostileInputs: unknown[] = [
        null,
        undefined,
        makeRevokedObject<PactReplaceRequest>(),
        makeAllThrowingProxy<PactReplaceRequest>(),
        123,
        'bad-req',
        Symbol('bad-req'),
        [],
        throwingReq,
      ];
      for (const bad of hostileInputs) {
        expect(() => modal.open(bad as PactReplaceRequest)).not.toThrow();
        expect(modal.isOpen()).toBe(false);
        expect(backdrop.hidden).toBe(true);
        expect(() =>
          resolvePactReplaceGuidanceNote(bad as PactReplaceRequest),
        ).not.toThrow();
      }

      // While open -> re-entrant update with revokedProxy / null / throwingTopLevel closes cleanly
      modal.open(makeValidPactRequest());
      expect(modal.isOpen()).toBe(true);
      expect(() => modal.open(makeRevokedObject<PactReplaceRequest>())).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect(backdrop.hidden).toBe(true);

      modal.open(makeValidPactRequest());
      expect(modal.isOpen()).toBe(true);
      expect(() => modal.open(null as unknown as PactReplaceRequest)).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect(backdrop.hidden).toBe(true);

      modal.open(makeValidPactRequest());
      expect(modal.isOpen()).toBe(true);
      expect(() => modal.open(throwingReq)).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect(backdrop.hidden).toBe(true);
    } finally {
      modal.destroy();
    }
  });

  it('bounds slots <= 16 and u.affixes <= 16 across signature, render, keyboard & guidance on 5e6 sparse arrays in < 50ms', () => {
    activeEnv = installFakeDom();
    const chosen: Array<[number, number]> = [];
    const modal = mountPactReplaceModal(activeEnv.host as unknown as HTMLElement, {
      onSelectSlot(t, s) {
        chosen.push([t, s]);
      },
    });
    try {
      const sparseAffixes = new Array(5_000_000) as UnitView['affixes'][number][];
      sparseAffixes[0] = {
        id: 'affix_shell',
        name: '厚壳',
        polarity: 'positive',
        summary: '防+3',
      };
      const sparseSlots = new Array(5_000_000) as PactReplaceSlotOption[];
      sparseSlots[0] = {
        slotIndex: 0,
        unit: makeUnitView({ name: '稀疏苔龟', affixes: sparseAffixes }),
        isLivingActive: false,
        isRecommended: true,
      };
      const sparseReq = makeValidPactRequest({
        slots: sparseSlots,
        recommendedSlotIndex: 0,
      });

      const t0 = performance.now();
      expect(() => modal.open(sparseReq)).not.toThrow();
      expect(() => resolvePactReplaceGuidanceNote(sparseReq)).not.toThrow();
      const elapsedMs = performance.now() - t0;
      expect(elapsedMs).toBeLessThan(50);
      expect(modal.isOpen()).toBe(true);
      expect(activeEnv.host.findAllByClass('nc-pact-replace-slot')).toHaveLength(1);

      // Keyboard [1] selects slotIndex 0 cleanly via normalized snapshot
      const tKey0 = performance.now();
      activeEnv.dispatchKeyDown('1', 'Digit1');
      expect(performance.now() - tKey0).toBeLessThan(50);
      expect(chosen).toEqual([[0, 0]]);

      // Oversized dense 40 slots & 40 affixes strictly bounded to <= 16
      const denseAffixes = Array.from({ length: 40 }, (_, i) => ({
        id: `aff_${i}`,
        name: `词条${i}`,
        polarity: 'positive' as const,
        summary: `攻+${i}`,
      }));
      const denseSlots = Array.from({ length: 40 }, (_, i) => ({
        slotIndex: i,
        unit: makeUnitView({ instanceId: `u_${i}`, name: `兽${i}`, affixes: denseAffixes }),
        isLivingActive: i === 0,
        isRecommended: i === 1,
      }));
      modal.open(makeValidPactRequest({ slots: denseSlots, recommendedSlotIndex: 1 }));
      expect(activeEnv.host.findAllByClass('nc-pact-replace-slot').length).toBeLessThanOrEqual(16);
    } finally {
      modal.destroy();
    }
  });

  it('guards nested revoked Proxies, throwing getters & Symbol values in slots, unit, affixes, targetBaseStats with single-read', () => {
    activeEnv = installFakeDom();
    const modal = mountPactReplaceModal(activeEnv.host as unknown as HTMLElement, {
      onSelectSlot() {},
    });
    try {
      const symbolAffix = {
        id: Symbol('aid'),
        name: Symbol('aname'),
        polarity: Symbol('apol'),
        summary: Symbol('asum'),
      } as unknown as UnitView['affixes'][number];

      const throwingAffixUnit = { ...makeUnitView({ name: '稳健兽' }) };
      Object.defineProperty(throwingAffixUnit, 'affixes', {
        enumerable: true,
        get() {
          throw new Error('unit.affixes boom');
        },
      });

      const symbolUnit = makeUnitView({
        speciesId: Symbol('sp') as unknown as string,
        name: Symbol('uname') as unknown as string,
        clan: Symbol('uclan') as unknown as UnitView['clan'],
        element: Symbol('uel') as unknown as UnitView['element'],
        hp: Symbol('uhp') as unknown as number,
        maxHp: Symbol('umax') as unknown as number,
        shield: Symbol('ushield') as unknown as number,
        spd: Symbol('uspd') as unknown as number,
        affixes: [
          makeRevokedObject<UnitView['affixes'][number]>(),
          makeAllThrowingProxy<UnitView['affixes'][number]>(),
          symbolAffix,
        ],
      });

      const req = makeValidPactRequest({
        targetIndex: Symbol('ti') as unknown as number,
        targetName: Symbol('tn') as unknown as string,
        targetSpeciesId: Symbol('ts') as unknown as string,
        targetClan: Symbol('tc') as unknown as PactReplaceRequest['targetClan'],
        targetElement: Symbol('te') as unknown as PactReplaceRequest['targetElement'],
        targetRoleLabel: Symbol('tr') as unknown as string,
        targetBaseStats: makeRevokedObject<NonNullable<PactReplaceRequest['targetBaseStats']>>(),
        chancePct: Symbol('cp') as unknown as number,
        recommendedSlotIndex: Symbol('rec') as unknown as number,
        slots: [
          makeRevokedObject<PactReplaceSlotOption>(),
          makeAllThrowingProxy<PactReplaceSlotOption>(),
          {
            slotIndex: 0,
            unit: makeRevokedObject<UnitView>(),
            isLivingActive: false,
            isRecommended: false,
          },
          {
            slotIndex: 1,
            unit: makeAllThrowingProxy<UnitView>(),
            isLivingActive: false,
            isRecommended: false,
          },
          {
            slotIndex: 2,
            unit: throwingAffixUnit,
            isLivingActive: false,
            isRecommended: false,
          },
          {
            slotIndex: 3,
            unit: symbolUnit,
            isLivingActive: false,
            isRecommended: true,
          },
        ],
      });

      expect(() => modal.open(req)).not.toThrow();
      expect(modal.isOpen()).toBe(true);

      // Symbol targetBaseStats & throwing targetBaseStats getter
      const symbolStats = {
        maxHp: Symbol('hp'),
        atk: Symbol('atk'),
        def: Symbol('def'),
        spd: Symbol('spd'),
      } as unknown as NonNullable<PactReplaceRequest['targetBaseStats']>;
      expect(() => modal.open(makeValidPactRequest({ targetBaseStats: symbolStats }))).not.toThrow();

      // Bounded single-read-per-pass check (matches r69-b8u: signature 1 + render 1 <= 2)
      let targetNameReads = 0;
      let slotsReads = 0;
      const base = makeValidPactRequest();
      const trackedReq = { ...base };
      Object.defineProperty(trackedReq, 'targetName', {
        enumerable: true,
        get() {
          targetNameReads += 1;
          return '单读测试兽';
        },
      });
      Object.defineProperty(trackedReq, 'slots', {
        enumerable: true,
        get() {
          slotsReads += 1;
          return base.slots;
        },
      });
      modal.open(trackedReq);
      expect(targetNameReads).toBeLessThanOrEqual(2);
      expect(slotsReads).toBeLessThanOrEqual(2);

      // Post-open revocation of request Proxy must NOT throw on Digit1 / Digit0 keydown
      const revPost = Proxy.revocable(makeValidPactRequest(), {});
      modal.open(revPost.proxy);
      expect(modal.isOpen()).toBe(true);
      revPost.revoke();
      expect(() => activeEnv!.dispatchKeyDown('1', 'Digit1')).not.toThrow();
      expect(() => activeEnv!.dispatchKeyDown('0', 'Digit0')).not.toThrow();
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 3. [R158-#2/#3][P0] altarOfferModal.ts
// =============================================================================

describe('[R69-B9F / R158-#2/#3][P0] altarOfferModal.ts fail-closed, sparse bounds & Symbol/Proxy guards', () => {
  it('update(revokedProxy/primitive/throwingTopLevel) fails closed cleanly (closes if open, 0 throws, restores focus)', () => {
    activeEnv = installFakeDom();
    const modal = mountAltarOfferModal(activeEnv.host as unknown as HTMLElement, {
      onChoose() {},
    });
    const backdrop = activeEnv.host.findByClass('nc-altar-backdrop')!;
    const optionsWrap = activeEnv.host.findByClass('nc-altar-options')!;
    try {
      const throwingOffer = { ...makeValidAltarOffer() };
      Object.defineProperty(throwingOffer, 'floor', {
        enumerable: true,
        get() {
          throw new Error('altar floor getter boom');
        },
      });

      for (const bad of [
        makeRevokedObject<AltarOfferModalView>(),
        makeAllThrowingProxy<AltarOfferModalView>(),
        42,
        Symbol('bad-altar'),
        [],
        throwingOffer,
      ]) {
        expect(() => modal.update(bad as AltarOfferModalView)).not.toThrow();
        expect(modal.isOpen()).toBe(false);
        expect(backdrop.hidden).toBe(true);
      }

      // Open valid offer, then pass revokedProxy -> closes cleanly & clears options DOM
      modal.update(makeValidAltarOffer());
      expect(modal.isOpen()).toBe(true);
      expect(optionsWrap.children.length).toBe(2);

      expect(() => modal.update(makeRevokedObject<AltarOfferModalView>())).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect(backdrop.hidden).toBe(true);
      expect(optionsWrap.children.length).toBe(0);

      // Open again, then pass throwing top-level getter -> closes cleanly with 0 throws
      modal.update(makeValidAltarOffer());
      expect(modal.isOpen()).toBe(true);
      expect(() => modal.update(throwingOffer)).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect(backdrop.hidden).toBe(true);
      expect(optionsWrap.children.length).toBe(0);
    } finally {
      modal.destroy();
    }
  });

  it('guards Symbol values & nested revoked Proxies and bounds 5e6 sparse memberPreviews <= 16 in < 50ms', () => {
    activeEnv = installFakeDom();
    const modal = mountAltarOfferModal(activeEnv.host as unknown as HTMLElement, {
      onChoose() {},
    });
    try {
      // 1. Symbol values & nested revoked Proxies
      const symbolMember = {
        name: Symbol('mname'),
        currentHp: Symbol('cur'),
        maxHp: Symbol('max'),
        hpLoss: Symbol('loss'),
        hpAfter: Symbol('after'),
      } as unknown as AltarOfferMemberCostPreview;
      const symbolOffer = makeValidAltarOffer({
        altarId: Symbol('aid') as unknown as string,
        floor: Symbol('fl') as unknown as number,
        kind: Symbol('k') as unknown as AltarOfferModalView['kind'],
        hpCostPct: Symbol('pct') as unknown as number,
        livingCount: Symbol('lc') as unknown as number,
        totalHpSacrificed: Symbol('sac') as unknown as number,
        totalHpHealed: Symbol('heal') as unknown as number,
        blessingHeadline: Symbol('bh') as unknown as string,
        blessingDetail: Symbol('bd') as unknown as string,
        fallbackNote: Symbol('fn') as unknown as string,
        offerBlockedReason: Symbol('br') as unknown as string,
        memberPreviews: [
          makeRevokedObject<AltarOfferMemberCostPreview>(),
          makeAllThrowingProxy<AltarOfferMemberCostPreview>(),
          symbolMember,
        ],
      });
      expect(() => modal.update(symbolOffer)).not.toThrow();
      expect(modal.isOpen()).toBe(true);

      // 2. 5e6 sparse memberPreviews across BOTH unblocked vitality_pact (computeVitalityPactHealTotal + filter)
      //    AND blocked offer (computeTotalDesiredLoss) must complete in < 50ms
      const sparseMembers = new Array(5_000_000) as AltarOfferMemberCostPreview[];
      sparseMembers[0] = {
        name: '冷苔龟',
        currentHp: 80,
        maxHp: 80,
        hpLoss: 16,
        hpAfter: 64,
      };
      const t0 = performance.now();
      expect(() =>
        modal.update(
          makeValidAltarOffer({
            kind: 'vitality_pact',
            totalHpHealed: undefined,
            memberPreviews: sparseMembers,
          }),
        ),
      ).not.toThrow();
      expect(() =>
        modal.update(
          makeValidAltarOffer({
            kind: 'vitality_pact',
            totalHpHealed: undefined,
            offerBlockedReason: '全队气血不足',
            memberPreviews: sparseMembers,
          }),
        ),
      ).not.toThrow();
      expect(performance.now() - t0).toBeLessThan(50);

      // 3. Oversized dense 40 memberPreviews strictly capped <= 16
      const denseMembers = Array.from({ length: 40 }, (_, i) => ({
        name: `成员${i}`,
        currentHp: 80,
        maxHp: 80,
        hpLoss: 16,
        hpAfter: 64,
      }));
      modal.update(makeValidAltarOffer({ memberPreviews: denseMembers }));
      expect(activeEnv.host.findAllByClass('nc-altar-member-token').length).toBeLessThanOrEqual(16);

      // 4. Single-read verification
      let kindReads = 0;
      const singleReadOffer = { ...makeValidAltarOffer({ altarId: 'altar_sr' }) };
      Object.defineProperty(singleReadOffer, 'kind', {
        enumerable: true,
        get() {
          kindReads += 1;
          return 'charge_pact';
        },
      });
      modal.update(singleReadOffer);
      expect(kindReads).toBe(1);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 4. [R158-#2/#3][P0] vaultOfferModal.ts
// =============================================================================

describe('[R69-B9F / R158-#2/#3][P0] vaultOfferModal.ts fail-closed & Symbol/Proxy/getter guards', () => {
  it('update(revokedProxy/primitive/array/throwingTopLevel) fails closed cleanly and handles Symbol/hostile values with 0 throws', () => {
    activeEnv = installFakeDom();
    const modal = mountVaultOfferModal(activeEnv.host as unknown as HTMLElement, {
      onChoose() {},
    });
    const backdrop = activeEnv.host.findByClass('nc-vault-backdrop')!;
    const optionsWrap = activeEnv.host.findByClass('nc-vault-options')!;
    try {
      const throwingPrompt = { ...makeValidVaultPrompt() };
      Object.defineProperty(throwingPrompt, 'vaultId', {
        enumerable: true,
        get() {
          throw new Error('vaultId getter boom');
        },
      });

      const t0 = performance.now();
      for (const bad of [
        makeRevokedObject<VaultPromptView>(),
        makeAllThrowingProxy<VaultPromptView>(),
        42,
        Symbol('bad-vault'),
        new Array(5_000_000),
        throwingPrompt,
      ]) {
        expect(() => modal.update(bad as VaultPromptView)).not.toThrow();
        expect(modal.isOpen()).toBe(false);
        expect(backdrop.hidden).toBe(true);
      }
      expect(performance.now() - t0).toBeLessThan(50);

      // Open valid vault, then revokedProxy / throwingGetter -> closes cleanly & clears options
      modal.update(makeValidVaultPrompt());
      expect(modal.isOpen()).toBe(true);
      expect(optionsWrap.children.length).toBe(2);

      expect(() => modal.update(makeRevokedObject<VaultPromptView>())).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect(backdrop.hidden).toBe(true);
      expect(optionsWrap.children.length).toBe(0);

      modal.update(makeValidVaultPrompt());
      expect(modal.isOpen()).toBe(true);
      expect(() => modal.update(throwingPrompt)).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect(backdrop.hidden).toBe(true);

      // Symbol & throwing-toString field values never throw
      const symbolPrompt = makeValidVaultPrompt({
        vaultId: Symbol('vid') as unknown as string,
        floor: Symbol('vf') as unknown as number,
        floorHostility: Symbol('vh') as unknown as number,
        plunderHostilityAfter: Symbol('vpha') as unknown as number,
        alertRadius: Symbol('var') as unknown as number,
        nearbyAlertableCount: Symbol('vnac') as unknown as number,
        nearbyChasingCount: Symbol('vncc') as unknown as number,
        plunderFallbackTotalHeal: Symbol('vpfh') as unknown as number,
        skimFallbackHeal: Symbol('vsfh') as unknown as number,
      });
      expect(() => modal.update(symbolPrompt)).not.toThrow();
      expect(modal.isOpen()).toBe(true);

      expect(() =>
        modal.update(makeValidVaultPrompt({ vaultId: makeThrowingToString() as string })),
      ).not.toThrow();

      // Single-read verification
      let floorReads = 0;
      const singleReadPrompt = { ...makeValidVaultPrompt({ vaultId: 'vault_sr' }) };
      Object.defineProperty(singleReadPrompt, 'floor', {
        enumerable: true,
        get() {
          floorReads += 1;
          return 4;
        },
      });
      modal.update(singleReadPrompt);
      expect(floorReads).toBe(1);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 5. [R158-#2/#3][P0] sanctuaryModal.ts
// =============================================================================

describe('[R69-B9F / R158-#2/#3][P0] sanctuaryModal.ts fail-closed & Symbol/Proxy/getter guards', () => {
  it('update(revokedProxy/primitive/array/throwingTopLevel) fails closed cleanly and handles Symbol/hostile values with 0 throws', () => {
    activeEnv = installFakeDom();
    const modal = mountSanctuaryModal(activeEnv.host as unknown as HTMLElement, {
      onChoose() {},
    });
    const backdrop = activeEnv.host.findByClass('nc-sanctuary-backdrop')!;
    const cardsRow = activeEnv.host.findByClass('nc-sanctuary-cards')!;
    try {
      const throwingPrompt = { ...makeValidSanctuaryPrompt() };
      Object.defineProperty(throwingPrompt, 'sanctuaryId', {
        enumerable: true,
        get() {
          throw new Error('sanctuaryId getter boom');
        },
      });

      for (const bad of [
        makeRevokedObject<SanctuaryPromptView>(),
        makeAllThrowingProxy<SanctuaryPromptView>(),
        42,
        Symbol('bad-sanc'),
        [],
        throwingPrompt,
      ]) {
        expect(() => modal.update(bad as SanctuaryPromptView)).not.toThrow();
        expect(modal.isOpen()).toBe(false);
        expect(backdrop.hidden).toBe(true);
      }

      // Open valid sanctuary, then revokedProxy / throwingGetter -> closes cleanly & clears cards
      modal.update(makeValidSanctuaryPrompt());
      expect(modal.isOpen()).toBe(true);
      expect(cardsRow.children.length).toBe(2);

      expect(() => modal.update(makeRevokedObject<SanctuaryPromptView>())).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect(backdrop.hidden).toBe(true);
      expect(cardsRow.children.length).toBe(0);

      modal.update(makeValidSanctuaryPrompt());
      expect(modal.isOpen()).toBe(true);
      expect(() => modal.update(throwingPrompt)).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect(backdrop.hidden).toBe(true);

      // Symbol & throwing-toString field values never throw
      const symbolPrompt = makeValidSanctuaryPrompt({
        sanctuaryId: Symbol('sid') as unknown as string,
        floor: Symbol('sf') as unknown as number,
        floorHostility: Symbol('sh') as unknown as number,
        livingCount: Symbol('slc') as unknown as number,
        faintedCount: Symbol('sfc') as unknown as number,
        partyCount: Symbol('spc') as unknown as number,
        kindleTotalHeal: Symbol('skth') as unknown as number,
        meditateTotalHeal: Symbol('smth') as unknown as number,
      });
      expect(() => modal.update(symbolPrompt)).not.toThrow();
      expect(modal.isOpen()).toBe(true);

      expect(() =>
        modal.update(
          makeValidSanctuaryPrompt({ sanctuaryId: makeThrowingToString() as string }),
        ),
      ).not.toThrow();

      // Single-read verification
      let kindleReads = 0;
      const singleReadPrompt = { ...makeValidSanctuaryPrompt({ sanctuaryId: 'sanc_sr' }) };
      Object.defineProperty(singleReadPrompt, 'kindleTotalHeal', {
        enumerable: true,
        get() {
          kindleReads += 1;
          return 50;
        },
      });
      modal.update(singleReadPrompt);
      expect(kindleReads).toBe(1);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 6. [R158-#2/#3][P0] eliteTrialModal.ts
// =============================================================================

describe('[R69-B9F / R158-#2/#3][P0] eliteTrialModal.ts fail-closed, sparse bounds & Symbol/Proxy guards', () => {
  it('update(revokedProxy/primitive/array/throwingTopLevel) fails closed cleanly (closes if open, 0 throws)', () => {
    activeEnv = installFakeDom();
    const modal = mountEliteTrialModal(activeEnv.host as unknown as HTMLElement, {
      onChoose() {},
    });
    const backdrop = activeEnv.host.findByClass('nc-elite-trial-backdrop')!;
    const optionsWrap = activeEnv.host.findByClass('nc-elite-trial-options')!;
    try {
      const throwingTrial = { ...makeValidEliteTrial() };
      Object.defineProperty(throwingTrial, 'enemyPreviewNames', {
        enumerable: true,
        get() {
          throw new Error('enemyPreviewNames getter boom');
        },
      });

      for (const bad of [
        makeRevokedObject<EliteTrialModalView>(),
        makeAllThrowingProxy<EliteTrialModalView>(),
        42,
        Symbol('bad-trial'),
        [],
        throwingTrial,
      ]) {
        expect(() => modal.update(bad as EliteTrialModalView)).not.toThrow();
        expect(modal.isOpen()).toBe(false);
        expect(backdrop.hidden).toBe(true);
      }

      // Open valid trial, then pass revokedProxy / throwingGetter -> closes cleanly & clears options
      modal.update(makeValidEliteTrial());
      expect(modal.isOpen()).toBe(true);
      expect(optionsWrap.children.length).toBe(2);

      expect(() => modal.update(makeRevokedObject<EliteTrialModalView>())).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect(backdrop.hidden).toBe(true);
      expect(optionsWrap.children.length).toBe(0);

      modal.update(makeValidEliteTrial());
      expect(modal.isOpen()).toBe(true);
      expect(() => modal.update(throwingTrial)).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect(backdrop.hidden).toBe(true);
    } finally {
      modal.destroy();
    }
  });

  it('guards Symbol values & nested revoked Proxies and bounds 5e6 sparse enemyPreviewNames <= 16 in < 50ms', () => {
    activeEnv = installFakeDom();
    const modal = mountEliteTrialModal(activeEnv.host as unknown as HTMLElement, {
      onChoose() {},
    });
    try {
      // 1. Symbol / throwing-toString values & revoked enemyPreviewNames array
      const symbolTrial = makeValidEliteTrial({
        eliteTrialId: Symbol('etid') as unknown as string,
        floor: Symbol('etfl') as unknown as number,
        kind: Symbol('etk') as unknown as EliteTrialModalView['kind'],
        rewardKind: Symbol('etrk') as unknown as EliteTrialModalView['rewardKind'],
        title: Symbol('ett') as unknown as string,
        subtitle: Symbol('ets') as unknown as string,
        tag: Symbol('ettag') as unknown as string,
        rewardBadge: Symbol('etrb') as unknown as string,
        floorHostility: Symbol('etfh') as unknown as number,
        rewardHeadline: Symbol('etrh') as unknown as string,
        rewardDetail: Symbol('etrd') as unknown as string,
        modifierHeadline: Symbol('etmh') as unknown as string,
        modifierDetail: Symbol('etmd') as unknown as string,
        enemyPreviewNames: makeRevokedArray<string>(),
      });
      expect(() => modal.update(symbolTrial)).not.toThrow();
      expect(modal.isOpen()).toBe(true);

      expect(() =>
        modal.update(
          makeValidEliteTrial({
            floor: makeThrowingToString() as number,
            enemyPreviewNames: [Symbol('en') as unknown as string, '玄甲碑灵'],
          }),
        ),
      ).not.toThrow();

      // 2. 5e6 sparse enemyPreviewNames across buildTrialSignature & render loops < 50ms
      const sparseNames = new Array(5_000_000) as string[];
      sparseNames[0] = '玄甲碑灵';
      const t0 = performance.now();
      expect(() =>
        modal.update(makeValidEliteTrial({ enemyPreviewNames: sparseNames })),
      ).not.toThrow();
      expect(performance.now() - t0).toBeLessThan(50);

      // 3. Oversized dense 40 enemyPreviewNames strictly capped <= 16
      const denseNames = Array.from({ length: 40 }, (_, i) => `精锐${i}`);
      modal.update(makeValidEliteTrial({ enemyPreviewNames: denseNames }));
      const enemyStrip = activeEnv.host.findByClass('nc-elite-trial-enemy-strip')!;
      expect(enemyStrip.textContent).toContain('精锐15');
      expect(enemyStrip.textContent).not.toContain('精锐16');

      // 4. Single-read verification
      let kindReads = 0;
      const singleReadTrial = { ...makeValidEliteTrial({ eliteTrialId: 'trial_sr' }) };
      Object.defineProperty(singleReadTrial, 'kind', {
        enumerable: true,
        get() {
          kindReads += 1;
          return 'echo_duel';
        },
      });
      modal.update(singleReadTrial);
      expect(kindReads).toBe(1);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 6b. Audit R160 Findings Closure ([R160-1..5] — 3 P1 / 2 P2)
// =============================================================================

describe('[R69-B9F Audit R160] Closure of [R160-1..5] across pactReplace, vault, sanctuary, eliteTrial, chronicle', () => {
  it('[R160-1][P1] pactReplace confirmSlot fails closed (0 onSelectSlot calls) when post-open currentRequest is revoked or targetIndex throws', () => {
    activeEnv = installFakeDom();
    const calls: Array<readonly [number, number]> = [];
    const modal = mountPactReplaceModal(activeEnv.host as unknown as HTMLElement, {
      onSelectSlot: (t, s) => calls.push([t, s]),
      onCancel: () => {},
    });
    try {
      const rev = Proxy.revocable(makeValidPactRequest({ targetIndex: 2 }), {});
      modal.open(rev.proxy);
      expect(modal.isOpen()).toBe(true);
      rev.revoke();
      // Click "仅结契入谱" (confirmSlot(-1)) -> must fail closed and NEVER call onSelectSlot(0, -1)!
      const codexBtn = activeEnv.host.findByClass('nc-pact-replace-codex-btn')!;
      for (const fn of [...(codexBtn.listeners.get('click') ?? [])]) {
        fn({ type: 'click', target: codexBtn, preventDefault() {}, stopPropagation() {} });
      }
      expect(calls).toHaveLength(0);
      expect(modal.isOpen()).toBe(false);
    } finally {
      modal.destroy();
    }
  });

  it('[R160-2 / R161-6][P1] pactReplace open() normalizes single-read and caches matching rendered signature so subsequent opens recover cleanly', () => {
    activeEnv = installFakeDom();
    const modal = mountPactReplaceModal(activeEnv.host as unknown as HTMLElement, {
      onSelectSlot: () => {},
      onCancel: () => {},
    });
    try {
      let nameReads = 0;
      const toctouReq = { ...makeValidPactRequest() };
      Object.defineProperty(toctouReq, 'targetName', {
        enumerable: true,
        get() {
          nameReads += 1;
          return nameReads === 1 ? '炎雀' : '寒鸦';
        },
      });
      modal.open(toctouReq);
      const titleEl = activeEnv.host.findByClass('nc-pact-replace-title')!;
      // Single-read eliminates read-#1 vs read-#2 TOCTOU completely!
      expect(nameReads).toBe(1);
      expect(titleEl.textContent).toContain('炎雀');

      // Subsequent updates to 寒鸦 and back to 炎雀 both match exact rendered signatures cleanly!
      modal.open(makeValidPactRequest({ targetName: '寒鸦' }));
      expect(titleEl.textContent).toContain('寒鸦');
      modal.open(makeValidPactRequest({ targetName: '炎雀' }));
      expect(titleEl.textContent).toContain('炎雀');
    } finally {
      modal.destroy();
    }
  });

  it('[R160-3][P1] vault/sanctuary/eliteTrial do not mutate live header DOM before clearedPreviousListeners=true on open refresh throw', () => {
    // A. Vault
    activeEnv = installFakeDom();
    const vault = mountVaultOfferModal(activeEnv.host as unknown as HTMLElement, {
      onChoose: () => {},
    });
    try {
      vault.update(makeValidVaultPrompt({ vaultId: 'v_a', floor: 1 }));
      const titleEl = activeEnv.host.findByClass('nc-vault-title')!;
      const metaEl = activeEnv.host.findByClass('nc-vault-meta')!;
      expect(titleEl.textContent).toContain('第 1 层');
      let throwMeta = true;
      const origDesc = Object.getOwnPropertyDescriptor(FakeElement.prototype, 'textContent')!;
      Object.defineProperty(metaEl, 'textContent', {
        configurable: true,
        get() {
          return origDesc.get!.call(this);
        },
        set(v: string) {
          if (throwMeta) {
            throwMeta = false;
            throw new Error('vault meta throw');
          }
          origDesc.set!.call(this, v);
        },
      });
      expect(() => vault.update(makeValidVaultPrompt({ vaultId: 'v_b', floor: 2 }))).toThrow('vault meta throw');
      // Full rollback invalidated lastRenderSignature -> re-updating v_a cleanly restores 第 1 层!
      vault.update(makeValidVaultPrompt({ vaultId: 'v_a', floor: 1 }));
      expect(titleEl.textContent).toContain('第 1 层');
      expect(vault.isOpen()).toBe(true);
    } finally {
      vault.destroy();
    }

    // B. Sanctuary
    activeEnv.restore();
    activeEnv = installFakeDom();
    const sanct = mountSanctuaryModal(activeEnv.host as unknown as HTMLElement, {
      onChoose: () => {},
    });
    try {
      sanct.update(makeValidSanctuaryPrompt({ sanctuaryId: 's_a', floor: 1 }));
      const titleEl = activeEnv.host.findByClass('nc-sanctuary-title')!;
      const statusEl = activeEnv.host.findByClass('nc-sanctuary-status')!;
      expect(titleEl.textContent).toContain('第 1 层');
      let throwStatus = true;
      const origDesc = Object.getOwnPropertyDescriptor(FakeElement.prototype, 'textContent')!;
      Object.defineProperty(statusEl, 'textContent', {
        configurable: true,
        get() {
          return origDesc.get!.call(this);
        },
        set(v: string) {
          if (throwStatus) {
            throwStatus = false;
            throw new Error('sanctuary status throw');
          }
          origDesc.set!.call(this, v);
        },
      });
      expect(() => sanct.update(makeValidSanctuaryPrompt({ sanctuaryId: 's_b', floor: 2 }))).toThrow('sanctuary status throw');
      sanct.update(makeValidSanctuaryPrompt({ sanctuaryId: 's_a', floor: 1 }));
      expect(titleEl.textContent).toContain('第 1 层');
      expect(sanct.isOpen()).toBe(true);
    } finally {
      sanct.destroy();
    }

    // C. EliteTrial
    activeEnv.restore();
    activeEnv = installFakeDom();
    const trial = mountEliteTrialModal(activeEnv.host as unknown as HTMLElement, {
      onChoose: () => {},
    });
    try {
      trial.update(makeValidEliteTrial({ eliteTrialId: 'e_a', floor: 1 }));
      const titleEl = activeEnv.host.findByClass('nc-elite-trial-title')!;
      const metaEl = activeEnv.host.findByClass('nc-elite-trial-meta')!;
      expect(titleEl.textContent).toContain('第 1 层');
      let throwMeta = true;
      const origDesc = Object.getOwnPropertyDescriptor(FakeElement.prototype, 'textContent')!;
      Object.defineProperty(metaEl, 'textContent', {
        configurable: true,
        get() {
          return origDesc.get!.call(this);
        },
        set(v: string) {
          if (throwMeta) {
            throwMeta = false;
            throw new Error('trial meta throw');
          }
          origDesc.set!.call(this, v);
        },
      });
      expect(() => trial.update(makeValidEliteTrial({ eliteTrialId: 'e_b', floor: 2 }))).toThrow('trial meta throw');
      trial.update(makeValidEliteTrial({ eliteTrialId: 'e_a', floor: 1 }));
      expect(titleEl.textContent).toContain('第 1 层');
      expect(trial.isOpen()).toBe(true);
    } finally {
      trial.destroy();
    }
  });

  it('[R160-4][P2] pactReplace skips mid-read revoked unit Proxy instead of fabricating a 0/1 已倒下 slot', () => {
    activeEnv = installFakeDom();
    const modal = mountPactReplaceModal(activeEnv.host as unknown as HTMLElement, {
      onSelectSlot: () => {},
      onCancel: () => {},
    });
    try {
      const baseReq = makeValidPactRequest();
      const midUnitTarget = { ...baseReq.slots[1]!.unit, name: '苍狐' };
      let hpReads = 0;
      const revUnit = Proxy.revocable(midUnitTarget, {
        get(target, prop, receiver) {
          if (prop === 'hp') {
            hpReads += 1;
            if (hpReads === 1) {
              revUnit.revoke();
              throw new TypeError('mid-read revoked unit on single-pass snapshot');
            }
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      modal.open({
        ...baseReq,
        slots: [
          baseReq.slots[0]!,
          { ...baseReq.slots[1]!, unit: revUnit.proxy },
        ],
      });
      const slotCards = activeEnv.host.findAllByClass('nc-pact-replace-slot');
      expect(slotCards.length, 'mid-read revoked unit slot must be dropped instead of fabricated as 0/1').toBe(1);
      expect(slotCards[0]!.textContent).not.toContain('苍狐');
    } finally {
      modal.destroy();
    }
  });

  it('[R160-5][P2] chronicleModal rollbackRenderFailure resets uncommitted currentIsPreview', () => {
    activeEnv = installFakeDom();
    const modal = mountChronicleModal(activeEnv.host as unknown as HTMLElement, {
      onExportBackup: () => ({ ok: true, code: 'NC1:test', bytes: 8 }),
      onImportBackup: (_code, mode) => ({ ok: true, mode, message: 'ok' }),
    });
    try {
      const ledgerEl = activeEnv.host.findByClass('nc-chronicle-ledger')!;
      let throwOnce = true;
      const origReplace = ledgerEl.replaceChildren.bind(ledgerEl);
      ledgerEl.replaceChildren = (...nodes: FakeElement[]) => {
        if (throwOnce) {
          throwOnce = false;
          throw new Error('chronicle mid-render throw');
        }
        origReplace(...nodes);
      };
      // Attempt open with isPreview: true -> throws & rolls back
      expect(() => modal.open(makeValidChronicleSummary(), { isPreview: true })).toThrow('chronicle mid-render throw');
      const chronSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/ui/chronicleModal.ts'),
        'utf8',
      );
      const rbStart = chronSrc.indexOf('const rollbackRenderFailure = ()');
      const rbEnd = chronSrc.indexOf('function open(', rbStart);
      expect(chronSrc.slice(rbStart, rbEnd)).toContain('currentIsPreview = false');
      // Next open WITHOUT options defaults to isPreview=false (backup export button enabled)
      modal.open(makeValidChronicleSummary());
      const exportBtn = activeEnv.host.findByClass('nc-chronicle-export-btn')!;
      expect(exportBtn.disabled, 'currentIsPreview must reset to false on rollback').toBe(false);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 7. Source Hygiene Redlines across all 6 Hardened Modal Files
// =============================================================================

describe('[R69-B9F] Source Hygiene Redlines across all 6 modal source files', () => {
  it('enforces zero explicit any, suppressions, innerHTML, Math.random, and JSON.stringify', () => {
    const tsIgnore = '@' + 'ts-ignore';
    const tsExpect = '@' + 'ts-expect-error';
    const eslintDisable = 'eslint-' + 'disable';
    const explicitAny = new RegExp(':\\s*' + 'any\\b|\\bas\\s+' + 'any\\b|<' + 'any>');
    const files = [
      'src/ui/chronicleModal.ts',
      'src/ui/pactReplaceModal.ts',
      'src/ui/altarOfferModal.ts',
      'src/ui/vaultOfferModal.ts',
      'src/ui/sanctuaryModal.ts',
      'src/ui/eliteTrialModal.ts',
    ];
    for (const rel of files) {
      const raw = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      expect(code, `explicit any in ${rel}`).not.toMatch(explicitAny);
      expect(raw, `${tsIgnore} in ${rel}`).not.toContain(tsIgnore);
      expect(raw, `${tsExpect} in ${rel}`).not.toContain(tsExpect);
      expect(raw, `${eslintDisable} in ${rel}`).not.toContain(eslintDisable);
      expect(code, `innerHTML in ${rel}`).not.toContain('.innerHTML');
      expect(code, `Math.random in ${rel}`).not.toContain('Math.random');
      expect(code, `JSON.stringify in ${rel}`).not.toContain('JSON.stringify');
      expect(findForbiddenTerm(raw), `forbidden term in ${rel}`).toBeNull();
    }
    const testRaw = fs.readFileSync(
      path.resolve(process.cwd(), 'tests/r69-b9f-core-r151-4-and-r158-6modals.test.ts'),
      'utf8',
    );
    expect(findForbiddenTerm(testRaw), 'forbidden term in r69-b9f test file').toBeNull();
  });
});
