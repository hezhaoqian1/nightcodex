import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountAltarOfferModal, type AltarOfferModalView } from '../src/ui/altarOfferModal';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import type { BaseCampView } from '../src/ui/baseCampView';
import { mountEliteTrialModal, type EliteTrialModalView } from '../src/ui/eliteTrialModal';
import { mountPactReplaceModal, type PactReplaceRequest } from '../src/ui/pactReplaceModal';
import { mountSanctuaryModal } from '../src/ui/sanctuaryModal';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import { mountVaultOfferModal } from '../src/ui/vaultOfferModal';
import type {
  CodexView,
  SanctuaryPromptView,
  SettlementView,
  ShrineOfferView,
  UnitView,
  VaultPromptView,
} from '../src/ui/viewModel';

interface FocusCallRecord {
  readonly target: InstrumentedElement;
  readonly argCount: number;
  readonly options: FocusOptions | undefined;
}

interface InstrumentationStats {
  domWrites: number;
  readonly focusCalls: FocusCallRecord[];
}

function createNoopCanvasCtx(): CanvasRenderingContext2D {
  return {
    save() {},
    restore() {},
    setTransform() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    ellipse() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    rect() {},
    fill() {},
    stroke() {},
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
  } as unknown as CanvasRenderingContext2D;
}

interface ListenerRecord {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class InstrumentedClassList {
  private readonly tokens = new Set<string>();

  constructor(private readonly owner: InstrumentedElement) {}

  public syncFromString(raw: string): void {
    this.tokens.clear();
    for (const part of raw.split(/\s+/)) {
      if (part.length > 0) {
        this.tokens.add(part);
      }
    }
  }

  public add(...names: string[]): void {
    this.owner.recordWrite();
    for (const name of names) {
      if (name.length > 0) {
        this.tokens.add(name);
      }
    }
    this.owner.syncClassNameInternal([...this.tokens].join(' '));
  }

  public remove(...names: string[]): void {
    this.owner.recordWrite();
    for (const name of names) {
      this.tokens.delete(name);
    }
    this.owner.syncClassNameInternal([...this.tokens].join(' '));
  }

  public toggle(name: string, force?: boolean): boolean {
    this.owner.recordWrite();
    const shouldAdd = force !== undefined ? force : !this.tokens.has(name);
    if (shouldAdd) {
      this.tokens.add(name);
    } else {
      this.tokens.delete(name);
    }
    this.owner.syncClassNameInternal([...this.tokens].join(' '));
    return shouldAdd;
  }

  public contains(name: string): boolean {
    return this.tokens.has(name);
  }
}

class InstrumentedElement {
  public readonly tagName: string;
  public parentNode: InstrumentedElement | null = null;
  public readonly children: InstrumentedElement[] = [];
  public readonly attributes = new Map<string, string>();
  public readonly listeners: ListenerRecord[] = [];
  public readonly classList: InstrumentedClassList;
  public readonly dataset: Record<string, string>;
  public readonly style: Record<string, string>;
  public id = '';
  public type = '';
  public tabIndex = 0;
  public isConnected: boolean | undefined = true;
  public scrollHeight = 0;
  public clientHeight = 0;
  public scrollTop = 0;
  public throwOnFocusOptions = false;
  public throwAlwaysOnFocus = false;
  public focusCount = 0;
  private _hidden = false;
  private _disabled = false;
  private _className = '';
  private _textContent = '';
  private _title = '';
  private _width = 0;
  private _height = 0;

  constructor(
    tagName: string,
    private readonly env: InstrumentedDomEnv,
  ) {
    this.tagName = tagName.toUpperCase();
    this.classList = new InstrumentedClassList(this);
    const owner = this;
    this.dataset = new Proxy<Record<string, string>>(
      {},
      {
        set(target, prop, value) {
          if (typeof prop === 'string') {
            owner.recordWrite();
            target[prop] = String(value);
          }
          return true;
        },
      },
    );
    this.style = new Proxy<Record<string, string>>(
      {},
      {
        set(target, prop, value) {
          if (typeof prop === 'string') {
            owner.recordWrite();
            target[prop] = String(value);
          }
          return true;
        },
      },
    );
  }

  public recordWrite(): void {
    this.env.stats.domWrites += 1;
  }

  public syncClassNameInternal(next: string): void {
    this._className = next;
  }

  public get hidden(): boolean {
    return this._hidden;
  }

  public set hidden(val: boolean) {
    this.recordWrite();
    this._hidden = Boolean(val);
  }

  public get disabled(): boolean {
    return this._disabled;
  }

  public set disabled(val: boolean) {
    this.recordWrite();
    this._disabled = Boolean(val);
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this.recordWrite();
    this._className = val;
    this.classList.syncFromString(val);
  }

  public get textContent(): string {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this.recordWrite();
    this._textContent = val;
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children.length = 0;
  }

  public get title(): string {
    return this._title;
  }

  public set title(val: string) {
    this.recordWrite();
    this._title = val;
  }

  public get width(): number {
    return this._width;
  }

  public set width(val: number) {
    this.recordWrite();
    this._width = val;
  }

  public get height(): number {
    return this._height;
  }

  public set height(val: number) {
    this.recordWrite();
    this._height = val;
  }

  public setAttribute(name: string, value: string): void {
    this.recordWrite();
    this.attributes.set(name, String(value));
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.recordWrite();
    this.attributes.delete(name);
  }

  public appendChild<T extends InstrumentedElement>(child: T): T {
    this.recordWrite();
    if (child.parentNode && child.parentNode !== this) {
      child.parentNode.removeChild(child);
    }
    const existingIdx = this.children.indexOf(child);
    if (existingIdx >= 0) {
      this.children.splice(existingIdx, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild<T extends InstrumentedElement>(child: T): T {
    this.recordWrite();
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  public replaceChildren(...nodes: InstrumentedElement[]): void {
    this.recordWrite();
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children.length = 0;
    this._textContent = '';
    for (const node of nodes) {
      node.parentNode = this;
      this.children.push(node);
    }
  }

  public remove(): void {
    this.recordWrite();
    if (this.parentNode) {
      this.parentNode.removeChild(this);
    }
    this.isConnected = false;
  }

  public contains(target: unknown): boolean {
    if (target === this) {
      return true;
    }
    for (const child of this.children) {
      if (child.contains(target)) {
        return true;
      }
    }
    return false;
  }

  public matches(selector: string): boolean {
    const sel = selector.trim();
    if (sel === '[role="dialog"]') {
      return this.getAttribute('role') === 'dialog';
    }
    if (sel === '[hidden]') {
      return this._hidden;
    }
    if (sel === 'button[data-slot-index]') {
      return this.tagName === 'BUTTON' && this.dataset.slotIndex !== undefined;
    }
    if (sel === 'button:not([disabled])') {
      return this.tagName === 'BUTTON' && !this._disabled;
    }
    if (sel === '[tabindex]:not([tabindex="-1"])') {
      return this.tabIndex >= 0;
    }
    if (sel.startsWith('.')) {
      return this.classList.contains(sel.slice(1));
    }
    return this.tagName === sel.toUpperCase();
  }

  public closest(selector: string): InstrumentedElement | null {
    let cur: InstrumentedElement | null = this;
    while (cur !== null) {
      if (cur.matches(selector)) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(selector: string): InstrumentedElement[] {
    const parts = selector.split(',').map((s) => s.trim());
    const found: InstrumentedElement[] = [];
    const walk = (node: InstrumentedElement): void => {
      for (const child of node.children) {
        if (parts.some((p) => child.matches(p))) {
          found.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  public addEventListener(
    type: string,
    listener: (event: unknown) => void,
    options?: boolean | { capture?: boolean; passive?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    this.listeners.push({ type, listener, capture });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    options?: boolean | { capture?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const idx = this.listeners.findIndex(
      (entry) =>
        entry.type === type && entry.listener === listener && entry.capture === capture,
    );
    if (idx >= 0) {
      this.listeners.splice(idx, 1);
    }
  }

  public click(): void {
    const event = {
      type: 'click',
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
    };
    for (const entry of [...this.listeners]) {
      if (entry.type === 'click') {
        entry.listener(event);
      }
    }
  }

  public focus(options?: FocusOptions): void {
    const argCount = arguments.length;
    this.env.stats.focusCalls.push({ target: this, argCount, options });
    if (this.throwAlwaysOnFocus) {
      throw new Error('unconditional focus() failure');
    }
    if (this.throwOnFocusOptions && argCount > 0 && options !== undefined) {
      throw new TypeError('legacy focus() mock rejects options argument');
    }
    this.focusCount += 1;
    this.env.doc.activeElement = this;
  }

  public blur(): void {
    if (this.env.doc.activeElement === this) {
      this.env.doc.activeElement = this.env.doc.body;
    }
  }

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (this.tagName === 'CANVAS' && kind === '2d') {
      return createNoopCanvasCtx();
    }
    return null;
  }

  public findByClass(token: string): InstrumentedElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }

  public findAll(predicate: (el: InstrumentedElement) => boolean): InstrumentedElement[] {
    const out: InstrumentedElement[] = [];
    const visit = (node: InstrumentedElement): void => {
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
}

interface InstrumentedDomEnv {
  readonly host: InstrumentedElement;
  readonly body: InstrumentedElement;
  readonly documentElement: InstrumentedElement;
  readonly doc: {
    activeElement: InstrumentedElement | null;
    readonly body: InstrumentedElement;
    readonly documentElement: InstrumentedElement;
    createElement(tag: string): InstrumentedElement;
  };
  readonly stats: InstrumentationStats;
  resetCounters(): void;
  dispatchWindowKeyDown(init: {
    readonly key: string;
    readonly code?: string;
    readonly shiftKey?: boolean;
  }): void;
  restore(): void;
}

const GLOBAL_KEYS = ['document', 'window', 'HTMLElement', 'HTMLButtonElement'] as const;

function installInstrumentedDom(): InstrumentedDomEnv {
  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) {
    prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const stats: InstrumentationStats = {
    domWrites: 0,
    focusCalls: [],
  };
  const windowListeners: ListenerRecord[] = [];

  const env = {
    stats,
    host: null as unknown as InstrumentedElement,
    body: null as unknown as InstrumentedElement,
    documentElement: null as unknown as InstrumentedElement,
    doc: null as unknown as InstrumentedDomEnv['doc'],
    resetCounters() {
      stats.domWrites = 0;
      stats.focusCalls.length = 0;
    },
    dispatchWindowKeyDown(init: {
      readonly key: string;
      readonly code?: string;
      readonly shiftKey?: boolean;
    }) {
      const event = {
        key: init.key,
        code: init.code ?? init.key,
        shiftKey: Boolean(init.shiftKey),
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        defaultPrevented: false,
        target: env.doc.activeElement ?? env.body,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {},
        stopImmediatePropagation() {},
      };
      for (const entry of [...windowListeners]) {
        if (entry.type === 'keydown') {
          entry.listener(event);
        }
      }
    },
    restore() {
      for (const key of GLOBAL_KEYS) {
        const desc = prevDescriptors.get(key);
        if (desc === undefined) {
          Reflect.deleteProperty(globalThis, key);
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  } as unknown as InstrumentedDomEnv & {
    host: InstrumentedElement;
    body: InstrumentedElement;
    documentElement: InstrumentedElement;
    doc: InstrumentedDomEnv['doc'];
  };

  env.documentElement = new InstrumentedElement('html', env);
  env.body = new InstrumentedElement('body', env);
  env.host = new InstrumentedElement('div', env);
  env.documentElement.appendChild(env.body);
  env.body.appendChild(env.host);

  env.doc = {
    activeElement: env.body,
    body: env.body,
    documentElement: env.documentElement,
    createElement(tag: string) {
      return new InstrumentedElement(tag, env);
    },
  };

  const fakeWin = {
    devicePixelRatio: 1,
    addEventListener(type: string, listener: (event: unknown) => void, capture = false) {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false) {
      const idx = windowListeners.findIndex(
        (entry) =>
          entry.type === type && entry.listener === listener && entry.capture === Boolean(capture),
      );
      if (idx >= 0) {
        windowListeners.splice(idx, 1);
      }
    },
  };

  Object.defineProperty(globalThis, 'document', {
    value: env.doc,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: fakeWin,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: InstrumentedElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: InstrumentedElement,
    configurable: true,
    writable: true,
  });

  env.resetCounters();
  return env;
}

function makeShrineOffer(): ShrineOfferView {
  return {
    shrineId: 'shrine-f1-0',
    options: [
      {
        id: 'relic_a',
        name: '青铜残印',
        category: 'combat',
        upside: '攻击 +12%',
        downside: '受击伤害 +6%',
        charges: null,
        active: true,
      },
      {
        id: 'relic_b',
        name: '夜行灯芯',
        category: 'dungeon',
        upside: '视野半径 +1',
        downside: '护盾获取 -10%',
        charges: null,
        active: true,
      },
    ],
  };
}

function makeAltarOffer(): AltarOfferModalView {
  return {
    altarId: 'altar-f2-0',
    floor: 2,
    kind: 'vitality_pact',
    hpCostPct: 20,
    livingCount: 2,
    totalHpSacrificed: 30,
    anyClampedToOneHp: false,
    memberPreviews: [
      { name: '檐鸣兽', currentHp: 75, maxHp: 75, hpLoss: 15, hpAfter: 60 },
      { name: '苔蚀兽', currentHp: 75, maxHp: 75, hpLoss: 15, hpAfter: 60 },
    ],
    blessingHeadline: '全队最大气血 +15%',
    blessingDetail: '立契后提升全队最大气血并回复部分气血。',
  };
}

function makeVaultPrompt(): VaultPromptView {
  return {
    vaultId: 'vault-f2-0',
    floor: 2,
    floorHostility: 10,
    plunderHostilityAfter: 18,
    alertRadius: 9,
    nearbyAlertableCount: 2,
    hasUnownedHighTierRelic: true,
    hasUnownedCommonRelic: true,
    plunderFallbackTotalHeal: 25,
    skimFallbackHeal: 12,
  };
}

function makeSanctuaryPrompt(): SanctuaryPromptView {
  return {
    sanctuaryId: 'sanc-f2-0',
    floor: 2,
    floorHostility: 15,
    livingCount: 2,
    faintedCount: 0,
    partyCount: 2,
    kindleLivingHealPct: 45,
    kindleRevivePct: 35,
    kindleHostilityDelta: 12,
    kindleTotalHeal: 36,
    meditateHostilityRelief: 15,
    meditateActualHostilityDelta: -15,
    meditateLivingHealPct: 15,
    meditateTotalHeal: 18,
    meditateChargeGain: 1,
  };
}

function makeEliteTrial(): EliteTrialModalView {
  return {
    eliteTrialId: 'elite-f2-0',
    floor: 2,
    kind: 'iron_gauntlet',
    rewardKind: 'rare_relic',
    floorHostility: 12,
    enemyPreviewNames: ['碑印兽', '烛烬兽'],
  };
}

function makeUnit(overrides: Partial<UnitView> = {}): UnitView {
  return {
    instanceId: 'u1',
    speciesId: 'echo_eave',
    name: '檐铃枭',
    clan: 'echo',
    element: 'metal',
    side: 'ally',
    row: 'front',
    isActive: true,
    isBoss: false,
    hp: 48,
    maxHp: 56,
    shield: 0,
    weakness: 0,
    hostility: 0,
    charge: 1,
    maxCharge: 3,
    spd: 15,
    statuses: [],
    affixes: [],
    skills: [],
    ...overrides,
  };
}

function makePactRequest(): PactReplaceRequest {
  return {
    targetIndex: 0,
    targetName: '碑印兽',
    targetSpeciesId: 'seal_stele',
    targetClan: 'seal',
    targetElement: 'earth',
    targetAlreadyInCodex: false,
    chancePct: 76,
    recommendedSlotIndex: 2,
    slots: [
      {
        slotIndex: 0,
        unit: makeUnit({ instanceId: 'u0', isActive: true }),
        isLivingActive: true,
        isRecommended: false,
      },
      {
        slotIndex: 1,
        unit: makeUnit({
          instanceId: 'u1',
          speciesId: 'corrode_moss',
          name: '苔蚀兽',
          clan: 'corrode',
          element: 'wood',
          row: 'back',
          isActive: false,
        }),
        isLivingActive: false,
        isRecommended: false,
      },
      {
        slotIndex: 2,
        unit: makeUnit({
          instanceId: 'u2',
          speciesId: 'ember_candle',
          name: '残烛灵',
          clan: 'ember',
          element: 'fire',
          row: 'back',
          hp: 0,
          isActive: false,
        }),
        isLivingActive: false,
        isRecommended: true,
      },
    ],
  };
}

function makeCodexView(): CodexView {
  return {
    discoveredCount: 6,
    boundSpeciesCount: 4,
    totalSpecies: 36,
    completionPct: 11,
    globalBonusPct: 4,
    globalBonusSummary: '全队基础属性 +4%',
    nextTarget: { speciesId: 'seal_stele', floorLabel: '第 2 层', summary: '第 2 层追寻碑印兽' },
    entries: [],
  };
}

function makeSettlementView(): SettlementView {
  return {
    outcome: 'defeat',
    floorReached: 2,
    maxFloor: 5,
    turnsElapsed: 42,
    battlesWon: 5,
    pactsSucceeded: 1,
    pactsAttempted: 2,
    relicsCollected: 2,
    codexBoundCount: 4,
    previousCodexBoundCount: 3,
    codexDiscoveredCount: 6,
    codexTotalSpecies: 36,
    nextRunBonusPct: 4,
    nextRunBonusLabel: '+4%',
    runBonusDeltaLabel: '+1%',
    deathCauseName: '碑印兽',
    newlyBoundSpecies: ['碑印兽'],
    newlyBoundBeasts: [{ speciesId: 'seal_stele', name: '碑印兽', clan: 'seal', element: 'earth' }],
  };
}

function makeBaseCampView(): BaseCampView {
  return {
    runsAttempted: 3,
    runsCompleted: 1,
    bestFloor: 4,
    codexBoundCount: 6,
    codexTotalSpecies: 36,
    globalBonusPct: 6,
    globalBonusSummary: '全队属性 +6%',
    maxPartySize: 3,
    selectedStarterIds: ['echo_eave', 'corrode_moss'],
    defaultStarterIds: ['echo_eave', 'corrode_moss'],
    unlockedCount: 2,
    lockedCount: 1,
    lastRun: null,
    starters: [
      {
        speciesId: 'echo_eave',
        name: '檐铃枭',
        clan: 'echo',
        element: 'metal',
        rarity: 'common',
        roleLabel: '先手蓄鸣',
        habitatLabel: '第 1 层',
        minFloor: 1,
        maxHp: 56,
        atk: 18,
        def: 12,
        spd: 15,
        state: 'selected',
        selectedSlotNumber: 1,
        discovered: true,
        unlockedJustNow: false,
        unlockConditionLabel: '初始解锁',
        unlockProgressLabel: null,
      },
      {
        speciesId: 'corrode_moss',
        name: '苔蚀兽',
        clan: 'corrode',
        element: 'wood',
        rarity: 'common',
        roleLabel: '削甲挂弱',
        habitatLabel: '第 1 层',
        minFloor: 1,
        maxHp: 60,
        atk: 15,
        def: 14,
        spd: 12,
        state: 'selected',
        selectedSlotNumber: 2,
        discovered: true,
        unlockedJustNow: false,
        unlockConditionLabel: '初始解锁',
        unlockProgressLabel: null,
      },
      {
        speciesId: 'seal_stele',
        name: '碑印兽',
        clan: 'seal',
        element: 'earth',
        rarity: 'rare',
        roleLabel: '叠印厚盾',
        habitatLabel: '第 2 层',
        minFloor: 2,
        maxHp: 74,
        atk: 16,
        def: 20,
        spd: 9,
        state: 'locked',
        selectedSlotNumber: null,
        discovered: false,
        unlockedJustNow: false,
        unlockConditionLabel: '结契 1 次解锁',
        unlockProgressLabel: '0/1',
      },
    ],
  };
}

describe('R2-B modal focus reflow & closed-state DOM write governance', () => {
  let activeEnv: InstrumentedDomEnv | null = null;

  afterEach(() => {
    activeEnv?.restore();
    activeEnv = null;
  });

  it('performs 0 DOM writes and 0 focus() calls on repeated closed-state update(null) / close() across all 8 modals & overlays', () => {
    activeEnv = installInstrumentedDom();
    const host = activeEnv.host as unknown as HTMLElement;
    const codex = makeCodexView();

    const shrine = mountShrineOfferModal(host, { onPick: vi.fn(), onSkip: vi.fn() });
    const altar = mountAltarOfferModal(host, { onChoose: vi.fn() });
    const vault = mountVaultOfferModal(host, { onChoose: vi.fn() });
    const sanctuary = mountSanctuaryModal(host, { onChoose: vi.fn() });
    const eliteTrial = mountEliteTrialModal(host, { onChoose: vi.fn() });
    const pact = mountPactReplaceModal(host, { onSelectSlot: vi.fn(), onCancel: vi.fn() });
    const settlement = mountSettlementOverlay(host, {
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
      onReturnToBaseCamp: vi.fn(),
    });
    const baseCamp = mountBaseCampOverlay(host, {
      onStartRun: vi.fn(),
      onOpenCodex: vi.fn(),
      onResetDefaultSquad: vi.fn(),
    });

    // 1. Initial closed state: 20 repeated closed-state ticks must cause 0 DOM writes and 0 focus() calls
    activeEnv.resetCounters();
    for (let i = 0; i < 20; i += 1) {
      shrine.update(null);
      altar.update(null);
      vault.update(null);
      sanctuary.update(null);
      eliteTrial.update(null);
      pact.close();
      settlement.update(null, codex, false, { reducedMotion: true });
      baseCamp.update(null);
    }
    expect(activeEnv.stats.domWrites).toBe(0);
    expect(activeEnv.stats.focusCalls).toHaveLength(0);

    // 2. Open and close every modal once, then repeat 20 closed-state ticks -> 0 DOM writes and 0 focus() calls
    shrine.update(makeShrineOffer());
    shrine.update(null);
    altar.update(makeAltarOffer());
    altar.update(null);
    vault.update(makeVaultPrompt());
    vault.update(null);
    sanctuary.update(makeSanctuaryPrompt());
    sanctuary.update(null);
    eliteTrial.update(makeEliteTrial());
    eliteTrial.update(null);
    pact.open(makePactRequest());
    pact.close();
    settlement.update(makeSettlementView(), codex, false, { reducedMotion: true });
    settlement.update(null, codex, false, { reducedMotion: true });
    baseCamp.update(makeBaseCampView(), { reducedMotion: true });
    baseCamp.update(null);

    activeEnv.resetCounters();
    for (let i = 0; i < 20; i += 1) {
      shrine.update(null);
      altar.update(null);
      vault.update(null);
      sanctuary.update(null);
      eliteTrial.update(null);
      pact.close();
      settlement.update(null, codex, false, { reducedMotion: true });
      baseCamp.update(null);
    }
    expect(activeEnv.stats.domWrites).toBe(0);
    expect(activeEnv.stats.focusCalls).toHaveLength(0);

    shrine.destroy();
    altar.destroy();
    vault.destroy();
    sanctuary.destroy();
    eliteTrial.destroy();
    pact.destroy();
    settlement.destroy();
    baseCamp.destroy();
  });

  it('keeps focus stable with 0 redundant focus() calls and 0 DOM writes on repeated open-state update(sameView) / open(sameRequest)', () => {
    activeEnv = installInstrumentedDom();
    const host = activeEnv.host as unknown as HTMLElement;
    const codex = makeCodexView();

    const cases: Array<{
      readonly name: string;
      readonly run: () => void;
    }> = [
      {
        name: 'shrineOfferModal',
        run: () => {
          const modal = mountShrineOfferModal(host, { onPick: vi.fn(), onSkip: vi.fn() });
          const view = makeShrineOffer();
          modal.update(view);
          const activeAfterOpen = activeEnv!.doc.activeElement;
          activeEnv!.resetCounters();
          for (let i = 0; i < 5; i += 1) {
            modal.update({ ...view, options: view.options.map((o) => ({ ...o })) });
          }
          expect(activeEnv!.stats.focusCalls).toHaveLength(0);
          expect(activeEnv!.stats.domWrites).toBe(0);
          expect(activeEnv!.doc.activeElement).toBe(activeAfterOpen);
          modal.destroy();
        },
      },
      {
        name: 'altarOfferModal',
        run: () => {
          const modal = mountAltarOfferModal(host, { onChoose: vi.fn() });
          const view = makeAltarOffer();
          modal.update(view);
          const activeAfterOpen = activeEnv!.doc.activeElement;
          activeEnv!.resetCounters();
          for (let i = 0; i < 5; i += 1) {
            modal.update({ ...view, memberPreviews: view.memberPreviews.map((m) => ({ ...m })) });
          }
          expect(activeEnv!.stats.focusCalls).toHaveLength(0);
          expect(activeEnv!.stats.domWrites).toBe(0);
          expect(activeEnv!.doc.activeElement).toBe(activeAfterOpen);
          modal.destroy();
        },
      },
      {
        name: 'vaultOfferModal',
        run: () => {
          const modal = mountVaultOfferModal(host, { onChoose: vi.fn() });
          const view = makeVaultPrompt();
          modal.update(view);
          const activeAfterOpen = activeEnv!.doc.activeElement;
          activeEnv!.resetCounters();
          for (let i = 0; i < 5; i += 1) {
            modal.update({ ...view });
          }
          expect(activeEnv!.stats.focusCalls).toHaveLength(0);
          expect(activeEnv!.stats.domWrites).toBe(0);
          expect(activeEnv!.doc.activeElement).toBe(activeAfterOpen);
          modal.destroy();
        },
      },
      {
        name: 'sanctuaryModal',
        run: () => {
          const modal = mountSanctuaryModal(host, { onChoose: vi.fn() });
          const view = makeSanctuaryPrompt();
          modal.update(view);
          const activeAfterOpen = activeEnv!.doc.activeElement;
          activeEnv!.resetCounters();
          for (let i = 0; i < 5; i += 1) {
            modal.update({ ...view });
          }
          expect(activeEnv!.stats.focusCalls).toHaveLength(0);
          expect(activeEnv!.stats.domWrites).toBe(0);
          expect(activeEnv!.doc.activeElement).toBe(activeAfterOpen);
          modal.destroy();
        },
      },
      {
        name: 'eliteTrialModal',
        run: () => {
          const modal = mountEliteTrialModal(host, { onChoose: vi.fn() });
          const view = makeEliteTrial();
          modal.update(view);
          const activeAfterOpen = activeEnv!.doc.activeElement;
          activeEnv!.resetCounters();
          for (let i = 0; i < 5; i += 1) {
            modal.update({ ...view, enemyPreviewNames: [...(view.enemyPreviewNames ?? [])] });
          }
          expect(activeEnv!.stats.focusCalls).toHaveLength(0);
          expect(activeEnv!.stats.domWrites).toBe(0);
          expect(activeEnv!.doc.activeElement).toBe(activeAfterOpen);
          modal.destroy();
        },
      },
      {
        name: 'pactReplaceModal',
        run: () => {
          const modal = mountPactReplaceModal(host, { onSelectSlot: vi.fn(), onCancel: vi.fn() });
          const req = makePactRequest();
          modal.open(req);
          const activeAfterOpen = activeEnv!.doc.activeElement;
          activeEnv!.resetCounters();
          for (let i = 0; i < 5; i += 1) {
            modal.open({ ...req, slots: req.slots.map((s) => ({ ...s, unit: { ...s.unit } })) });
          }
          expect(activeEnv!.stats.focusCalls).toHaveLength(0);
          expect(activeEnv!.stats.domWrites).toBe(0);
          expect(activeEnv!.doc.activeElement).toBe(activeAfterOpen);
          modal.destroy();
        },
      },
      {
        name: 'settlementOverlay',
        run: () => {
          const overlay = mountSettlementOverlay(host, {
            onRestartRun: vi.fn(),
            onOpenCodex: vi.fn(),
            onReturnToBaseCamp: vi.fn(),
          });
          const view = makeSettlementView();
          overlay.update(view, codex, false, { reducedMotion: true });
          const activeAfterOpen = activeEnv!.doc.activeElement;
          activeEnv!.resetCounters();
          for (let i = 0; i < 5; i += 1) {
            overlay.update({ ...view }, { ...codex }, false, { reducedMotion: true });
          }
          expect(activeEnv!.stats.focusCalls).toHaveLength(0);
          expect(activeEnv!.stats.domWrites).toBe(0);
          expect(activeEnv!.doc.activeElement).toBe(activeAfterOpen);
          overlay.destroy();
        },
      },
      {
        name: 'baseCampOverlay',
        run: () => {
          const overlay = mountBaseCampOverlay(host, {
            onStartRun: vi.fn(),
            onOpenCodex: vi.fn(),
            onResetDefaultSquad: vi.fn(),
          });
          const view = makeBaseCampView();
          overlay.update(view, { reducedMotion: true });
          const activeAfterOpen = activeEnv!.doc.activeElement;
          activeEnv!.resetCounters();
          for (let i = 0; i < 5; i += 1) {
            overlay.update(
              {
                ...view,
                selectedStarterIds: [...view.selectedStarterIds],
                starters: view.starters.map((s) => ({ ...s })),
              },
              { reducedMotion: true },
            );
          }
          expect(activeEnv!.stats.focusCalls).toHaveLength(0);
          expect(activeEnv!.stats.domWrites).toBe(0);
          expect(activeEnv!.doc.activeElement).toBe(activeAfterOpen);
          overlay.destroy();
        },
      },
    ];

    for (const c of cases) {
      c.run();
    }
  });

  it('passes { preventScroll: true } to every focus() call and gracefully falls back if a mock throws on FocusOptions', () => {
    activeEnv = installInstrumentedDom();
    const host = activeEnv.host as unknown as HTMLElement;
    const codex = makeCodexView();

    const opener = activeEnv.doc.createElement('button');
    activeEnv.body.appendChild(opener);
    opener.focus();
    opener.throwOnFocusOptions = true;

    activeEnv.resetCounters();

    // Verify all 8 modals pass { preventScroll: true } on open, Tab wrap, and restoreFocus (including fallback on throwing opener)
    const shrine = mountShrineOfferModal(host, { onPick: vi.fn(), onSkip: vi.fn() });
    shrine.update(makeShrineOffer());
    activeEnv.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
    shrine.update(null);
    expect(activeEnv.doc.activeElement).toBe(opener);
    shrine.destroy();

    const altar = mountAltarOfferModal(host, { onChoose: vi.fn() });
    altar.update(makeAltarOffer());
    activeEnv.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
    altar.update(null);
    expect(activeEnv.doc.activeElement).toBe(opener);
    altar.destroy();

    const vault = mountVaultOfferModal(host, { onChoose: vi.fn() });
    vault.update(makeVaultPrompt());
    activeEnv.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
    vault.update(null);
    expect(activeEnv.doc.activeElement).toBe(opener);
    vault.destroy();

    const sanctuary = mountSanctuaryModal(host, { onChoose: vi.fn() });
    sanctuary.update(makeSanctuaryPrompt());
    activeEnv.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
    sanctuary.update(null);
    expect(activeEnv.doc.activeElement).toBe(opener);
    sanctuary.destroy();

    const eliteTrial = mountEliteTrialModal(host, { onChoose: vi.fn() });
    eliteTrial.update(makeEliteTrial());
    activeEnv.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
    eliteTrial.update(null);
    expect(activeEnv.doc.activeElement).toBe(opener);
    eliteTrial.destroy();

    const pact = mountPactReplaceModal(host, { onSelectSlot: vi.fn(), onCancel: vi.fn() });
    pact.open(makePactRequest());
    activeEnv.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
    pact.close();
    expect(activeEnv.doc.activeElement).toBe(opener);
    pact.destroy();

    const settlement = mountSettlementOverlay(host, {
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
      onReturnToBaseCamp: vi.fn(),
    });
    settlement.update(makeSettlementView(), codex, false, { reducedMotion: true });
    activeEnv.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
    settlement.update(null, codex, false, { reducedMotion: true });
    settlement.destroy();

    const baseCamp = mountBaseCampOverlay(host, {
      onStartRun: vi.fn(),
      onOpenCodex: vi.fn(),
      onResetDefaultSquad: vi.fn(),
    });
    baseCamp.update(makeBaseCampView(), { reducedMotion: true });
    activeEnv.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
    baseCamp.update(null);
    baseCamp.destroy();

    // Every non-fallback focus call MUST pass { preventScroll: true }
    const nonFallbackCalls = activeEnv.stats.focusCalls.filter((c) => c.argCount > 0);
    expect(nonFallbackCalls.length).toBeGreaterThanOrEqual(16);
    for (const call of nonFallbackCalls) {
      expect(call.options).toEqual({ preventScroll: true });
    }
    // Fallback calls only happen immediately after throwing on opener with options
    const fallbackCalls = activeEnv.stats.focusCalls.filter((c) => c.argCount === 0);
    expect(fallbackCalls).toHaveLength(6);
    for (const fb of fallbackCalls) {
      expect(fb.target).toBe(opener);
    }
  });

  it('never calls document.body.focus(), never steals focus from external elements on close, and restores focus when focus remained inside the modal', () => {
    activeEnv = installInstrumentedDom();
    const host = activeEnv.host as unknown as HTMLElement;
    const opener = activeEnv.doc.createElement('button');
    const outsideBtn = activeEnv.doc.createElement('button');
    activeEnv.body.appendChild(opener);
    activeEnv.body.appendChild(outsideBtn);

    const modalFactories: Array<{
      readonly name: string;
      readonly mount: () => {
        open(): void;
        close(): void;
        clickPrimary(): void;
        destroy(): void;
      };
    }> = [
      {
        name: 'shrineOfferModal',
        mount: () => {
          const m = mountShrineOfferModal(host, { onPick: vi.fn(), onSkip: vi.fn() });
          return {
            open: () => m.update(makeShrineOffer()),
            close: () => m.update(null),
            clickPrimary: () => activeEnv!.host.findByClass('nc-shrine-skip-btn')!.click(),
            destroy: () => m.destroy(),
          };
        },
      },
      {
        name: 'altarOfferModal',
        mount: () => {
          const m = mountAltarOfferModal(host, { onChoose: vi.fn() });
          return {
            open: () => m.update(makeAltarOffer()),
            close: () => m.update(null),
            clickPrimary: () => activeEnv!.host.findByClass('nc-altar-leave-btn')!.click(),
            destroy: () => m.destroy(),
          };
        },
      },
      {
        name: 'vaultOfferModal',
        mount: () => {
          const m = mountVaultOfferModal(host, { onChoose: vi.fn() });
          return {
            open: () => m.update(makeVaultPrompt()),
            close: () => m.update(null),
            clickPrimary: () => activeEnv!.host.findByClass('nc-vault-leave-btn')!.click(),
            destroy: () => m.destroy(),
          };
        },
      },
      {
        name: 'sanctuaryModal',
        mount: () => {
          const m = mountSanctuaryModal(host, { onChoose: vi.fn() });
          return {
            open: () => m.update(makeSanctuaryPrompt()),
            close: () => m.update(null),
            clickPrimary: () => activeEnv!.host.findByClass('nc-sanctuary-leave-btn')!.click(),
            destroy: () => m.destroy(),
          };
        },
      },
      {
        name: 'eliteTrialModal',
        mount: () => {
          const m = mountEliteTrialModal(host, { onChoose: vi.fn() });
          return {
            open: () => m.update(makeEliteTrial()),
            close: () => m.update(null),
            clickPrimary: () => activeEnv!.host.findByClass('nc-elite-trial-leave-btn')!.click(),
            destroy: () => m.destroy(),
          };
        },
      },
      {
        name: 'pactReplaceModal',
        mount: () => {
          const m = mountPactReplaceModal(host, { onSelectSlot: vi.fn(), onCancel: vi.fn() });
          return {
            open: () => m.open(makePactRequest()),
            close: () => m.close(),
            clickPrimary: () => activeEnv!.host.findByClass('nc-pact-replace-cancel')!.click(),
            destroy: () => m.destroy(),
          };
        },
      },
    ];

    for (const entry of modalFactories) {
      const ctrl = entry.mount();

      // Case A: Opened from document.body (normal canvas gameplay) -> close must NEVER call document.body.focus()
      activeEnv.doc.activeElement = activeEnv.body;
      ctrl.open();
      activeEnv.resetCounters();
      ctrl.close();
      expect(activeEnv.stats.focusCalls, `${entry.name} body-open close focusCalls`).toHaveLength(0);

      // Case B: Opened from opener, then focus moved to external control -> close must NOT steal focus
      opener.focus();
      ctrl.open();
      outsideBtn.focus();
      activeEnv.resetCounters();
      ctrl.close();
      expect(activeEnv.stats.focusCalls, `${entry.name} external-focus close focusCalls`).toHaveLength(0);
      expect(activeEnv.doc.activeElement, `${entry.name} external-focus preserved`).toBe(outsideBtn);

      // Case C: Opened from opener, focus stays inside modal -> close restores focus to opener
      opener.focus();
      ctrl.open();
      activeEnv.resetCounters();
      ctrl.close();
      expect(activeEnv.stats.focusCalls, `${entry.name} inside-focus restore`).toHaveLength(1);
      expect(activeEnv.stats.focusCalls[0]!.target).toBe(opener);
      expect(activeEnv.stats.focusCalls[0]!.options).toEqual({ preventScroll: true });
      expect(activeEnv.doc.activeElement).toBe(opener);

      // Case D: Opened from opener, modal button click blurs internally then closes -> still restores focus to opener
      opener.focus();
      ctrl.open();
      activeEnv.resetCounters();
      ctrl.clickPrimary();
      ctrl.close();
      expect(activeEnv.doc.activeElement, `${entry.name} click-blur restore`).toBe(opener);
      expect(activeEnv.stats.focusCalls).toHaveLength(1);
      expect(activeEnv.stats.focusCalls[0]!.target).toBe(opener);

      // Case E: Opened from opener, then opener becomes disconnected -> close skips focus()
      opener.focus();
      ctrl.open();
      opener.isConnected = false;
      activeEnv.resetCounters();
      ctrl.close();
      expect(activeEnv.stats.focusCalls, `${entry.name} disconnected opener skipped`).toHaveLength(0);
      opener.isConnected = true;

      // Case F: Clicking backdrop / non-button area drops activeElement to body, then Esc/close still restores opener
      opener.focus();
      ctrl.open();
      activeEnv.doc.activeElement = activeEnv.body;
      activeEnv.resetCounters();
      ctrl.close();
      expect(activeEnv.doc.activeElement, `${entry.name} backdrop-blur close restores opener`).toBe(
        opener,
      );
      expect(activeEnv.stats.focusCalls).toHaveLength(1);
      expect(activeEnv.stats.focusCalls[0]!.target).toBe(opener);

      ctrl.destroy();
    }
  });

  it('updates DOM when pactReplaceModal or baseCampOverlay signatures change, guards null targetBaseStats, and unhides baseCamp backdrop before sync scroll cue', () => {
    activeEnv = installInstrumentedDom();
    const host = activeEnv.host as unknown as HTMLElement;

    // 1. pactReplaceModal updates DOM on signature change and safely tolerates targetBaseStats: null
    const pact = mountPactReplaceModal(host, { onSelectSlot: vi.fn(), onCancel: vi.fn() });
    const req1 = makePactRequest();
    pact.open(req1);
    const titleEl = activeEnv.host.findByClass('nc-pact-replace-title')!;
    expect(titleEl.textContent).toContain('76%');

    const req2: PactReplaceRequest = {
      ...req1,
      chancePct: 91,
      recommendedSlotIndex: 1,
      targetBaseStats: null as unknown as PactReplaceRequest['targetBaseStats'],
    };
    expect(() => pact.open(req2)).not.toThrow();
    expect(titleEl.textContent).toContain('91%');
    const updatedSlots = activeEnv.host.findAll((el) =>
      el.classList.contains('nc-pact-replace-slot'),
    );
    expect(updatedSlots[1]!.classList.contains('nc-pact-replace-slot--recommended')).toBe(true);
    expect(activeEnv.doc.activeElement).toBe(updatedSlots[1]);
    pact.destroy();

    // 2. baseCampOverlay updates DOM on signature change AND unhides backdrop before sync scroll cue (no rAF)
    const baseCamp = mountBaseCampOverlay(host, {
      onStartRun: vi.fn(),
      onOpenCodex: vi.fn(),
      onResetDefaultSquad: vi.fn(),
    });
    const backdrop = activeEnv.host.findByClass('nc-basecamp-backdrop')!;
    const rosterGrid = activeEnv.host.findByClass('nc-basecamp-roster-grid')!;
    let hiddenDuringSyncScrollRead: boolean | null = null;
    Object.defineProperty(rosterGrid, 'scrollHeight', {
      configurable: true,
      get() {
        hiddenDuringSyncScrollRead = backdrop.hidden;
        return 760;
      },
    });
    rosterGrid.clientHeight = 400;

    const view1 = makeBaseCampView();
    baseCamp.update(view1, { reducedMotion: true });
    expect(hiddenDuringSyncScrollRead).toBe(false);
    expect(activeEnv.host.findByClass('nc-basecamp-career-pill')!.textContent).toContain('已潜 3 局');

    const view2: BaseCampView = {
      ...view1,
      runsAttempted: 7,
      codexBoundCount: 12,
      selectedStarterIds: ['echo_eave'],
      starters: view1.starters.map((s) =>
        s.speciesId === 'corrode_moss'
          ? { ...s, state: 'unlocked' as const, selectedSlotNumber: null }
          : s,
      ),
    };
    baseCamp.update(view2, { reducedMotion: true });
    expect(activeEnv.host.findByClass('nc-basecamp-career-pill')!.textContent).toContain('已潜 7 局');
    expect(activeEnv.host.findByClass('nc-basecamp-resonance-text')!.textContent).toContain(
      '12/36',
    );
    baseCamp.destroy();
  });

  it('never aborts callbacks or lifecycle when focus() throws unconditionally across all 6 focus-restoring modals', () => {
    activeEnv = installInstrumentedDom();
    const host = activeEnv.host as unknown as HTMLElement;
    const opener = activeEnv.doc.createElement('button');
    activeEnv.body.appendChild(opener);

    // 1. pactReplaceModal: throwing opener.focus() must NOT abort onSelectSlot or onCancel
    const onSelectSlot = vi.fn();
    const onCancel = vi.fn();
    const pact = mountPactReplaceModal(host, { onSelectSlot, onCancel });

    opener.focus();
    pact.open(makePactRequest());
    opener.throwAlwaysOnFocus = true;
    expect(() =>
      activeEnv!.dispatchWindowKeyDown({ key: '2', code: 'Digit2' }),
    ).not.toThrow();
    expect(onSelectSlot).toHaveBeenCalledTimes(1);
    expect(onSelectSlot).toHaveBeenLastCalledWith(0, 1);

    opener.throwAlwaysOnFocus = false;
    opener.focus();
    pact.open(makePactRequest());
    opener.throwAlwaysOnFocus = true;
    expect(() =>
      activeEnv!.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' }),
    ).not.toThrow();
    expect(onCancel).toHaveBeenCalledTimes(1);

    // Clicking backdrop on pactReplaceModal also restores focus (or swallows throw cleanly) and triggers onCancel
    opener.throwAlwaysOnFocus = false;
    opener.focus();
    pact.open(makePactRequest());
    activeEnv.doc.activeElement = activeEnv.body;
    activeEnv.host.findByClass('nc-pact-replace-backdrop')!.click();
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(activeEnv.doc.activeElement).toBe(opener);
    pact.destroy();

    // 2. Five choice modals: throwing opener/button focus() never breaks update(), keydown(), or destroy()
    const choiceRuns: Array<() => void> = [
      () => {
        const m = mountShrineOfferModal(host, { onPick: vi.fn(), onSkip: vi.fn() });
        opener.focus();
        m.update(makeShrineOffer());
        const skipBtn = activeEnv!.host.findByClass('nc-shrine-skip-btn')!;
        skipBtn.throwAlwaysOnFocus = true;
        opener.throwAlwaysOnFocus = true;
        expect(() =>
          activeEnv!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true }),
        ).not.toThrow();
        expect(() => m.update(null)).not.toThrow();
        m.update(makeShrineOffer());
        expect(() => m.destroy()).not.toThrow();
      },
      () => {
        const m = mountAltarOfferModal(host, { onChoose: vi.fn() });
        opener.focus();
        m.update(makeAltarOffer());
        opener.throwAlwaysOnFocus = true;
        expect(() =>
          activeEnv!.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' }),
        ).not.toThrow();
        expect(() => m.update(null)).not.toThrow();
        m.update(makeAltarOffer());
        expect(() => m.destroy()).not.toThrow();
      },
      () => {
        const m = mountVaultOfferModal(host, { onChoose: vi.fn() });
        opener.focus();
        m.update(makeVaultPrompt());
        opener.throwAlwaysOnFocus = true;
        expect(() =>
          activeEnv!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true }),
        ).not.toThrow();
        expect(() => m.update(null)).not.toThrow();
        m.update(makeVaultPrompt());
        expect(() => m.destroy()).not.toThrow();
      },
      () => {
        const m = mountSanctuaryModal(host, { onChoose: vi.fn() });
        opener.focus();
        m.update(makeSanctuaryPrompt());
        opener.throwAlwaysOnFocus = true;
        expect(() =>
          activeEnv!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true }),
        ).not.toThrow();
        expect(() => m.update(null)).not.toThrow();
        m.update(makeSanctuaryPrompt());
        expect(() => m.destroy()).not.toThrow();
      },
      () => {
        const m = mountEliteTrialModal(host, { onChoose: vi.fn() });
        opener.focus();
        m.update(makeEliteTrial());
        opener.throwAlwaysOnFocus = true;
        expect(() =>
          activeEnv!.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' }),
        ).not.toThrow();
        expect(() => m.update(null)).not.toThrow();
        m.update(makeEliteTrial());
        expect(() => m.destroy()).not.toThrow();
      },
    ];

    for (const run of choiceRuns) {
      opener.throwAlwaysOnFocus = false;
      run();
    }
  });

  it('handles undefined activeElement, undefined isConnected, missing/0-arg replaceChildren, open destroy() focus restore, post-destroy 0 DOM writes, and non-stealing live re-renders', () => {
    activeEnv = installInstrumentedDom();
    const host = activeEnv.host as unknown as HTMLElement;
    const opener = activeEnv.doc.createElement('button');
    const outsideBtn = activeEnv.doc.createElement('button');
    activeEnv.body.appendChild(opener);
    activeEnv.body.appendChild(outsideBtn);

    // 1. activeElement === undefined (minimal DOM mock) must NOT be misclassified as external focus on live re-render
    const altar = mountAltarOfferModal(host, { onChoose: vi.fn() });
    (activeEnv.doc as unknown as { activeElement: unknown }).activeElement = undefined;
    altar.update(makeAltarOffer());
    const firstOfferBtn = activeEnv.host.findByClass('nc-altar-option--offer')!;
    expect(activeEnv.doc.activeElement).toBe(firstOfferBtn);
    (activeEnv.doc as unknown as { activeElement: unknown }).activeElement = undefined;
    altar.update({ ...makeAltarOffer(), hpCostPct: 25, totalHpSacrificed: 38 });
    const rebuiltOfferBtn = activeEnv.host.findByClass('nc-altar-option--offer')!;
    expect(rebuiltOfferBtn).not.toBe(firstOfferBtn);
    expect(activeEnv.doc.activeElement).toBe(rebuiltOfferBtn);
    altar.destroy();

    // 2. isConnected === undefined opener still restores focus cleanly
    opener.isConnected = undefined;
    opener.focus();
    const shrineForUndefConn = mountShrineOfferModal(host, { onPick: vi.fn(), onSkip: vi.fn() });
    shrineForUndefConn.update(makeShrineOffer());
    shrineForUndefConn.update(null);
    expect(activeEnv.doc.activeElement).toBe(opener);
    shrineForUndefConn.destroy();
    opener.isConnected = true;

    // 3. Missing replaceChildren AND 0-arg replaceChildren() stub compatibility across all 6 choice/pact modals
    const origCreateElement = activeEnv.doc.createElement.bind(activeEnv.doc);
    for (const mode of ['missing', 'zero-arg'] as const) {
      activeEnv.doc.createElement = (tag: string) => {
        const el = origCreateElement(tag);
        if (mode === 'missing') {
          Object.defineProperty(el, 'replaceChildren', {
            value: undefined,
            configurable: true,
            writable: true,
          });
        } else {
          Object.defineProperty(el, 'replaceChildren', {
            value() {
              for (const c of el.children) {
                c.parentNode = null;
              }
              el.children.length = 0;
            },
            configurable: true,
            writable: true,
          });
        }
        return el;
      };

      const mShrine = mountShrineOfferModal(host, { onPick: vi.fn(), onSkip: vi.fn() });
      mShrine.update(makeShrineOffer());
      expect(
        activeEnv.host.findAll((el) => el.classList.contains('nc-shrine-card')).length,
        `shrine ${mode}`,
      ).toBe(2);
      mShrine.update(null);
      expect(activeEnv.host.findAll((el) => el.classList.contains('nc-shrine-card'))).toHaveLength(0);
      mShrine.destroy();

      const mAltar = mountAltarOfferModal(host, { onChoose: vi.fn() });
      mAltar.update(makeAltarOffer());
      expect(
        activeEnv.host.findAll((el) => el.classList.contains('nc-altar-option')).length,
        `altar ${mode}`,
      ).toBe(2);
      mAltar.update(null);
      expect(activeEnv.host.findAll((el) => el.classList.contains('nc-altar-option'))).toHaveLength(0);
      mAltar.destroy();

      const mVault = mountVaultOfferModal(host, { onChoose: vi.fn() });
      mVault.update(makeVaultPrompt());
      expect(
        activeEnv.host.findAll((el) => el.classList.contains('nc-vault-option')).length,
        `vault ${mode}`,
      ).toBe(2);
      mVault.update(null);
      expect(activeEnv.host.findAll((el) => el.classList.contains('nc-vault-option'))).toHaveLength(0);
      mVault.destroy();

      const mSanc = mountSanctuaryModal(host, { onChoose: vi.fn() });
      mSanc.update(makeSanctuaryPrompt());
      expect(
        activeEnv.host.findAll((el) => el.classList.contains('nc-sanctuary-card')).length,
        `sanctuary ${mode}`,
      ).toBe(2);
      mSanc.update(null);
      expect(activeEnv.host.findAll((el) => el.classList.contains('nc-sanctuary-card'))).toHaveLength(
        0,
      );
      mSanc.destroy();

      const mElite = mountEliteTrialModal(host, { onChoose: vi.fn() });
      mElite.update(makeEliteTrial());
      expect(
        activeEnv.host.findAll((el) => el.classList.contains('nc-elite-trial-option')).length,
        `elite ${mode}`,
      ).toBe(2);
      mElite.update(null);
      expect(
        activeEnv.host.findAll((el) => el.classList.contains('nc-elite-trial-option')),
      ).toHaveLength(0);
      mElite.destroy();

      const mPact = mountPactReplaceModal(host, { onSelectSlot: vi.fn(), onCancel: vi.fn() });
      mPact.open(makePactRequest());
      expect(
        activeEnv.host.findAll((el) => el.classList.contains('nc-pact-replace-slot')).length,
        `pact ${mode}`,
      ).toBe(3);
      mPact.close();
      expect(
        activeEnv.host.findAll((el) => el.classList.contains('nc-pact-replace-slot')),
      ).toHaveLength(0);
      mPact.destroy();
    }
    activeEnv.doc.createElement = origCreateElement;

    // 4. Open-state destroy() restores focus, post-destroy update(null) does 0 DOM writes, and live re-render respects external focus
    const liveRerenderCases: Array<{
      readonly name: string;
      readonly run: () => void;
    }> = [
      {
        name: 'shrineOfferModal',
        run: () => {
          const m = mountShrineOfferModal(host, { onPick: vi.fn(), onSkip: vi.fn() });
          opener.focus();
          m.update(makeShrineOffer());
          outsideBtn.focus();
          activeEnv!.resetCounters();
          m.update({ ...makeShrineOffer(), shrineId: 'shrine-f1-next' });
          expect(activeEnv!.stats.focusCalls).toHaveLength(0);
          expect(activeEnv!.doc.activeElement).toBe(outsideBtn);

          // Move focus back inside modal -> destroy() while open restores opener
          activeEnv!.host.findByClass('nc-shrine-card')!.focus();
          m.destroy();
          expect(activeEnv!.doc.activeElement).toBe(opener);

          activeEnv!.resetCounters();
          m.update(null);
          expect(activeEnv!.stats.domWrites).toBe(0);
          expect(activeEnv!.stats.focusCalls).toHaveLength(0);
        },
      },
      {
        name: 'altarOfferModal',
        run: () => {
          const m = mountAltarOfferModal(host, { onChoose: vi.fn() });
          opener.focus();
          m.update(makeAltarOffer());
          outsideBtn.focus();
          activeEnv!.resetCounters();
          m.update({ ...makeAltarOffer(), altarId: 'altar-f2-next' });
          expect(activeEnv!.stats.focusCalls).toHaveLength(0);
          expect(activeEnv!.doc.activeElement).toBe(outsideBtn);

          activeEnv!.host.findByClass('nc-altar-option--offer')!.focus();
          m.destroy();
          expect(activeEnv!.doc.activeElement).toBe(opener);

          activeEnv!.resetCounters();
          m.update(null);
          expect(activeEnv!.stats.domWrites).toBe(0);
          expect(activeEnv!.stats.focusCalls).toHaveLength(0);
        },
      },
      {
        name: 'vaultOfferModal',
        run: () => {
          const m = mountVaultOfferModal(host, { onChoose: vi.fn() });
          opener.focus();
          m.update(makeVaultPrompt());
          outsideBtn.focus();
          activeEnv!.resetCounters();
          m.update({ ...makeVaultPrompt(), vaultId: 'vault-f2-next' });
          expect(activeEnv!.stats.focusCalls).toHaveLength(0);
          expect(activeEnv!.doc.activeElement).toBe(outsideBtn);

          activeEnv!.host.findByClass('nc-vault-option--plunder')!.focus();
          m.destroy();
          expect(activeEnv!.doc.activeElement).toBe(opener);

          activeEnv!.resetCounters();
          m.update(null);
          expect(activeEnv!.stats.domWrites).toBe(0);
          expect(activeEnv!.stats.focusCalls).toHaveLength(0);
        },
      },
      {
        name: 'sanctuaryModal',
        run: () => {
          const m = mountSanctuaryModal(host, { onChoose: vi.fn() });
          opener.focus();
          m.update(makeSanctuaryPrompt());
          outsideBtn.focus();
          activeEnv!.resetCounters();
          m.update({ ...makeSanctuaryPrompt(), sanctuaryId: 'sanc-f2-next' });
          expect(activeEnv!.stats.focusCalls).toHaveLength(0);
          expect(activeEnv!.doc.activeElement).toBe(outsideBtn);

          activeEnv!.host.findByClass('nc-sanctuary-card')!.focus();
          m.destroy();
          expect(activeEnv!.doc.activeElement).toBe(opener);

          activeEnv!.resetCounters();
          m.update(null);
          expect(activeEnv!.stats.domWrites).toBe(0);
          expect(activeEnv!.stats.focusCalls).toHaveLength(0);
        },
      },
      {
        name: 'eliteTrialModal',
        run: () => {
          const m = mountEliteTrialModal(host, { onChoose: vi.fn() });
          opener.focus();
          m.update(makeEliteTrial());
          outsideBtn.focus();
          activeEnv!.resetCounters();
          m.update({ ...makeEliteTrial(), eliteTrialId: 'elite-f2-next' });
          expect(activeEnv!.stats.focusCalls).toHaveLength(0);
          expect(activeEnv!.doc.activeElement).toBe(outsideBtn);

          activeEnv!.host.findByClass('nc-elite-trial-option--accept')!.focus();
          m.destroy();
          expect(activeEnv!.doc.activeElement).toBe(opener);

          activeEnv!.resetCounters();
          m.update(null);
          expect(activeEnv!.stats.domWrites).toBe(0);
          expect(activeEnv!.stats.focusCalls).toHaveLength(0);
        },
      },
    ];

    for (const c of liveRerenderCases) {
      c.run();
    }
  });

  it('passes static hygiene redlines across all 8 modified modal/overlay files and this test file', () => {
    const ownedUiFiles = [
      'src/ui/shrineOfferModal.ts',
      'src/ui/altarOfferModal.ts',
      'src/ui/vaultOfferModal.ts',
      'src/ui/sanctuaryModal.ts',
      'src/ui/eliteTrialModal.ts',
      'src/ui/pactReplaceModal.ts',
      'src/ui/settlementOverlay.ts',
      'src/ui/baseCampOverlay.ts',
    ];
    const allCheckedFiles = [...ownedUiFiles, 'tests/perf-r2b-modal-focus-reflow.test.ts'];
    const forbiddenTerms = [
      ['po', 'ke'].join(''),
      ['po', 'k\u00e9mon'].join(''),
      ['pocket ', 'monster'].join(''),
      ['pal', 'world'].join(''),
      ['\u5b9d\u53ef', '\u68a6'].join(''),
      ['\u7cbe\u7075', '\u7403'].join(''),
      ['\u5927\u5e08', '\u7403'].join(''),
      ['\u5e15', '\u9c81'].join(''),
      ['\u795e\u5947', '\u5b9d\u8d1d'].join(''),
      ['\u53e3\u888b', '\u5996\u602a'].join(''),
    ];
    const explicitAnyRegex = new RegExp(
      [':\\s*an', 'y\\b|\\bas\\s+an', 'y\\b|<an', 'y>'].join(''),
    );
    const suppressionsRegex = new RegExp(
      [
        ['@ts', '-ignore'].join(''),
        ['@ts', '-expect-error'].join(''),
        ['eslint', '-disable'].join(''),
      ].join('|'),
    );
    const blurToken = ['shadow', 'Blur'].join('');
    const pureHexRegex = new RegExp(['#(?:f', 'ff|0', '00)\\b'].join(''), 'i');
    const jsonStringifyToken = ['JSON', '.stringify'].join('');

    for (const relPath of allCheckedFiles) {
      const src = readFileSync(resolve(process.cwd(), relPath), 'utf8');
      expect(src, `${relPath} zero explicit any`).not.toMatch(explicitAnyRegex);
      expect(src, `${relPath} zero lint/ts suppression`).not.toMatch(suppressionsRegex);
      expect(src, `${relPath} zero shadow blur`).not.toContain(blurToken);
      expect(src, `${relPath} zero pure hex`).not.toMatch(pureHexRegex);
      expect(src, `${relPath} zero json stringify`).not.toContain(jsonStringifyToken);
      const lower = src.toLowerCase();
      for (const term of forbiddenTerms) {
        expect(lower, `${relPath} forbidden term`).not.toContain(term);
      }
    }

    for (const relPath of ownedUiFiles) {
      const src = readFileSync(resolve(process.cwd(), relPath), 'utf8');
      // Every .focus( call in each UI file must be inside focusElementSafely (exact 2 calls: options + fallback)
      const focusMatches = src.match(/\.focus(?:\?\.)?\(/g) ?? [];
      expect(focusMatches, `${relPath} routes all focus through focusElementSafely`).toHaveLength(2);
      expect(src, `${relPath} passes preventScroll: true`).toContain('preventScroll: true');
    }
  });
});
