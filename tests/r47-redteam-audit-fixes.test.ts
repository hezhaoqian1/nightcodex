import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => ({
          getContext: () => null,
          refresh: () => {},
        }),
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
        once: () => {},
        off: () => {},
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
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  createRun,
  stateHash,
  step,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type Input,
  type RunState,
} from '../src/sim/index';
import type { PactReplaceRequest } from '../src/ui/pactReplaceModal';
import type { UiViewModel } from '../src/ui/viewModel';

class MemoryStorage implements StorageLike {
  public readonly store = new Map<string, string>();

  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.store.set(key, value);
  }

  public removeItem(key: string): void {
    this.store.delete(key);
  }
}

const DIRS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'right', dx: 1, dy: 0 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'up', dx: 0, dy: -1 },
];

function advanceToFloor(seed: number, targetFloor: number): RunState {
  let state = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  for (let floor = 1; floor < targetFloor; floor += 1) {
    const encounters = state.dungeon.encounters.map((e) =>
      e.tier === 'boss' ? { ...e, resolved: true } : e,
    );
    state = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: state.dungeon.stairsPos,
          stairsUnlocked: true,
          encounters,
        },
      },
      { type: 'interact' },
      CONTENT_PACK,
    );
  }
  return state;
}

function enterEncounterOnFloor(
  seed: number,
  targetFloor: number,
  overrideSpeciesId: string,
  tier: EncounterNode['tier'],
): RunState {
  const explore = advanceToFloor(seed, targetFloor);
  expect(explore.floor).toBe(targetFloor);
  const targetNode =
    explore.dungeon.encounters.find((e) => !e.resolved && e.tier === tier) ??
    explore.dungeon.encounters.find((e) => !e.resolved);
  expect(targetNode).toBeDefined();
  const adjustedNode: EncounterNode = {
    ...targetNode!,
    speciesId: overrideSpeciesId,
    tier,
  };
  const encounters = explore.dungeon.encounters.map((e) =>
    e.id === adjustedNode.id ? adjustedNode : e,
  );
  const { width, height, tiles } = explore.dungeon;
  for (const d of DIRS) {
    const px = adjustedNode.pos.x - d.dx;
    const py = adjustedNode.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall') continue;
    if (encounters.some((e) => !e.resolved && e.pos.x === px && e.pos.y === py)) continue;
    const entered = step(
      {
        ...explore,
        dungeon: {
          ...explore.dungeon,
          playerPos: { x: px, y: py },
          encounters,
        },
      },
      { type: 'move', dir: d.dir },
      CONTENT_PACK,
    );
    if (entered.phase === 'battle' && entered.battle?.encounterId === adjustedNode.id) {
      return entered;
    }
  }
  throw new Error(
    `Failed to enter ${tier} battle for ${overrideSpeciesId} on floor ${targetFloor} (seed=${seed})`,
  );
}

function stripAllowEvade(state: RunState): RunState {
  const battleClone = { ...state.battle! };
  delete (battleClone as { allowEvade?: false }).allowEvade;
  return {
    ...state,
    battle: battleClone,
  };
}

function makeResignedStorage(state: RunState): MemoryStorage {
  const storage = new MemoryStorage();
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1795910400000,
      stateHash: stateHash(state),
      state,
    }),
  );
  return storage;
}

// =============================================================================
// [R47-2][P1] Tampered save cannot bypass mandatory allowEvade: false
// =============================================================================

describe('[R47-2][P1] storage.ts enforces CONTENT_PACK mandatory allowEvade: false on battle saves', () => {
  it('rejects stripping allowEvade: false from Floor 5 non-boss common (enc_f5_kiln_thorn) and elite (enc_f5_elite_abyss_fume) saves', () => {
    const f5Common = enterEncounterOnFloor(47001, 5, 'ember_kiln', 'common');
    const f5Elite = enterEncounterOnFloor(47002, 5, 'corrode_fume', 'elite');

    for (const [label, legit] of [
      ['F5 common ember_kiln (enc_f5_kiln_thorn)', f5Common],
      ['F5 elite corrode_fume (enc_f5_elite_abyss_fume)', f5Elite],
    ] as const) {
      expect(legit.phase, label).toBe('battle');
      expect(legit.battle?.isBoss, label).toBe(false);
      expect(legit.battle?.allowEvade, label).toBe(false);

      // Positive control: legitimate save passes saveRunState + loadRunSave
      const legitStorage = new MemoryStorage();
      expect(saveRunState(legit, legitStorage, () => 1795910400000), `${label} legit save`).toEqual({
        ok: true,
      });
      const legitLoaded = loadRunSave(legitStorage);
      expect(legitLoaded.status, `${label} legit load`).toBe('ok');
      if (legitLoaded.status === 'ok') {
        expect(legitLoaded.data.state.battle?.allowEvade).toBe(false);
      }

      // Tamper: strip allowEvade: false and re-sign stateHash
      const stripped = stripAllowEvade(legit);
      expect('allowEvade' in stripped.battle!).toBe(false);

      expect(
        saveRunState(stripped, new MemoryStorage(), () => 1795910400000),
        `${label} stripped allowEvade must fail saveRunState`,
      ).toEqual({ ok: false, reason: 'invalid_run_fields' });

      expect(
        loadRunSave(makeResignedStorage(stripped)),
        `${label} stripped allowEvade must fail re-signed loadRunSave`,
      ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
    }
  });

  it('distinguishes mixed Floor 5 common species: rejects stripping allowEvade on enc_f5_kiln_thorn while accepting evadable enc_f45_mercury_thorn', () => {
    let f5NoEvadeState: RunState | null = null;
    let f45EvadableState: RunState | null = null;

    for (let seed = 47100; seed < 47250 && (f5NoEvadeState === null || f45EvadableState === null); seed += 1) {
      const battle = enterEncounterOnFloor(seed, 5, 'corrode_thorn', 'common');
      if (battle.battle?.allowEvade === false && f5NoEvadeState === null) {
        f5NoEvadeState = battle;
      } else if (battle.battle?.allowEvade === undefined && f45EvadableState === null) {
        f45EvadableState = battle;
      }
    }

    expect(f5NoEvadeState).not.toBeNull();
    expect(f45EvadableState).not.toBeNull();

    // Legitimate mixed F5 non-evadable (enc_f5_kiln_thorn via corrode_thorn) saves & loads cleanly
    const sNoEvade = new MemoryStorage();
    expect(saveRunState(f5NoEvadeState!, sNoEvade, () => 1795910400000)).toEqual({ ok: true });
    expect(loadRunSave(sNoEvade).status).toBe('ok');

    // Stripping allowEvade from mixed F5 enc_f5_kiln_thorn must be rejected on both save and re-signed load
    const strippedMixed = stripAllowEvade(f5NoEvadeState!);
    expect(saveRunState(strippedMixed, new MemoryStorage(), () => 1795910400000)).toEqual({
      ok: false,
      reason: 'invalid_run_fields',
    });
    expect(loadRunSave(makeResignedStorage(strippedMixed))).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // Legitimate mixed F4..5 evadable (enc_f45_mercury_thorn via corrode_thorn on Floor 5) with allowEvade: undefined passes cleanly
    const sEvadable = new MemoryStorage();
    expect(saveRunState(f45EvadableState!, sEvadable, () => 1795910400000)).toEqual({ ok: true });
    const loadedEvadable = loadRunSave(sEvadable);
    expect(loadedEvadable.status).toBe('ok');
    if (loadedEvadable.status === 'ok') {
      expect(loadedEvadable.data.state.battle?.allowEvade).toBeUndefined();
    }
  });

  it('rejects stripping allowEvade: false from Floor 3 boss and Floor 5 guardian boss saves', () => {
    const f3Boss = enterEncounterOnFloor(47003, 3, 'corrode_abyss', 'boss');
    const f5Boss = enterEncounterOnFloor(47004, 5, 'corrode_fume', 'boss');

    for (const [label, bossState] of [
      ['F3 boss corrode_abyss', f3Boss],
      ['F5 guardian boss corrode_fume', f5Boss],
    ] as const) {
      expect(bossState.battle?.isBoss, label).toBe(true);
      expect(bossState.battle?.allowEvade, label).toBe(false);

      const legitStorage = new MemoryStorage();
      expect(saveRunState(bossState, legitStorage, () => 1795910400000), `${label} legit`).toEqual({
        ok: true,
      });
      expect(loadRunSave(legitStorage).status, `${label} legit load`).toBe('ok');

      const stripped = stripAllowEvade(bossState);
      expect(
        saveRunState(stripped, new MemoryStorage(), () => 1795910400000),
        `${label} stripped save`,
      ).toEqual({ ok: false, reason: 'invalid_run_fields' });
      expect(loadRunSave(makeResignedStorage(stripped)), `${label} stripped load`).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    }
  });

  it('rejects forged cannot_flee_encounter action_ignored event when battle.allowEvade !== false or battle.isBoss === true', () => {
    const f1Common = enterEncounterOnFloor(47005, 1, 'corrode_moss', 'common');
    expect(f1Common.battle?.allowEvade).toBeUndefined();

    const forgedEventOnEvadable: RunState = {
      ...f1Common,
      lastEvents: [{ type: 'action_ignored', inputType: 'flee', reason: 'cannot_flee_encounter' }],
    };
    expect(saveRunState(forgedEventOnEvadable, new MemoryStorage(), () => 1795910400000)).toEqual({
      ok: false,
      reason: 'invalid_run_fields',
    });
    expect(loadRunSave(makeResignedStorage(forgedEventOnEvadable))).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    const f3Boss = enterEncounterOnFloor(47006, 3, 'ember_kiln', 'boss');
    const forgedEventOnBoss: RunState = {
      ...f3Boss,
      lastEvents: [{ type: 'action_ignored', inputType: 'flee', reason: 'cannot_flee_encounter' }],
    };
    expect(saveRunState(forgedEventOnBoss, new MemoryStorage(), () => 1795910400000)).toEqual({
      ok: false,
      reason: 'invalid_run_fields',
    });
    expect(loadRunSave(makeResignedStorage(forgedEventOnBoss))).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
  });
});

// =============================================================================
// [R47-5][P1] Sparse party.members alignment in ExploreScene.requestAttemptPact
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class FakeNode {
  public parentNode: FakeNode | null = null;
  public isConnected = true;
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public tabIndex = -1;
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public title = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: Array<{ type: string; listener: (event: unknown) => void }> = [];
  private _text = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const token of tokens) this.classList.toggle(token, true);
    },
    remove: (...tokens: string[]): void => {
      for (const token of tokens) this.classList.toggle(token, false);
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
    contains: (token: string): boolean => this.className.split(/\s+/).filter(Boolean).includes(token),
  };

  constructor(tagName: string) {
    super();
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

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentNode instanceof FakeElement) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
    this.isConnected = false;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const c of this.children) {
      if (c.contains(target)) return true;
    }
    return false;
  }

  public addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (event: unknown) => void): void {
    const idx = this.listeners.findIndex((e) => e.type === type && e.listener === listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public focus(): void {}
  public blur(): void {}
  public getContext(): null {
    return null;
  }
  public getBoundingClientRect(): DOMRect {
    return {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 120,
      bottom: 36,
      width: 120,
      height: 36,
      toJSON: () => ({}),
    } as DOMRect;
  }
}

class FakeButtonElement extends FakeElement {
  constructor() {
    super('button');
    this.tabIndex = 0;
  }
}

const ENV_GLOBALS = [
  'document',
  'window',
  'localStorage',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

interface TestEnv {
  readonly host: FakeElement;
  restore(): void;
}

function installTestEnv(search = ''): TestEnv {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of ENV_GLOBALS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
  const storage = new Map<string, string>();
  const windowListeners: ListenerEntry[] = [];
  const doc = {
    body: host,
    activeElement: null as unknown,
    visibilityState: 'visible',
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'button' ? new FakeButtonElement() : new FakeElement(tag);
    },
    addEventListener(): void {},
    removeEventListener(): void {},
  };
  const win = {
    location: { search },
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener(type: string, listener: (ev: unknown) => void, capture?: boolean): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (ev: unknown) => void, capture?: boolean): void {
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  const ls = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.set(k, v);
    },
    removeItem: (k: string) => {
      storage.delete(k);
    },
    clear: () => storage.clear(),
  };

  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: ls, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeButtonElement,
    configurable: true,
    writable: true,
  });

  return {
    host,
    restore(): void {
      for (const key of ENV_GLOBALS) {
        const desc = prev.get(key);
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[key];
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  };
}

function makeEnemyFromSpecies(speciesId: string, uid: string): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId)!;
  return {
    uid,
    speciesId: sp.id,
    element: sp.element,
    clan: sp.clan,
    row: 'front',
    level: 2,
    hp: sp.baseStats.maxHp,
    maxHp: sp.baseStats.maxHp,
    shield: 0,
    atk: sp.baseStats.atk,
    def: sp.baseStats.def,
    spd: sp.baseStats.spd,
    charge: 0,
    maxCharge: 3,
    weakness: 1,
    hostility: 5,
    affixes: [],
    skillIds: [...sp.skillIds],
    statuses: [],
  };
}

function makeBattleWithSparseParty(
  seed: number,
  starterIds: readonly string[],
  buildSparseMembers: (dense: readonly CreatureInstance[]) => {
    readonly members: readonly (CreatureInstance | null)[];
    readonly activeIndex: number;
  },
): RunState {
  const base = createRun(seed, {
    starterParty: starterIds.map((speciesId) => ({ speciesId })),
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  const sparse = buildSparseMembers(base.party.members);
  const enemy = makeEnemyFromSpecies('seal_stele', 'foe_sparse_test');
  return {
    ...base,
    phase: 'battle',
    party: {
      ...base.party,
      maxSize: 3,
      activeIndex: sparse.activeIndex,
      members: sparse.members as unknown as readonly CreatureInstance[],
    },
    battle: {
      encounterId: 'enc_r47_sparse',
      isBoss: false,
      turn: 1,
      awaitingAction: 'player',
      enemies: [enemy],
      enemyIntents: [],
      pactTargetUid: enemy.uid,
      pactAttempts: 0,
      maxPactAttempts: 3,
      enemyEnrageStacks: 0,
      enemyShieldBroken: false,
      brokenEnemyUids: [],
      enemyAdvantageHits: 0,
      enemyAdvantageHitsByUid: {},
      skillCooldowns: {},
      pactFactors: {
        weakness: 1,
        sameClanCount: 0,
        hostility: 5,
        chanceBp: 7000,
        breakdown: {
          baseBp: 5000,
          weaknessBp: 800,
          sameClanBp: 0,
          hostilityPenaltyBp: 250,
        },
        bondCondition: null,
        conditionMet: true,
      },
    },
  };
}

interface ExploreSceneInternals {
  create(): void;
  dispose(): void;
  runState: RunState | null;
  currentVm: UiViewModel;
  selectedTargetIndex: number;
  hasManualTargetSelection: boolean;
  pactCodexRetryHintActive: boolean;
  pactReplaceModal: {
    open(req: PactReplaceRequest): void;
    isOpen(): boolean;
    close(): void;
    destroy(): void;
  } | null;
  refreshViewModel(): void;
  dispatch(input: Input): void;
  requestAttemptPact(options?: { readonly codexOnly?: boolean }): void;
  updatePresentationState(
    input: Input,
    prevState: RunState,
    nextState: RunState,
    prevBattleView: UiViewModel['battle'],
  ): void;
}

describe('[R47-5][P1] ExploreScene sparse party.members alignment in requestAttemptPact & pactCodexRetryHintActive', () => {
  let activeEnv: TestEnv | null = null;

  afterEach(() => {
    activeEnv?.restore();
    activeEnv = null;
  });

  it('does NOT treat [null, m1, m2] (maxSize 3, activeIndex 1) as full party on [Shift+P], [P], or pactCodexRetryHintActive', () => {
    activeEnv = installTestEnv('?new=1&seed=47501');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneInternals;
    scene.create();

    try {
      const sparseState = makeBattleWithSparseParty(
        47501,
        ['echo_eave', 'corrode_moss'],
        ([m1, m2]) => ({
          members: [null, { ...m1!, row: 'front' }, { ...m2!, row: 'back' }],
          activeIndex: 1,
        }),
      );
      scene.runState = sparseState;
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.refreshViewModel();

      const dispatchSpy = vi.spyOn(scene, 'dispatch').mockImplementation(() => {});
      const openSpy = vi.spyOn(scene.pactReplaceModal!, 'open');

      // [Shift+P]: only 2 real members < maxSize 3 -> must NOT send replaceSlotIndex: -1
      scene.requestAttemptPact({ codexOnly: true });
      expect(dispatchSpy).toHaveBeenCalledTimes(1);
      expect(dispatchSpy).toHaveBeenLastCalledWith({ type: 'attempt_pact', targetIndex: 0 });
      expect(openSpy).not.toHaveBeenCalled();

      // Plain [P]: only 2 real members < maxSize 3 -> must NOT open replace modal, dispatches directly
      dispatchSpy.mockClear();
      scene.requestAttemptPact();
      expect(openSpy).not.toHaveBeenCalled();
      expect(dispatchSpy).toHaveBeenCalledTimes(1);
      expect(dispatchSpy).toHaveBeenLastCalledWith({ type: 'attempt_pact', targetIndex: 0 });

      // Failed pact_resolved with replaceSlotIndex: -1 on sparse 2/3 party must NOT activate pactCodexRetryHintActive
      const afterFailedPact: RunState = {
        ...sparseState,
        battle: {
          ...sparseState.battle!,
          pactAttempts: 1,
        },
        lastEvents: [
          {
            type: 'pact_resolved',
            speciesId: 'seal_stele',
            succeeded: false,
            chanceBp: 7000,
            enraged: true,
          },
        ],
      };
      scene.updatePresentationState(
        { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: -1 },
        sparseState,
        afterFailedPact,
        scene.currentVm.battle,
      );
      expect(scene.pactCodexRetryHintActive).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('aligns slotIndex, isLivingActive, and recommendedSlotIndex 1:1 with real sim indices on full sparse [null, m1, m2, m3] (activeIndex 1)', () => {
    activeEnv = installTestEnv('?new=1&seed=47502');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneInternals;
    scene.create();

    try {
      const sparseFullState = makeBattleWithSparseParty(
        47502,
        ['echo_eave', 'corrode_moss', 'ember_candle'],
        ([m1, m2, m3]) => ({
          members: [
            null,
            { ...m1!, row: 'front' },
            { ...m2!, row: 'back', hp: 10 },
            { ...m3!, row: 'back', hp: m3!.maxHp },
          ],
          activeIndex: 1,
        }),
      );
      const m1 = sparseFullState.party.members[1]!;
      const m2 = sparseFullState.party.members[2]!;
      const m3 = sparseFullState.party.members[3]!;

      scene.runState = sparseFullState;
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.refreshViewModel();

      let capturedRequest: PactReplaceRequest | null = null;
      const openSpy = vi.spyOn(scene.pactReplaceModal!, 'open').mockImplementation((req) => {
        capturedRequest = req;
      });
      const dispatchSpy = vi.spyOn(scene, 'dispatch').mockImplementation(() => {});

      // Plain [P] opens modal with real sim slot indices [1, 2, 3]
      scene.requestAttemptPact();
      expect(openSpy).toHaveBeenCalledTimes(1);
      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(capturedRequest).not.toBeNull();

      const req = capturedRequest!;
      expect(req.slots.map((s) => s.slotIndex)).toEqual([1, 2, 3]);
      expect(req.slots.map((s) => s.unit.instanceId)).toEqual([m1.uid, m2.uid, m3.uid]);

      // Living active m1 at sim index 1 MUST be locked (isLivingActive: true, isRecommended: false)
      expect(req.slots[0]!.slotIndex).toBe(1);
      expect(req.slots[0]!.isLivingActive).toBe(true);
      expect(req.slots[0]!.isRecommended).toBe(false);

      // Bench slots at sim indices 2 and 3 are replaceable; lowest-HP bench m2 (index 2) is recommended, NEVER index 0 (null hole) or 1 (living active)
      expect(req.slots[1]!.slotIndex).toBe(2);
      expect(req.slots[1]!.isLivingActive).toBe(false);
      expect(req.slots[2]!.slotIndex).toBe(3);
      expect(req.slots[2]!.isLivingActive).toBe(false);
      expect(req.recommendedSlotIndex).toBe(2);
      expect(req.slots[1]!.isRecommended).toBe(true);
      expect(req.slots[2]!.isRecommended).toBe(false);

      // [Shift+P] on truly full sparse party DOES pass replaceSlotIndex: -1
      scene.requestAttemptPact({ codexOnly: true });
      expect(dispatchSpy).toHaveBeenCalledTimes(1);
      expect(dispatchSpy).toHaveBeenLastCalledWith({
        type: 'attempt_pact',
        targetIndex: 0,
        replaceSlotIndex: -1,
      });

      // Failed pact_resolved with replaceSlotIndex: -1 on truly full sparse party activates pactCodexRetryHintActive
      const afterFailedPact: RunState = {
        ...sparseFullState,
        battle: {
          ...sparseFullState.battle!,
          pactAttempts: 1,
        },
        lastEvents: [
          {
            type: 'pact_resolved',
            speciesId: 'seal_stele',
            succeeded: false,
            chanceBp: 7000,
            enraged: true,
          },
        ],
      };
      scene.updatePresentationState(
        { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: -1 },
        sparseFullState,
        afterFailedPact,
        scene.currentVm.battle,
      );
      expect(scene.pactCodexRetryHintActive).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('aligns middle null hole [m0, null, m2, m3] (activeIndex 2) with real sim slot indices [0, 2, 3]', () => {
    activeEnv = installTestEnv('?new=1&seed=47503');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneInternals;
    scene.create();

    try {
      const sparseMidState = makeBattleWithSparseParty(
        47503,
        ['echo_eave', 'corrode_moss', 'ember_candle'],
        ([m0, m2, m3]) => ({
          members: [
            { ...m0!, row: 'back', hp: m0!.maxHp },
            null,
            { ...m2!, row: 'front' },
            { ...m3!, row: 'back', hp: 0 },
          ],
          activeIndex: 2,
        }),
      );
      scene.runState = sparseMidState;
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.refreshViewModel();

      let capturedRequest: PactReplaceRequest | null = null;
      vi.spyOn(scene.pactReplaceModal!, 'open').mockImplementation((req) => {
        capturedRequest = req;
      });

      scene.requestAttemptPact();
      expect(capturedRequest).not.toBeNull();
      const req = capturedRequest!;
      expect(req.slots.map((s) => s.slotIndex)).toEqual([0, 2, 3]);
      // Active living m2 at sim index 2 is locked
      expect(req.slots[1]!.slotIndex).toBe(2);
      expect(req.slots[1]!.isLivingActive).toBe(true);
      expect(req.slots[1]!.isRecommended).toBe(false);
      // Fainted m3 at sim index 3 is recommended (NOT null hole index 1!)
      expect(req.recommendedSlotIndex).toBe(3);
      expect(req.slots[2]!.slotIndex).toBe(3);
      expect(req.slots[2]!.isRecommended).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('end-to-end unmocked ExploreScene + real step() replaces exact selected slot (m2 at raw idx 2, m3 at raw idx 3) on [null, m1, m2, m3] and never turns raw null-hole idx 0 into codex-only', () => {
    const findElement = (
      root: FakeElement,
      predicate: (el: FakeElement) => boolean,
    ): FakeElement | null => {
      if (predicate(root)) return root;
      for (const child of root.children) {
        const found = findElement(child, predicate);
        if (found !== null) return found;
      }
      return null;
    };

    const buildGuaranteedSparseBattle = (): {
      readonly state: RunState;
      readonly m1Uid: string;
      readonly m2Uid: string;
      readonly m3Uid: string;
    } => {
      for (let seed = 47600; seed < 47680; seed += 1) {
        const base = makeBattleWithSparseParty(
          seed,
          ['echo_eave', 'corrode_moss', 'ember_candle'],
          ([m1, m2, m3]) => ({
            members: [
              null,
              { ...m1!, row: 'front' },
              { ...m2!, row: 'back', hp: 10 },
              { ...m3!, row: 'back', hp: m3!.maxHp },
            ],
            activeIndex: 1,
          }),
        );
        const boostedEnemy = {
          ...base.battle!.enemies[0]!,
          hp: 1,
          weakness: 3,
          hostility: 0,
        };
        const candidate: RunState = {
          ...base,
          floorHostility: 0,
          battle: {
            ...base.battle!,
            enemies: [boostedEnemy],
            pactTargetUid: boostedEnemy.uid,
            pactFactors: {
              ...base.battle!.pactFactors!,
              weakness: 3,
              hostility: 0,
              chanceBp: 9500,
              conditionMet: true,
            },
          },
        };
        const probe = step(
          candidate,
          { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: -1 },
          CONTENT_PACK,
        );
        if (probe.lastEvents.some((ev) => ev.type === 'pact_resolved' && ev.succeeded)) {
          return {
            state: candidate,
            m1Uid: candidate.party.members[1]!.uid,
            m2Uid: candidate.party.members[2]!.uid,
            m3Uid: candidate.party.members[3]!.uid,
          };
        }
      }
      throw new Error('Failed to find deterministic guaranteed-success pact seed');
    };

    const { state: sparseState, m1Uid, m2Uid, m3Uid } = buildGuaranteedSparseBattle();

    // Case 1: Click m2 (raw slotIndex 2) in real pactReplaceModal -> real dispatch -> real step() replaces m2, keeping [m1, recruited, m3]
    activeEnv = installTestEnv('?new=1&seed=47601');
    const sceneForM2 = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneInternals;
    sceneForM2.create();
    try {
      sceneForM2.runState = sparseState;
      sceneForM2.selectedTargetIndex = 0;
      sceneForM2.hasManualTargetSelection = false;
      sceneForM2.refreshViewModel();

      sceneForM2.requestAttemptPact();
      expect(sceneForM2.pactReplaceModal?.isOpen()).toBe(true);

      const slotsGrid = findElement(activeEnv.host, (el) =>
        el.className.includes('nc-pact-replace-slots'),
      );
      expect(slotsGrid).not.toBeNull();
      const m2Btn = findElement(
        slotsGrid!,
        (el) => el.tagName === 'BUTTON' && el.dataset.slotIndex === '2',
      );
      expect(m2Btn).not.toBeNull();

      const clickEntry = slotsGrid!.listeners.find((l) => l.type === 'click');
      expect(clickEntry).toBeDefined();
      clickEntry!.listener({ target: m2Btn });

      const afterM2 = sceneForM2.runState!;
      expect(afterM2.lastEvents.some((ev) => ev.type === 'pact_resolved' && ev.succeeded)).toBe(true);
      expect(afterM2.party.members).toHaveLength(3);
      expect(afterM2.party.members[0]!.uid).toBe(m1Uid);
      expect(afterM2.party.members[1]!.speciesId).toBe('seal_stele');
      expect(afterM2.party.members[2]!.uid).toBe(m3Uid);
    } finally {
      sceneForM2.dispose();
      activeEnv.restore();
      activeEnv = null;
    }

    // Case 2: Click m3 (raw slotIndex 3) in real pactReplaceModal -> real dispatch -> real step() replaces m3, keeping [m1, m2, recruited]
    activeEnv = installTestEnv('?new=1&seed=47602');
    const sceneForM3 = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneInternals;
    sceneForM3.create();
    try {
      sceneForM3.runState = sparseState;
      sceneForM3.selectedTargetIndex = 0;
      sceneForM3.hasManualTargetSelection = false;
      sceneForM3.refreshViewModel();

      sceneForM3.requestAttemptPact();
      expect(sceneForM3.pactReplaceModal?.isOpen()).toBe(true);

      const slotsGrid = findElement(activeEnv.host, (el) =>
        el.className.includes('nc-pact-replace-slots'),
      );
      expect(slotsGrid).not.toBeNull();
      const m3Btn = findElement(
        slotsGrid!,
        (el) => el.tagName === 'BUTTON' && el.dataset.slotIndex === '3',
      );
      expect(m3Btn).not.toBeNull();

      const clickEntry = slotsGrid!.listeners.find((l) => l.type === 'click');
      expect(clickEntry).toBeDefined();
      clickEntry!.listener({ target: m3Btn });

      const afterM3 = sceneForM3.runState!;
      expect(afterM3.lastEvents.some((ev) => ev.type === 'pact_resolved' && ev.succeeded)).toBe(true);
      expect(afterM3.party.members).toHaveLength(3);
      expect(afterM3.party.members[0]!.uid).toBe(m1Uid);
      expect(afterM3.party.members[1]!.uid).toBe(m2Uid);
      expect(afterM3.party.members[2]!.speciesId).toBe('seal_stele');
    } finally {
      sceneForM3.dispose();
    }

    // Case 3: Raw null-hole index 0 passed directly to step() falls back to engine default slot (m2), NOT codex-only (-1)
    const afterNullHoleIdx = step(
      sparseState,
      { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: 0 },
      CONTENT_PACK,
    );
    expect(
      afterNullHoleIdx.lastEvents.some((ev) => ev.type === 'pact_resolved' && ev.succeeded),
    ).toBe(true);
    expect(afterNullHoleIdx.party.members).toHaveLength(3);
    expect(afterNullHoleIdx.party.members.some((m) => m.speciesId === 'seal_stele')).toBe(true);
    expect(afterNullHoleIdx.party.members[0]!.uid).toBe(m1Uid);
  });
});
