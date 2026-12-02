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
import { findPath } from '../src/sim/dungeon/movement';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type Direction,
  type EliteTrialNode,
  type EncounterNode,
  type Input,
  type Point,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Shared Test Helpers
// =============================================================================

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

const DIRS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number; readonly code: string }[] = [
  { dir: 'right', dx: 1, dy: 0, code: 'ArrowRight' },
  { dir: 'left', dx: -1, dy: 0, code: 'ArrowLeft' },
  { dir: 'down', dx: 0, dy: 1, code: 'ArrowDown' },
  { dir: 'up', dx: 0, dy: -1, code: 'ArrowUp' },
];

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

function makeResignedStorage(state: RunState): MemoryStorage {
  const storage = new MemoryStorage();
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796169600000,
      stateHash: stateHash(state),
      state,
    }),
  );
  return storage;
}

function advanceToFloor(
  seed: number,
  targetFloor: number,
  extraOpts?: Partial<Parameters<typeof createRun>[1]>,
): RunState {
  let state = createRun(seed, {
    starterParty: [...DEFAULT_STARTERS],
    maxFloors: 5,
    content: CONTENT_PACK,
    ...(extraOpts ?? {}),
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
  extraOpts?: Partial<Parameters<typeof createRun>[1]>,
): RunState {
  const explore = advanceToFloor(seed, targetFloor, extraOpts);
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

function enterGenuineEliteTrialBattle(startSeed = 50400): RunState {
  for (let seed = startSeed; seed < startSeed + 400; seed += 1) {
    const base = createRun(seed, {
      starterParty: [...DEFAULT_STARTERS],
      maxFloors: 5,
      content: CONTENT_PACK,
      eliteTrialMode: true,
    });
    const trial: EliteTrialNode | undefined = base.dungeon.eliteTrials?.find((t) => !t.resolved);
    if (trial === undefined) {
      continue;
    }
    const { width, height, tiles, encounters } = base.dungeon;
    const blockedEnc = new Set(
      encounters.filter((e) => !e.resolved).map((e) => `${e.pos.x},${e.pos.y}`),
    );
    for (const d of DIRS) {
      const px = trial.pos.x - d.dx;
      const py = trial.pos.y - d.dy;
      if (px < 0 || py < 0 || px >= width || py >= height) continue;
      if (tiles[py * width + px] === 'wall' || blockedEnc.has(`${px},${py}`)) continue;
      const nextVisible = [...base.dungeon.visible];
      const nextExplored = [...base.dungeon.explored];
      nextVisible[py * width + px] = true;
      nextExplored[py * width + px] = true;
      const offered = step(
        {
          ...base,
          dungeon: {
            ...base.dungeon,
            playerPos: { x: px, y: py },
            visible: nextVisible,
            explored: nextExplored,
          },
        },
        { type: 'move', dir: d.dir },
        CONTENT_PACK,
      );
      if (offered.phase === 'explore' && offered.pendingEliteTrialId === trial.id) {
        const battle = step(offered, { type: 'choose_elite_trial', choice: 'accept' }, CONTENT_PACK);
        if (battle.phase === 'battle' && battle.battle?.eliteTrialId === trial.id) {
          return battle;
        }
      }
    }
  }
  throw new Error(`Failed to enter a genuine Elite Trial battle from seed ${startSeed}`);
}

// =============================================================================
// Minimal Headless DOM Harness for ExploreScene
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

  public click(): void {
    if (this.disabled) return;
    const ev = {
      type: 'click',
      target: this,
      currentTarget: this,
      preventDefault: () => {},
      stopPropagation: () => {},
    };
    for (const entry of [...this.listeners]) {
      if (entry.type === 'click') {
        entry.listener(ev);
      }
    }
  }

  public findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (predicate(node)) out.push(node);
      for (const c of node.children) visit(c);
    };
    visit(this);
    return out;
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
  dispatchWindowKeyDown(init: { readonly code: string; readonly key: string; readonly repeat?: boolean }): void;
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
    dispatchWindowKeyDown(init): void {
      const ev = {
        code: init.code,
        key: init.key,
        shiftKey: false,
        ctrlKey: false,
        altKey: false,
        metaKey: false,
        repeat: init.repeat ?? false,
        target: null,
        preventDefault: () => {},
      };
      for (const entry of [...windowListeners]) {
        if (entry.type === 'keydown') {
          entry.listener(ev);
        }
      }
    },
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

interface ExploreSceneTestAccess {
  runState: RunState | null;
  currentVm: UiViewModel;
  heldMoveDirs: Array<{ code: string; dir: Direction }>;
  heldMoveCooldownSec: number;
  playerGlideTo: Point | null;
  shrineBurst: { x: number; y: number; elapsedSec: number; durationSec: number } | null;
  sanctuaryModal: { isOpen(): boolean; update(prompt: unknown): void } | null;
  vaultOfferModal: { isOpen(): boolean; update(prompt: unknown): void } | null;
  create(): void;
  update(time: number, delta: number): void;
  dispose(): void;
  refreshViewModel(): void;
  isAnyModalOrPendingChoiceOpen(): boolean;
  mapKeyToInput(code: string, isRepeat: boolean): Input | null;
  isPlayerOnUnusedSanctuary(vm: UiViewModel): boolean;
  isPlayerOnUnopenedVault(vm: UiViewModel): boolean;
  updatePresentationState(
    input: Input,
    prevState: RunState,
    nextState: RunState,
    prevBattleView: BattleView | null,
    glideCarryoverSec?: number,
  ): void;
}

function findSafeExploreNeighbor(
  state: RunState,
): { readonly dir: Direction; readonly code: string; readonly nextPos: Point } {
  const { width, height, tiles, playerPos } = state.dungeon;
  for (const d of DIRS) {
    const nx = playerPos.x + d.dx;
    const ny = playerPos.y + d.dy;
    if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
    if (tiles[ny * width + nx] === 'wall') continue;
    return { dir: d.dir, code: d.code, nextPos: { x: nx, y: ny } };
  }
  throw new Error('Could not find walkable neighbor from playerPos');
}

function makeCleanExploreState(seed: number): RunState {
  const base = createRun(seed, {
    starterParty: [...DEFAULT_STARTERS],
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  return {
    ...base,
    dungeon: {
      ...base.dungeon,
      encounters: base.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      shrines: base.dungeon.shrines.map((s) => ({ ...s, claimed: true })),
    },
  };
}

// =============================================================================
// [R50-2][P1] ExploreScene.ts pendingSanctuaryId / pendingVaultId mode gating
// =============================================================================

describe('[R50-2][P1] ExploreScene.ts gates pendingSanctuaryId & pendingVaultId on mode === true, explore phase, and non-empty id', () => {
  let activeEnv: TestEnv | null = null;
  let activeScene: ExploreSceneTestAccess | null = null;

  afterEach(() => {
    activeScene?.dispose();
    activeScene = null;
    activeEnv?.restore();
    activeEnv = null;
  });

  it('does not block isAnyModalOrPendingChoiceOpen or mapKeyToInput for stale/disabled/blank/non-explore pendingSanctuaryId & pendingVaultId, while still blocking active offers', () => {
    const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    activeScene = scene;

    const cleanExplore = makeCleanExploreState(50201);
    const battleState = enterEncounterOnFloor(50202, 1, 'corrode_moss', 'common');

    const staleVariants: ReadonlyArray<readonly [string, RunState]> = [
      [
        'pendingSanctuaryId with sanctuaryMode omitted',
        { ...cleanExplore, pendingSanctuaryId: 'sanc_stale' },
      ],
      [
        'pendingSanctuaryId with sanctuaryMode: false',
        { ...cleanExplore, sanctuaryMode: false, pendingSanctuaryId: 'sanc_stale' },
      ],
      [
        'blank pendingSanctuaryId with sanctuaryMode: true',
        { ...cleanExplore, sanctuaryMode: true, pendingSanctuaryId: '   ' },
      ],
      [
        'pendingVaultId with vaultMode omitted',
        { ...cleanExplore, pendingVaultId: 'vault_stale' },
      ],
      [
        'pendingVaultId with vaultMode: false',
        { ...cleanExplore, vaultMode: false, pendingVaultId: 'vault_stale' },
      ],
      [
        'blank pendingVaultId with vaultMode: true',
        { ...cleanExplore, vaultMode: true, pendingVaultId: '   ' },
      ],
    ];

    for (const [label, state] of staleVariants) {
      scene.runState = state;
      expect(scene.isAnyModalOrPendingChoiceOpen(), `${label} modal check`).toBe(false);
      expect(scene.mapKeyToInput('KeyD', false), `${label} KeyD`).toEqual({
        type: 'move',
        dir: 'right',
      });
      expect(scene.mapKeyToInput('Space', false), `${label} Space`).toEqual({ type: 'wait' });
      expect(scene.mapKeyToInput('KeyE', false), `${label} KeyE`).toEqual({ type: 'interact' });
    }

    // Non-explore phase (battle) with mode=true + stale pending id must NOT lock battle modals/actions
    scene.runState = {
      ...battleState,
      sanctuaryMode: true,
      pendingSanctuaryId: 'sanc_stale_battle',
    };
    expect(scene.isAnyModalOrPendingChoiceOpen(), 'battle stale pendingSanctuaryId').toBe(false);

    scene.runState = {
      ...battleState,
      vaultMode: true,
      pendingVaultId: 'vault_stale_battle',
    };
    expect(scene.isAnyModalOrPendingChoiceOpen(), 'battle stale pendingVaultId').toBe(false);

    // Positive controls: legitimate explore phase + mode === true + non-empty id MUST still block
    const activeVariants: ReadonlyArray<readonly [string, RunState]> = [
      [
        'active pendingSanctuaryId',
        { ...cleanExplore, sanctuaryMode: true, pendingSanctuaryId: 'sanc_active' },
      ],
      [
        'active pendingVaultId',
        { ...cleanExplore, vaultMode: true, pendingVaultId: 'vault_active' },
      ],
    ];

    for (const [label, state] of activeVariants) {
      scene.runState = state;
      expect(scene.isAnyModalOrPendingChoiceOpen(), `${label} modal check`).toBe(true);
      expect(scene.mapKeyToInput('KeyD', false), `${label} KeyD`).toBeNull();
      expect(scene.mapKeyToInput('Space', false), `${label} Space`).toBeNull();
      expect(scene.mapKeyToInput('KeyE', false), `${label} KeyE`).toBeNull();
    }
  });

  it('allows HUD explore lead-swap, handleKeyDown WASD/Arrow movement, and update() held-key movement when pendingSanctuaryId/pendingVaultId are mode-disabled, and still blocks them when mode-enabled', () => {
    activeEnv = installTestEnv('?new=1&seed=50203');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneTestAccess;
    activeScene = scene;
    scene.create();

    const staleCases: ReadonlyArray<readonly [string, (base: RunState) => RunState]> = [
      ['stale pendingSanctuaryId (mode omitted)', (b) => ({ ...b, pendingSanctuaryId: 'sanc_stale' })],
      [
        'stale pendingSanctuaryId (mode false)',
        (b) => ({ ...b, sanctuaryMode: false, pendingSanctuaryId: 'sanc_stale' }),
      ],
      ['stale pendingVaultId (mode omitted)', (b) => ({ ...b, pendingVaultId: 'vault_stale' })],
      [
        'stale pendingVaultId (mode false)',
        (b) => ({ ...b, vaultMode: false, pendingVaultId: 'vault_stale' }),
      ],
    ];

    for (const [label, mutate] of staleCases) {
      const base = makeCleanExploreState(50204);
      const neighbor = findSafeExploreNeighbor(base);
      scene.runState = mutate(base);
      scene.heldMoveDirs = [];
      scene.refreshViewModel();

      // 1. HUD party-slot click explore lead-swap (ExploreScene.ts ~L3560)
      const partySlots = activeEnv.host.findAll((el) => el.classList.contains('nc-party-slot'));
      expect(partySlots.length, `${label} party slots mounted`).toBeGreaterThanOrEqual(2);
      partySlots[1]!.click();
      expect(scene.runState!.party.activeIndex, `${label} HUD click lead-swap`).toBe(1);

      // 2. handleKeyDown Arrow movement dispatch (ExploreScene.ts ~L6981)
      const beforePos = { ...scene.runState!.dungeon.playerPos };
      activeEnv.dispatchWindowKeyDown({ code: neighbor.code, key: neighbor.code });
      expect(scene.runState!.dungeon.playerPos, `${label} handleKeyDown move`).toEqual(
        neighbor.nextPos,
      );
      expect(scene.heldMoveDirs.length, `${label} heldMoveDirs populated`).toBe(1);

      // 3. update() held-key movement guard (ExploreScene.ts ~L4726)
      scene.runState = mutate(base);
      scene.heldMoveDirs = [{ code: neighbor.code, dir: neighbor.dir }];
      scene.heldMoveCooldownSec = 0.01;
      scene.update(1000, 100);
      expect(
        scene.runState!.dungeon.playerPos,
        `${label} update() held-key move from (${beforePos.x},${beforePos.y})`,
      ).toEqual(neighbor.nextPos);
    }

    // Positive controls: legitimate sanctuaryMode: true / vaultMode: true + non-empty pending id
    // (with modal explicitly closed so only pending-id guards enforce the block)
    const activeCases: ReadonlyArray<readonly [string, (base: RunState) => RunState]> = [
      [
        'active pendingSanctuaryId (sanctuaryMode: true)',
        (b) => ({ ...b, sanctuaryMode: true, pendingSanctuaryId: 'sanc_live' }),
      ],
      [
        'active pendingVaultId (vaultMode: true)',
        (b) => ({ ...b, vaultMode: true, pendingVaultId: 'vault_live' }),
      ],
    ];

    for (const [label, mutate] of activeCases) {
      const base = makeCleanExploreState(50205);
      const neighbor = findSafeExploreNeighbor(base);
      scene.runState = mutate(base);
      scene.heldMoveDirs = [];
      scene.refreshViewModel();
      scene.sanctuaryModal?.update(null);
      scene.vaultOfferModal?.update(null);

      // HUD party-slot click stays blocked
      const partySlots = activeEnv.host.findAll((el) => el.classList.contains('nc-party-slot'));
      partySlots[1]!.click();
      expect(scene.runState!.party.activeIndex, `${label} HUD click blocked`).toBe(0);

      // handleKeyDown movement stays blocked
      const startPos = { ...scene.runState!.dungeon.playerPos };
      activeEnv.dispatchWindowKeyDown({ code: neighbor.code, key: neighbor.code });
      expect(scene.runState!.dungeon.playerPos, `${label} handleKeyDown blocked`).toEqual(startPos);

      // update() held-key movement stays blocked
      scene.heldMoveDirs = [{ code: neighbor.code, dir: neighbor.dir }];
      scene.heldMoveCooldownSec = 0.01;
      scene.update(1000, 100);
      expect(scene.runState!.dungeon.playerPos, `${label} update() held-key blocked`).toEqual(
        startPos,
      );
    }
  });

  it('sanitizes stale combat whispers, preserves walk-glide & FX in updatePresentationState, and ignores blank pending ids on unused sanctuary/vault prompts', () => {
    activeEnv = installTestEnv('?new=1&seed=50206');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneTestAccess;
    activeScene = scene;
    scene.create();

    const base = makeCleanExploreState(50207);
    const leadUid = base.party.members[base.party.activeIndex]!.uid;
    const combatExitEvents: readonly SimEvent[] = [
      { type: 'shield_broken', targetUid: leadUid },
      { type: 'phase_changed', from: 'battle', to: 'explore' },
    ];
    const baseWithCombatExit: RunState = {
      ...base,
      tick: 12,
      lastEvents: combatExitEvents,
    };

    // Confirm raw snapshot leaks stale combat whisper before ExploreScene sanitization
    const rawVm = projectRunStateToViewModel(baseWithCombatExit, { content: CONTENT_PACK });
    expect(rawVm.latestEventLine ?? '').toContain('护盾碎裂');

    // 1. hasPendingExploreOffer whisper sanitization (ExploreScene.ts ~L5118)
    for (const [label, state] of [
      [
        'stale pendingSanctuaryId (mode omitted)',
        { ...baseWithCombatExit, pendingSanctuaryId: 'sanc_stale' },
      ],
      [
        'stale pendingSanctuaryId (mode false)',
        { ...baseWithCombatExit, sanctuaryMode: false, pendingSanctuaryId: 'sanc_stale' },
      ],
      [
        'stale pendingVaultId (mode omitted)',
        { ...baseWithCombatExit, pendingVaultId: 'vault_stale' },
      ],
      [
        'stale pendingVaultId (mode false)',
        { ...baseWithCombatExit, vaultMode: false, pendingVaultId: 'vault_stale' },
      ],
    ] as const) {
      scene.runState = state;
      scene.refreshViewModel();
      expect(scene.currentVm.latestEventLine ?? '', `${label} sanitized`).toContain('胜出脱战');
      expect(scene.currentVm.latestEventLine ?? '', `${label} no stale combat text`).not.toContain(
        '护盾碎裂',
      );
    }

    // Positive control: legitimate active sanctuary/vault offer preserves raw whisper
    for (const [label, state] of [
      [
        'active pendingSanctuaryId',
        { ...baseWithCombatExit, sanctuaryMode: true, pendingSanctuaryId: 'sanc_live' },
      ],
      [
        'active pendingVaultId',
        { ...baseWithCombatExit, vaultMode: true, pendingVaultId: 'vault_live' },
      ],
    ] as const) {
      scene.runState = state;
      scene.refreshViewModel();
      expect(scene.currentVm.latestEventLine, `${label} preserves raw whisper`).toBe(
        rawVm.latestEventLine,
      );
    }

    // 2. updatePresentationState() walk-glide & held-movement / FX preservation (ExploreScene.ts ~L7696-7734)
    const neighbor = findSafeExploreNeighbor(base);
    const steppedState: RunState = {
      ...base,
      tick: base.tick + 1,
      dungeon: {
        ...base.dungeon,
        playerPos: neighbor.nextPos,
      },
    };

    for (const [label, nextState] of [
      [
        'stale pendingSanctuaryId (mode false)',
        { ...steppedState, sanctuaryMode: false, pendingSanctuaryId: 'sanc_stale' },
      ],
      [
        'stale pendingVaultId (mode omitted)',
        { ...steppedState, pendingVaultId: 'vault_stale' },
      ],
    ] as const) {
      scene.heldMoveDirs = [{ code: neighbor.code, dir: neighbor.dir }];
      scene.shrineBurst = { x: 1, y: 1, elapsedSec: 0, durationSec: 0.5 };
      scene.playerGlideTo = null;

      scene.updatePresentationState({ type: 'move', dir: neighbor.dir }, base, nextState, null, 0);
      expect(scene.playerGlideTo, `${label} walk-glide preserved`).toEqual(neighbor.nextPos);
      expect(scene.heldMoveDirs.length, `${label} heldMoveDirs preserved`).toBe(1);
      expect(scene.shrineBurst, `${label} FX burst preserved`).not.toBeNull();
    }

    // Positive control: active pending sanctuary/vault clears glide, held movement, and FX burst
    for (const [label, nextState] of [
      [
        'active pendingSanctuaryId',
        { ...steppedState, sanctuaryMode: true, pendingSanctuaryId: 'sanc_live' },
      ],
      [
        'active pendingVaultId',
        { ...steppedState, vaultMode: true, pendingVaultId: 'vault_live' },
      ],
    ] as const) {
      scene.heldMoveDirs = [{ code: neighbor.code, dir: neighbor.dir }];
      scene.shrineBurst = { x: 1, y: 1, elapsedSec: 0, durationSec: 0.5 };
      scene.playerGlideTo = { x: 0, y: 0 };

      scene.updatePresentationState({ type: 'move', dir: neighbor.dir }, base, nextState, null, 0);
      expect(scene.playerGlideTo, `${label} walk-glide cleared`).toBeNull();
      expect(scene.heldMoveDirs.length, `${label} heldMoveDirs cleared`).toBe(0);
      expect(scene.shrineBurst, `${label} FX burst cleared`).toBeNull();
    }

    // 3. isPlayerOnUnusedSanctuary / isPlayerOnUnopenedVault blank-string handling (ExploreScene.ts ~L11096, L11234)
    const pPos = base.dungeon.playerPos;
    const onLandmarkState: RunState = {
      ...base,
      sanctuaryMode: true,
      vaultMode: true,
      dungeon: {
        ...base.dungeon,
        sanctuaries: [{ id: 'sanc_here', pos: { ...pPos }, used: false }],
        vaults: [{ id: 'vault_here', pos: { ...pPos }, opened: false, alertRadius: 5 }],
      },
    };
    scene.sanctuaryModal?.update(null);
    scene.vaultOfferModal?.update(null);

    scene.runState = { ...onLandmarkState, pendingSanctuaryId: '   ' };
    scene.refreshViewModel();
    expect(scene.isPlayerOnUnusedSanctuary(scene.currentVm)).toBe(true);

    scene.runState = { ...onLandmarkState, pendingSanctuaryId: 'sanc_here' };
    scene.refreshViewModel();
    scene.sanctuaryModal?.update(null);
    expect(scene.isPlayerOnUnusedSanctuary(scene.currentVm)).toBe(false);

    scene.runState = { ...onLandmarkState, pendingVaultId: '   ' };
    scene.refreshViewModel();
    expect(scene.isPlayerOnUnopenedVault(scene.currentVm)).toBe(true);

    scene.runState = { ...onLandmarkState, pendingVaultId: 'vault_here' };
    scene.refreshViewModel();
    scene.vaultOfferModal?.update(null);
    expect(scene.isPlayerOnUnopenedVault(scene.currentVm)).toBe(false);
  });
});

// =============================================================================
// [R50-4][P2] storage.ts symmetric cannot_flee_elite_trial save-tamper guard
// =============================================================================

describe('[R50-4][P2] storage.ts enforces symmetric cannot_flee_elite_trial validation', () => {
  it('rejects forged cannot_flee_elite_trial with non-flee inputType or outside a valid elite trial battle on both saveRunState and re-signed loadRunSave', () => {
    const eliteTrialBattle = enterGenuineEliteTrialBattle(50400);
    expect(eliteTrialBattle.phase).toBe('battle');
    expect(eliteTrialBattle.eliteTrialMode).toBe(true);
    expect(eliteTrialBattle.battle?.isBoss).toBe(false);
    expect(eliteTrialBattle.battle?.eliteTrialId).toBeDefined();

    const f1ExploreNoMode = advanceToFloor(50401, 1);
    const f1ExploreMode = advanceToFloor(50402, 1, { eliteTrialMode: true });
    const f1CommonNoMode = enterEncounterOnFloor(50403, 1, 'corrode_moss', 'common');
    const f1CommonMode = enterEncounterOnFloor(50404, 1, 'corrode_moss', 'common', {
      eliteTrialMode: true,
    });
    const f5NoEvadeMode = enterEncounterOnFloor(50405, 5, 'ember_kiln', 'common', {
      eliteTrialMode: true,
    });
    const f3BossMode = enterEncounterOnFloor(50406, 3, 'ember_kiln', 'boss', {
      eliteTrialMode: true,
    });

    // 1. Inside a genuine Elite Trial battle, any non-'flee' inputType is forged and must be rejected
    const badInputTypes = [
      'use_skill',
      'move',
      'interact',
      'attempt_pact',
      'choose_elite_trial',
    ] as const;
    for (const inputType of badInputTypes) {
      const forged: RunState = {
        ...eliteTrialBattle,
        lastEvents: [{ type: 'action_ignored', inputType, reason: 'cannot_flee_elite_trial' }],
      };
      expect(
        saveRunState(forged, new MemoryStorage(), () => 1796169600000),
        `elite trial battle inputType=${inputType} saveRunState`,
      ).toEqual({ ok: false, reason: 'invalid_run_fields' });

      expect(
        loadRunSave(makeResignedStorage(forged)),
        `elite trial battle inputType=${inputType} loadRunSave`,
      ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
    }

    // 2. Even with inputType === 'flee', forged cannot_flee_elite_trial outside a valid Elite Trial battle must be rejected
    const invalidContexts: ReadonlyArray<readonly [string, RunState]> = [
      ['F1 explore (eliteTrialMode omitted)', f1ExploreNoMode],
      ['F1 explore (eliteTrialMode: true)', f1ExploreMode],
      ['F1 common battle (eliteTrialMode omitted)', f1CommonNoMode],
      ['F1 common battle (eliteTrialMode: true, non-trial)', f1CommonMode],
      ['F5 allowEvade:false non-trial battle (eliteTrialMode: true)', f5NoEvadeMode],
      ['F3 boss battle (eliteTrialMode: true)', f3BossMode],
    ];

    for (const [label, baseState] of invalidContexts) {
      const forged: RunState = {
        ...baseState,
        lastEvents: [{ type: 'action_ignored', inputType: 'flee', reason: 'cannot_flee_elite_trial' }],
      };
      expect(
        saveRunState(forged, new MemoryStorage(), () => 1796169600000),
        `${label} saveRunState`,
      ).toEqual({ ok: false, reason: 'invalid_run_fields' });

      expect(
        loadRunSave(makeResignedStorage(forged)),
        `${label} loadRunSave`,
      ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
    }
  });

  it('accepts genuine Elite Trial cannot_flee_elite_trial saves, F3/F5 boss & F5 non-boss allowEvade:false saves, and custom-pack F1 allowEvade:false saves', () => {
    // 1. Genuine Elite Trial flee rejection round-trip
    const eliteTrialBattle = enterGenuineEliteTrialBattle(50410);
    const afterTrialFlee = step(eliteTrialBattle, { type: 'flee' }, CONTENT_PACK);
    expect(afterTrialFlee.phase).toBe('battle');
    expect(afterTrialFlee.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'flee', reason: 'cannot_flee_elite_trial' },
    ]);

    const trialStorage = new MemoryStorage();
    expect(saveRunState(afterTrialFlee, trialStorage, () => 1796169600000)).toEqual({ ok: true });
    const trialLoaded = loadRunSave(trialStorage);
    expect(trialLoaded.status).toBe('ok');
    if (trialLoaded.status === 'ok') {
      expect(stateHash(trialLoaded.data.state)).toBe(stateHash(afterTrialFlee));
      expect(trialLoaded.data.state.lastEvents).toEqual([
        { type: 'action_ignored', inputType: 'flee', reason: 'cannot_flee_elite_trial' },
      ]);
    }

    // 2. Genuine F3 boss, F5 boss, and F5 non-boss allowEvade: false saves
    const f3Boss = enterEncounterOnFloor(50411, 3, 'corrode_abyss', 'boss');
    const f5Boss = enterEncounterOnFloor(50412, 5, 'corrode_fume', 'boss');
    const f5NoEvade = step(
      enterEncounterOnFloor(50413, 5, 'ember_kiln', 'common'),
      { type: 'flee' },
      CONTENT_PACK,
    );
    expect(f3Boss.battle?.allowEvade).toBe(false);
    expect(f5Boss.battle?.allowEvade).toBe(false);
    expect(f5NoEvade.battle?.allowEvade).toBe(false);
    expect(f5NoEvade.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'flee', reason: 'cannot_flee_encounter' },
    ]);

    for (const [label, validState] of [
      ['F3 boss', f3Boss],
      ['F5 boss', f5Boss],
      ['F5 non-boss cannot_flee_encounter', f5NoEvade],
    ] as const) {
      const storage = new MemoryStorage();
      expect(saveRunState(validState, storage, () => 1796169600000), `${label} save`).toEqual({
        ok: true,
      });
      expect(loadRunSave(storage).status, `${label} load`).toBe('ok');
    }

    // 3. Intentional one-way preservation: custom ContentPack F1 allowEvade:false battle still round-trips
    const customF1NoEvadePack: ContentPack = {
      ...CONTENT_PACK,
      encounters: CONTENT_PACK.encounters.map((entry) =>
        entry.floorMin <= 1 && entry.floorMax >= 1 ? { ...entry, allowEvade: false } : entry,
      ),
    };
    let customState = createRun(50414, {
      starterParty: [...DEFAULT_STARTERS],
      maxFloors: 5,
      content: customF1NoEvadePack,
    });
    for (let i = 0; i < 120 && customState.phase === 'explore'; i += 1) {
      const enc = customState.dungeon.encounters.find((e) => !e.resolved);
      if (enc === undefined) break;
      const path = findPath(customState.dungeon, customState.dungeon.playerPos, enc.pos);
      if (path === null || path.length < 2) break;
      const dx = path[1]!.x - customState.dungeon.playerPos.x;
      const dy = path[1]!.y - customState.dungeon.playerPos.y;
      const dir: Direction = dx > 0 ? 'right' : dx < 0 ? 'left' : dy > 0 ? 'down' : 'up';
      customState = step(customState, { type: 'move', dir }, customF1NoEvadePack);
    }
    expect(customState.phase).toBe('battle');
    expect(customState.battle?.allowEvade).toBe(false);
    const customAfterFlee = step(customState, { type: 'flee' }, customF1NoEvadePack);
    const customStorage = new MemoryStorage();
    expect(saveRunState(customAfterFlee, customStorage, () => 1796169600000)).toEqual({ ok: true });
    expect(loadRunSave(customStorage).status).toBe('ok');
  });
});
