import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => null,
      };
      public readonly add = { image: () => null };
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
import { disposeCreatureCaches, type CreatureRenderSpec } from '../src/render/creatures';
import { ExploreScene, collectFloorPrewarmCreatureSpecs } from '../src/scenes/ExploreScene';
import {
  createRun,
  type BattleState,
  type ContentPack,
  type CreatureInstance,
  type EliteTrialNode,
  type EncounterNode,
  type RunState,
} from '../src/sim/index';
import type { BattleView, UnitView } from '../src/ui/viewModel';

interface ExploreScenePrewarmAccess {
  stageCtx: CanvasRenderingContext2D | null;
  pendingFloorPrewarmSpecs: CreatureRenderSpec[];
  pendingFloorPrewarmIndex: number;
  pendingBossPhasePrewarmCount: number;
  prewarmedStageCreatureKeys: Set<string>;
  railSpriteCache: Map<string, HTMLCanvasElement>;
  flushPendingPrewarmForBattle(state: RunState): void;
  enqueueUpcomingBossPhasePrewarmSpecs(state: RunState): void;
}

function createStubStageCtx(): CanvasRenderingContext2D {
  const noop = (): void => {};
  const grad = { addColorStop: noop } as unknown as CanvasGradient;
  return {
    fillStyle: '#000',
    strokeStyle: '#000',
    font: '600 12px sans-serif',
    textAlign: 'left',
    textBaseline: 'middle',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    globalAlpha: 1,
    save: noop,
    restore: noop,
    setLineDash: noop,
    getLineDash: () => [],
    translate: noop,
    scale: noop,
    rotate: noop,
    transform: noop,
    setTransform: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    arcTo: noop,
    ellipse: noop,
    rect: noop,
    roundRect: noop,
    clip: noop,
    clearRect: noop,
    drawImage: noop,
    fill: noop,
    stroke: noop,
    fillRect: noop,
    strokeRect: noop,
    fillText: noop,
    strokeText: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    measureText: (text: string) => ({ width: text.length * 8 }),
  } as unknown as CanvasRenderingContext2D;
}

function makeRevokedObjectProxy<T extends object>(initial: T): T {
  const { proxy, revoke } = Proxy.revocable(initial, {});
  revoke();
  return proxy;
}

function makeRevokedArrayProxy<T>(initial: T[] = []): T[] {
  const { proxy, revoke } = Proxy.revocable(initial, {});
  revoke();
  return proxy;
}

function makeThrowingProxy<T extends object>(label: string): T {
  return new Proxy({} as T, {
    get() {
      throw new Error(`hostile getter: ${label}`);
    },
    ownKeys() {
      throw new Error(`hostile ownKeys: ${label}`);
    },
    getOwnPropertyDescriptor() {
      throw new Error(`hostile descriptor: ${label}`);
    },
  });
}

function createCappedSparseArrayProxy<T>(
  length: number,
  cap: number,
  entries: ReadonlyArray<readonly [number, T]> = [],
): {
  readonly array: T[];
  readonly getReadsAtOrAboveCap: () => number;
} {
  const backing = new Array<T>(length);
  for (const [idx, val] of entries) {
    backing[idx] = val;
  }
  let readsAtOrAboveCap = 0;
  const checkProp = (prop: string | symbol): void => {
    if (typeof prop === 'string') {
      const idx = Number(prop);
      if (Number.isInteger(idx) && idx >= cap) {
        readsAtOrAboveCap += 1;
      }
    }
  };
  const proxy = new Proxy(backing, {
    get(target, prop, receiver) {
      checkProp(prop);
      return Reflect.get(target, prop, receiver);
    },
    getOwnPropertyDescriptor(target, prop) {
      checkProp(prop);
      return Reflect.getOwnPropertyDescriptor(target, prop);
    },
    has(target, prop) {
      checkProp(prop);
      return Reflect.has(target, prop);
    },
  });
  return {
    array: proxy,
    getReadsAtOrAboveCap: () => readsAtOrAboveCap,
  };
}

function buildF5WardenBrazierBossRun(): RunState {
  const base = createRun(20261580, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'seal_bell' },
    ],
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  const boss: CreatureInstance = {
    ...base.party.members[0]!,
    uid: 'foe_f5_warden_brazier',
    speciesId: 'ember_brazier',
    clan: 'ember',
    element: 'metal',
    level: 7,
    hp: 320,
    maxHp: 320,
    atk: 30,
    def: 16,
    spd: 14,
    shield: 40,
    charge: 0,
    weakness: 0,
    statuses: [],
    skillIds: ['basic_strike'],
    row: 'front',
  };
  return {
    ...base,
    floor: 5,
    phase: 'battle',
    battle: {
      encounterId: 'enc_f5_boss_warden_brazier',
      tier: 'boss',
      isBoss: true,
      turn: 1,
      allies: base.party.members,
      enemies: [boss],
      activeAllyIndex: 0,
      pactTargetUid: boss.uid,
      pactAttempts: 0,
      maxPactAttempts: 0,
      pactFactors: {
        baseBp: 0,
        hpBonusBp: 0,
        weaknessBonusBp: 0,
        relicBonusBp: 0,
        chanceBp: 0,
        conditionMet: false,
      },
      skillCooldowns: {},
      brokenEnemyUids: [],
      triggeredOnceKeys: [],
      log: [],
      bossState: {
        bossUid: boss.uid,
        archetypeId: 'f5_warden_brazier',
        phase: 1,
        nextSpecialIn: 2,
        enraged: false,
      },
    } as unknown as BattleState,
  };
}

function createHeadlessScene(): { scene: ExploreScene; access: ExploreScenePrewarmAccess } {
  const scene = new ExploreScene();
  const access = scene as unknown as ExploreScenePrewarmAccess;
  access.stageCtx = createStubStageCtx();
  access.prewarmedStageCreatureKeys.clear();
  access.railSpriteCache.clear();
  access.pendingFloorPrewarmSpecs = [];
  access.pendingFloorPrewarmIndex = 0;
  access.pendingBossPhasePrewarmCount = 0;
  return { scene, access };
}

afterEach(() => {
  disposeCreatureCaches();
});

describe('[R158-2][P1] ExploreScene.enqueueUpcomingBossPhasePrewarmSpecs proxy/getter safety (zero spreads)', () => {
  it('survives revoked state.party, revoked state.dungeon, throwing state.relics getter, and revoked state in flushPendingPrewarmForBattle & enqueueUpcomingBossPhasePrewarmSpecs', () => {
    const validBossRun = buildF5WardenBrazierBossRun();

    // (a) Revoked state.party Proxy: must NOT throw AND must still enqueue upcoming F5 boss phase specs!
    {
      const { scene, access } = createHeadlessScene();
      try {
        const revokedPartyRun = {
          ...validBossRun,
          party: makeRevokedObjectProxy(validBossRun.party),
        } as unknown as RunState;

        expect(() => access.flushPendingPrewarmForBattle(revokedPartyRun)).not.toThrow();
        expect(
          access.pendingBossPhasePrewarmCount,
          'revoked state.party must still enqueue upcoming F5 boss phase specs',
        ).toBeGreaterThan(0);
        expect(
          access.pendingFloorPrewarmSpecs.some(
            (s) => s.speciesId === 'ember_candle' && s.facing === 'left',
          ),
        ).toBe(true);
        expect(
          access.pendingFloorPrewarmSpecs.some(
            (s) => s.speciesId === 'ember_brazier' && s.element === 'fire' && s.isBoss === true,
          ),
        ).toBe(true);
        expect(() => access.enqueueUpcomingBossPhasePrewarmSpecs(revokedPartyRun)).not.toThrow();
      } finally {
        scene.dispose();
      }
    }

    // (b) Revoked state.dungeon Proxy: must NOT throw AND must still enqueue upcoming F5 boss phase specs!
    {
      const { scene, access } = createHeadlessScene();
      try {
        const revokedDungeonRun = {
          ...validBossRun,
          dungeon: makeRevokedObjectProxy(validBossRun.dungeon),
        } as unknown as RunState;

        expect(() => access.flushPendingPrewarmForBattle(revokedDungeonRun)).not.toThrow();
        expect(
          access.pendingBossPhasePrewarmCount,
          'revoked state.dungeon must still enqueue upcoming F5 boss phase specs',
        ).toBeGreaterThan(0);
        expect(
          access.pendingFloorPrewarmSpecs.some(
            (s) => s.speciesId === 'ember_candle' && s.facing === 'left',
          ),
        ).toBe(true);
        expect(() => access.enqueueUpcomingBossPhasePrewarmSpecs(revokedDungeonRun)).not.toThrow();
      } finally {
        scene.dispose();
      }
    }

    // (c) Enumerable throwing getter on state.relics (triggers `{ ...state }` spread crash):
    // must NOT throw, must NEVER invoke the relics getter, AND must still enqueue boss phase specs!
    {
      const { scene, access } = createHeadlessScene();
      try {
        let relicsGetterCalls = 0;
        const throwingRelicsRun = { ...validBossRun } as Record<string, unknown>;
        Object.defineProperty(throwingRelicsRun, 'relics', {
          enumerable: true,
          configurable: true,
          get() {
            relicsGetterCalls += 1;
            throw new Error('hostile state.relics enumerable getter');
          },
        });

        expect(() =>
          access.flushPendingPrewarmForBattle(throwingRelicsRun as unknown as RunState),
        ).not.toThrow();
        expect(relicsGetterCalls).toBe(0);
        expect(access.pendingBossPhasePrewarmCount).toBeGreaterThan(0);
        expect(
          access.pendingFloorPrewarmSpecs.some(
            (s) => s.speciesId === 'ember_candle' && s.facing === 'left',
          ),
        ).toBe(true);
        expect(() =>
          access.enqueueUpcomingBossPhasePrewarmSpecs(throwingRelicsRun as unknown as RunState),
        ).not.toThrow();
        expect(relicsGetterCalls).toBe(0);
      } finally {
        scene.dispose();
      }
    }

    // (d) Entire state is a revoked Proxy: must NOT throw in either entry point
    {
      const { scene, access } = createHeadlessScene();
      try {
        const revokedState = makeRevokedObjectProxy(validBossRun);
        expect(() => access.flushPendingPrewarmForBattle(revokedState)).not.toThrow();
        expect(() => access.enqueueUpcomingBossPhasePrewarmSpecs(revokedState)).not.toThrow();
      } finally {
        scene.dispose();
      }
    }

    // (e) Throwing floor & seed getters on state while battle.bossState.archetypeId is valid:
    // must NOT throw AND must still enqueue upcoming F5 boss phase specs via archetypeId!
    {
      const { scene, access } = createHeadlessScene();
      try {
        const throwingMetaRun = { ...validBossRun } as Record<string, unknown>;
        Object.defineProperty(throwingMetaRun, 'floor', {
          enumerable: true,
          configurable: true,
          get() {
            throw new Error('hostile state.floor getter');
          },
        });
        Object.defineProperty(throwingMetaRun, 'seed', {
          enumerable: true,
          configurable: true,
          get() {
            throw new Error('hostile state.seed getter');
          },
        });
        expect(() =>
          access.flushPendingPrewarmForBattle(throwingMetaRun as unknown as RunState),
        ).not.toThrow();
        expect(access.pendingBossPhasePrewarmCount).toBeGreaterThan(0);
        expect(
          access.pendingFloorPrewarmSpecs.some(
            (s) => s.speciesId === 'ember_candle' && s.facing === 'left',
          ),
        ).toBe(true);
      } finally {
        scene.dispose();
      }
    }
  });

  it('does not use object spread on untrusted state/party/dungeon inside enqueueUpcomingBossPhasePrewarmSpecs', () => {
    const exploreSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const match = exploreSrc.match(
      /private enqueueUpcomingBossPhasePrewarmSpecs\(state: RunState\): void \{[\s\S]*?\n  \}/,
    );
    expect(match).not.toBeNull();
    const body = match![0];
    expect(body).not.toContain('...state');
    expect(body).not.toContain('...state.party');
    expect(body).not.toContain('...state.dungeon');
  });
});

describe('[R158-3][P1] collectFloorPrewarmCreatureSpecs revoked-Proxy, throwing-getter & 1e7 sparse-array hardening', () => {
  it('never throws on revoked runState, revoked fallbackBattleVm, throwing floor/seed getters, or revoked dungeon/encounters/eliteTrials/allies/foes/content', () => {
    const validRun = buildF5WardenBrazierBossRun();

    // (a) Revoked runState
    const revokedRunState = makeRevokedObjectProxy(validRun);
    let specs: CreatureRenderSpec[] = [];
    expect(() => {
      specs = collectFloorPrewarmCreatureSpecs(revokedRunState, null, CONTENT_PACK);
    }).not.toThrow();
    expect(specs).toEqual([]);

    // (b) Revoked fallbackBattleVm
    const revokedVm = makeRevokedObjectProxy({ allies: [], foes: [] } as unknown as BattleView);
    expect(() => {
      specs = collectFloorPrewarmCreatureSpecs(null, revokedVm, CONTENT_PACK);
    }).not.toThrow();
    expect(specs).toEqual([]);

    // (c) Throwing runState.floor & runState.seed getters
    const throwingFloorSeedRun = { ...validRun } as Record<string, unknown>;
    Object.defineProperty(throwingFloorSeedRun, 'floor', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('hostile runState.floor');
      },
    });
    Object.defineProperty(throwingFloorSeedRun, 'seed', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('hostile runState.seed');
      },
    });
    expect(() => {
      specs = collectFloorPrewarmCreatureSpecs(
        throwingFloorSeedRun as unknown as RunState,
        null,
        CONTENT_PACK,
      );
    }).not.toThrow();
    expect(specs.some((s) => s.speciesId === 'echo_eave' && s.facing === 'right')).toBe(true);
    expect(specs.some((s) => s.speciesId === 'ember_candle' && s.facing === 'left')).toBe(true);

    // (d) Revoked dungeon, revoked dungeon.encounters, revoked dungeon.eliteTrials
    const revokedDungeonRun = {
      ...validRun,
      dungeon: makeRevokedObjectProxy(validRun.dungeon),
    } as unknown as RunState;
    expect(() =>
      collectFloorPrewarmCreatureSpecs(revokedDungeonRun, null, CONTENT_PACK),
    ).not.toThrow();

    const revokedDungeonArraysRun = {
      ...validRun,
      dungeon: {
        ...validRun.dungeon,
        encounters: makeRevokedArrayProxy<EncounterNode>([]),
        eliteTrials: makeRevokedArrayProxy<EliteTrialNode>([]),
      },
    } as unknown as RunState;
    expect(() =>
      collectFloorPrewarmCreatureSpecs(revokedDungeonArraysRun, null, CONTENT_PACK),
    ).not.toThrow();

    // (e) Throwing/revoked elements inside encounters & eliteTrials alongside valid siblings
    const mixedDungeonRun = {
      ...validRun,
      battle: null,
      dungeon: {
        ...validRun.dungeon,
        encounters: [
          makeRevokedObjectProxy({ id: 'rev_enc', speciesId: 'ember_candle', resolved: false }),
          makeThrowingProxy<EncounterNode>('enc_element'),
          {
            id: 'enc_valid_1',
            x: 1,
            y: 1,
            speciesId: 'ember_candle',
            tier: 'common',
            resolved: false,
          },
        ],
        eliteTrials: [
          makeRevokedObjectProxy({ id: 'rev_trial', kind: 'iron_gauntlet', resolved: false }),
          makeThrowingProxy<EliteTrialNode>('trial_element'),
          {
            id: 'trial_valid_1',
            x: 2,
            y: 2,
            kind: 'iron_gauntlet',
            resolved: false,
          },
        ],
      },
    } as unknown as RunState;
    expect(() => {
      specs = collectFloorPrewarmCreatureSpecs(mixedDungeonRun, null, CONTENT_PACK);
    }).not.toThrow();
    expect(specs.some((s) => s.speciesId === 'ember_candle' && s.facing === 'left')).toBe(true);

    // (f) Revoked allies/foes & throwing element proxies inside fallbackBattleVm
    const revokedVmArrays = {
      allies: makeRevokedArrayProxy<UnitView>([]),
      foes: makeRevokedArrayProxy<UnitView>([]),
    } as unknown as BattleView;
    expect(() => collectFloorPrewarmCreatureSpecs(null, revokedVmArrays, CONTENT_PACK)).not.toThrow();

    const throwingAlliesArray: unknown[] = [];
    Object.defineProperty(throwingAlliesArray, 0, {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('hostile allies[0] index getter');
      },
    });
    throwingAlliesArray[1] = makeThrowingProxy<UnitView>('ally_proxy');
    throwingAlliesArray[2] = { speciesId: 'echo_eave' };

    const throwingFoesArray: unknown[] = [];
    Object.defineProperty(throwingFoesArray, 0, {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('hostile foes[0] index getter');
      },
    });
    throwingFoesArray[1] = makeRevokedObjectProxy({ speciesId: 'corrode_moss' });
    throwingFoesArray[2] = {
      speciesId: 'ember_brazier',
      element: 'fire',
      isBoss: true,
    };

    const mixedFallbackVm = {
      allies: throwingAlliesArray,
      foes: throwingFoesArray,
    } as unknown as BattleView;
    expect(() => {
      specs = collectFloorPrewarmCreatureSpecs(null, mixedFallbackVm, CONTENT_PACK);
    }).not.toThrow();
    expect(specs.some((s) => s.speciesId === 'echo_eave' && s.facing === 'right')).toBe(true);
    expect(
      specs.some(
        (s) =>
          s.speciesId === 'ember_brazier' &&
          s.element === 'fire' &&
          s.facing === 'left' &&
          s.isBoss === true,
      ),
    ).toBe(true);

    // (g) Revoked & throwing content pack
    const revokedContent = makeRevokedObjectProxy(CONTENT_PACK);
    expect(() => collectFloorPrewarmCreatureSpecs(validRun, null, revokedContent)).not.toThrow();

    const hostileContent = {
      species: [makeThrowingProxy('content.species[0]')],
      encounters: [
        makeThrowingProxy('content.encounters[0]'),
        {
          encounterId: 'enc_hostile_slots',
          tier: 'common',
          speciesId: 'ember_candle',
          weight: 10,
          floorMin: 1,
          floorMax: 5,
          enemySlots: makeRevokedArrayProxy([]),
        },
      ],
    } as unknown as ContentPack;
    expect(() =>
      collectFloorPrewarmCreatureSpecs(mixedDungeonRun, null, hostileContent),
    ).not.toThrow();
  });

  it('bounds 10_000_000-length sparse encounters (<=64), eliteTrials (<=32), fallbackBattleVm allies/foes (<=16), and content arrays in <20ms with 0 out-of-cap reads', () => {
    const validRun = buildF5WardenBrazierBossRun();

    // (a) Sparse 10M dungeon.encounters + dungeon.eliteTrials
    const { array: sparseEncounters, getReadsAtOrAboveCap: getEncOobReads } =
      createCappedSparseArrayProxy<EncounterNode>(10_000_000, 64, [
        [
          0,
          {
            id: 'enc_sparse_0',
            pos: { x: 1, y: 1 },
            speciesId: 'ember_candle',
            tier: 'common',
            resolved: false,
            aiState: 'idle',
            aggroRadius: 3,
          } as unknown as EncounterNode,
        ],
        [
          200,
          {
            id: 'enc_sparse_200',
            pos: { x: 2, y: 2 },
            speciesId: 'seal_anvil',
            tier: 'common',
            resolved: false,
            aiState: 'idle',
            aggroRadius: 3,
          } as unknown as EncounterNode,
        ],
      ]);

    const { array: sparseTrials, getReadsAtOrAboveCap: getTrialOobReads } =
      createCappedSparseArrayProxy<EliteTrialNode>(10_000_000, 32, [
        [
          0,
          {
            id: 'trial_sparse_0',
            pos: { x: 3, y: 3 },
            kind: 'ember_crucible',
            rewardKind: 'relic',
            resolved: false,
          } as unknown as EliteTrialNode,
        ],
        [
          200,
          {
            id: 'trial_sparse_200',
            pos: { x: 4, y: 4 },
            kind: 'echo_duel',
            rewardKind: 'relic',
            resolved: false,
          } as unknown as EliteTrialNode,
        ],
      ]);

    const sparseDungeonRun = {
      ...validRun,
      battle: null,
      dungeon: {
        ...validRun.dungeon,
        encounters: sparseEncounters,
        eliteTrials: sparseTrials,
      },
    } as unknown as RunState;

    const t0 = performance.now();
    const dungeonSpecs = collectFloorPrewarmCreatureSpecs(sparseDungeonRun, null, CONTENT_PACK);
    const dungeonElapsedMs = performance.now() - t0;

    expect(
      dungeonElapsedMs,
      `10M sparse encounters/eliteTrials must complete in < 20ms (took ${dungeonElapsedMs.toFixed(2)}ms)`,
    ).toBeLessThan(20);
    expect(getEncOobReads()).toBe(0);
    expect(getTrialOobReads()).toBe(0);
    expect(dungeonSpecs.some((s) => s.speciesId === 'ember_candle' && s.facing === 'left')).toBe(
      true,
    );
    expect(dungeonSpecs.some((s) => s.speciesId === 'seal_anvil')).toBe(false);
    // Verify trial_sparse_0 (index 0 < 32) actually contributed left-facing species
    const baselineNoTrials = collectFloorPrewarmCreatureSpecs(
      {
        ...validRun,
        battle: null,
        dungeon: {
          ...validRun.dungeon,
          encounters: [
            {
              id: 'enc_sparse_0',
              pos: { x: 1, y: 1 },
              speciesId: 'ember_candle',
              tier: 'common',
              resolved: false,
              aiState: 'idle',
              aggroRadius: 3,
            } as unknown as EncounterNode,
          ],
          eliteTrials: [],
        },
      } as unknown as RunState,
      null,
      CONTENT_PACK,
    );
    expect(dungeonSpecs.length).toBeGreaterThan(baselineNoTrials.length);

    // (b) Sparse 10M fallbackBattleVm.allies + fallbackBattleVm.foes
    const { array: sparseAllies, getReadsAtOrAboveCap: getAllyOobReads } =
      createCappedSparseArrayProxy<UnitView>(10_000_000, 16, [
        [0, { speciesId: 'echo_eave' } as unknown as UnitView],
        [100, { speciesId: 'seal_anvil' } as unknown as UnitView],
      ]);

    const { array: sparseFoes, getReadsAtOrAboveCap: getFoeOobReads } =
      createCappedSparseArrayProxy<UnitView>(10_000_000, 16, [
        [0, { speciesId: 'corrode_moss', element: 'water', isBoss: false } as unknown as UnitView],
        [100, { speciesId: 'ember_brazier', element: 'fire', isBoss: true } as unknown as UnitView],
      ]);

    const sparseVm = {
      allies: sparseAllies,
      foes: sparseFoes,
    } as unknown as BattleView;

    const t1 = performance.now();
    const vmSpecs = collectFloorPrewarmCreatureSpecs(null, sparseVm, CONTENT_PACK);
    const vmElapsedMs = performance.now() - t1;

    expect(
      vmElapsedMs,
      `10M sparse fallbackBattleVm allies/foes must complete in < 20ms (took ${vmElapsedMs.toFixed(2)}ms)`,
    ).toBeLessThan(20);
    expect(getAllyOobReads()).toBe(0);
    expect(getFoeOobReads()).toBe(0);
    expect(vmSpecs.some((s) => s.speciesId === 'echo_eave' && s.facing === 'right')).toBe(true);
    expect(vmSpecs.some((s) => s.speciesId === 'corrode_moss' && s.facing === 'left')).toBe(true);
    expect(vmSpecs.some((s) => s.speciesId === 'seal_anvil')).toBe(false);
    expect(vmSpecs.some((s) => s.speciesId === 'ember_brazier')).toBe(false);

    // (c) Sparse 10M content.species & content.encounters
    const sparseContent = {
      species: new Array(10_000_000),
      encounters: new Array(10_000_000),
    } as unknown as ContentPack;

    const t2 = performance.now();
    expect(() =>
      collectFloorPrewarmCreatureSpecs(sparseDungeonRun, null, sparseContent),
    ).not.toThrow();
    const contentElapsedMs = performance.now() - t2;
    expect(
      contentElapsedMs,
      `10M sparse content.species/encounters must complete in < 20ms (took ${contentElapsedMs.toFixed(2)}ms)`,
    ).toBeLessThan(20);
  });
});
