import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const phaserTexturesState = {
  exists: false,
};

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => phaserTexturesState.exists,
        remove: () => {
          phaserTexturesState.exists = false;
        },
        createCanvas: () => {
          phaserTexturesState.exists = true;
          return {
            getContext: () => null,
            refresh: () => {},
          };
        },
      };
      public readonly add = {
        image: () => ({ destroy: () => {} }),
      };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, step, type RunState } from '../src/sim/index';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type { ShrineOfferView } from '../src/ui/viewModel';

// =============================================================================
// Helpers
// =============================================================================

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  Object.freeze(value);
  for (const key of Object.keys(value as Record<string, unknown>)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

function createExploreStateWithNodes(seed: number): {
  readonly state: RunState;
  readonly altarId: string;
  readonly trialId: string;
  readonly relicIds: readonly string[];
} {
  const base = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
    maxFloors: 5,
    vaultMode: true,
    sanctuaryMode: true,
    altarMode: true,
    eliteTrialMode: true,
    battleRewardMode: true,
    shrineChoiceMode: true,
  });

  const pos = { ...base.dungeon.playerPos };
  const altarId = 'altar_r104_0';
  const trialId = 'trial_r104_0';
  const owned = new Set(base.relics.map((r) => r.id));
  const relicIds = CONTENT_PACK.relics
    .map((r) => r.id)
    .filter((id) => !owned.has(id))
    .slice(0, 6);

  const state: RunState = {
    ...base,
    phase: 'explore',
    dungeon: {
      ...base.dungeon,
      playerPos: pos,
      altars: [
        {
          id: altarId,
          pos,
          kind: 'vitality_pact',
          hpCostPct: 20,
          used: false,
        },
      ],
      eliteTrials: [
        {
          id: trialId,
          pos,
          kind: 'ember_crucible',
          rewardKind: 'rare_relic',
          resolved: false,
        },
      ],
    },
  };

  return { state, altarId, trialId, relicIds };
}

function parseRuleZIndex(cssWithoutComments: string, selector: string): number {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(cssWithoutComments);
  expect(match, `Expected CSS rule for ${selector}`).not.toBeNull();
  const zMatch = /z-index:\s*(-?\d+)/.exec(match![1]!);
  expect(zMatch, `Expected z-index inside ${selector}`).not.toBeNull();
  return Number.parseInt(zMatch![1]!, 10);
}

// =============================================================================
// Minimal Headless DOM Harness for Modal Z-Index & Mounted Scene E2E
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;

class FakeElement {
  public readonly nodeType = 1;
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = -1;
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public parentNode: FakeElement | null = null;
  public parentElement: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  private _textContent = '';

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
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(value: string) {
    this._textContent = value;
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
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
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of [...this.children]) this.removeChild(c);
    this._textContent = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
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
    listener: (event: unknown) => void,
    options?: boolean | { readonly capture?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    this.listeners.push({ type, listener, capture });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    options?: boolean | { readonly capture?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const idx = this.listeners.findIndex(
      (e) => e.type === type && e.listener === listener && e.capture === capture,
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public focus(): void {
    if (activeDoc) activeDoc.activeElement = this;
  }

  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) activeDoc.activeElement = null;
  }

  public contains(target: unknown): boolean {
    let cur = target as FakeElement | null;
    while (cur !== null && cur !== undefined) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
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

  public getContext(): null {
    return null;
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    if (pred(this)) out.push(this);
    for (const c of this.children) out.push(...c.findAll(pred));
    return out;
  }
}

interface FakeEnv {
  readonly host: FakeElement;
  fireWindowKey(code: string, key?: string): { readonly defaultPrevented: boolean };
  restore(): void;
}

const ENV_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'localStorage',
  'getComputedStyle',
] as const;

let activeEnv: FakeEnv | null = null;

function installFakeEnv(
  cssZMap: ReadonlyMap<string, number>,
  search = '?new=1&seed=10401&vault=1&sanctuary=1&altar=1&eliteTrial=1&battleReward=1',
): FakeEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const k of ENV_KEYS) {
    saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
  }

  const host = new FakeElement('div');
  const winListeners: ListenerEntry[] = [];
  const storageMap = new Map<string, string>();
  const doc = {
    activeElement: null as FakeElement | null,
    body: new FakeElement('body'),
    documentElement: new FakeElement('html'),
    hidden: false,
    addEventListener() {},
    removeEventListener() {},
    createElement: (tag: string) => new FakeElement(tag),
  };
  doc.documentElement.appendChild(doc.body);
  doc.body.appendChild(host);
  activeHost = host;
  activeDoc = doc;

  const getComputedStyleStub = (el: FakeElement) => {
    let zIndex = el.style.zIndex ?? 'auto';
    if (zIndex === 'auto') {
      for (const cls of el.className.split(/\s+/).filter(Boolean)) {
        const mapped = cssZMap.get(`.${cls}`);
        if (mapped !== undefined) {
          zIndex = String(mapped);
          break;
        }
      }
    }
    return {
      display: el.hidden ? 'none' : (el.style.display ?? 'flex'),
      visibility: el.style.visibility ?? 'visible',
      zIndex,
    };
  };

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search },
    getComputedStyle: getComputedStyleStub,
    matchMedia: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
    addEventListener(
      type: string,
      listener: (event: unknown) => void,
      options?: boolean | { readonly capture?: boolean },
    ) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      winListeners.push({ type, listener, capture });
    },
    removeEventListener(
      type: string,
      listener: (event: unknown) => void,
      options?: boolean | { readonly capture?: boolean },
    ) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      const idx = winListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === capture,
      );
      if (idx >= 0) winListeners.splice(idx, 1);
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
  };

  const localStorageStub = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storageMap.set(k, String(v));
    },
    removeItem: (k: string) => {
      storageMap.delete(k);
    },
    clear: () => {
      storageMap.clear();
    },
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: localStorageStub, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'getComputedStyle', {
    value: getComputedStyleStub,
    configurable: true,
    writable: true,
  });

  const fireWindowKey = (code: string, key = code): { readonly defaultPrevented: boolean } => {
    let defaultPrevented = false;
    let immediateStopped = false;
    const ev = {
      code,
      key,
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      isComposing: false,
      target: host,
      get defaultPrevented(): boolean {
        return defaultPrevented;
      },
      preventDefault(): void {
        defaultPrevented = true;
      },
      stopPropagation(): void {},
      stopImmediatePropagation(): void {
        immediateStopped = true;
      },
    };
    for (const capturePass of [true, false]) {
      for (const entry of [...winListeners]) {
        if (entry.type === 'keydown' && entry.capture === capturePass) {
          entry.listener(ev);
          if (immediateStopped) {
            return { defaultPrevented };
          }
        }
      }
    }
    return { defaultPrevented };
  };

  return {
    host,
    fireWindowKey,
    restore() {
      activeHost = null;
      activeDoc = null;
      for (const k of ENV_KEYS) {
        const desc = saved.get(k);
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[k];
        } else {
          Object.defineProperty(globalThis, k, desc);
        }
      }
    },
  };
}

afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// Layer 1: [QA-Sim-RewardAltarMutualDeadlock][P1] Real step() Drain & Compat
// =============================================================================

describe('[QA-Sim-RewardAltarMutualDeadlock][P1] Sim Layer 1 — choose_reward drains ahead of pendingAltarId & pendingEliteTrialId', () => {
  it('1. drains pendingBattleReward + pendingAltarId cleanly via real step() (both claim and skip), then choose_altar succeeds with 0 deadlock', () => {
    const { state, altarId, relicIds } = createExploreStateWithNodes(10401);
    const dual: RunState = deepFreeze({
      ...state,
      pendingBattleReward: {
        encounterId: 'enc_r104_altar',
        source: 'elite',
        relicIds: relicIds.slice(0, 3),
      },
      pendingAltarId: altarId,
    });

    // Lower-priority choose_altar MUST still yield while pendingBattleReward is open
    const blockedAltar = step(dual, { type: 'choose_altar', choice: 'leave' }, CONTENT_PACK);
    expect(blockedAltar.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'choose_altar', reason: 'battle_reward_pending' },
    ]);
    expect(blockedAltar.pendingBattleReward).toBeDefined();
    expect(blockedAltar.pendingAltarId).toBe(altarId);

    // Path A: claim optionIndex=0 -> clears pendingBattleReward, keeps pendingAltarId -> choose_altar('offer') succeeds
    const afterClaim = step(dual, { type: 'choose_reward', optionIndex: 0 }, CONTENT_PACK);
    expect(afterClaim.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    expect(afterClaim.lastEvents.some((ev) => ev.type === 'battle_reward_claimed')).toBe(true);
    expect('pendingBattleReward' in afterClaim).toBe(false);
    expect(afterClaim.pendingAltarId).toBe(altarId);
    expect(afterClaim.relics.some((r) => r.id === relicIds[0])).toBe(true);

    const afterAltarOffer = step(
      deepFreeze(afterClaim),
      { type: 'choose_altar', choice: 'offer' },
      CONTENT_PACK,
    );
    expect(afterAltarOffer.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    expect(afterAltarOffer.lastEvents.some((ev) => ev.type === 'altar_resolved')).toBe(true);
    expect('pendingAltarId' in afterAltarOffer).toBe(false);
    expect(afterAltarOffer.dungeon.altars?.find((a) => a.id === altarId)?.used).toBe(true);

    // Path B: skip optionIndex=-1 -> clears pendingBattleReward, keeps pendingAltarId -> choose_altar('leave') succeeds
    const afterSkip = step(dual, { type: 'choose_reward', optionIndex: -1 }, CONTENT_PACK);
    expect(afterSkip.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    expect(afterSkip.lastEvents.some((ev) => ev.type === 'battle_reward_skipped')).toBe(true);
    expect('pendingBattleReward' in afterSkip).toBe(false);
    expect(afterSkip.pendingAltarId).toBe(altarId);

    const afterAltarLeave = step(
      deepFreeze(afterSkip),
      { type: 'choose_altar', choice: 'leave' },
      CONTENT_PACK,
    );
    expect(afterAltarLeave.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    expect(afterAltarLeave.lastEvents.some((ev) => ev.type === 'altar_resolved')).toBe(true);
    expect('pendingAltarId' in afterAltarLeave).toBe(false);
  });

  it('2. drains pendingBattleReward + pendingEliteTrialId cleanly via real step() (both claim and skip), then choose_elite_trial succeeds with 0 deadlock', () => {
    const { state, trialId, relicIds } = createExploreStateWithNodes(10402);
    const dual: RunState = deepFreeze({
      ...state,
      pendingBattleReward: {
        encounterId: 'enc_r104_trial',
        source: 'boss',
        relicIds: relicIds.slice(0, 3),
      },
      pendingEliteTrialId: trialId,
    });

    // Lower-priority choose_elite_trial MUST still yield while pendingBattleReward is open
    const blockedTrial = step(dual, { type: 'choose_elite_trial', choice: 'leave' }, CONTENT_PACK);
    expect(blockedTrial.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'choose_elite_trial', reason: 'battle_reward_pending' },
    ]);
    expect(blockedTrial.pendingBattleReward).toBeDefined();
    expect(blockedTrial.pendingEliteTrialId).toBe(trialId);

    // Path A: claim optionIndex=1 -> clears pendingBattleReward, keeps pendingEliteTrialId -> choose_elite_trial('leave') succeeds
    const afterClaim = step(dual, { type: 'choose_reward', optionIndex: 1 }, CONTENT_PACK);
    expect(afterClaim.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    expect(afterClaim.lastEvents.some((ev) => ev.type === 'battle_reward_claimed')).toBe(true);
    expect('pendingBattleReward' in afterClaim).toBe(false);
    expect(afterClaim.pendingEliteTrialId).toBe(trialId);
    expect(afterClaim.relics.some((r) => r.id === relicIds[1])).toBe(true);

    const afterTrialLeave = step(
      deepFreeze(afterClaim),
      { type: 'choose_elite_trial', choice: 'leave' },
      CONTENT_PACK,
    );
    expect(afterTrialLeave.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    expect(afterTrialLeave.lastEvents.some((ev) => ev.type === 'elite_trial_resolved')).toBe(true);
    expect('pendingEliteTrialId' in afterTrialLeave).toBe(false);

    // Path B: skip optionIndex=-1 -> clears pendingBattleReward -> choose_elite_trial('accept') launches trial battle cleanly
    const afterSkip = step(dual, { type: 'choose_reward', optionIndex: -1 }, CONTENT_PACK);
    expect(afterSkip.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    expect('pendingBattleReward' in afterSkip).toBe(false);
    expect(afterSkip.pendingEliteTrialId).toBe(trialId);

    const afterTrialAccept = step(
      deepFreeze(afterSkip),
      { type: 'choose_elite_trial', choice: 'accept' },
      CONTENT_PACK,
    );
    expect(afterTrialAccept.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    expect('pendingEliteTrialId' in afterTrialAccept).toBe(false);
    expect(afterTrialAccept.phase).toBe('battle');
    expect(afterTrialAccept.battle).not.toBeNull();
  });

  it('3. drains pendingShrineOffer + pendingAltarId AND pendingShrineOffer + pendingEliteTrialId cleanly via real step()', () => {
    const { state, altarId, trialId, relicIds } = createExploreStateWithNodes(10403);

    // 3a. pendingShrineOffer + pendingAltarId
    const shrineAltar: RunState = deepFreeze({
      ...state,
      pendingShrineOffer: {
        shrineId: 'sh_r104_altar',
        relicIds: relicIds.slice(0, 3),
      },
      pendingAltarId: altarId,
    });

    const blockedAltar = step(shrineAltar, { type: 'choose_altar', choice: 'leave' }, CONTENT_PACK);
    expect(blockedAltar.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'choose_altar', reason: 'shrine_offer_pending' },
    ]);

    const afterShrineA = step(shrineAltar, { type: 'choose_reward', optionIndex: 0 }, CONTENT_PACK);
    expect(afterShrineA.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    expect(afterShrineA.lastEvents.some((ev) => ev.type === 'shrine_claimed')).toBe(true);
    expect('pendingShrineOffer' in afterShrineA).toBe(false);
    expect(afterShrineA.pendingAltarId).toBe(altarId);

    const afterAltarA = step(
      deepFreeze(afterShrineA),
      { type: 'choose_altar', choice: 'leave' },
      CONTENT_PACK,
    );
    expect(afterAltarA.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    expect(afterAltarA.lastEvents.some((ev) => ev.type === 'altar_resolved')).toBe(true);
    expect('pendingAltarId' in afterAltarA).toBe(false);

    // 3b. pendingShrineOffer + pendingEliteTrialId (including skip optionIndex=-1)
    const shrineTrial: RunState = deepFreeze({
      ...state,
      pendingShrineOffer: {
        shrineId: 'sh_r104_trial',
        relicIds: relicIds.slice(2, 5),
      },
      pendingEliteTrialId: trialId,
    });

    const blockedTrial = step(
      shrineTrial,
      { type: 'choose_elite_trial', choice: 'leave' },
      CONTENT_PACK,
    );
    expect(blockedTrial.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'choose_elite_trial', reason: 'shrine_offer_pending' },
    ]);

    const afterShrineB = step(shrineTrial, { type: 'choose_reward', optionIndex: -1 }, CONTENT_PACK);
    expect(afterShrineB.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    expect(afterShrineB.lastEvents).toEqual([{ type: 'reward_chosen', optionIndex: -1 }]);
    expect('pendingShrineOffer' in afterShrineB).toBe(false);
    expect(afterShrineB.pendingEliteTrialId).toBe(trialId);

    const afterTrialB = step(
      deepFreeze(afterShrineB),
      { type: 'choose_elite_trial', choice: 'leave' },
      CONTENT_PACK,
    );
    expect(afterTrialB.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    expect(afterTrialB.lastEvents.some((ev) => ev.type === 'elite_trial_resolved')).toBe(true);
    expect('pendingEliteTrialId' in afterTrialB).toBe(false);

    // 3c. Triple concurrent: pendingBattleReward + pendingShrineOffer + pendingAltarId drains in strict order
    const triple: RunState = deepFreeze({
      ...state,
      pendingBattleReward: {
        encounterId: 'enc_r104_triple',
        source: 'elite',
        relicIds: relicIds.slice(0, 2),
      },
      pendingShrineOffer: {
        shrineId: 'sh_r104_triple',
        relicIds: relicIds.slice(2, 5),
      },
      pendingAltarId: altarId,
    });
    const t1 = step(triple, { type: 'choose_reward', optionIndex: 0 }, CONTENT_PACK);
    expect(t1.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    expect('pendingBattleReward' in t1).toBe(false);
    expect(t1.pendingShrineOffer).toBeDefined();
    expect(t1.pendingAltarId).toBe(altarId);

    const t2 = step(deepFreeze(t1), { type: 'choose_reward', optionIndex: 0 }, CONTENT_PACK);
    expect(t2.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    expect('pendingShrineOffer' in t2).toBe(false);
    expect(t2.pendingAltarId).toBe(altarId);

    const t3 = step(deepFreeze(t2), { type: 'choose_altar', choice: 'leave' }, CONTENT_PACK);
    expect(t3.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    expect('pendingAltarId' in t3).toBe(false);
  });

  it('4. backward compat: choose_reward with NO pending reward while pendingAltarId / pendingEliteTrialId IS pending still emits altar_choice_pending / pending_elite_trial_choice', () => {
    const { state, altarId, trialId } = createExploreStateWithNodes(10404);

    const altarOnly: RunState = deepFreeze({
      ...state,
      pendingAltarId: altarId,
    });
    const resAltar = step(altarOnly, { type: 'choose_reward', optionIndex: -1 }, CONTENT_PACK);
    expect(resAltar.pendingAltarId).toBe(altarId);
    expect(resAltar.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'choose_reward', reason: 'altar_choice_pending' },
    ]);

    const trialOnly: RunState = deepFreeze({
      ...state,
      pendingEliteTrialId: trialId,
    });
    const resTrial = step(trialOnly, { type: 'choose_reward', optionIndex: 0 }, CONTENT_PACK);
    expect(resTrial.pendingEliteTrialId).toBe(trialId);
    expect(resTrial.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'choose_reward', reason: 'pending_elite_trial_choice' },
    ]);

    // Also verify after draining a reward, a stray duplicate choose_reward falls back to altar_choice_pending
    const rewardAndAltar: RunState = deepFreeze({
      ...state,
      pendingBattleReward: {
        encounterId: 'enc_r104_compat',
        source: 'elite',
        relicIds: CONTENT_PACK.relics.slice(0, 2).map((r) => r.id),
      },
      pendingAltarId: altarId,
    });
    const drained = step(rewardAndAltar, { type: 'choose_reward', optionIndex: -1 }, CONTENT_PACK);
    expect(drained.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    const stray = step(deepFreeze(drained), { type: 'choose_reward', optionIndex: -1 }, CONTENT_PACK);
    expect(stray.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'choose_reward', reason: 'altar_choice_pending' },
    ]);
  });

  it('5. mounted ExploreScene E2E drains pendingBattleReward + pendingAltarId and pendingShrineOffer + pendingEliteTrialId via real window keydown & sim step()', () => {
    const rawCss = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');
    const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');
    const cssZMap = new Map<string, number>([
      ['.nc-shrine-backdrop', parseRuleZIndex(css, '.nc-shrine-backdrop')],
      ['.nc-sanctuary-backdrop', parseRuleZIndex(css, '.nc-sanctuary-backdrop')],
      ['.nc-vault-backdrop', parseRuleZIndex(css, '.nc-vault-backdrop')],
      ['.nc-altar-backdrop', parseRuleZIndex(css, '.nc-altar-backdrop')],
      ['.nc-elite-trial-backdrop', parseRuleZIndex(css, '.nc-elite-trial-backdrop')],
      ['.nc-pact-replace-backdrop', parseRuleZIndex(css, '.nc-pact-replace-backdrop')],
      ['.nc-codex-backdrop', parseRuleZIndex(css, '.nc-codex-backdrop')],
    ]);

    const { state, altarId, trialId, relicIds } = createExploreStateWithNodes(10405);
    activeEnv = installFakeEnv(cssZMap);

    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      refreshViewModel(): void;
      shrineOfferModal: { isOpen?(): boolean } | null;
      altarOfferModal: { isOpen?(): boolean } | null;
      eliteTrialModal: { isOpen?(): boolean } | null;
    };
    scene.create();

    try {
      // (a) pendingBattleReward + pendingAltarId
      scene.runState = {
        ...state,
        pendingBattleReward: {
          encounterId: 'enc_r104_scene_altar',
          source: 'elite',
          relicIds: relicIds.slice(0, 3),
        },
        pendingAltarId: altarId,
      };
      scene.refreshViewModel();
      expect(scene.shrineOfferModal?.isOpen?.()).toBe(true);
      expect(scene.altarOfferModal?.isOpen?.()).toBe(false);

      activeEnv.fireWindowKey('Digit1', '1');
      expect(scene.runState?.lastEvents.some((e) => e.type === 'action_ignored')).toBe(false);
      expect(scene.runState?.pendingBattleReward).toBeUndefined();
      expect(scene.runState?.pendingAltarId).toBe(altarId);
      expect(scene.shrineOfferModal?.isOpen?.()).toBe(false);
      expect(scene.altarOfferModal?.isOpen?.()).toBe(true);

      activeEnv.fireWindowKey('Escape', 'Escape');
      expect(scene.runState?.lastEvents.some((e) => e.type === 'action_ignored')).toBe(false);
      expect(scene.runState?.pendingAltarId).toBeUndefined();
      expect(scene.altarOfferModal?.isOpen?.()).toBe(false);
      expect(scene.runState?.lastEvents.some((e) => e.type === 'altar_resolved')).toBe(true);

      // (b) pendingShrineOffer + pendingEliteTrialId
      scene.runState = {
        ...state,
        pendingShrineOffer: {
          shrineId: 'sh_r104_scene_trial',
          relicIds: relicIds.slice(1, 4),
        },
        pendingEliteTrialId: trialId,
      };
      scene.refreshViewModel();
      expect(scene.shrineOfferModal?.isOpen?.()).toBe(true);
      expect(scene.eliteTrialModal?.isOpen?.()).toBe(false);

      activeEnv.fireWindowKey('Digit0', '0');
      expect(scene.runState?.lastEvents.some((e) => e.type === 'action_ignored')).toBe(false);
      expect(scene.runState?.pendingShrineOffer).toBeUndefined();
      expect(scene.runState?.pendingEliteTrialId).toBe(trialId);
      expect(scene.shrineOfferModal?.isOpen?.()).toBe(false);
      expect(scene.eliteTrialModal?.isOpen?.()).toBe(true);

      activeEnv.fireWindowKey('Escape', 'Escape');
      expect(scene.runState?.lastEvents.some((e) => e.type === 'action_ignored')).toBe(false);
      expect(scene.runState?.pendingEliteTrialId).toBeUndefined();
      expect(scene.eliteTrialModal?.isOpen?.()).toBe(false);
      expect(scene.runState?.lastEvents.some((e) => e.type === 'elite_trial_resolved')).toBe(true);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Layer 4: CSS Stacking (.nc-shrine-backdrop z-index: 57 > 56 lower modals)
// =============================================================================

describe('[QA-Sim-RewardAltarMutualDeadlock][P1] Layer 4 CSS Stacking — .nc-shrine-backdrop above lower explore modals & below higher overlays', () => {
  it('enforces exact modal z-index hierarchy in src/ui/styles.css: mixer(50) < lower explore(56) < shrine(57) < settlement(60) < basecamp(65) < pactReplace(75) < chronicle(85) < codex(90)', () => {
    const rawCss = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');
    const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');

    const mixerZ = parseRuleZIndex(css, '.nc-audio-mixer-popover');
    const shrineZ = parseRuleZIndex(css, '.nc-shrine-backdrop');
    const sanctuaryZ = parseRuleZIndex(css, '.nc-sanctuary-backdrop');
    const vaultZ = parseRuleZIndex(css, '.nc-vault-backdrop');
    const altarZ = parseRuleZIndex(css, '.nc-altar-backdrop');
    const eliteTrialZ = parseRuleZIndex(css, '.nc-elite-trial-backdrop');
    const settlementZ = parseRuleZIndex(css, '.nc-settlement-backdrop');
    const basecampZ = parseRuleZIndex(css, '.nc-basecamp-backdrop');
    const pactReplaceZ = parseRuleZIndex(css, '.nc-pact-replace-backdrop');
    const chronicleZ = parseRuleZIndex(css, '.nc-chronicle-backdrop');
    const codexZ = parseRuleZIndex(css, '.nc-codex-backdrop');

    expect(shrineZ).toBe(57);
    expect(shrineZ).toBeGreaterThan(mixerZ);
    expect(shrineZ).toBeGreaterThan(sanctuaryZ);
    expect(shrineZ).toBeGreaterThan(vaultZ);
    expect(shrineZ).toBeGreaterThan(altarZ);
    expect(shrineZ).toBeGreaterThan(eliteTrialZ);

    expect(shrineZ).toBeLessThan(settlementZ);
    expect(shrineZ).toBeLessThan(basecampZ);
    expect(shrineZ).toBeLessThan(pactReplaceZ);
    expect(shrineZ).toBeLessThan(chronicleZ);
    expect(shrineZ).toBeLessThan(codexZ);
  });

  it('shrineOfferModal uses live CSS z-index (57) to stay keyboard-active over concurrently visible z=56 explore backdrops while still yielding to z=75 pactReplace & z=90 codex', () => {
    const rawCss = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');
    const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');
    const cssZMap = new Map<string, number>([
      ['.nc-shrine-backdrop', parseRuleZIndex(css, '.nc-shrine-backdrop')],
      ['.nc-sanctuary-backdrop', parseRuleZIndex(css, '.nc-sanctuary-backdrop')],
      ['.nc-vault-backdrop', parseRuleZIndex(css, '.nc-vault-backdrop')],
      ['.nc-altar-backdrop', parseRuleZIndex(css, '.nc-altar-backdrop')],
      ['.nc-elite-trial-backdrop', parseRuleZIndex(css, '.nc-elite-trial-backdrop')],
      ['.nc-pact-replace-backdrop', parseRuleZIndex(css, '.nc-pact-replace-backdrop')],
      ['.nc-codex-backdrop', parseRuleZIndex(css, '.nc-codex-backdrop')],
    ]);

    activeEnv = installFakeEnv(cssZMap);
    const chosen: number[] = [];
    const controller = mountShrineOfferModal(activeEnv.host as unknown as HTMLElement, {
      onPick: (idx) => {
        chosen.push(idx);
      },
      onSkip: () => {
        chosen.push(-1);
      },
    });

    const offer: ShrineOfferView = {
      shrineId: 'sh_r104_zindex',
      options: CONTENT_PACK.relics.slice(0, 3).map((r) => ({
        id: r.id,
        name: r.name,
        category: r.category,
        upside: r.upsideSummary,
        downside: r.downsideSummary,
        charges: null,
        active: true,
      })),
    };

    try {
      // Mount all 4 lower explore modal backdrops AFTER shrineOfferModal in DOM (matching real ExploreScene mount order)
      const lowerBackdrops: FakeElement[] = [];
      for (const cls of [
        'nc-sanctuary-backdrop',
        'nc-vault-backdrop',
        'nc-altar-backdrop',
        'nc-elite-trial-backdrop',
      ] as const) {
        const bd = new FakeElement('div');
        bd.className = cls;
        const dlg = new FakeElement('div');
        dlg.setAttribute('role', 'dialog');
        bd.appendChild(dlg);
        activeEnv.host.appendChild(bd);
        lowerBackdrops.push(bd);
      }

      controller.update(offer);
      expect(controller.isOpen()).toBe(true);

      // Even with all 4 z=56 backdrops visible & later in DOM, z=57 shrineOfferModal MUST NOT yield Escape or Digit1!
      activeEnv.fireWindowKey('Digit1', '1');
      activeEnv.fireWindowKey('Escape', 'Escape');
      expect(chosen).toEqual([0, -1]);

      // Hide lower backdrops and mount higher overlays (pactReplace z=75, codex z=90): shrine MUST yield!
      for (const bd of lowerBackdrops) {
        bd.hidden = true;
      }
      for (const higherCls of ['nc-pact-replace-backdrop', 'nc-codex-backdrop'] as const) {
        const higherBd = new FakeElement('div');
        higherBd.className = higherCls;
        const higherDlg = new FakeElement('div');
        higherDlg.setAttribute('role', 'dialog');
        higherBd.appendChild(higherDlg);
        activeEnv.host.appendChild(higherBd);

        chosen.length = 0;
        activeEnv.fireWindowKey('Digit1', '1');
        activeEnv.fireWindowKey('Escape', 'Escape');
        expect(chosen, `shrineOfferModal must yield to ${higherCls}`).toEqual([]);

        higherBd.remove();
      }
    } finally {
      controller.destroy();
    }
  });
});
