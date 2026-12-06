import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = { exists: () => false, remove: () => {}, createCanvas: () => null };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = { off: () => {}, once: () => {} };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } },
  },
}));

interface RecordedPrewarmCall {
  readonly specs: readonly CreatureRenderSpec[];
  readonly sizes: readonly number[];
}

const recordedPrewarmCalls: RecordedPrewarmCall[] = [];

vi.mock('../src/render/creatures', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/creatures')>();
  return {
    ...actual,
    prewarmCreatureRenderer: (
      specs: readonly CreatureRenderSpec[],
      sizes?: readonly number[],
      targetCtx?: CanvasRenderingContext2D,
    ): number => {
      recordedPrewarmCalls.push({
        specs: specs.map((spec) => ({ ...spec })),
        sizes: sizes !== undefined ? [...sizes] : [],
      });
      return actual.prewarmCreatureRenderer(specs, sizes, targetCtx);
    },
  };
});

import { CONTENT_PACK } from '../src/data/content-pack';
import type { CreatureRenderSpec } from '../src/render/creatures';
import {
  ExploreScene,
  collectFloorPrewarmCreatureSpecs,
} from '../src/scenes/ExploreScene';
import {
  BOSS_ARCHETYPE_REGISTRY,
  resolveBossArchetype,
} from '../src/sim/boss/registry';
import {
  createRun,
  step,
  type CreatureInstance,
  type Direction,
  type EliteTrialNode,
  type EncounterNode,
  type FloorEncounterEntry,
  type RunState,
} from '../src/sim/index';
import { resolveVisualClanForSpecies } from '../src/ui/liveAdapter';

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

const DEFAULT_STARTER_PARTY = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

interface PrewarmSceneAccess {
  runState: RunState | null;
  prewarmedFloorTag: string;
  fontAtlasPrewarmed: boolean;
  railSpriteCache: Map<string, HTMLCanvasElement>;
  stageCtx: CanvasRenderingContext2D | null;
  prewarmFloorAssets: () => void;
  dispose: () => void;
}

function createNoopCanvas2DContext(): CanvasRenderingContext2D {
  const grad = { addColorStop: () => {} };
  const noop = () => {};
  const ctx = {
    save: noop,
    restore: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    roundRect: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    fillRect: noop,
    strokeRect: noop,
    clearRect: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    setTransform: noop,
    resetTransform: noop,
    setLineDash: noop,
    drawImage: noop,
    fillText: noop,
    strokeText: noop,
    measureText: (text: string) => ({ width: text.length * 8 }),
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    font: '14px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowColor: 'transparent',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

function installStubCanvasDom(): void {
  const createStubCanvas = () => {
    const ctx = createNoopCanvas2DContext();
    return {
      width: 0,
      height: 0,
      getContext: (kind: string) => (kind === '2d' ? ctx : null),
    };
  };
  vi.stubGlobal('document', {
    createElement: () => createStubCanvas(),
    addEventListener: () => {},
    removeEventListener: () => {},
  });
}

function makeRailKey(
  speciesId: string,
  facing: 'right' | 'left',
  elementOverride?: string,
): string {
  const visual = resolveVisualClanForSpecies(speciesId, CONTENT_PACK);
  return `${speciesId}|${visual.clan}|${elementOverride ?? visual.element}|${facing}`;
}

function descendToFloor(
  seed: number,
  targetFloor: number,
  options?: {
    readonly eliteTrialMode?: boolean;
    readonly starterParty?: ReadonlyArray<{ readonly speciesId: string }>;
  },
): RunState {
  let state = createRun(seed, {
    starterParty: options?.starterParty ?? DEFAULT_STARTER_PARTY,
    content: CONTENT_PACK,
    maxFloors: 5,
    ...(options?.eliteTrialMode ? { eliteTrialMode: true } : {}),
  });
  let guard = 0;
  while (state.floor < targetFloor && guard < 10) {
    guard += 1;
    const prevFloor = state.floor;
    const encounters = state.dungeon.encounters.map((enc) =>
      enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
    );
    state = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: { ...state.dungeon.stairsPos },
          stairsUnlocked: true,
          encounters,
        },
      },
      { type: 'descend' },
      CONTENT_PACK,
    );
    if (state.floor === prevFloor) {
      throw new Error(`Failed to descend from F${prevFloor} for seed=${seed}`);
    }
  }
  if (state.floor !== targetFloor) {
    throw new Error(`Expected floor ${targetFloor}, got ${state.floor} for seed=${seed}`);
  }
  return state;
}

function enterEncounterBattle(state: RunState, targetEncounter: EncounterNode): RunState {
  const encounters = state.dungeon.encounters.map((enc) =>
    enc.id === targetEncounter.id ? { ...enc, resolved: false } : { ...enc, resolved: true },
  );
  const shrines = state.dungeon.shrines.map((s) => ({ ...s, claimed: true }));
  const { width, height, tiles } = state.dungeon;
  for (const d of DIRS) {
    const px = targetEncounter.pos.x - d.dx;
    const py = targetEncounter.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height || tiles[py * width + px] === 'wall') {
      continue;
    }
    const entered = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: { x: px, y: py },
          encounters,
          shrines,
        },
      },
      { type: 'move', dir: d.dir },
      CONTENT_PACK,
    );
    if (entered.phase === 'battle' && entered.battle !== null) {
      return entered;
    }
  }
  throw new Error(
    `Could not enter encounter ${targetEncounter.id} (${targetEncounter.speciesId}) on F${state.floor}`,
  );
}

function enterEliteTrialBattle(state: RunState, trial: EliteTrialNode): RunState {
  const entered = step(
    {
      ...state,
      pendingEliteTrialId: trial.id,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...trial.pos },
      },
    },
    { type: 'choose_elite_trial', choice: 'accept' },
    CONTENT_PACK,
  );
  if (entered.phase !== 'battle' || entered.battle === null) {
    throw new Error(`Could not enter elite trial ${trial.id} (${trial.kind}) on F${state.floor}`);
  }
  return entered;
}

function getMatchedContentEncounterDefs(
  enc: EncounterNode,
  floor: number,
): readonly FloorEncounterEntry[] {
  const leadId = enc.speciesId.trim();
  const onFloor = CONTENT_PACK.encounters.filter(
    (def) =>
      def.floorMin <= floor &&
      floor <= def.floorMax &&
      def.speciesId.trim() === leadId &&
      def.weight > 0,
  );
  const exact = onFloor.filter((def) => def.tier === enc.tier);
  if (exact.length > 0) {
    return exact;
  }
  if (enc.tier === 'boss') {
    const eliteFallback = onFloor.filter((def) => def.tier === 'elite');
    if (eliteFallback.length > 0) {
      return eliteFallback;
    }
    const commonFallback = onFloor.filter((def) => def.tier === 'common');
    if (commonFallback.length > 0) {
      return commonFallback;
    }
  }
  return [];
}

function runPrewarmForState(
  scene: PrewarmSceneAccess,
  state: RunState,
): {
  readonly specs: readonly CreatureRenderSpec[];
  readonly sizes: readonly number[];
  readonly railKeys: ReadonlySet<string>;
} {
  recordedPrewarmCalls.length = 0;
  scene.railSpriteCache.clear();
  scene.prewarmedFloorTag = '';
  scene.fontAtlasPrewarmed = true;
  scene.runState = state;
  scene.prewarmFloorAssets();
  expect(recordedPrewarmCalls.length).toBeGreaterThanOrEqual(1);
  const lastCall = recordedPrewarmCalls[recordedPrewarmCalls.length - 1]!;
  return {
    specs: lastCall.specs,
    sizes: lastCall.sizes,
    railKeys: new Set(scene.railSpriteCache.keys()),
  };
}

describe('R57 Floor Prewarm Performance & railSpriteCache Completeness', () => {
  afterEach(() => {
    recordedPrewarmCalls.length = 0;
    vi.unstubAllGlobals();
  });

  it('warms strictly < 32 bounded creature specs across F1-F5 on full 84-species CONTENT_PACK without blanket floor-pool explosion', () => {
    installStubCanvasDom();
    const scene = new ExploreScene() as unknown as PrewarmSceneAccess;
    scene.stageCtx = createNoopCanvas2DContext();
    const seeds = [20261210, 1001, 42, 7777] as const;

    try {
      for (const seed of seeds) {
        for (let floor = 1; floor <= 5; floor += 1) {
          const state = descendToFloor(seed, floor, { eliteTrialMode: true });
          const { specs, sizes, railKeys } = runPrewarmForState(scene, state);

          expect(sizes).toEqual([42, 64, 84, 128]);
          expect(specs.length, `seed=${seed} F${floor} warmed ${specs.length} specs`).toBeGreaterThan(0);
          expect(
            specs.length,
            `seed=${seed} F${floor} must stay strictly under railSpriteCache 32 cap (got ${specs.length})`,
          ).toBeLessThan(32);

          // Unique rail keys across specs must ALL fit into railSpriteCache with zero cap overflow
          const expectedRailKeys = new Set(
            specs.map((spec) =>
              makeRailKey(spec.speciesId, spec.facing === 'right' ? 'right' : 'left', spec.element),
            ),
          );
          expect(railKeys.size).toBeLessThanOrEqual(32);
          expect(railKeys.size).toBe(expectedRailKeys.size);
        }
      }
    } finally {
      scene.dispose();
    }
  });

  it('prewarms & caches every party member, actual encounter combatant, matched partner/slot, F3/F5 boss summon, and unresolved elite trial enemy with zero eviction', () => {
    installStubCanvasDom();
    const scene = new ExploreScene() as unknown as PrewarmSceneAccess;
    scene.stageCtx = createNoopCanvas2DContext();

    try {
      // 1. Real generated runs across F1-F5 (with elite trials enabled) verified against real sim battles
      for (const seed of [20261210, 1001] as const) {
        for (let floor = 1; floor <= 5; floor += 1) {
          const state = descendToFloor(seed, floor, { eliteTrialMode: true });
          const { specs, railKeys } = runPrewarmForState(scene, state);
          const specKeys = new Set(
            specs.map((s) => `${s.speciesId}|${s.facing}|${s.isBoss ? 1 : 0}`),
          );
          const leftSpecSpecies = new Set(
            specs.filter((s) => s.facing === 'left').map((s) => s.speciesId),
          );

          expect(railKeys.size).toBeLessThanOrEqual(32);

          // Priority 1: Every party member warmed & in railSpriteCache
          for (const member of state.party.members) {
            expect(specKeys.has(`${member.speciesId}|right|0`)).toBe(true);
            expect(railKeys.has(makeRailKey(member.speciesId, 'right'))).toBe(true);
          }

          // Priority 3: Every unresolved encounter, its REAL battle enemies, and all matched partner/slots + boss summons
          for (const enc of state.dungeon.encounters) {
            if (enc.resolved) {
              continue;
            }
            const encIsBoss = enc.tier === 'boss';
            expect(
              specKeys.has(`${enc.speciesId}|left|${encIsBoss ? 1 : 0}`),
              `seed=${seed} F${floor} missing encounter lead ${enc.speciesId} (isBoss=${encIsBoss})`,
            ).toBe(true);
            expect(railKeys.has(makeRailKey(enc.speciesId, 'left'))).toBe(true);

            // Real sim battle enemies
            const battleState = enterEncounterBattle(state, enc);
            for (let idx = 0; idx < battleState.battle!.enemies.length; idx += 1) {
              const enemy = battleState.battle!.enemies[idx]!;
              const enemyIsBoss = battleState.battle!.isBoss && idx === 0;
              expect(
                specKeys.has(`${enemy.speciesId}|left|${enemyIsBoss ? 1 : 0}`),
                `seed=${seed} F${floor} missing battle enemy ${enemy.speciesId} (isBoss=${enemyIsBoss}) for ${enc.id}`,
              ).toBe(true);
              expect(railKeys.has(makeRailKey(enemy.speciesId, 'left'))).toBe(true);
            }

            // All matched CONTENT_PACK encounter partners/slots and boss archetype summons
            const matchedDefs = getMatchedContentEncounterDefs(enc, floor);
            for (const def of matchedDefs) {
              if (def.partnerSpeciesId) {
                expect(leftSpecSpecies.has(def.partnerSpeciesId)).toBe(true);
                expect(railKeys.has(makeRailKey(def.partnerSpeciesId, 'left'))).toBe(true);
              }
              if (def.enemySlots) {
                for (const slot of def.enemySlots) {
                  expect(leftSpecSpecies.has(slot.speciesId)).toBe(true);
                  expect(railKeys.has(makeRailKey(slot.speciesId, 'left'))).toBe(true);
                }
              }
              if (encIsBoss) {
                const arch = resolveBossArchetype(floor, def.encounterId ?? '', enc.speciesId);
                if (arch !== undefined) {
                  for (const tr of arch.phaseTransitions) {
                    if (tr.summon?.speciesId) {
                      expect(specKeys.has(`${tr.summon.speciesId}|left|0`)).toBe(true);
                      expect(railKeys.has(makeRailKey(tr.summon.speciesId, 'left'))).toBe(true);
                    }
                  }
                }
              }
            }
          }

          // Priority 4: Every unresolved elite trial's REAL battle enemies warmed & cached
          for (const trial of state.dungeon.eliteTrials ?? []) {
            if (trial.resolved) {
              continue;
            }
            const trialBattle = enterEliteTrialBattle(state, trial);
            for (const enemy of trialBattle.battle!.enemies) {
              expect(
                specKeys.has(`${enemy.speciesId}|left|0`),
                `seed=${seed} F${floor} missing elite trial enemy ${enemy.speciesId} (${trial.kind})`,
              ).toBe(true);
              expect(railKeys.has(makeRailKey(enemy.speciesId, 'left'))).toBe(true);
            }
          }
        }
      }

      // 2. Explicit coverage of EVERY summon-capable boss archetype on F3 (corrode_abyss, corrode_fume) & F5 (ember_brazier)
      const bossSummonCases: ReadonlyArray<{
        readonly floor: 3 | 5;
        readonly bossSpeciesId: string;
        readonly expectedSummonId: string;
        readonly expectedPartnerId?: string;
      }> = [
        { floor: 3, bossSpeciesId: 'corrode_abyss', expectedSummonId: 'corrode_silt' },
        { floor: 3, bossSpeciesId: 'corrode_fume', expectedSummonId: 'corrode_moss' },
        {
          floor: 5,
          bossSpeciesId: 'ember_brazier',
          expectedSummonId: 'ember_candle',
          expectedPartnerId: 'seal_edict',
        },
      ];

      for (const bossCase of bossSummonCases) {
        const base = descendToFloor(20261210, bossCase.floor, { eliteTrialMode: true });
        const bossNode = base.dungeon.encounters.find((e) => e.tier === 'boss');
        expect(bossNode).toBeDefined();
        const patched: RunState = {
          ...base,
          dungeon: {
            ...base.dungeon,
            encounters: base.dungeon.encounters.map((e) =>
              e.id === bossNode!.id ? { ...e, speciesId: bossCase.bossSpeciesId } : e,
            ),
          },
        };
        const { specs, railKeys } = runPrewarmForState(scene, patched);
        const specKeys = new Set(
          specs.map((s) => `${s.speciesId}|${s.facing}|${s.isBoss ? 1 : 0}`),
        );

        expect(specs.length).toBeLessThan(32);
        expect(specKeys.has(`${bossCase.bossSpeciesId}|left|1`)).toBe(true);
        expect(railKeys.has(makeRailKey(bossCase.bossSpeciesId, 'left'))).toBe(true);
        expect(
          specKeys.has(`${bossCase.expectedSummonId}|left|0`),
          `F${bossCase.floor} boss ${bossCase.bossSpeciesId} must prewarm phase summon ${bossCase.expectedSummonId}`,
        ).toBe(true);
        expect(railKeys.has(makeRailKey(bossCase.expectedSummonId, 'left'))).toBe(true);
        if (bossCase.expectedPartnerId !== undefined) {
          expect(specKeys.has(`${bossCase.expectedPartnerId}|left|0`)).toBe(true);
          expect(railKeys.has(makeRailKey(bossCase.expectedPartnerId, 'left'))).toBe(true);
        }
      }
    } finally {
      scene.dispose();
    }
  });

  it('does NOT gratuitously prewarm unspawned CONTENT_PACK.encounters floor-pool species', () => {
    installStubCanvasDom();
    const scene = new ExploreScene() as unknown as PrewarmSceneAccess;
    scene.stageCtx = createNoopCanvas2DContext();

    try {
      for (const floor of [2, 3, 4] as const) {
        const state = descendToFloor(20261210, floor, { eliteTrialMode: true });
        const { specs, railKeys } = runPrewarmForState(scene, state);

        // Build exact allowed enemy species set for this generated floor
        const allowedEnemySpecies = new Set<string>();
        for (const enc of state.dungeon.encounters) {
          if (enc.resolved) {
            continue;
          }
          allowedEnemySpecies.add(enc.speciesId);
          for (const def of getMatchedContentEncounterDefs(enc, floor)) {
            if (def.partnerSpeciesId) {
              allowedEnemySpecies.add(def.partnerSpeciesId);
            }
            if (def.enemySlots) {
              for (const slot of def.enemySlots) {
                allowedEnemySpecies.add(slot.speciesId);
              }
            }
            if (enc.tier === 'boss') {
              const arch = resolveBossArchetype(floor, def.encounterId ?? '', enc.speciesId);
              if (arch !== undefined) {
                for (const tr of arch.phaseTransitions) {
                  if (tr.summon?.speciesId) {
                    allowedEnemySpecies.add(tr.summon.speciesId);
                  }
                }
              }
            }
          }
          if (enc.tier === 'boss') {
            const arch = resolveBossArchetype(floor, '', enc.speciesId);
            if (arch !== undefined) {
              for (const tr of arch.phaseTransitions) {
                if (tr.summon?.speciesId) {
                  allowedEnemySpecies.add(tr.summon.speciesId);
                }
              }
            }
          }
        }
        for (const trial of state.dungeon.eliteTrials ?? []) {
          if (trial.resolved) {
            continue;
          }
          const trialBattle = enterEliteTrialBattle(state, trial);
          for (const enemy of trialBattle.battle!.enemies) {
            allowedEnemySpecies.add(enemy.speciesId);
          }
        }

        const partySpecies = new Set(state.party.members.map((m) => m.speciesId));

        // Gather all floor-eligible CONTENT_PACK.encounters species NOT allowed on this floor
        const unspawnedFloorPool = new Set<string>();
        for (const def of CONTENT_PACK.encounters) {
          if (def.floorMin <= floor && floor <= def.floorMax) {
            if (!allowedEnemySpecies.has(def.speciesId) && !partySpecies.has(def.speciesId)) {
              unspawnedFloorPool.add(def.speciesId);
            }
          }
        }

        expect(unspawnedFloorPool.size).toBeGreaterThanOrEqual(15);

        const warmedEnemySpecies = new Set(
          specs.filter((s) => s.facing === 'left').map((s) => s.speciesId),
        );
        const gratuitouslyWarmed = [...unspawnedFloorPool].filter((id) =>
          warmedEnemySpecies.has(id),
        );
        expect(
          gratuitouslyWarmed,
          `F${floor} must not gratuitously prewarm unspawned floor-pool species`,
        ).toEqual([]);

        for (const unspawnedId of unspawnedFloorPool) {
          expect(railKeys.has(makeRailKey(unspawnedId, 'left'))).toBe(false);
        }
      }
    } finally {
      scene.dispose();
    }
  });

  it('survives sparse/null party, encounters, and eliteTrials and warms active mid-battle enemies in priority order', () => {
    installStubCanvasDom();
    const scene = new ExploreScene() as unknown as PrewarmSceneAccess;
    scene.stageCtx = createNoopCanvas2DContext();

    try {
      const f3State = descendToFloor(20261210, 3, { eliteTrialMode: true });
      const validEnc = f3State.dungeon.encounters[0]!;
      const validTrial = f3State.dungeon.eliteTrials![0]!;

      // 1. Sparse/null entries in party.members, dungeon.encounters, dungeon.eliteTrials
      const sparseState: RunState = {
        ...f3State,
        party: {
          ...f3State.party,
          members: [
            null as unknown as CreatureInstance,
            f3State.party.members[0]!,
            { ...f3State.party.members[1]!, speciesId: undefined as unknown as string },
          ],
        },
        dungeon: {
          ...f3State.dungeon,
          encounters: [
            null as unknown as EncounterNode,
            { ...validEnc, speciesId: undefined as unknown as string },
            validEnc,
          ],
          eliteTrials: [
            null as unknown as EliteTrialNode,
            { ...validTrial, kind: undefined as unknown as EliteTrialNode['kind'] },
            validTrial,
          ],
        },
      };
      expect(() => runPrewarmForState(scene, sparseState)).not.toThrow();
      const sparseResult = runPrewarmForState(scene, sparseState);
      expect(sparseResult.specs[0]?.speciesId).toBe(f3State.party.members[0]!.speciesId);
      expect(sparseResult.specs[0]?.facing).toBe('right');
      expect(sparseResult.specs.some((s) => s.speciesId === validEnc.speciesId && s.facing === 'left')).toBe(true);

      // 2. Non-array null party.members, dungeon.encounters, dungeon.eliteTrials
      const nonArrayState: RunState = {
        ...f3State,
        party: {
          ...f3State.party,
          members: null as unknown as readonly CreatureInstance[],
        },
        dungeon: {
          ...f3State.dungeon,
          encounters: null as unknown as readonly EncounterNode[],
          eliteTrials: null as unknown as readonly EliteTrialNode[],
        },
      };
      expect(() => runPrewarmForState(scene, nonArrayState)).not.toThrow();

      // 3. Mid-battle resume with active boss fight even when dungeon.encounters is empty/resolved
      const f3BossBase = descendToFloor(20261210, 3, { eliteTrialMode: false });
      const f3BossNode = f3BossBase.dungeon.encounters.find((e) => e.tier === 'boss')!;
      const abyssBossNode: EncounterNode = { ...f3BossNode, speciesId: 'corrode_abyss' };
      const midBattle = enterEncounterBattle(
        {
          ...f3BossBase,
          dungeon: {
            ...f3BossBase.dungeon,
            encounters: f3BossBase.dungeon.encounters.map((e) =>
              e.id === abyssBossNode.id ? abyssBossNode : e,
            ),
          },
        },
        abyssBossNode,
      );
      const midBattleEmptyFloor: RunState = {
        ...midBattle,
        dungeon: {
          ...midBattle.dungeon,
          encounters: [],
          eliteTrials: [],
        },
      };
      const resumed = runPrewarmForState(scene, midBattleEmptyFloor);
      const resumedKeys = new Set(
        resumed.specs.map((s) => `${s.speciesId}|${s.facing}|${s.isBoss ? 1 : 0}`),
      );

      // Priority 1: party members come first
      const partyCount = midBattleEmptyFloor.party.members.length;
      for (let i = 0; i < partyCount; i += 1) {
        expect(resumed.specs[i]?.speciesId).toBe(midBattleEmptyFloor.party.members[i]!.speciesId);
        expect(resumed.specs[i]?.facing).toBe('right');
      }
      // Priority 2: active battle enemies come immediately after party, with boss flag + summon warmed
      const activeEnemies = midBattleEmptyFloor.battle!.enemies;
      expect(resumed.specs[partyCount]?.speciesId).toBe(activeEnemies[0]!.speciesId);
      expect(resumed.specs[partyCount]?.facing).toBe('left');
      expect(resumed.specs[partyCount]?.isBoss).toBe(true);
      for (let idx = 0; idx < activeEnemies.length; idx += 1) {
        const enemy = activeEnemies[idx]!;
        expect(resumedKeys.has(`${enemy.speciesId}|left|${idx === 0 ? 1 : 0}`)).toBe(true);
        expect(resumed.railKeys.has(makeRailKey(enemy.speciesId, 'left'))).toBe(true);
      }
      // Active boss corrode_abyss Phase 2 summon corrode_silt is warmed on mid-battle resume too
      expect(resumedKeys.has('corrode_silt|left|0')).toBe(true);
      expect(resumed.railKeys.has(makeRailKey('corrode_silt', 'left'))).toBe(true);
      expect(resumed.specs.length).toBeLessThan(32);
    } finally {
      scene.dispose();
    }
  });

  it('stays strictly synced with every summon-capable archetype in BOSS_ARCHETYPE_REGISTRY (and repopulates railSpriteCache on same-seed restart)', () => {
    const baseF1 = descendToFloor(20261210, 1, { eliteTrialMode: false });
    const baseEnc = baseF1.dungeon.encounters[0]!;
    const registeredSpecs = Object.values(BOSS_ARCHETYPE_REGISTRY).filter(
      (spec): spec is NonNullable<typeof spec> => spec !== undefined,
    );
    expect(registeredSpecs.length).toBeGreaterThanOrEqual(4);

    let verifiedSummonCount = 0;
    for (const arch of registeredSpecs) {
      const expectedSummons = arch.phaseTransitions
        .map((tr) => tr.summon?.speciesId)
        .filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
      if (expectedSummons.length === 0) {
        continue;
      }
      const testFloors =
        arch.minFloor !== undefined ? [arch.minFloor, arch.minFloor + 1] : [arch.floor];

      for (const testFloor of testFloors) {
        // 1. Explore-floor boss node lookup by leadSpeciesId
        for (const leadSpeciesId of arch.leadSpeciesIds) {
          const floorBossState: RunState = {
            ...baseF1,
            floor: testFloor,
            battle: null,
            dungeon: {
              ...baseF1.dungeon,
              encounters: [{ ...baseEnc, id: `boss_${arch.archetypeId}`, speciesId: leadSpeciesId, tier: 'boss', resolved: false }],
              eliteTrials: [],
            },
          };
          const specs = collectFloorPrewarmCreatureSpecs(floorBossState, null, CONTENT_PACK);
          const keys = new Set(specs.map((s) => `${s.speciesId}|${s.facing}|${s.isBoss ? 1 : 0}`));
          for (const summonId of expectedSummons) {
            expect(
              keys.has(`${summonId}|left|0`),
              `archetype ${arch.archetypeId} (lead=${leadSpeciesId}, F${testFloor}) must prewarm summon ${summonId}`,
            ).toBe(true);
            verifiedSummonCount += 1;
          }
        }

        // 2. Explore-floor boss node lookup by encounterId (e.g., F5 promoted co-guardian lead)
        for (const encounterId of arch.encounterIds) {
          const encIdBossState: RunState = {
            ...baseF1,
            floor: testFloor,
            battle: null,
            dungeon: {
              ...baseF1.dungeon,
              encounters: [{ ...baseEnc, id: encounterId, speciesId: 'seal_edict', tier: 'boss', resolved: false }],
              eliteTrials: [],
            },
          };
          const specs = collectFloorPrewarmCreatureSpecs(encIdBossState, null, CONTENT_PACK);
          const keys = new Set(specs.map((s) => `${s.speciesId}|${s.facing}|${s.isBoss ? 1 : 0}`));
          for (const summonId of expectedSummons) {
            expect(
              keys.has(`${summonId}|left|0`),
              `archetype ${arch.archetypeId} (encounterId=${encounterId}, F${testFloor}) must prewarm summon ${summonId}`,
            ).toBe(true);
          }
        }

        // 3. Mid-battle resume lookup by bossState.archetypeId
        const activeBossBattle = enterEncounterBattle(baseF1, baseEnc);
        const resumedArchState: RunState = {
          ...activeBossBattle,
          floor: testFloor,
          dungeon: { ...activeBossBattle.dungeon, encounters: [], eliteTrials: [] },
          battle: {
            ...activeBossBattle.battle!,
            isBoss: true,
            encounterId: 'synthetic_boss_resume',
            bossState: {
              archetypeId: arch.archetypeId,
              bossUid: activeBossBattle.battle!.enemies[0]!.uid,
              phase: 1,
              maxPhases: arch.maxPhases,
              phaseThresholdsBp: [...arch.phaseThresholdsBp],
              turnsSinceCharge: 0,
              summonCount: 0,
              charge: null,
            },
          },
        };
        const resumedSpecs = collectFloorPrewarmCreatureSpecs(resumedArchState, null, CONTENT_PACK);
        const resumedKeys = new Set(
          resumedSpecs.map((s) => `${s.speciesId}|${s.facing}|${s.isBoss ? 1 : 0}`),
        );
        for (const summonId of expectedSummons) {
          expect(
            resumedKeys.has(`${summonId}|left|0`),
            `mid-battle bossState.archetypeId=${arch.archetypeId} (F${testFloor}) must prewarm summon ${summonId}`,
          ).toBe(true);
        }
      }
    }
    expect(verifiedSummonCount).toBeGreaterThanOrEqual(4);

    // 4. Regression check: clearing railSpriteCache + resetting prewarmedFloorTag on same-seed F1 restart repopulates cache
    installStubCanvasDom();
    const scene = new ExploreScene() as unknown as PrewarmSceneAccess;
    scene.stageCtx = createNoopCanvas2DContext();
    try {
      const first = runPrewarmForState(scene, baseF1);
      expect(first.railKeys.size).toBeGreaterThan(0);
      // Simulate same-seed restart path clearing railSpriteCache + prewarmedFloorTag then prewarming again
      scene.railSpriteCache.clear();
      scene.prewarmedFloorTag = '';
      scene.prewarmFloorAssets();
      expect(scene.railSpriteCache.size).toBe(first.railKeys.size);
    } finally {
      scene.dispose();
    }
  });

  it('[R64-3] stays strictly synced with every phaseTransitions[].shiftElementTo archetype in BOSS_ARCHETYPE_REGISTRY across explore-floor and mid-battle resume prewarm (bounded < 32)', () => {
    installStubCanvasDom();
    const scene = new ExploreScene() as unknown as PrewarmSceneAccess;
    scene.stageCtx = createNoopCanvas2DContext();
    try {
      const baseF1 = descendToFloor(20261210, 1, { eliteTrialMode: false });
      const baseEnc = baseF1.dungeon.encounters[0]!;
      const registeredSpecs = Object.values(BOSS_ARCHETYPE_REGISTRY).filter(
        (spec): spec is NonNullable<typeof spec> => spec !== undefined,
      );
      expect(registeredSpecs.length).toBeGreaterThanOrEqual(4);

      let verifiedShiftCount = 0;
      for (const arch of registeredSpecs) {
        const expectedShifts = arch.phaseTransitions
          .map((tr) => tr.shiftElementTo)
          .filter((el): el is NonNullable<typeof el> => typeof el === 'string' && el.trim().length > 0);
        if (expectedShifts.length === 0) {
          continue;
        }
        const testFloors =
          arch.minFloor !== undefined ? [arch.minFloor, arch.minFloor + 1] : [arch.floor];

        for (const testFloor of testFloors) {
          // 1. Explore-floor boss node lookup by leadSpeciesId
          for (const leadSpeciesId of arch.leadSpeciesIds) {
            const floorBossState: RunState = {
              ...baseF1,
              floor: testFloor,
              battle: null,
              dungeon: {
                ...baseF1.dungeon,
                encounters: [
                  {
                    ...baseEnc,
                    id: `boss_${arch.archetypeId}`,
                    speciesId: leadSpeciesId,
                    tier: 'boss',
                    resolved: false,
                  },
                ],
                eliteTrials: [],
              },
            };
            const { specs, railKeys } = runPrewarmForState(scene, floorBossState);
            expect(specs.length).toBeLessThan(32);
            expect(railKeys.size).toBeLessThanOrEqual(32);
            const elementKeys = new Set(
              specs.map((s) => `${s.speciesId}|${s.element}|${s.facing}|${s.isBoss ? 1 : 0}`),
            );
            for (const shiftedEl of expectedShifts) {
              expect(
                elementKeys.has(`${leadSpeciesId}|${shiftedEl}|left|1`),
                `archetype ${arch.archetypeId} (lead=${leadSpeciesId}, F${testFloor}) must prewarm shifted element ${shiftedEl}`,
              ).toBe(true);
              expect(
                railKeys.has(makeRailKey(leadSpeciesId, 'left', shiftedEl)),
                `archetype ${arch.archetypeId} (lead=${leadSpeciesId}, F${testFloor}) must cache rail badge for shifted element ${shiftedEl}`,
              ).toBe(true);
              verifiedShiftCount += 1;
            }
          }

          // 2. Explore-floor boss node lookup by encounterId
          for (const encounterId of arch.encounterIds) {
            const encIdBossState: RunState = {
              ...baseF1,
              floor: testFloor,
              battle: null,
              dungeon: {
                ...baseF1.dungeon,
                encounters: [
                  {
                    ...baseEnc,
                    id: encounterId,
                    speciesId: 'seal_edict',
                    tier: 'boss',
                    resolved: false,
                  },
                ],
                eliteTrials: [],
              },
            };
            const specs = collectFloorPrewarmCreatureSpecs(encIdBossState, null, CONTENT_PACK);
            expect(specs.length).toBeLessThan(32);
            const elementKeys = new Set(
              specs.map((s) => `${s.speciesId}|${s.element}|${s.facing}|${s.isBoss ? 1 : 0}`),
            );
            for (const leadSpeciesId of arch.leadSpeciesIds) {
              for (const shiftedEl of expectedShifts) {
                expect(
                  elementKeys.has(`${leadSpeciesId}|${shiftedEl}|left|1`),
                  `archetype ${arch.archetypeId} (encounterId=${encounterId}, F${testFloor}) must prewarm ${leadSpeciesId} shifted element ${shiftedEl}`,
                ).toBe(true);
              }
            }
          }

          // 3. Mid-battle resume lookup by bossState.archetypeId
          const activeBossBattle = enterEncounterBattle(baseF1, baseEnc);
          const resumedArchState: RunState = {
            ...activeBossBattle,
            floor: testFloor,
            dungeon: { ...activeBossBattle.dungeon, encounters: [], eliteTrials: [] },
            battle: {
              ...activeBossBattle.battle!,
              isBoss: true,
              encounterId: 'synthetic_boss_shift_resume',
              bossState: {
                archetypeId: arch.archetypeId,
                bossUid: activeBossBattle.battle!.enemies[0]!.uid,
                phase: 1,
                maxPhases: arch.maxPhases,
                phaseThresholdsBp: [...arch.phaseThresholdsBp],
                turnsSinceCharge: 0,
                summonCount: 0,
                charge: null,
              },
            },
          };
          const resumedSpecs = collectFloorPrewarmCreatureSpecs(resumedArchState, null, CONTENT_PACK);
          expect(resumedSpecs.length).toBeLessThan(32);
          const resumedElementKeys = new Set(
            resumedSpecs.map((s) => `${s.speciesId}|${s.element}|${s.facing}|${s.isBoss ? 1 : 0}`),
          );
          for (const leadSpeciesId of arch.leadSpeciesIds) {
            for (const shiftedEl of expectedShifts) {
              expect(
                resumedElementKeys.has(`${leadSpeciesId}|${shiftedEl}|left|1`),
                `mid-battle bossState.archetypeId=${arch.archetypeId} (F${testFloor}) must prewarm ${leadSpeciesId} shifted element ${shiftedEl}`,
              ).toBe(true);
            }
          }
        }
      }
      // f3_kiln (fire on F3) + f5_warden_brazier (fire & earth on F5 & F6) => >= 5 verifications
      expect(verifiedShiftCount).toBeGreaterThanOrEqual(5);
    } finally {
      scene.dispose();
    }
  });
});
