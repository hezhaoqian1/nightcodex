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
import { createRun, type Input, type RunState } from '../src/sim/index';
import type { UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM Harness (Supports Capture + Bubble Window Key Dispatch)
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

  public click(): void {
    if (this.disabled) return;
    let cur: FakeElement | null = this;
    while (cur !== null) {
      for (const entry of [...cur.listeners]) {
        if (entry.type === 'click') {
          entry.listener({
            type: 'click',
            target: this,
            currentTarget: cur,
            preventDefault() {},
            stopPropagation() {},
          });
        }
      }
      cur = cur.parentNode;
    }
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
] as const;

let activeEnv: FakeEnv | null = null;

function installFakeEnv(search = '?new=1&seed=1001&vault=1&sanctuary=1&altar=1&eliteTrial=1&battleReward=1'): FakeEnv {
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

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search },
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
    // Dispatch capture listeners first (DOM modal capture handlers), then bubble listeners (ExploreScene.onKeyDown)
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

function makeKeyEvent(code: string, key?: string): {
  readonly event: KeyboardEvent;
  readonly isDefaultPrevented: () => boolean;
} {
  let prevented = false;
  const resolvedKey =
    key ??
    (code === 'Digit1' || code === 'Numpad1'
      ? '1'
      : code === 'Digit2' || code === 'Numpad2'
        ? '2'
        : code === 'Digit3' || code === 'Numpad3'
          ? '3'
          : code === 'Digit0' || code === 'Numpad0'
            ? '0'
            : code === 'KeyS'
              ? 's'
              : code === 'KeyC'
                ? 'c'
                : code);
  const event = {
    code,
    key: resolvedKey,
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    target: null,
    get defaultPrevented(): boolean {
      return prevented;
    },
    preventDefault(): void {
      prevented = true;
    },
  } as unknown as KeyboardEvent;
  return {
    event,
    isDefaultPrevented: () => prevented,
  };
}

function makeThreeOptionShrineVm(): UiViewModel {
  const relics = CONTENT_PACK.relics.slice(0, 3);
  return {
    shrineOffer: {
      shrineId: 'sh_r100',
      options: relics.map((r, idx) => ({
        optionIndex: idx,
        id: r.id,
        name: r.name,
        rarity: r.rarity,
        description: r.description,
      })),
    },
  } as unknown as UiViewModel;
}

function createTestRun(seed: number): RunState {
  return createRun(seed, {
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
}

function findRunWithFeature(
  predicate: (state: RunState) => boolean,
  startSeed = 2000,
): { readonly seed: number; readonly state: RunState } {
  for (let seed = startSeed; seed < startSeed + 600; seed += 1) {
    const state = createTestRun(seed);
    if (predicate(state)) {
      return { seed, state };
    }
  }
  throw new Error('Failed to locate deterministic seed with required explore feature');
}

interface SceneInternals {
  create(): void;
  dispose(): void;
  runState: RunState | null;
  currentVm: UiViewModel;
  isPreview: boolean;
  baseCampOpen: boolean;
  audio: { playCue(cue: string, opts?: unknown): unknown; unlock?: () => boolean; isUnlocked?: () => boolean };
  codexModal: { isOpen?(): boolean; open?: () => void; close?: () => void } | null;
  chronicleModal: { isOpen?(): boolean; close?: () => void } | null;
  settlementOverlay: { isOpen?(): boolean } | null;
  baseCampOverlay: { isOpen?(): boolean } | null;
  shrineOfferModal: { isOpen?(): boolean } | null;
  sanctuaryModal: { isOpen?(): boolean } | null;
  vaultOfferModal: { isOpen?(): boolean } | null;
  altarOfferModal: { isOpen?(): boolean } | null;
  eliteTrialModal: { isOpen?(): boolean } | null;
  pactReplaceModal: {
    isOpen?(): boolean;
    open?(req: unknown): void;
    close?(): void;
  } | null;
  openBaseCampFromSettlement(): void;
  handleAltarOfferChoice(choice: 'offer' | 'leave'): void;
  handleEliteTrialChoice(choice: 'accept' | 'leave'): void;
  refreshViewModel(): void;
  onKeyDown(ev: KeyboardEvent): void;
  dispatch(input: Input): void;
}

afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// [QA-Scene-ExploreModalKeyOrder][P1] ExploreScene Modal Keyboard Priority
// =============================================================================

describe('[QA-Scene-ExploreModalKeyOrder][P1] ExploreScene.onKeyDown priority matches sim drainable reward priority', () => {
  const relicIds = CONTENT_PACK.relics.slice(0, 3).map((r) => r.id);

  const rewardSources = [
    {
      label: 'pendingBattleReward',
      patch: (): Partial<RunState> => ({
        battleRewardMode: true,
        pendingBattleReward: {
          encounterId: 'enc_r100_elite',
          source: 'elite',
          relicIds,
        },
        pendingShrineOffer: null,
      }),
    },
    {
      label: 'pendingShrineOffer',
      patch: (): Partial<RunState> => ({
        battleRewardMode: true,
        pendingBattleReward: undefined,
        pendingShrineOffer: {
          shrineId: 'sh_r100',
          relicIds,
        },
      }),
    },
  ] as const;

  const lowerModals = [
    {
      label: 'altarOpen',
      modalKey: 'altarOfferModal' as const,
      statePatch: (): Partial<RunState> => ({
        altarMode: true,
        pendingAltarId: 'altar_r100',
      }),
    },
    {
      label: 'eliteTrialOpen',
      modalKey: 'eliteTrialModal' as const,
      statePatch: (): Partial<RunState> => ({
        eliteTrialMode: true,
        pendingEliteTrialId: 'trial_r100',
      }),
    },
    {
      label: 'vaultOpen',
      modalKey: 'vaultOfferModal' as const,
      statePatch: (): Partial<RunState> => ({
        vaultMode: true,
        pendingVaultId: 'vault_r100',
      }),
    },
    {
      label: 'sanctuaryOpen',
      modalKey: 'sanctuaryModal' as const,
      statePatch: (): Partial<RunState> => ({
        sanctuaryMode: true,
        pendingSanctuaryId: 'sanc_r100',
      }),
    },
  ] as const;

  for (const reward of rewardSources) {
    for (const lower of lowerModals) {
      it(`dispatches choose_reward (not ${lower.label}) for Digit1/Digit2/Digit3/Digit0/Escape/KeyS when ${reward.label} coexists with ${lower.label}`, () => {
        activeEnv = installFakeEnv();
        const baseRun = createTestRun(1001);

        const scene = Object.create(ExploreScene.prototype) as SceneInternals & {
          battleEntrance: { isActive: () => boolean; getSnapshot: () => { active: boolean } };
          heldMoveDirs: unknown[];
          seenKeyDownEvents: WeakSet<KeyboardEvent>;
        };
        const dispatched: Input[] = [];
        scene.isPreview = false;
        scene.baseCampOpen = false;
        scene.runState = {
          ...baseRun,
          phase: 'explore',
          ...reward.patch(),
          ...lower.statePatch(),
        };
        scene.currentVm = makeThreeOptionShrineVm();
        scene.audio = { playCue: vi.fn(), unlock: () => true, isUnlocked: () => true };
        scene.battleEntrance = { isActive: () => false, getSnapshot: () => ({ active: false }) };
        scene.heldMoveDirs = [];
        scene.seenKeyDownEvents = new WeakSet<KeyboardEvent>();
        scene.codexModal = { isOpen: () => false };
        scene.chronicleModal = { isOpen: () => false };
        scene.settlementOverlay = { isOpen: () => false };
        scene.baseCampOverlay = { isOpen: () => false };
        scene.pactReplaceModal = { isOpen: () => false };
        scene.shrineOfferModal = { isOpen: () => true };
        scene.altarOfferModal = { isOpen: () => lower.modalKey === 'altarOfferModal' };
        scene.eliteTrialModal = { isOpen: () => lower.modalKey === 'eliteTrialModal' };
        scene.vaultOfferModal = { isOpen: () => lower.modalKey === 'vaultOfferModal' };
        scene.sanctuaryModal = { isOpen: () => lower.modalKey === 'sanctuaryModal' };
        scene.dispatch = (input: Input) => {
          dispatched.push(input);
        };

        const cases: ReadonlyArray<readonly [string, number]> = [
          ['Digit1', 0],
          ['Digit2', 1],
          ['Digit3', 2],
          ['Digit0', -1],
          ['Escape', -1],
          ['KeyS', -1],
        ];

        for (const [code, expectedOptionIndex] of cases) {
          dispatched.length = 0;
          const { event, isDefaultPrevented } = makeKeyEvent(code);
          scene.onKeyDown(event);

          expect(
            isDefaultPrevented(),
            `${reward.label} + ${lower.label} (${code}): event must call preventDefault()`,
          ).toBe(true);
          expect(
            dispatched,
            `${reward.label} + ${lower.label} (${code}): must dispatch choose_reward(${expectedOptionIndex}) instead of ${lower.label}`,
          ).toEqual([{ type: 'choose_reward', optionIndex: expectedOptionIndex }]);
        }
      });
    }
  }

  it('prevents lower-priority vault/sanctuary key dispatch during pre-DOM pending reward offer (shrineOfferModal not yet open)', () => {
    activeEnv = installFakeEnv();
    const baseRun = createTestRun(1002);
    const scene = Object.create(ExploreScene.prototype) as SceneInternals & {
      battleEntrance: { isActive: () => boolean; getSnapshot: () => { active: boolean } };
      heldMoveDirs: unknown[];
      seenKeyDownEvents: WeakSet<KeyboardEvent>;
    };
    const dispatched: Input[] = [];
    scene.isPreview = false;
    scene.baseCampOpen = false;
    scene.runState = {
      ...baseRun,
      phase: 'explore',
      battleRewardMode: true,
      pendingBattleReward: {
        encounterId: 'enc_r100_predom',
        source: 'elite',
        relicIds,
      },
      vaultMode: true,
      pendingVaultId: 'vault_r100_predom',
      sanctuaryMode: true,
      pendingSanctuaryId: 'sanc_r100_predom',
    };
    scene.currentVm = makeThreeOptionShrineVm();
    scene.audio = { playCue: vi.fn(), unlock: () => true, isUnlocked: () => true };
    scene.battleEntrance = { isActive: () => false, getSnapshot: () => ({ active: false }) };
    scene.heldMoveDirs = [];
    scene.seenKeyDownEvents = new WeakSet<KeyboardEvent>();
    scene.codexModal = { isOpen: () => false };
    scene.chronicleModal = { isOpen: () => false };
    scene.settlementOverlay = { isOpen: () => false };
    scene.baseCampOverlay = { isOpen: () => false };
    scene.pactReplaceModal = { isOpen: () => false };
    scene.shrineOfferModal = { isOpen: () => false };
    scene.vaultOfferModal = { isOpen: () => true };
    scene.sanctuaryModal = { isOpen: () => true };
    scene.altarOfferModal = { isOpen: () => false };
    scene.eliteTrialModal = { isOpen: () => false };
    scene.dispatch = (input: Input) => {
      dispatched.push(input);
    };

    for (const code of ['Digit1', 'Digit0', 'Escape']) {
      scene.onKeyDown(makeKeyEvent(code).event);
    }
    expect(dispatched).toEqual([]);
  });

  it('yields shrineOfferOpen to higher overlays (pactReplaceOpen, codexOpen, chronicleOpen, settlementOpen, baseCampOpen) and stays safe on bare prototype stub', () => {
    activeEnv = installFakeEnv();
    const baseRun = createTestRun(1003);

    const makeStubScene = () => {
      const dispatched: Input[] = [];
      const scene = Object.create(ExploreScene.prototype) as SceneInternals & {
        battleEntrance: { isActive: () => boolean; getSnapshot: () => { active: boolean } };
        heldMoveDirs: unknown[];
        seenKeyDownEvents: WeakSet<KeyboardEvent>;
      };
      scene.isPreview = false;
      scene.baseCampOpen = false;
      scene.runState = {
        ...baseRun,
        phase: 'explore',
        pendingShrineOffer: { shrineId: 'sh_r100_higher', relicIds },
      };
      scene.currentVm = makeThreeOptionShrineVm();
      scene.audio = { playCue: vi.fn(), unlock: () => true, isUnlocked: () => true };
      scene.battleEntrance = { isActive: () => false, getSnapshot: () => ({ active: false }) };
      scene.heldMoveDirs = [];
      scene.seenKeyDownEvents = new WeakSet<KeyboardEvent>();
      scene.codexModal = { isOpen: () => false };
      scene.chronicleModal = { isOpen: () => false };
      scene.settlementOverlay = { isOpen: () => false };
      scene.baseCampOverlay = { isOpen: () => false };
      scene.pactReplaceModal = { isOpen: () => false };
      scene.shrineOfferModal = { isOpen: () => true };
      scene.altarOfferModal = { isOpen: () => false };
      scene.eliteTrialModal = { isOpen: () => false };
      scene.vaultOfferModal = { isOpen: () => false };
      scene.sanctuaryModal = { isOpen: () => false };
      scene.dispatch = (input: Input) => {
        dispatched.push(input);
      };
      return { scene, dispatched };
    };

    for (const overlay of ['pactReplace', 'codex', 'chronicle', 'settlement', 'baseCamp'] as const) {
      const { scene, dispatched } = makeStubScene();
      if (overlay === 'pactReplace') scene.pactReplaceModal = { isOpen: () => true };
      if (overlay === 'codex') scene.codexModal = { isOpen: () => true };
      if (overlay === 'chronicle') scene.chronicleModal = { isOpen: () => true };
      if (overlay === 'settlement') scene.settlementOverlay = { isOpen: () => true };
      if (overlay === 'baseCamp') scene.baseCampOpen = true;

      scene.onKeyDown(makeKeyEvent('Digit1').event);
      scene.onKeyDown(makeKeyEvent('Digit0').event);
      scene.onKeyDown(makeKeyEvent('Escape').event);
      expect(dispatched, `shrineOfferOpen must yield while ${overlay} is open`).toEqual([]);
    }

    // Bare Object.create(ExploreScene.prototype) stub with minimal fields does not throw
    const bare = Object.create(ExploreScene.prototype) as Partial<SceneInternals>;
    const bareDispatched: Input[] = [];
    bare.isPreview = false;
    bare.shrineOfferModal = { isOpen: () => true };
    bare.vaultOfferModal = { isOpen: () => true };
    bare.currentVm = makeThreeOptionShrineVm();
    bare.dispatch = (input: Input) => {
      bareDispatched.push(input);
    };
    expect(() => bare.onKeyDown!(makeKeyEvent('Digit1').event)).not.toThrow();
    expect(bareDispatched).toEqual([{ type: 'choose_reward', optionIndex: 0 }]);
  });

  it('end-to-end mounted ExploreScene drains pendingBattleReward before pendingVaultId and pendingShrineOffer before pendingSanctuaryId via real window keydown & sim step()', () => {
    const vaultFound = findRunWithFeature(
      (s) => Array.isArray(s.dungeon.vaults) && s.dungeon.vaults.some((v) => !v.opened),
      2100,
    );
    const vault = vaultFound.state.dungeon.vaults!.find((v) => !v.opened)!;

    activeEnv = installFakeEnv(`?new=1&seed=${vaultFound.seed}&vault=1&battleReward=1`);
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneInternals;
    scene.create();

    try {
      // 1. Concurrent pendingBattleReward + pendingVaultId on vault tile
      scene.runState = {
        ...vaultFound.state,
        phase: 'explore',
        battleRewardMode: true,
        vaultMode: true,
        dungeon: {
          ...vaultFound.state.dungeon,
          playerPos: { ...vault.pos },
        },
        pendingBattleReward: {
          encounterId: 'enc_r100_e2e_vault',
          source: 'elite',
          relicIds,
        },
        pendingVaultId: vault.id,
      };
      scene.refreshViewModel();

      expect(scene.shrineOfferModal?.isOpen?.()).toBe(true);
      expect(scene.vaultOfferModal?.isOpen?.()).toBe(false);

      // Digit1 drains pendingBattleReward via real choose_reward, then auto-opens vaultOfferModal
      activeEnv.fireWindowKey('Digit1', '1');
      expect(scene.runState?.pendingBattleReward).toBeUndefined();
      expect(scene.runState?.pendingVaultId).toBe(vault.id);
      expect(scene.shrineOfferModal?.isOpen?.()).toBe(false);
      expect(scene.vaultOfferModal?.isOpen?.()).toBe(true);
      expect(scene.runState?.lastEvents.some((e) => e.type === 'action_ignored')).toBe(false);

      // Next Escape drains pendingVaultId via real choose_vault ('leave')
      activeEnv.fireWindowKey('Escape', 'Escape');
      expect(scene.runState?.pendingVaultId).toBeUndefined();
      expect(scene.vaultOfferModal?.isOpen?.()).toBe(false);
      expect(scene.runState?.lastEvents.some((e) => e.type === 'vault_resolved')).toBe(true);
    } finally {
      scene.dispose();
    }

    activeEnv.restore();

    const sancBase = createTestRun(2300);
    const sancPos = { ...sancBase.dungeon.playerPos };
    const sanc = { id: 'sanc_r100_e2e', pos: sancPos, used: false };

    activeEnv = installFakeEnv('?new=1&seed=2300&sanctuary=1&battleReward=1');
    const scene2 = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneInternals;
    scene2.create();

    try {
      // 2. Concurrent pendingShrineOffer + pendingSanctuaryId on sanctuary tile
      scene2.runState = {
        ...sancBase,
        phase: 'explore',
        sanctuaryMode: true,
        dungeon: {
          ...sancBase.dungeon,
          playerPos: { ...sancPos },
          sanctuaries: [sanc],
        },
        pendingShrineOffer: {
          shrineId: 'sh_r100_e2e_sanc',
          relicIds,
        },
        pendingSanctuaryId: sanc.id,
      };
      scene2.refreshViewModel();

      expect(scene2.shrineOfferModal?.isOpen?.()).toBe(true);
      expect(scene2.sanctuaryModal?.isOpen?.()).toBe(false);

      // Digit0 skips pendingShrineOffer via real choose_reward(-1), then auto-opens sanctuaryModal
      activeEnv.fireWindowKey('Digit0', '0');
      expect(scene2.runState?.pendingShrineOffer).toBeUndefined();
      expect(scene2.runState?.pendingSanctuaryId).toBe(sanc.id);
      expect(scene2.shrineOfferModal?.isOpen?.()).toBe(false);
      expect(scene2.sanctuaryModal?.isOpen?.()).toBe(true);
      expect(scene2.runState?.lastEvents.some((e) => e.type === 'action_ignored')).toBe(false);

      // Next Escape drains pendingSanctuaryId via real choose_sanctuary ('leave')
      activeEnv.fireWindowKey('Escape', 'Escape');
      expect(scene2.runState?.pendingSanctuaryId).toBeUndefined();
      expect(scene2.sanctuaryModal?.isOpen?.()).toBe(false);
      expect(scene2.runState?.lastEvents.some((e) => e.type === 'sanctuary_resolved')).toBe(true);
    } finally {
      scene2.dispose();
    }
  });

  it('[P1][R15 #6] pactReplaceOpen yields KeyB to settlementOverlay while still blocking shrineOfferOpen', () => {
    activeEnv = installFakeEnv('?new=1&seed=2400&battleReward=1');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneInternals;
    scene.create();

    try {
      const openBaseCampSpy = vi
        .spyOn(scene, 'openBaseCampFromSettlement')
        .mockImplementation(() => {});
      const dispatchSpy = vi.spyOn(scene, 'dispatch');
      const firstUnit = scene.currentVm.party[0]!;
      const pactReq = {
        targetIndex: 0,
        targetName: firstUnit.name,
        chancePct: 60,
        slots: [
          {
            slotIndex: 0,
            unit: firstUnit,
            isLivingActive: false,
            isRecommended: true,
          },
        ],
        recommendedSlotIndex: 0,
      };

      // 1. With settlement closed, pactReplaceOpen blocks shrineOfferOpen (Digit1/Digit0/Escape do NOT dispatch choose_reward)
      scene.runState = {
        ...scene.runState!,
        phase: 'explore',
        pendingShrineOffer: { shrineId: 'sh_r100_pact_block', relicIds },
      };
      scene.refreshViewModel();
      expect(scene.shrineOfferModal?.isOpen?.()).toBe(true);
      scene.pactReplaceModal!.open!(pactReq);
      expect(scene.pactReplaceModal?.isOpen?.()).toBe(true);
      expect(scene.settlementOverlay?.isOpen?.()).toBe(false);

      dispatchSpy.mockClear();
      scene.onKeyDown(makeKeyEvent('Digit1').event);
      scene.onKeyDown(makeKeyEvent('Digit0').event);
      scene.onKeyDown(makeKeyEvent('Escape').event);
      expect(dispatchSpy).not.toHaveBeenCalled();

      // 2. With settlement open alongside pactReplaceOpen, KeyB MUST yield to settlementOverlay and open Base Camp
      scene.runState = {
        ...scene.runState!,
        phase: 'victory',
        pendingShrineOffer: null,
      };
      scene.refreshViewModel();
      expect(scene.settlementOverlay?.isOpen?.()).toBe(true);
      expect(scene.pactReplaceModal?.isOpen?.()).toBe(true);

      scene.onKeyDown(makeKeyEvent('KeyB', 'b').event);
      expect(openBaseCampSpy).toHaveBeenCalledTimes(1);
    } finally {
      scene.dispose();
    }
  });

  it('[P2] lower explore modal callbacks guard against pending reward / shrine / pactReplace / chronicle and tolerate modals missing isOpen()', () => {
    activeEnv = installFakeEnv('?new=1&seed=2500&vault=1&sanctuary=1&altar=1&eliteTrial=1&battleReward=1');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneInternals;
    scene.create();

    try {
      const base = createTestRun(2500);
      const pos = { ...base.dungeon.playerPos };
      const sanc = { id: 'sanc_r100_cb', pos, used: false };
      const vault = { id: 'vault_r100_cb', pos, opened: false, alertRadius: 5 };
      const altar = { id: 'altar_r100_cb', pos, kind: 'vitality_pact' as const, used: false, hpCostPct: 20 };
      const trial = {
        id: 'trial_r100_cb',
        pos,
        kind: 'iron_gauntlet' as const,
        rewardKind: 'rare_relic' as const,
        resolved: false,
      };

      const dispatchSpy = vi.spyOn(scene, 'dispatch').mockImplementation(() => {});
      const audioSpy = vi.spyOn(scene.audio, 'playCue');

      // 1. Open sanctuaryModal, then inject pre-DOM pendingBattleReward (before refreshViewModel closes sanctuaryModal)
      //    -> capture-phase Digit1 on sanctuaryModal MUST NOT play ui-click or dispatch choose_sanctuary!
      scene.runState = {
        ...base,
        phase: 'explore',
        sanctuaryMode: true,
        dungeon: { ...base.dungeon, playerPos: pos, sanctuaries: [sanc] },
        pendingSanctuaryId: sanc.id,
      };
      scene.refreshViewModel();
      expect(scene.sanctuaryModal?.isOpen?.()).toBe(true);

      scene.runState = {
        ...scene.runState!,
        battleRewardMode: true,
        pendingBattleReward: { encounterId: 'enc_cb_sanc', source: 'elite', relicIds },
      };
      dispatchSpy.mockClear();
      audioSpy.mockClear();
      activeEnv.fireWindowKey('Digit1', '1');
      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(audioSpy).not.toHaveBeenCalled();

      // 2. Open vaultOfferModal, then inject pre-DOM pendingShrineOffer (and also chronicleOpen / pactReplaceOpen)
      //    -> capture-phase Digit1 on vaultOfferModal MUST NOT play ui-click or dispatch choose_vault!
      scene.runState = {
        ...base,
        phase: 'explore',
        vaultMode: true,
        dungeon: { ...base.dungeon, playerPos: pos, vaults: [vault] },
        pendingVaultId: vault.id,
      };
      scene.refreshViewModel();
      expect(scene.vaultOfferModal?.isOpen?.()).toBe(true);

      scene.runState = {
        ...scene.runState!,
        pendingShrineOffer: { shrineId: 'sh_cb_vault', relicIds },
      };
      dispatchSpy.mockClear();
      audioSpy.mockClear();
      activeEnv.fireWindowKey('Digit1', '1');
      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(audioSpy).not.toHaveBeenCalled();

      // Also blocked by chronicleOpen and pactReplaceOpen when no reward is pending
      scene.runState = { ...scene.runState!, pendingShrineOffer: null };
      const origChronicle = scene.chronicleModal;
      const origPact = scene.pactReplaceModal;
      scene.chronicleModal = { isOpen: () => true };
      const vaultBtn = activeEnv.host.findAll((el) => el.classList.contains('nc-vault-option'))[0]!;
      vaultBtn.click();
      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(audioSpy).not.toHaveBeenCalled();
      scene.chronicleModal = origChronicle;

      scene.pactReplaceModal = { isOpen: () => true };
      vaultBtn.click();
      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(audioSpy).not.toHaveBeenCalled();
      scene.pactReplaceModal = origPact;

      // 3. handleAltarOfferChoice & handleEliteTrialChoice blocked by pending reward, shrineOfferModal.isOpen(), and pactReplaceModal.isOpen()
      scene.runState = {
        ...base,
        phase: 'explore',
        altarMode: true,
        eliteTrialMode: true,
        dungeon: { ...base.dungeon, playerPos: pos, altars: [altar], eliteTrials: [trial] },
        pendingAltarId: altar.id,
        pendingEliteTrialId: trial.id,
        battleRewardMode: true,
        pendingBattleReward: { encounterId: 'enc_cb_altar', source: 'elite', relicIds },
      };
      dispatchSpy.mockClear();
      audioSpy.mockClear();
      scene.handleAltarOfferChoice('offer');
      scene.handleEliteTrialChoice('accept');
      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(audioSpy).not.toHaveBeenCalled();

      scene.runState = { ...scene.runState!, pendingBattleReward: undefined };
      const origShrine = scene.shrineOfferModal;
      scene.shrineOfferModal = { isOpen: () => true };
      scene.handleAltarOfferChoice('offer');
      scene.handleEliteTrialChoice('accept');
      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(audioSpy).not.toHaveBeenCalled();
      scene.shrineOfferModal = origShrine;

      scene.pactReplaceModal = { isOpen: () => true };
      scene.handleAltarOfferChoice('offer');
      scene.handleEliteTrialChoice('accept');
      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(audioSpy).not.toHaveBeenCalled();
      scene.pactReplaceModal = origPact;

      // 4. Stub modals lacking isOpen() MUST NOT throw in shrineOfferModal / vaultOfferModal / handleAltarOfferChoice / handleEliteTrialChoice
      scene.codexModal = {};
      scene.chronicleModal = {};
      scene.settlementOverlay = {};
      scene.pactReplaceModal = {};
      scene.baseCampOverlay = {};
      scene.shrineOfferModal = {};
      expect(() => scene.handleAltarOfferChoice('offer')).not.toThrow();
      expect(() => scene.handleEliteTrialChoice('accept')).not.toThrow();
      expect(() => vaultBtn.click()).not.toThrow();
      expect(dispatchSpy).toHaveBeenCalledWith({ type: 'choose_altar', choice: 'offer' });
      expect(dispatchSpy).toHaveBeenCalledWith({ type: 'choose_elite_trial', choice: 'accept' });
      expect(dispatchSpy).toHaveBeenCalledWith({ type: 'choose_vault', choice: 'plunder' });
    } finally {
      scene.dispose();
    }
  });

  it('[R101-5][P2] pactReplaceModal.onSelectSlot is blocked while codexModal, chronicleModal, or settlementOverlay is open', () => {
    activeEnv = installFakeEnv('?new=1&seed=2600');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneInternals;
    scene.create();

    try {
      const dispatchSpy = vi.spyOn(scene, 'dispatch').mockImplementation(() => {});
      const base = scene.runState!;
      const lead = base.party.members[0]!;
      const firstUnit = scene.currentVm.party[0]!;

      scene.runState = {
        ...base,
        phase: 'battle',
        battle: {
          encounterId: 'enc_r101_5',
          awaitingAction: 'player',
          turn: 1,
          enemies: [lead],
          enemyIntents: [],
          isBoss: false,
          enemyShieldBroken: false,
          enemyAdvantageHits: 0,
          enemyEnrageStacks: 0,
          skillCooldowns: {},
          pactAttempts: 0,
          maxPactAttempts: 3,
          pactTargetUid: lead.uid,
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 0,
            chanceBp: 6000,
            breakdown: { baseBp: 6000, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
            bondCondition: null,
            conditionMet: true,
          },
          allowEvade: true,
        },
      };

      const openPactModal = () => {
        scene.pactReplaceModal!.open!({
          targetIndex: 0,
          targetName: firstUnit.name,
          chancePct: 60,
          slots: [
            {
              slotIndex: 0,
              unit: firstUnit,
              isLivingActive: false,
              isRecommended: true,
            },
          ],
          recommendedSlotIndex: 0,
        });
      };

      const origCodex = scene.codexModal;
      const origChronicle = scene.chronicleModal;
      const origSettlement = scene.settlementOverlay;

      // Blocked by codexModal, chronicleModal, and settlementOverlay
      for (const blocker of ['codex', 'chronicle', 'settlement'] as const) {
        scene.codexModal = { isOpen: () => blocker === 'codex' };
        scene.chronicleModal = { isOpen: () => blocker === 'chronicle' };
        scene.settlementOverlay = { isOpen: () => blocker === 'settlement' };
        openPactModal();
        dispatchSpy.mockClear();
        const slotBtn = activeEnv.host.findAll((el) => el.classList.contains('nc-pact-replace-slot'))[0]!;
        slotBtn.click();
        expect(
          dispatchSpy,
          `pactReplaceModal.onSelectSlot must be blocked while ${blocker} is open`,
        ).not.toHaveBeenCalled();
      }

      // Allowed once all three higher overlays are closed (and survives stubs lacking isOpen())
      scene.codexModal = {};
      scene.chronicleModal = {};
      scene.settlementOverlay = {};
      openPactModal();
      dispatchSpy.mockClear();
      const slotBtn = activeEnv.host.findAll((el) => el.classList.contains('nc-pact-replace-slot'))[0]!;
      slotBtn.click();
      expect(dispatchSpy).toHaveBeenCalledWith({
        type: 'attempt_pact',
        targetIndex: 0,
        replaceSlotIndex: 0,
      });

      scene.codexModal = origCodex;
      scene.chronicleModal = origChronicle;
      scene.settlementOverlay = origSettlement;
    } finally {
      scene.dispose();
    }
  });
});
