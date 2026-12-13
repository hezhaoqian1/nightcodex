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
  type SimEvent,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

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

function makeResignedStorage(state: RunState): MemoryStorage {
  const storage = new MemoryStorage();
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796083200000,
      stateHash: stateHash(state),
      state,
    }),
  );
  return storage;
}

// =============================================================================
// [R49-2][P1] cannot_flee_encounter save-tamper guard rejects non-'flee' inputType
// =============================================================================

describe('[R49-2][P1] storage.ts rejects forged cannot_flee_encounter with inputType !== flee', () => {
  it('rejects forged action_ignored(reason: cannot_flee_encounter) with non-flee inputType across Floor 1 evadable battle, Floor 5 non-evadable battle, boss battle, and explore phase', () => {
    const f1Evadable = enterEncounterOnFloor(49201, 1, 'corrode_moss', 'common');
    expect(f1Evadable.phase).toBe('battle');
    expect(f1Evadable.battle?.allowEvade).toBeUndefined();
    expect(f1Evadable.battle?.isBoss).toBe(false);

    const f5NoEvade = enterEncounterOnFloor(49202, 5, 'ember_kiln', 'common');
    expect(f5NoEvade.phase).toBe('battle');
    expect(f5NoEvade.battle?.allowEvade).toBe(false);
    expect(f5NoEvade.battle?.isBoss).toBe(false);

    const f3Boss = enterEncounterOnFloor(49203, 3, 'ember_kiln', 'boss');
    expect(f3Boss.phase).toBe('battle');
    expect(f3Boss.battle?.isBoss).toBe(true);

    const f1Explore = advanceToFloor(49204, 1);
    expect(f1Explore.phase).toBe('explore');
    expect(f1Explore.battle).toBeNull();

    // Confirm UI impact: liveAdapter surfaces the flee-blocked whisper on reason alone even when inputType !== 'flee'
    const forgedF1Preview: RunState = {
      ...f1Evadable,
      lastEvents: [{ type: 'action_ignored', inputType: 'use_skill', reason: 'cannot_flee_encounter' }],
    };
    const forgedVm = projectRunStateToViewModel(forgedF1Preview, { content: CONTENT_PACK });
    expect(forgedVm.latestEventLine ?? '').toContain('此战绝路封锁，不可撤退');

    const contexts = [
      ['Floor 1 evadable battle', f1Evadable],
      ['Floor 5 non-evadable battle', f5NoEvade],
      ['Floor 3 boss battle', f3Boss],
      ['Floor 1 explore phase', f1Explore],
    ] as const;

    const forgedInputTypes = ['use_skill', 'move', 'interact', 'attempt_pact'] as const;

    for (const [label, baseState] of contexts) {
      for (const forgedInputType of forgedInputTypes) {
        const forged: RunState = {
          ...baseState,
          lastEvents: [
            {
              type: 'action_ignored',
              inputType: forgedInputType,
              reason: 'cannot_flee_encounter',
            },
          ],
        };
        const caseLabel = `${label} (inputType=${forgedInputType})`;

        expect(
          saveRunState(forged, new MemoryStorage(), () => 1796083200000),
          `${caseLabel} saveRunState`,
        ).toEqual({
          ok: false,
          reason: 'invalid_run_fields',
        });

        expect(
          loadRunSave(makeResignedStorage(forged)),
          `${caseLabel} loadRunSave`,
        ).toEqual({
          status: 'corrupted',
          reason: 'invalid_run_fields',
        });
      }
    }
  });

  it('still accepts genuine Floor 5 non-boss allowEvade: false battle with inputType: flee + reason: cannot_flee_encounter', () => {
    const f5NoEvade = enterEncounterOnFloor(49205, 5, 'ember_kiln', 'common');
    expect(f5NoEvade.phase).toBe('battle');
    expect(f5NoEvade.battle?.isBoss).toBe(false);
    expect(f5NoEvade.battle?.allowEvade).toBe(false);

    const afterFlee = step(f5NoEvade, { type: 'flee' }, CONTENT_PACK);
    expect(afterFlee.phase).toBe('battle');
    expect(afterFlee.battle?.allowEvade).toBe(false);
    expect(afterFlee.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'flee', reason: 'cannot_flee_encounter' },
    ]);

    const storage = new MemoryStorage();
    expect(saveRunState(afterFlee, storage, () => 1796083200000)).toEqual({ ok: true });

    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(loaded.data.state.battle?.allowEvade).toBe(false);
      expect(loaded.data.state.lastEvents).toEqual([
        { type: 'action_ignored', inputType: 'flee', reason: 'cannot_flee_encounter' },
      ]);
    }
  });
});

// =============================================================================
// [R49-3][P2] ExploreScene overwritten 结契未果 whisper preservation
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
  dispatchWindowKeyDown(init: {
    readonly code: string;
    readonly key: string;
    readonly shiftKey?: boolean;
  }): void;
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
        shiftKey: init.shiftKey ?? false,
        ctrlKey: false,
        altKey: false,
        metaKey: false,
        repeat: false,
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

function makeEnemyFromSpecies(
  speciesId: string,
  uid: string,
  overrides: Partial<CreatureInstance> = {},
): CreatureInstance {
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
    weakness: 0,
    hostility: 35,
    affixes: [],
    skillIds: [...sp.skillIds],
    statuses: [],
    ...overrides,
  };
}

function findDeterministicFailedPactBattle(
  starterIds: readonly string[],
  inputForProbe: Input,
  options?: { readonly pactAttempts?: number; readonly leadShield?: number },
): RunState {
  const pactAttempts = options?.pactAttempts ?? 0;
  const leadShield = options?.leadShield ?? 0;
  for (let seed = 49300; seed < 49450; seed += 1) {
    const base = createRun(seed, {
      starterParty: starterIds.map((speciesId) => ({ speciesId })),
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const enemy = makeEnemyFromSpecies('seal_stele', 'foe_r49_stele', {
      hp: 55,
      maxHp: 60,
      weakness: 0,
      hostility: 35,
    });
    const candidate: RunState = {
      ...base,
      phase: 'battle',
      party: {
        ...base.party,
        maxSize: 3,
        members: base.party.members.map((m, idx) =>
          idx === base.party.activeIndex ? { ...m, shield: leadShield } : m,
        ),
      },
      battle: {
        encounterId: 'enc_r49_pact',
        isBoss: false,
        turn: 1,
        awaitingAction: 'player',
        enemies: [enemy],
        enemyIntents: [],
        pactTargetUid: enemy.uid,
        pactAttempts,
        maxPactAttempts: 3,
        enemyEnrageStacks: 0,
        enemyShieldBroken: false,
        brokenEnemyUids: [],
        enemyAdvantageHits: 0,
        enemyAdvantageHitsByUid: {},
        skillCooldowns: {},
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 35,
          chanceBp: 2500,
          breakdown: {
            baseBp: 5000,
            weaknessBp: 0,
            sameClanBp: 0,
            hostilityPenaltyBp: 2500,
          },
          bondCondition: null,
          conditionMet: true,
        },
      },
    };
    const probe = step(candidate, inputForProbe, CONTENT_PACK);
    if (
      probe.phase === 'battle' &&
      probe.battle !== null &&
      probe.lastEvents.some((ev) => ev.type === 'pact_resolved' && !ev.succeeded)
    ) {
      return candidate;
    }
  }
  throw new Error('Could not find deterministic failed pact battle');
}

interface ExploreSceneInternals {
  create(): void;
  dispose(): void;
  runState: RunState | null;
  currentVm: UiViewModel;
  selectedTargetIndex: number;
  hasManualTargetSelection: boolean;
  pactCodexRetryHintActive: boolean;
  pactCodexFailedNoAttemptsLeft: boolean;
  readSnapshot(): UiViewModel;
  refreshViewModel(): void;
  dispatch(input: Input): void;
}

function appendTrailingHeadlineEvent(
  scene: ExploreSceneInternals,
  trailingEvent: SimEvent,
  tick: number,
): string {
  scene.runState = {
    ...scene.runState!,
    tick,
    lastEvents: [...scene.runState!.lastEvents, trailingEvent],
  };
  const raw = projectRunStateToViewModel(scene.runState, {
    content: CONTENT_PACK,
    selectedTargetIndex: 0,
  });
  expect(raw.latestEventLine ?? '').not.toContain('结契未果');
  scene.refreshViewModel();
  return raw.latestEventLine ?? '';
}

describe('[R49-3][P2] ExploreScene preserves overwritten 结契未果 whisper across all failed pact modes', () => {
  let activeEnv: TestEnv | null = null;

  afterEach(() => {
    activeEnv?.restore();
    activeEnv = null;
  });

  it('preserves 结契未果 · <trailing event> for regular [P] on 2/3 party (replaceSlotIndex: undefined) with attempts remaining without claiming [Shift+P] or 次数已尽', () => {
    activeEnv = installTestEnv('?new=1&seed=49301');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneInternals;
    scene.create();

    try {
      const battle = findDeterministicFailedPactBattle(
        ['echo_eave', 'corrode_moss'],
        { type: 'attempt_pact', targetIndex: 0 },
        { pactAttempts: 0, leadShield: 1 },
      );
      scene.runState = battle;
      scene.selectedTargetIndex = 0;
      scene.refreshViewModel();

      // Plain [P] on 2/3 party dispatches { type: 'attempt_pact', targetIndex: 0 } (replaceSlotIndex: undefined)
      activeEnv.dispatchWindowKeyDown({ code: 'KeyP', key: 'p', shiftKey: false });
      expect(scene.runState!.phase).toBe('battle');
      expect(scene.runState!.battle!.pactAttempts).toBe(1);
      expect(scene.pactCodexRetryHintActive).toBe(false);
      expect(scene.pactCodexFailedNoAttemptsLeft).toBe(false);

      const baseFailedEvents = scene.runState!.lastEvents;
      const rawSnapshot = projectRunStateToViewModel(scene.runState!, {
        content: CONTENT_PACK,
        selectedTargetIndex: 0,
      });
      // [R90-Play-2]: trailing shield_broken no longer overwrites pact_resolved in liveAdapter
      expect(rawSnapshot.latestEventLine ?? '').toContain('结契未果');
      expect(rawSnapshot.latestEventLine ?? '').not.toContain('护盾碎裂');
      appendTrailingHeadlineEvent(
        scene,
        {
          type: 'boss_charge_started',
          bossUid: 'foe_r49_stele',
          ultimateId: 'kiln_inferno',
          element: 'fire',
          remainingTurns: 2,
          shieldGained: 12,
          interruptKinds: ['shield_break'],
        },
        scene.runState!.tick,
      );

      const whisper = scene.currentVm.latestEventLine ?? '';
      expect(whisper).toMatch(/^#\d+\s+结契未果 · /);
      expect(whisper).toContain('首领开始蓄力');
      expect(whisper).not.toContain('Shift+P');
      expect(whisper).not.toContain('次数已尽');

      // Trailing boss_phase_changed overwrite also preserves 结契未果 · <phase change>
      scene.runState = { ...scene.runState!, lastEvents: baseFailedEvents };
      appendTrailingHeadlineEvent(
        scene,
        {
          type: 'boss_phase_changed',
          bossUid: 'foe_r49_stele',
          archetypeId: 'f3_kiln',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 12,
          spdDelta: 1,
        },
        scene.runState!.tick,
      );
      const bossPhaseWhisper = scene.currentVm.latestEventLine ?? '';
      expect(bossPhaseWhisper).toMatch(/^#\d+\s+结契未果 · /);
      expect(bossPhaseWhisper).toContain('镇守转入第 2 阶');
      expect(bossPhaseWhisper).not.toContain('Shift+P');
      expect(bossPhaseWhisper).not.toContain('次数已尽');

      // Empty whisper fallback still surfaces 结契未果 cleanly
      scene.runState = { ...scene.runState!, lastEvents: [] };
      expect(scene.readSnapshot().latestEventLine).toBe('结契未果');

      // Also cover non-full [Shift+P] and explicit replaceSlotIndex: -1 on 2/3 party with attempts remaining
      for (const nonFullInput of [
        { type: 'attempt_pact', targetIndex: 0 } as Input,
        { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: -1 } as Input,
      ]) {
        const freshBattle = findDeterministicFailedPactBattle(
          ['echo_eave', 'corrode_moss'],
          nonFullInput,
          { pactAttempts: 0, leadShield: 1 },
        );
        scene.runState = freshBattle;
        scene.selectedTargetIndex = 0;
        scene.refreshViewModel();
        scene.dispatch(nonFullInput);

        expect(scene.pactCodexRetryHintActive).toBe(false);
        expect(scene.pactCodexFailedNoAttemptsLeft).toBe(false);

        const rawAfter = projectRunStateToViewModel(scene.runState!, {
          content: CONTENT_PACK,
          selectedTargetIndex: 0,
        });
        expect(rawAfter.latestEventLine ?? '').toContain('结契未果');
        expect(rawAfter.latestEventLine ?? '').not.toContain('护盾碎裂');
        appendTrailingHeadlineEvent(
          scene,
          {
            type: 'boss_charge_started',
            bossUid: 'foe_r49_stele',
            ultimateId: 'kiln_inferno',
            element: 'fire',
            remainingTurns: 2,
            shieldGained: 12,
            interruptKinds: ['shield_break'],
          },
          scene.runState!.tick,
        );
        const nonFullWhisper = scene.currentVm.latestEventLine ?? '';
        expect(nonFullWhisper).toMatch(/^#\d+\s+结契未果 · /);
        expect(nonFullWhisper).toContain('首领开始蓄力');
        expect(nonFullWhisper).not.toContain('Shift+P');
        expect(nonFullWhisper).not.toContain('次数已尽');
      }
    } finally {
      scene.dispose();
    }
  });

  it('preserves 结契未果（次数已尽）· <trailing event> on final attempt for both 2/3 regular [P] and 3/3 bench-slot replace (replaceSlotIndex: 1), and 结契未果 · <trailing> for bench-slot replace with attempts remaining', () => {
    activeEnv = installTestEnv('?new=1&seed=49302');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneInternals;
    scene.create();

    try {
      // Case A: 2/3 party regular [P] on final attempt (2/3 -> 3/3)
      const regularFinalBattle = findDeterministicFailedPactBattle(
        ['echo_eave', 'corrode_moss'],
        { type: 'attempt_pact', targetIndex: 0 },
        { pactAttempts: 2, leadShield: 1 },
      );
      scene.runState = regularFinalBattle;
      scene.selectedTargetIndex = 0;
      scene.refreshViewModel();

      activeEnv.dispatchWindowKeyDown({ code: 'KeyP', key: 'p', shiftKey: false });
      expect(scene.runState!.battle!.pactAttempts).toBe(3);
      expect(scene.pactCodexRetryHintActive).toBe(false);
      expect(scene.pactCodexFailedNoAttemptsLeft).toBe(true);

      const rawRegularFinal = projectRunStateToViewModel(scene.runState!, {
        content: CONTENT_PACK,
        selectedTargetIndex: 0,
      });
      expect(rawRegularFinal.latestEventLine ?? '').toContain('结契未果');
      expect(rawRegularFinal.latestEventLine ?? '').not.toContain('护盾碎裂');
      appendTrailingHeadlineEvent(
        scene,
        {
          type: 'boss_charge_started',
          bossUid: 'foe_r49_stele',
          ultimateId: 'kiln_inferno',
          element: 'fire',
          remainingTurns: 2,
          shieldGained: 12,
          interruptKinds: ['shield_break'],
        },
        scene.runState!.tick,
      );
      const regularFinalWhisper = scene.currentVm.latestEventLine ?? '';
      expect(regularFinalWhisper).toMatch(/^#\d+\s+结契未果（次数已尽）· /);
      expect(regularFinalWhisper).toContain('首领开始蓄力');
      expect(regularFinalWhisper).not.toContain('Shift+P');

      // Case B: 3/3 full party bench-slot replace (replaceSlotIndex: 1) on final attempt (2/3 -> 3/3)
      const replaceFinalBattle = findDeterministicFailedPactBattle(
        ['echo_eave', 'corrode_moss', 'ember_candle'],
        { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: 1 },
        { pactAttempts: 2, leadShield: 1 },
      );
      scene.runState = replaceFinalBattle;
      scene.selectedTargetIndex = 0;
      scene.refreshViewModel();

      scene.dispatch({ type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: 1 });
      expect(scene.runState!.battle!.pactAttempts).toBe(3);
      expect(scene.pactCodexRetryHintActive).toBe(false);
      expect(scene.pactCodexFailedNoAttemptsLeft).toBe(true);

      const rawReplaceFinal = projectRunStateToViewModel(scene.runState!, {
        content: CONTENT_PACK,
        selectedTargetIndex: 0,
      });
      expect(rawReplaceFinal.latestEventLine ?? '').toContain('结契未果');
      expect(rawReplaceFinal.latestEventLine ?? '').not.toContain('护盾碎裂');
      appendTrailingHeadlineEvent(
        scene,
        {
          type: 'boss_charge_started',
          bossUid: 'foe_r49_stele',
          ultimateId: 'kiln_inferno',
          element: 'fire',
          remainingTurns: 2,
          shieldGained: 12,
          interruptKinds: ['shield_break'],
        },
        scene.runState!.tick,
      );
      const replaceFinalWhisper = scene.currentVm.latestEventLine ?? '';
      expect(replaceFinalWhisper).toMatch(/^#\d+\s+结契未果（次数已尽）· /);
      expect(replaceFinalWhisper).toContain('首领开始蓄力');
      expect(replaceFinalWhisper).not.toContain('Shift+P');

      // Case C: 3/3 full party bench-slot replace (replaceSlotIndex: 1) with attempts remaining (0/3 -> 1/3)
      const replaceNonFinalBattle = findDeterministicFailedPactBattle(
        ['echo_eave', 'corrode_moss', 'ember_candle'],
        { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: 1 },
        { pactAttempts: 0, leadShield: 0 },
      );
      scene.runState = replaceNonFinalBattle;
      scene.selectedTargetIndex = 0;
      scene.refreshViewModel();

      scene.dispatch({ type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: 1 });
      expect(scene.runState!.battle!.pactAttempts).toBe(1);
      expect(scene.pactCodexRetryHintActive).toBe(false);
      expect(scene.pactCodexFailedNoAttemptsLeft).toBe(false);

      appendTrailingHeadlineEvent(
        scene,
        {
          type: 'boss_phase_changed',
          bossUid: 'foe_r49_stele',
          archetypeId: 'f3_kiln',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 10,
          spdDelta: 1,
        },
        scene.runState!.tick,
      );
      const replaceNonFinalWhisper = scene.currentVm.latestEventLine ?? '';
      expect(replaceNonFinalWhisper).toMatch(/^#\d+\s+结契未果 · /);
      expect(replaceNonFinalWhisper).toContain('镇守转入第 2 阶');
      expect(replaceNonFinalWhisper).not.toContain('Shift+P');
      expect(replaceNonFinalWhisper).not.toContain('次数已尽');
    } finally {
      scene.dispose();
    }
  });

  it('still preserves 结契未果（按 [Shift+P] 仅入谱再试）· <trailing event> on full-party [Shift+P] with attempts remaining', () => {
    activeEnv = installTestEnv('?new=1&seed=49303');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneInternals;
    scene.create();

    try {
      const battle = findDeterministicFailedPactBattle(
        ['echo_eave', 'corrode_moss', 'ember_candle'],
        { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: -1 },
        { pactAttempts: 0, leadShield: 1 },
      );
      scene.runState = battle;
      scene.selectedTargetIndex = 0;
      scene.refreshViewModel();

      activeEnv.dispatchWindowKeyDown({ code: 'KeyP', key: 'P', shiftKey: true });
      expect(scene.runState!.battle!.pactAttempts).toBe(1);
      expect(scene.pactCodexRetryHintActive).toBe(true);
      expect(scene.pactCodexFailedNoAttemptsLeft).toBe(false);

      const raw = projectRunStateToViewModel(scene.runState!, {
        content: CONTENT_PACK,
        selectedTargetIndex: 0,
      });
      expect(raw.latestEventLine ?? '').toContain('结契未果');
      expect(raw.latestEventLine ?? '').not.toContain('护盾碎裂');
      appendTrailingHeadlineEvent(
        scene,
        {
          type: 'boss_charge_started',
          bossUid: 'foe_r49_stele',
          ultimateId: 'kiln_inferno',
          element: 'fire',
          remainingTurns: 2,
          shieldGained: 12,
          interruptKinds: ['shield_break'],
        },
        scene.runState!.tick,
      );

      const whisper = scene.currentVm.latestEventLine ?? '';
      expect(whisper).toMatch(/^#\d+\s+结契未果（按 \[Shift\+P\] 仅入谱再试）· /);
      expect(whisper).toContain('首领开始蓄力');
    } finally {
      scene.dispose();
    }
  });

  it('clears failed-pact whisper mode on subsequent non-pact input and battle exit so next turn never leaks stale 结契未果', () => {
    activeEnv = installTestEnv('?new=1&seed=49304');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneInternals;
    scene.create();

    try {
      const battle = findDeterministicFailedPactBattle(
        ['echo_eave', 'corrode_moss'],
        { type: 'attempt_pact', targetIndex: 0 },
        { pactAttempts: 0, leadShield: 1 },
      );
      scene.runState = battle;
      scene.selectedTargetIndex = 0;
      scene.refreshViewModel();

      // Failed regular [P] sets failed whisper mode
      activeEnv.dispatchWindowKeyDown({ code: 'KeyP', key: 'p', shiftKey: false });
      appendTrailingHeadlineEvent(
        scene,
        {
          type: 'boss_charge_started',
          bossUid: 'foe_r49_stele',
          ultimateId: 'kiln_inferno',
          element: 'fire',
          remainingTurns: 2,
          shieldGained: 12,
          interruptKinds: ['shield_break'],
        },
        scene.runState!.tick,
      );
      expect(scene.currentVm.latestEventLine ?? '').toMatch(/^#\d+\s+结契未果 · /);

      // Next non-pact battle input (skill 1) MUST clear failed-pact whisper mode completely
      scene.dispatch({ type: 'use_skill', skillIndex: 0, targetIndex: 0 });
      if (scene.runState!.phase === 'battle') {
        const leadAlly = battle.party.members[battle.party.activeIndex]!;
        appendTrailingHeadlineEvent(
          scene,
          { type: 'shield_broken', targetUid: leadAlly.uid },
          scene.runState!.tick,
        );
      }
      expect(scene.currentVm.latestEventLine ?? '').not.toContain('结契未果');
      expect(scene.pactCodexRetryHintActive).toBe(false);
      expect(scene.pactCodexFailedNoAttemptsLeft).toBe(false);

      // Exiting battle to explore also clears failed-pact whisper mode cleanly
      scene.runState = battle;
      scene.selectedTargetIndex = 0;
      scene.refreshViewModel();
      activeEnv.dispatchWindowKeyDown({ code: 'KeyP', key: 'p', shiftKey: false });
      scene.runState = {
        ...scene.runState!,
        phase: 'explore',
        battle: null,
        lastEvents: [],
      };
      scene.refreshViewModel();
      expect(scene.currentVm.latestEventLine ?? '').not.toContain('结契未果');
      expect(scene.pactCodexRetryHintActive).toBe(false);
      expect(scene.pactCodexFailedNoAttemptsLeft).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('does NOT duplicate 结契未果 when liveAdapter already outputs 结契未果 (no trailing overwrite)', () => {
    activeEnv = installTestEnv('?new=1&seed=49305');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneInternals;
    scene.create();

    try {
      // 1. Regular [P] on 2/3 party without lead shield (no trailing shield_broken overwrite)
      const regularBattle = findDeterministicFailedPactBattle(
        ['echo_eave', 'corrode_moss'],
        { type: 'attempt_pact', targetIndex: 0 },
        { pactAttempts: 0, leadShield: 0 },
      );
      scene.runState = regularBattle;
      scene.selectedTargetIndex = 0;
      scene.refreshViewModel();

      activeEnv.dispatchWindowKeyDown({ code: 'KeyP', key: 'p', shiftKey: false });
      const rawRegular = projectRunStateToViewModel(scene.runState!, {
        content: CONTENT_PACK,
        selectedTargetIndex: 0,
      });
      expect(rawRegular.latestEventLine ?? '').toContain('结契未果');
      expect(scene.currentVm.latestEventLine).toBe(rawRegular.latestEventLine);
      expect((scene.currentVm.latestEventLine ?? '').match(/结契未果/g)).toHaveLength(1);

      // 2. Bench-slot replace on final attempt without trailing overwrite
      const replaceFinalBattle = findDeterministicFailedPactBattle(
        ['echo_eave', 'corrode_moss', 'ember_candle'],
        { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: 1 },
        { pactAttempts: 2, leadShield: 0 },
      );
      scene.runState = replaceFinalBattle;
      scene.selectedTargetIndex = 0;
      scene.refreshViewModel();

      scene.dispatch({ type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: 1 });
      const rawReplaceFinal = projectRunStateToViewModel(scene.runState!, {
        content: CONTENT_PACK,
        selectedTargetIndex: 0,
      });
      expect(rawReplaceFinal.latestEventLine ?? '').toContain('结契未果');
      expect(scene.currentVm.latestEventLine).toBe(rawReplaceFinal.latestEventLine);
      expect((scene.currentVm.latestEventLine ?? '').match(/结契未果/g)).toHaveLength(1);

      // 3. Full-party [Shift+P] with attempts remaining without trailing overwrite
      const codexRetryBattle = findDeterministicFailedPactBattle(
        ['echo_eave', 'corrode_moss', 'ember_candle'],
        { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: -1 },
        { pactAttempts: 0, leadShield: 0 },
      );
      scene.runState = codexRetryBattle;
      scene.selectedTargetIndex = 0;
      scene.refreshViewModel();

      activeEnv.dispatchWindowKeyDown({ code: 'KeyP', key: 'P', shiftKey: true });
      const rawCodex = projectRunStateToViewModel(scene.runState!, {
        content: CONTENT_PACK,
        selectedTargetIndex: 0,
      });
      expect(rawCodex.latestEventLine ?? '').toContain('结契未果');
      expect((scene.currentVm.latestEventLine ?? '').match(/结契未果/g)).toHaveLength(1);
      expect(scene.currentVm.latestEventLine ?? '').toContain('按 [Shift+P] 可直接仅入谱再试');
    } finally {
      scene.dispose();
    }
  });
});
