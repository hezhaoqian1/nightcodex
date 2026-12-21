import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm, SPECIES_BY_ID } from '../src/data/index';
import type { SpeciesDef as DataSpeciesDef } from '../src/data/types';
import {
  getCachedAffixIds,
  getCachedPrimaryFoeStatusChips,
  resolveExploreClickAction,
  resolveExploreEmptyInteractWhisper,
} from '../src/scenes/exploreSceneHelpers';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type DungeonFloor,
  type EncounterNode,
  type RunState,
  type SimEvent,
  type SpeciesDef,
  type StarterCreatureSpec,
  type TileKind,
} from '../src/sim/index';
import {
  createExploreWhisperPriorityHold,
  createLiveViewModelSource,
  projectRunStateToViewModel,
  resolveSpeciesDisplayName,
  resolveVisualClanForSpecies,
} from '../src/ui/liveAdapter';

const WORKTREE_ROOT = path.resolve(__dirname, '..');

const STARTERS: readonly StarterCreatureSpec[] = [
  { speciesId: 'echo_eave' },
  { speciesId: 'seal_inscribe' },
  { speciesId: 'ember_candle' },
];

const DIRS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function enterFirstBattle(seed = 20261660): RunState {
  const base = createRun(seed, {
    starterParty: STARTERS,
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  const enc = base.dungeon.encounters.find((e) => !e.resolved);
  if (!enc) {
    throw new Error('Expected at least one unresolved encounter on Floor 1');
  }
  for (const d of DIRS) {
    const ax: number = enc.pos.x - d.dx;
    const ay: number = enc.pos.y - d.dy;
    const idx = ay * base.dungeon.width + ax;
    if (
      ax >= 0 &&
      ax < base.dungeon.width &&
      ay >= 0 &&
      ay < base.dungeon.height &&
      base.dungeon.tiles[idx] !== 'wall'
    ) {
      const positioned: RunState = {
        ...base,
        dungeon: { ...base.dungeon, playerPos: { x: ax, y: ay } },
      };
      const entered = step(positioned, { type: 'move', dir: d.dir }, CONTENT_PACK);
      if (entered.phase === 'battle' && entered.battle !== null) {
        return entered;
      }
    }
  }
  throw new Error('Could not enter battle on Floor 1');
}

function makeFloorGrid(
  seed: number,
  width: number,
  height: number,
  playerPos: { readonly x: number; readonly y: number },
  wallCoords: ReadonlyArray<readonly [number, number]> = [],
): RunState {
  const base = createRun(seed, {
    starterParty: STARTERS,
    maxFloors: 5,
    content: CONTENT_PACK,
    trapMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    floorThemeMode: true,
  });
  const total = width * height;
  const tiles = new Array<TileKind>(total).fill('floor');
  for (const [wx, wy] of wallCoords) {
    if (wx >= 0 && wx < width && wy >= 0 && wy < height) {
      tiles[wy * width + wx] = 'wall';
    }
  }
  const visible = new Array<boolean>(total).fill(true);
  const explored = new Array<boolean>(total).fill(true);
  const floor: DungeonFloor = {
    ...base.dungeon,
    width,
    height,
    tiles,
    visible,
    explored,
    playerPos,
    encounters: [],
    shrines: [],
    sanctuaries: [],
    vaults: [],
    altars: [],
    eliteTrials: [],
    traps: [],
    secretRooms: [],
  };
  return {
    ...base,
    tick: 15,
    stats: { ...base.stats, stepsTaken: 15 },
    dungeon: floor,
  };
}

function withCodexDiscovered(state: RunState, speciesIds: readonly string[]): RunState {
  const entries = { ...state.codex.entries };
  for (const id of speciesIds) {
    entries[id] = {
      speciesId: id,
      seenCount: 1,
      pactedCount: 0,
      discoveredAffixes: [],
    };
  }
  return {
    ...state,
    codex: {
      ...state.codex,
      entries,
    },
  };
}

describe('[R166-2-liveAdapter][P1] Custom ContentPack isolation from global mutable SPECIES_BY_ID', () => {
  it('never leaks mutated global SPECIES_BY_ID entries into custom immutable ContentPack battle whispers or helpers', () => {
    const baseBattle = enterFirstBattle(20261661);
    const allyActive = baseBattle.party.members[0]!;
    const baseSaltData = SPECIES_BY_ID.get('corrode_salt')!;
    const baseSaltPack = CONTENT_PACK.species.find((s) => s.id === 'corrode_salt')!;
    const baseEchoPack = CONTENT_PACK.species.find((s) => s.id === 'echo_eave')!;

    // Custom immutable ContentPack that defines only echo_eave and custom_renamed_salt, omitting
    // 'r166_unlisted_beast' and 'corrode_salt' (so fallback paths are exercised).
    const customEcho: SpeciesDef = Object.freeze({
      ...baseEchoPack,
      name: '青檐孤兽',
    });
    const customImmutablePack: ContentPack = Object.freeze({
      ...CONTENT_PACK,
      species: Object.freeze([customEcho]),
    });

    const mutableGlobalMap = SPECIES_BY_ID as Map<string, DataSpeciesDef>;
    const speciesMapReadonly = Object.isFrozen(SPECIES_BY_ID);
    const origSalt = mutableGlobalMap.get('corrode_salt');
    const poisonId = 'r166_unlisted_beast';
    const poisonDataEntry: DataSpeciesDef = {
      ...baseSaltData,
      id: poisonId,
      name: '污染幽兽',
      clan: 'ember',
      element: 'fire',
    };
    const tamperedSaltEntry: DataSpeciesDef = {
      ...baseSaltData,
      name: '篡改盐兽',
      clan: 'ember',
      element: 'fire',
    };

    try {
      if (speciesMapReadonly) {
        expect(() => mutableGlobalMap.set(poisonId, poisonDataEntry)).toThrow(TypeError);
        expect(() => mutableGlobalMap.set('corrode_salt', tamperedSaltEntry)).toThrow(TypeError);
        expect(() => Map.prototype.set.call(SPECIES_BY_ID, poisonId, poisonDataEntry)).toThrow(
          TypeError,
        );
      } else {
        mutableGlobalMap.set(poisonId, poisonDataEntry);
        mutableGlobalMap.set('corrode_salt', tamperedSaltEntry);
      }

      const unlistedFoe: CreatureInstance = {
        ...baseBattle.battle!.enemies[0]!,
        uid: 'foe_r166_unlisted',
        speciesId: poisonId,
      };
      const saltFoe: CreatureInstance = {
        ...baseBattle.battle!.enemies[0]!,
        uid: 'foe_r166_salt',
        speciesId: 'corrode_salt',
      };

      // 1. resolveBattleUnitSpeciesLabelSafe via status_damage & attack_resolved on unlisted species
      const unlistedStatusVm = projectRunStateToViewModel(
        {
          ...baseBattle,
          tick: 201,
          battle: { ...baseBattle.battle!, enemies: [unlistedFoe] },
          lastEvents: [
            {
              type: 'status_damage',
              targetUid: unlistedFoe.uid,
              statusId: 'corrode',
              stacks: 2,
              damage: 6,
              blockedByShield: 0,
              remainingHp: 30,
            },
          ],
        },
        { content: customImmutablePack },
      );
      expect(unlistedStatusVm.latestEventLine).not.toContain('污染幽兽');
      expect(unlistedStatusVm.latestEventLine).toBe('#201 蚀渊侵蚀发作（2 层）· 持续损血 6');

      const unlistedAtkVm = projectRunStateToViewModel(
        {
          ...baseBattle,
          tick: 202,
          battle: { ...baseBattle.battle!, enemies: [unlistedFoe] },
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: allyActive.uid,
              targetUid: unlistedFoe.uid,
              skillId: 'echo_discharge',
              damage: 0,
              blockedByShield: 3,
              relation: 'neutral',
              isCrit: false,
            },
          ],
        },
        { content: customImmutablePack },
      );
      expect(unlistedAtkVm.latestEventLine).not.toContain('污染幽兽');
      expect(unlistedAtkVm.latestEventLine).toContain('我方「青檐孤兽」');

      // 2. Tampered built-in entry in global SPECIES_BY_ID must NOT contaminate fallback name
      const saltStatusVm = projectRunStateToViewModel(
        {
          ...baseBattle,
          tick: 203,
          battle: { ...baseBattle.battle!, enemies: [saltFoe] },
          lastEvents: [
            {
              type: 'status_damage',
              targetUid: saltFoe.uid,
              statusId: 'corrode',
              stacks: 3,
              damage: 7,
              blockedByShield: 0,
              remainingHp: 40,
            },
          ],
        },
        { content: customImmutablePack },
      );
      expect(saltStatusVm.latestEventLine).not.toContain('篡改盐兽');
      expect(saltStatusVm.latestEventLine).toBe('#203 敌兽「盐蚀兽」蚀渊侵蚀发作（3 层）· 持续损血 7');

      // 3. Companion suffix & enemy killer attribution (resolveSafeWhisperEnemyName) must NOT leak
      const companionVm = projectRunStateToViewModel(
        {
          ...baseBattle,
          tick: 204,
          battle: { ...baseBattle.battle!, enemies: [saltFoe, unlistedFoe] },
          lastEvents: [
            {
              type: 'encounter_triggered',
              encounterId: 'enc_r166_pair',
              speciesId: 'corrode_salt',
              tier: 'common',
              initiatedBy: 'player',
            },
          ],
        },
        { content: customImmutablePack },
      );
      expect(companionVm.latestEventLine).not.toContain('污染幽兽');
      expect(companionVm.latestEventLine).not.toContain('篡改盐兽');

      // 4. Terminal gameover enemy name attribution (resolveBattleEnemyName) must NOT leak
      const gameoverVm = projectRunStateToViewModel(
        {
          ...baseBattle,
          phase: 'gameover',
          tick: 205,
          battle: null,
          lastEvents: [
            { type: 'phase_changed', from: 'battle', to: 'gameover' },
          ],
        },
        {
          content: customImmutablePack,
          lastBattleEnemies: [unlistedFoe],
        },
      );
      expect(gameoverVm.settlement?.deathCauseName ?? '').not.toContain('污染幽兽');

      // 5. Direct exported helpers must also remain immune to SPECIES_BY_ID mutation
      expect(resolveSpeciesDisplayName(poisonId, customImmutablePack)).not.toBe('污染幽兽');
      expect(resolveSpeciesDisplayName('corrode_salt', customImmutablePack)).toBe('盐蚀兽');
      expect(resolveVisualClanForSpecies(poisonId, customImmutablePack)).not.toEqual({
        clan: 'ember',
        element: 'fire',
      });
      expect(resolveVisualClanForSpecies('corrode_salt', customImmutablePack)).toEqual({
        clan: baseSaltPack.clan,
        element: baseSaltPack.element,
      });

      // 6. Deleting built-in from SPECIES_BY_ID still preserves frozen built-in fallback
      if (speciesMapReadonly) {
        expect(() => mutableGlobalMap.delete('corrode_salt')).toThrow(TypeError);
      } else {
        mutableGlobalMap.delete('corrode_salt');
      }
      const deletedFallbackVm = projectRunStateToViewModel(
        {
          ...baseBattle,
          tick: 206,
          battle: { ...baseBattle.battle!, enemies: [saltFoe] },
          lastEvents: [
            {
              type: 'status_damage',
              targetUid: saltFoe.uid,
              statusId: 'corrode',
              stacks: 2,
              damage: 5,
              blockedByShield: 0,
              remainingHp: 35,
            },
          ],
        },
        { content: customImmutablePack },
      );
      expect(deletedFallbackVm.latestEventLine).toBe(
        '#206 敌兽「盐蚀兽」蚀渊侵蚀发作（2 层）· 持续损血 5',
      );
    } finally {
      if (!speciesMapReadonly) {
        mutableGlobalMap.delete(poisonId);
        if (origSalt !== undefined) {
          mutableGlobalMap.set('corrode_salt', origSalt);
        }
      }
    }
  });
});

describe('[R166-5][P1] Single-source BFS distance map prevents 64x32 x 256-event single-step DoS without cross-call staleness', () => {
  function buildDense64x32Scenario(): {
    readonly base: RunState;
    readonly holdSeedState: RunState;
    readonly encounters: readonly EncounterNode[];
    readonly moveEvents: readonly SimEvent[];
  } {
    // 64x32 dungeon (2048 cells) split vertically by a stone wall at x = 58 from y = 0..31.
    // Player sits at (2, 16). All 256 chasing encounters move across x = 60..63, y = 2..29:
    // every target has boxArea <= 62 * 30 = 1860 <= 2048 (passes WALL_BFS_BOX_CAPACITY) and is
    // wall-separated behind x = 58, forcing the old per-query BFS to flood ~1,600 walkable cells
    // up to 1,024 times per step across formatLatestWhisper + hasUrgentVisibleChaseAlert + syncExploreChaserSnapshot!
    const walls: Array<readonly [number, number]> = [];
    for (let y = 0; y < 32; y += 1) {
      walls.push([58, y]);
    }
    const base = withCodexDiscovered(
      makeFloorGrid(20261665, 64, 32, { x: 2, y: 16 }, walls),
      ['seal_inscribe', 'corrode_moss'],
    );
    const encounters: EncounterNode[] = [];
    const moveEvents: SimEvent[] = [
      { type: 'moved', dir: 'right', from: { x: 1, y: 16 }, to: { x: 2, y: 16 }, floor: 1 },
    ];
    for (let i = 0; i < 255; i += 1) {
      const ex = 60 + (i % 4);
      const ey = 2 + (Math.floor(i / 4) % 28);
      const id = `enc_r166_dos_${i}`;
      encounters.push({
        id,
        speciesId: i % 2 === 0 ? 'seal_inscribe' : 'corrode_moss',
        tier: i === 0 ? 'elite' : 'common',
        pos: { x: ex, y: ey },
        aiState: 'chasing',
        aggroRadius: 8,
        resolved: false,
      });
      moveEvents.push({
        type: 'encounter_moved',
        encounterId: id,
        from: { x: Math.min(63, ex + 1), y: ey },
        to: { x: ex, y: ey },
        aiState: 'chasing',
      });
    }
    encounters.push({
      id: 'enc_r166_dos_255',
      speciesId: 'corrode_moss',
      tier: 'common',
      pos: { x: 63, y: 29 },
      aiState: 'chasing',
      aggroRadius: 8,
      resolved: false,
    });
    const holdSeedState: RunState = {
      ...base,
      tick: 14,
      stats: { ...base.stats, stepsTaken: 14 },
      dungeon: { ...base.dungeon, encounters },
      lastEvents: [
        {
          type: 'trap_triggered',
          trapId: 'trap_r166_seed',
          kind: 'spike_plate',
          pos: { x: 2, y: 16 },
          actorUid: base.party.members[0]!.uid,
          damage: 5,
          chargeGained: 0,
          hostilityDelta: 0,
        },
      ],
    };
    return { base, holdSeedState, encounters, moveEvents };
  }

  it('completes 64x32 single-step projection + chase alert + snapshot sync with 256 events + 256 encounters in < 10ms (aim < 5ms)', () => {
    const { base, holdSeedState, encounters, moveEvents } = buildDense64x32Scenario();

    // Warm up JIT once on a small state so compilation noise does not distort the step measurement
    projectRunStateToViewModel(base, { content: CONTENT_PACK });

    // Exercise live source (runs projectWithIndex -> formatLatestWhisper -> hasUrgentVisibleChaseAlert -> syncExploreChaserSnapshot)
    // Measure 3 fresh held steps (re-seeding the 2-step hold per fresh source so ALL 3 phases run on every measurement)
    const samplesMs: number[] = [];
    for (let stepIdx = 0; stepIdx < 3; stepIdx += 1) {
      let currentState: RunState = holdSeedState;
      const source = createLiveViewModelSource(() => currentState, { content: CONTENT_PACK });
      const seedVm = source.getSnapshot();
      expect(seedVm.latestEventLine).toContain('踏中断刃石板');

      const tick = 15;
      currentState = {
        ...base,
        tick,
        stats: { ...base.stats, stepsTaken: tick },
        dungeon: {
          ...base.dungeon,
          encounters,
        },
        lastEvents: moveEvents,
      };
      const t0 = performance.now();
      const vm = source.getSnapshot();
      const dt = performance.now() - t0;
      samplesMs.push(dt);
      // All 256 encounters are wall-separated behind x=58, so held trap whisper stays intact!
      expect(vm.latestEventLine).toContain('踏中断刃石板');
      expect(vm.latestEventLine).not.toContain('逼近');
    }
    const sorted = [...samplesMs].sort((a, b) => a - b);
    const medianMs = sorted[1]!;
    expect(medianMs, `64x32 x 256 events+encounters median step took ${medianMs.toFixed(2)}ms`).toBeLessThan(10);

    // Also verify standalone projectRunStateToViewModel + holdTracker.resolve stays < 10ms
    const hold = createExploreWhisperPriorityHold();
    const seedLine = projectRunStateToViewModel(holdSeedState, { content: CONTENT_PACK }).latestEventLine ?? null;
    expect(hold.resolve(holdSeedState, seedLine)).toBe(seedLine);

    const standaloneState: RunState = {
      ...base,
      tick: 15,
      stats: { ...base.stats, stepsTaken: 15 },
      dungeon: { ...base.dungeon, encounters },
      lastEvents: moveEvents,
    };
    const tStandalone0 = performance.now();
    const standaloneVm = projectRunStateToViewModel(standaloneState, { content: CONTENT_PACK });
    const standaloneHoldLine = hold.resolve(standaloneState, standaloneVm.latestEventLine ?? null);
    const standaloneMs = performance.now() - tStandalone0;
    expect(standaloneVm.latestEventLine).toBe('#15 向东行至 (2, 16)');
    expect(standaloneHoldLine).toBe(seedLine);
    expect(standaloneMs, `standalone 64x32 x 256 took ${standaloneMs.toFixed(2)}ms`).toBeLessThan(10);
  });

  it('never serves stale BFS distances across calls when dungeon.tiles is mutated in-place', () => {
    const base = withCodexDiscovered(
      makeFloorGrid(20261666, 20, 12, { x: 4, y: 6 }),
      ['seal_inscribe'],
    );
    const mutableTiles = [...base.dungeon.tiles];
    const enc: EncounterNode = {
      id: 'enc_r166_mut_wall',
      speciesId: 'seal_inscribe',
      tier: 'elite',
      pos: { x: 10, y: 6 },
      aiState: 'chasing',
      aggroRadius: 8,
      resolved: false,
    };
    const moveEv: SimEvent = {
      type: 'encounter_moved',
      encounterId: enc.id,
      from: { x: 11, y: 6 },
      to: { x: 10, y: 6 },
      aiState: 'chasing',
    };

    let currentState: RunState = {
      ...base,
      tick: 30,
      stats: { ...base.stats, stepsTaken: 30 },
      dungeon: {
        ...base.dungeon,
        tiles: mutableTiles,
        encounters: [enc],
      },
      lastEvents: [moveEv],
    };
    const source = createLiveViewModelSource(() => currentState, { content: CONTENT_PACK });

    // Call 1: open floor -> reachable at walkDist = 6
    const vmOpen = source.getSnapshot();
    expect(vmOpen.latestEventLine).toBe('#30 精锐·铭印兽 自东侧逼近 · 距 6 格');

    // Mutate exact same mutableTiles array IN-PLACE to insert a solid stone wall at x = 7
    for (let y = 0; y < 12; y += 1) {
      mutableTiles[y * 20 + 7] = 'wall';
    }
    currentState = {
      ...currentState,
      tick: 31,
      stats: { ...currentState.stats, stepsTaken: 31 },
    };
    const vmWalled = source.getSnapshot();
    expect(vmWalled.latestEventLine).toBeNull();
    expect(projectRunStateToViewModel(currentState, { content: CONTENT_PACK }).latestEventLine).toBeNull();

    // Mutate exact same mutableTiles array IN-PLACE to open a doorway at (7, 6)
    mutableTiles[6 * 20 + 7] = 'floor';
    currentState = {
      ...currentState,
      tick: 32,
      stats: { ...currentState.stats, stepsTaken: 32 },
    };
    const vmDoorway = source.getSnapshot();
    expect(vmDoorway.latestEventLine).toBe('#32 精锐·铭印兽 自东侧逼近 · 距 6 格');
  });

  it('preserves exact pillar detour distance (+2), blocks >+2 detours, preserves 60x60 boxArea > 2048 fail-closed, and handles re-entrant tiles Proxy', () => {
    // 1. 1-tile pillar detour at (6, 5) between player (5, 5) and foe (7, 5): walkDist = 4 (directDist 2 + 2)
    const pillarBase = withCodexDiscovered(
      makeFloorGrid(20261667, 16, 12, { x: 5, y: 5 }, [[6, 5]]),
      ['seal_inscribe', 'corrode_moss'],
    );
    const encPillar: EncounterNode = {
      id: 'enc_r166_pillar',
      speciesId: 'seal_inscribe',
      tier: 'elite',
      pos: { x: 7, y: 5 },
      aiState: 'chasing',
      aggroRadius: 5,
      resolved: false,
    };
    const encBlocked: EncounterNode = {
      id: 'enc_r166_detour_far',
      speciesId: 'corrode_moss',
      tier: 'common',
      pos: { x: 7, y: 8 },
      aiState: 'chasing',
      aggroRadius: 5,
      resolved: false,
    };
    // Add walls (6,6)..(6,11) so (7,8) requires walking around (6,4) -> walkDist = 7 > directDist 5 + 2? No:
    // (5,5)->(5,4)->(6,4)->(7,4)->(7,5)->(7,6)->(7,7)->(7,8) = 7 == 5+2; place encBlocked at (7,9) or wall (7,6)
    // Wait: wall at (6,6)..(6,11) + encBlocked at (7,6) with wall at (7,5) would block pillar! Instead put encBlocked at (3,7) behind x=4 walls!
    const mixedTiles = [...pillarBase.dungeon.tiles];
    for (let wy = 4; wy <= 10; wy += 1) {
      mixedTiles[wy * 16 + 4] = 'wall';
    }
    const encBlockedWest: EncounterNode = {
      ...encBlocked,
      pos: { x: 3, y: 7 },
    };

    const mixedVm = projectRunStateToViewModel(
      {
        ...pillarBase,
        tick: 40,
        dungeon: {
          ...pillarBase.dungeon,
          tiles: mixedTiles,
          encounters: [encPillar, encBlockedWest],
        },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: encBlockedWest.id,
            from: { x: 2, y: 7 },
            to: { x: 3, y: 7 },
            aiState: 'chasing',
          },
          {
            type: 'encounter_moved',
            encounterId: encPillar.id,
            from: { x: 8, y: 5 },
            to: { x: 7, y: 5 },
            aiState: 'chasing',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(mixedVm.latestEventLine).toBe('#40 精锐·铭印兽 自东侧逼近 · 距 4 格');
    expect(mixedVm.latestEventLine).not.toContain('股追兵');

    // 2. 60x60 (3600 cells <= 4096) with boxArea = 52*52 = 2704 > 2048 MUST STILL fail closed!
    const base60 = withCodexDiscovered(
      makeFloorGrid(20261668, 60, 60, { x: 1, y: 1 }),
      ['corrode_moss'],
    );
    const enc60: EncounterNode = {
      id: 'enc_r166_60x60',
      speciesId: 'corrode_moss',
      tier: 'common',
      pos: { x: 50, y: 50 },
      aiState: 'chasing',
      aggroRadius: 8,
      resolved: false,
    };
    const vm60 = projectRunStateToViewModel(
      {
        ...base60,
        tick: 41,
        dungeon: { ...base60.dungeon, encounters: [enc60] },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: enc60.id,
            from: { x: 51, y: 50 },
            to: { x: 50, y: 50 },
            aiState: 'chasing',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(vm60.latestEventLine).toBeNull();

    // 3. Re-entrant tiles Proxy during single-source BFS must not throw or poison subsequent calls
    const reentBase = withCodexDiscovered(
      makeFloorGrid(20261669, 14, 14, { x: 5, y: 5 }),
      ['seal_inscribe'],
    );
    const reentEnc: EncounterNode = {
      id: 'enc_r166_reent',
      speciesId: 'seal_inscribe',
      tier: 'elite',
      pos: { x: 8, y: 5 },
      aiState: 'chasing',
      aggroRadius: 6,
      resolved: false,
    };
    const reentEv: SimEvent = {
      type: 'encounter_moved',
      encounterId: reentEnc.id,
      from: { x: 9, y: 5 },
      to: { x: 8, y: 5 },
      aiState: 'chasing',
    };
    let nestedRef: RunState | null = null;
    const reentTiles = new Proxy(reentBase.dungeon.tiles.slice(), {
      get(target, prop, receiver) {
        if (prop === String(5 * 14 + 6) && nestedRef !== null) {
          const inner = nestedRef;
          nestedRef = null;
          projectRunStateToViewModel(inner, { content: CONTENT_PACK });
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const reentState: RunState = {
      ...reentBase,
      tick: 42,
      dungeon: { ...reentBase.dungeon, tiles: reentTiles, encounters: [reentEnc] },
      lastEvents: [reentEv],
    };
    nestedRef = reentState;
    expect(() => projectRunStateToViewModel(reentState, { content: CONTENT_PACK })).not.toThrow();

    const postReentVm = projectRunStateToViewModel(
      {
        ...reentBase,
        tick: 43,
        dungeon: { ...reentBase.dungeon, encounters: [reentEnc] },
        lastEvents: [reentEv],
      },
      { content: CONTENT_PACK },
    );
    expect(postReentVm.latestEventLine).toBe('#43 精锐·铭印兽 自东侧逼近 · 距 3 格');
  });
});

describe('[R166-6][P2] Guarded battle foe property reads prevent ViewModel collapse on throwing getters', () => {
  it('preserves phase=battle, party, and battle ViewModel when an enemy unit has a throwing hp or row getter', () => {
    const baseBattle = enterFirstBattle(20261662);
    const validFoe: CreatureInstance = {
      ...baseBattle.battle!.enemies[0]!,
      uid: 'foe_r166_valid',
      speciesId: 'corrode_salt',
      hp: 45,
      maxHp: 60,
      row: 'front',
    };

    const throwingHpFoe = Object.defineProperty(
      {
        ...validFoe,
        uid: 'foe_r166_throw_hp',
        speciesId: 'ember_kiln',
        row: 'back' as const,
      },
      'hp',
      {
        enumerable: true,
        configurable: true,
        get(): number {
          throw new Error('BOOM_FOE_HP');
        },
      },
    ) as unknown as CreatureInstance;

    const throwingRowFoe = Object.defineProperty(
      {
        ...validFoe,
        uid: 'foe_r166_throw_row',
        speciesId: 'ember_kiln',
        hp: 38,
        maxHp: 50,
      },
      'row',
      {
        enumerable: true,
        configurable: true,
        get(): 'front' | 'back' {
          throw new Error('BOOM_FOE_ROW');
        },
      },
    ) as unknown as CreatureInstance;

    // 1. Throwing foe.hp alongside valid foe (selectedTargetIndex targeting the throwing foe too!)
    const vmThrowHp = projectRunStateToViewModel(
      {
        ...baseBattle,
        tick: 301,
        battle: {
          ...baseBattle.battle!,
          enemies: [validFoe, throwingHpFoe],
        },
      },
      { content: CONTENT_PACK, selectedTargetIndex: 1 },
    );
    expect(vmThrowHp.phase).toBe('battle');
    expect(vmThrowHp.party.length).toBe(baseBattle.party.members.length);
    expect(vmThrowHp.battle).not.toBeNull();
    expect(vmThrowHp.battle!.foes.length).toBe(2);

    // 2. Throwing foe.row alongside valid foe (while foe.hp > 0 so living enemy loops touch foe.row!)
    const vmThrowRow = projectRunStateToViewModel(
      {
        ...baseBattle,
        tick: 302,
        battle: {
          ...baseBattle.battle!,
          enemies: [validFoe, throwingRowFoe],
        },
      },
      { content: CONTENT_PACK, selectedTargetIndex: 1 },
    );
    expect(vmThrowRow.phase).toBe('battle');
    expect(vmThrowRow.party.length).toBe(baseBattle.party.members.length);
    expect(vmThrowRow.battle).not.toBeNull();
    expect(vmThrowRow.battle!.foes.length).toBe(2);

    // 3. Throwing brokenFoe.hp inside isEotDotThinShieldBreak (shield_broken + status_damage)
    const vmThrowBreakHp = projectRunStateToViewModel(
      {
        ...baseBattle,
        tick: 303,
        battle: {
          ...baseBattle.battle!,
          enemies: [validFoe, throwingHpFoe],
        },
        lastEvents: [
          {
            type: 'status_damage',
            targetUid: 'foe_r166_throw_hp',
            statusId: 'corrode',
            stacks: 2,
            damage: 0,
            blockedByShield: 2,
            remainingHp: 30,
          },
          {
            type: 'shield_broken',
            targetUid: 'foe_r166_throw_hp',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(vmThrowBreakHp.phase).toBe('battle');
    expect(vmThrowBreakHp.party.length).toBe(baseBattle.party.members.length);
    expect(vmThrowBreakHp.battle).not.toBeNull();

    // 4. Sole enemy having throwing hp getter still keeps phase='battle' & full party
    const vmSoleThrowHp = projectRunStateToViewModel(
      {
        ...baseBattle,
        tick: 304,
        battle: {
          ...baseBattle.battle!,
          enemies: [throwingHpFoe],
        },
      },
      { content: CONTENT_PACK, selectedTargetIndex: 0 },
    );
    expect(vmSoleThrowHp.phase).toBe('battle');
    expect(vmSoleThrowHp.party.length).toBe(baseBattle.party.members.length);
    expect(vmSoleThrowHp.battle).not.toBeNull();

    // 5. Sole enemy having throwing row getter still keeps phase='battle' & full party
    const vmSoleThrowRow = projectRunStateToViewModel(
      {
        ...baseBattle,
        tick: 305,
        battle: {
          ...baseBattle.battle!,
          enemies: [throwingRowFoe],
        },
      },
      { content: CONTENT_PACK, selectedTargetIndex: 0 },
    );
    expect(vmSoleThrowRow.phase).toBe('battle');
    expect(vmSoleThrowRow.party.length).toBe(baseBattle.party.members.length);
    expect(vmSoleThrowRow.battle).not.toBeNull();
  });

  it('[0209685c R1 P1-1/P1-2/P2-1] preserves full party & battle/gameover VM under default-target throwing foe getters, boss/advantage_hits rawPactTarget getters, and flipping gameover speciesId', () => {
    const baseBattle = enterFirstBattle(20261662);
    const foe0 = baseBattle.battle!.enemies[0]!;
    const foe1: CreatureInstance = {
      ...foe0,
      uid: 'foe_r166_aud_second',
      row: 'back',
      hp: Math.max(10, foe0.hp),
    };
    const expectedPartyLen = baseBattle.party.members.length;
    expect(expectedPartyLen).toBe(3);

    const withThrowingProp = (base: CreatureInstance, prop: string): CreatureInstance => {
      const clone: Record<string, unknown> = { ...base };
      Object.defineProperty(clone, prop, {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error(`boom-${prop}`);
        },
      });
      return clone as unknown as CreatureInstance;
    };

    // [P1-1] Default-target (no selectedTargetIndex) throwing foe.row (dual & sole enemy) must keep all 3 party members
    const vmDefRow = projectRunStateToViewModel(
      {
        ...baseBattle,
        tick: 401,
        battle: {
          ...baseBattle.battle!,
          enemies: [withThrowingProp(foe0, 'row'), foe1],
        },
      },
      { content: CONTENT_PACK },
    );
    expect(vmDefRow.phase).toBe('battle');
    expect(vmDefRow.battle).not.toBeNull();
    expect(vmDefRow.party.length).toBe(expectedPartyLen);

    const vmSoleDefRow = projectRunStateToViewModel(
      {
        ...baseBattle,
        tick: 402,
        battle: {
          ...baseBattle.battle!,
          enemies: [withThrowingProp(foe0, 'row')],
        },
      },
      { content: CONTENT_PACK },
    );
    expect(vmSoleDefRow.phase).toBe('battle');
    expect(vmSoleDefRow.battle).not.toBeNull();
    expect(vmSoleDefRow.party.length).toBe(expectedPartyLen);

    // [P1-1] Throwing element, shield, def, uid, speciesId, clan on selected enemy (sel=1) must keep full party & battle VM
    for (const prop of ['element', 'shield', 'def', 'uid', 'speciesId', 'clan'] as const) {
      const vmProp = projectRunStateToViewModel(
        {
          ...baseBattle,
          tick: 410,
          battle: {
            ...baseBattle.battle!,
            enemies: [foe0, withThrowingProp(foe1, prop)],
          },
        },
        { content: CONTENT_PACK, selectedTargetIndex: 1 },
      );
      expect(vmProp.phase, `sel=1 throwing ${prop} phase`).toBe('battle');
      expect(vmProp.battle, `sel=1 throwing ${prop} battle`).not.toBeNull();
      expect(vmProp.party.length, `sel=1 throwing ${prop} partyLen`).toBe(expectedPartyLen);
    }

    // [P1-2] advantage_hits bond condition with throwing foe.element on default target (sel=0)
    const vmAdvHits = projectRunStateToViewModel(
      {
        ...baseBattle,
        tick: 420,
        battle: {
          ...baseBattle.battle!,
          enemies: [withThrowingProp(foe0, 'element')],
          pactFactors: {
            ...baseBattle.battle!.pactFactors,
            bondCondition: { kind: 'advantage_hits', value: 2 },
            conditionMet: false,
          },
        },
      },
      { content: CONTENT_PACK, selectedTargetIndex: 0 },
    );
    expect(vmAdvHits.phase).toBe('battle');
    expect(vmAdvHits.battle).not.toBeNull();
    expect(vmAdvHits.party.length).toBe(expectedPartyLen);

    // [P1-1 & P1-2] Boss battle with throwing boss.row and boss.uid (default target)
    for (const bossProp of ['row', 'uid'] as const) {
      const vmBoss = projectRunStateToViewModel(
        {
          ...baseBattle,
          tick: 430,
          battle: {
            ...baseBattle.battle!,
            isBoss: true,
            enemies: [withThrowingProp(foe0, bossProp)],
            bossState: {
              archetypeId: 'f3_corrode_kiln',
              bossUid: foe0.uid,
              phase: 1,
              maxPhases: 2,
              charge: null,
              turnsSinceCharge: 0,
              summonCount: 0,
              elementShiftIndex: 0,
              interruptedCount: 0,
              ultimatesUnleashed: 0,
            } as unknown as NonNullable<RunState['battle']>['bossState'],
          },
        },
        { content: CONTENT_PACK },
      );
      expect(vmBoss.phase, `boss throwing ${bossProp} phase`).toBe('battle');
      expect(vmBoss.battle, `boss throwing ${bossProp} battle`).not.toBeNull();
      expect(vmBoss.party.length, `boss throwing ${bossProp} partyLen`).toBe(expectedPartyLen);
    }

    // [P2-1 & R2-P2-2] gameover with stats.deathCause='corrode' and flipping enemy.speciesId getter
    // MUST actually invoke resolveKnownBattleEnemyName with single-read spReadCount === 1!
    let spReadCount = 0;
    const flippingEnemy: Record<string, unknown> = { ...foe0 };
    Object.defineProperty(flippingEnemy, 'speciesId', {
      enumerable: true,
      configurable: true,
      get() {
        spReadCount += 1;
        if (spReadCount === 1) {
          return 'corrode_moss';
        }
        throw new Error('boom-speciesId-read-2');
      },
    });
    const vmGameover = projectRunStateToViewModel(
      {
        ...baseBattle,
        phase: 'gameover',
        tick: 440,
        battle: null,
        stats: {
          ...baseBattle.stats,
          deathCause: 'corrode',
        },
        lastEvents: [
          {
            type: 'status_damage',
            targetUid: baseBattle.party.members[0]!.uid,
            statusId: 'corrode',
            stacks: 2,
            damage: 20,
            blockedByShield: 0,
            remainingHp: 0,
          },
          {
            type: 'unit_fainted',
            uid: baseBattle.party.members[0]!.uid,
            side: 'player',
          },
        ],
      },
      {
        content: CONTENT_PACK,
        lastBattleEnemies: [flippingEnemy as unknown as CreatureInstance],
      },
    );
    expect(vmGameover.phase).toBe('gameover');
    expect(vmGameover.settlement).not.toBeNull();
    expect(vmGameover.party.length).toBe(expectedPartyLen);
    expect(spReadCount).toBe(1);
    expect(vmGameover.settlement?.deathCauseName).toContain('苔蚀兽');

    // [R2-P2-1] Shared battle enemy snapshot preserves turnCache.activeSkillSims cache hits
    // inside computePactSetupHint (zero duplicate simulateSkillImpact runs per active skill!)
    const activeAlly = baseBattle.party.members[baseBattle.party.activeIndex]!;
    const activeSkillId = activeAlly.skillIds.find((sid) => {
      const s = CONTENT_PACK.skills.find((k) => k.id === sid);
      return s !== undefined && s.trigger === 'active';
    })!;
    expect(activeSkillId).toBeTruthy();
    const measureSkillEffectsReads = (enablePactHint: boolean): number => {
      let reads = 0;
      const baseSkill = CONTENT_PACK.skills.find((k) => k.id === activeSkillId)!;
      const spiedSkill: Record<string, unknown> = { ...baseSkill };
      Object.defineProperty(spiedSkill, 'effects', {
        enumerable: true,
        configurable: true,
        get() {
          reads += 1;
          return baseSkill.effects;
        },
      });
      const spiedPack: ContentPack = {
        ...CONTENT_PACK,
        skills: CONTENT_PACK.skills.map((k) =>
          k.id === activeSkillId ? (spiedSkill as unknown as typeof k) : k,
        ),
      };
      const hintState: RunState = {
        ...baseBattle,
        codex: { ...baseBattle.codex, entries: {} },
        battle: {
          ...baseBattle.battle!,
          maxPactAttempts: 3,
          pactAttempts: enablePactHint ? 0 : 3,
          pactFactors: {
            ...baseBattle.battle!.pactFactors,
            chanceBp: 2500,
            conditionMet: true,
          },
        },
      };
      // Warm up ContentIndex build once outside measurement, then measure single projection
      projectRunStateToViewModel({ ...hintState, phase: 'explore', battle: null }, { content: spiedPack });
      reads = 0;
      projectRunStateToViewModel(hintState, { content: spiedPack });
      return reads;
    };
    const readsWithoutPactHint = measureSkillEffectsReads(false);
    const readsWithPactHint = measureSkillEffectsReads(true);
    expect(readsWithoutPactHint).toBeGreaterThan(0);
    // Cache hit means computePactSetupHint reuses the already-simulated active skill impact
    // instead of running a full duplicate simulateSkillImpact (+0 extra effects reads)!
    expect(readsWithPactHint).toBe(readsWithoutPactHint);
  });
});

describe('[R167-6][P2] & [R167-7][P2] 60Hz frozen affix/status ViewModel fast-path & fail-closed POI flag getters', () => {
  it('[R167-6][P2] freezes projectUnitAffixesSafe and projectStatuses outputs (and elements) so ExploreScene 60Hz caches hit immutable fast-path with zero descriptor allocations', () => {
    const baseBattle = enterFirstBattle(167601);
    const sampleAffixId = CONTENT_PACK.affixes[0]!.id;
    const foe0 = baseBattle.battle!.enemies[0]!;
    const lead0 = baseBattle.party.members[0]!;
    const stateWithChips: RunState = {
      ...baseBattle,
      party: {
        ...baseBattle.party,
        members: [
          {
            ...lead0,
            affixes: [sampleAffixId],
            statuses: [
              { id: 'corrode', stacks: 2, duration: 2 },
              { id: 'ember', stacks: 1, duration: 2 },
            ],
          },
          ...baseBattle.party.members.slice(1),
        ],
      },
      battle: {
        ...baseBattle.battle!,
        enemies: [
          {
            ...foe0,
            affixes: [sampleAffixId],
            statuses: [
              { id: 'corrode', stacks: 2, duration: 2 },
              { id: 'seal', stacks: 1, duration: 2 },
            ],
          },
          ...baseBattle.battle!.enemies.slice(1),
        ],
      },
    };
    const vm = projectRunStateToViewModel(stateWithChips, { content: CONTENT_PACK });
    const leadAffixes = vm.party[0]!.affixes;
    const leadStatuses = vm.party[0]!.statuses!;
    const foeAffixes = vm.battle!.foes[0]!.affixes;
    const foeStatuses = vm.battle!.foes[0]!.statuses!;

    expect(leadAffixes.length).toBeGreaterThan(0);
    expect(leadStatuses.length).toBeGreaterThan(0);
    expect(foeAffixes.length).toBeGreaterThan(0);
    expect(foeStatuses.length).toBeGreaterThan(0);

    // Arrays and elements MUST be frozen so exploreSceneHelpers WeakMap caches enter kind='immutable'
    expect(Object.isFrozen(leadAffixes)).toBe(true);
    expect(Object.isFrozen(leadAffixes[0])).toBe(true);
    expect(Object.isFrozen(leadStatuses)).toBe(true);
    expect(Object.isFrozen(leadStatuses[0])).toBe(true);
    expect(Object.isFrozen(foeAffixes)).toBe(true);
    expect(Object.isFrozen(foeAffixes[0])).toBe(true);
    expect(Object.isFrozen(foeStatuses)).toBe(true);
    expect(Object.isFrozen(foeStatuses[0])).toBe(true);

    // Warm up caches once, then verify subsequent 60Hz hits execute 0 Object.getOwnPropertyDescriptor calls
    const aff1 = getCachedAffixIds(foeAffixes);
    const chip1 = getCachedPrimaryFoeStatusChips(foeStatuses);
    const origGopd = Object.getOwnPropertyDescriptor;
    let gopdCalls = 0;
    Object.getOwnPropertyDescriptor = ((...args: Parameters<typeof origGopd>) => {
      gopdCalls += 1;
      return origGopd(...args);
    }) as typeof origGopd;
    try {
      const aff2 = getCachedAffixIds(foeAffixes);
      const chip2 = getCachedPrimaryFoeStatusChips(foeStatuses);
      expect(aff2).toBe(aff1);
      expect(chip2).toBe(chip1);
      expect(gopdCalls).toBe(0);
    } finally {
      Object.getOwnPropertyDescriptor = origGopd;
    }
  });

  it('[R167-7][P2] matchesPoiTile fails closed (returns null) when claimed/used/opened/resolved getters throw on any POI type', () => {
    const base = createRun(167701, {
      starterParty: STARTERS,
      maxFloors: 5,
      content: CONTENT_PACK,
      sanctuaryMode: true,
      vaultMode: true,
      altarMode: true,
      eliteTrialMode: true,
      secretRoomMode: true,
    });
    const px = base.dungeon.playerPos.x;
    const py = base.dungeon.playerPos.y;
    const makeThrowingPoi = (flagKey: string, extra?: Record<string, unknown>) => {
      const node: Record<string, unknown> = {
        id: `poi_throw_${flagKey}`,
        pos: { x: px, y: py },
        ...(extra ?? {}),
      };
      Object.defineProperty(node, flagKey, {
        enumerable: true,
        get() {
          throw new Error(`boom-${flagKey}`);
        },
      });
      return node;
    };

    const cases: readonly { readonly listKey: string; readonly flagKey: string; readonly extra?: Record<string, unknown> }[] = [
      { listKey: 'shrines', flagKey: 'claimed' },
      { listKey: 'sanctuaries', flagKey: 'used' },
      { listKey: 'vaults', flagKey: 'opened' },
      { listKey: 'altars', flagKey: 'used' },
      { listKey: 'eliteTrials', flagKey: 'resolved' },
      { listKey: 'secretRooms', flagKey: 'claimed', extra: { revealed: true } },
    ];

    for (const c of cases) {
      const customDungeon: Record<string, unknown> = {
        ...base.dungeon,
        stairsUnlocked: false,
        shrines: [],
        sanctuaries: [],
        vaults: [],
        altars: [],
        eliteTrials: [],
        secretRooms: [],
        [c.listKey]: [makeThrowingPoi(c.flagKey, c.extra)],
      };
      const action = resolveExploreClickAction({
        stageX: px * 32 + 16,
        stageY: py * 32 + 16,
        tileSize: 32,
        originX: 0,
        originY: 0,
        canAct: true,
        dungeon: customDungeon as unknown as RunState['dungeon'],
      });
      expect(action, `${c.listKey}.${c.flagKey} throwing getter must fail closed`).toBeNull();
    }
  });

  it('[6581c9e6 P1-3 & P2-3] single-reads enemy.uid in projectBattle, isolates distant corrupted tiles from BFS box, and suppresses empty-interact whisper on stairs_down when stairsPos is omitted', () => {
    // [P1-3] Flipping boss enemy.uid getter ('boss_real_uid' on read #1, 'decoy_uid' on reads #2+)
    // MUST be read only ONCE so boss identity, instanceId, and phase-lock stay consistent!
    const baseBattle = enterFirstBattle(20261669);
    const foe0 = baseBattle.battle!.enemies[0]!;
    let uidReads = 0;
    const flippingBoss: Record<string, unknown> = { ...foe0 };
    Object.defineProperty(flippingBoss, 'uid', {
      enumerable: true,
      configurable: true,
      get() {
        uidReads += 1;
        return uidReads === 1 ? 'boss_real_uid' : 'decoy_uid';
      },
    });
    const vmBossUid = projectRunStateToViewModel(
      {
        ...baseBattle,
        battle: {
          ...baseBattle.battle!,
          isBoss: true,
          pactTargetUid: 'boss_real_uid',
          enemies: [flippingBoss as unknown as CreatureInstance],
          bossState: {
            archetypeId: 'f3_corrode_kiln',
            bossUid: 'boss_real_uid',
            phase: 1,
            maxPhases: 2,
            charge: null,
            turnsSinceCharge: 0,
            summonCount: 0,
            elementShiftIndex: 0,
            interruptedCount: 0,
            ultimatesUnleashed: 0,
          } as unknown as NonNullable<RunState['battle']>['bossState'],
        },
      },
      { content: CONTENT_PACK },
    );
    expect(uidReads).toBe(1);
    expect(vmBossUid.battle?.foes[0]?.instanceId).toBe('boss_real_uid');
    expect(vmBossUid.battle?.foes[0]?.isBoss).toBe(true);
    expect(vmBossUid.battle?.foes[0]?.bondStatusBadge?.label).toBe('待入终阶');

    // [P2-3a] Distant corrupted null tile at (9,9) outside [0..2]x[0..5] box must NOT suppress valid nearby approach whisper
    const grid10 = makeFloorGrid(20261670, 10, 10, { x: 1, y: 1 });
    const tiles10 = [...grid10.dungeon.tiles] as unknown[];
    tiles10[9 * 10 + 9] = null;
    const encNear: EncounterNode = {
      id: 'enc_r166_p23_near',
      speciesId: 'corrode_moss',
      tier: 'common',
      pos: { x: 1, y: 4 },
      aiState: 'chasing',
      aggroRadius: 6,
      resolved: false,
    };
    const vmNear = projectRunStateToViewModel(
      {
        ...grid10,
        tick: 55,
        dungeon: {
          ...grid10.dungeon,
          tiles: tiles10 as unknown as DungeonFloor['tiles'],
          encounters: [encNear],
        },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: encNear.id,
            from: { x: 1, y: 5 },
            to: { x: 1, y: 4 },
            aiState: 'chasing',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(vmNear.latestEventLine).toContain('逼近');
    expect(vmNear.latestEventLine).toContain('距 3 格');

    // [P2-3b] resolveExploreEmptyInteractWhisper with stairsPos=undefined while standing on stairs_down tile returns null
    const grid5 = makeFloorGrid(20261671, 5, 5, { x: 2, y: 2 });
    const tiles5 = [...grid5.dungeon.tiles];
    tiles5[2 * 5 + 2] = 'stairs_down';
    const onStairsState: RunState = {
      ...grid5,
      tick: 21,
      dungeon: {
        ...grid5.dungeon,
        tiles: tiles5,
        stairsUnlocked: true,
        stairsPos: undefined as unknown as DungeonFloor['stairsPos'],
      },
      lastEvents: [{ type: 'interacted' } as unknown as SimEvent],
    };
    expect(resolveExploreEmptyInteractWhisper(onStairsState, onStairsState)).toBeNull();
  });
});

describe('[R166-2/5/6] static redlines & barrel import invariants', () => {
  it('keeps src/ui/liveAdapter.ts and this test clean of all hard redlines', () => {
    const liveAdapterSrc = fs.readFileSync(
      path.join(WORKTREE_ROOT, 'src', 'ui', 'liveAdapter.ts'),
      'utf8',
    );
    const testSrc = fs.readFileSync(__filename, 'utf8');

    const engStatRe = new RegExp(
      '\\b(?:' + ['H' + 'P', 'A' + 'TK', 'D' + 'EF', 'S' + 'PD', 'R' + 'NG', 'D' + 'PS', 'E' + 'OT'].join('|') + ')\\b',
    );
    expect(liveAdapterSrc).not.toMatch(engStatRe);

    const anyRe = new RegExp(':\\s*a' + 'ny\\b|\\bas\\s+a' + 'ny\\b|<a' + 'ny>');
    const pragmaRe = new RegExp('@ts-ig' + 'nore|@ts-expect-er' + 'ror|eslint-dis' + 'able');
    const mathRandStr = 'Math.' + 'random';
    const bwHexRe = new RegExp('#FFF' + 'FFF|#000' + '000', 'i');
    const starGlyph = '\u2605';
    const rawSlang = '\u6389\u8840';
    const innerHtmlStr = 'inner' + 'HTML';
    const classListStr = '.class' + 'List';
    const blurCallStr = '.bl' + 'ur()';

    for (const [label, src] of [
      ['src/ui/liveAdapter.ts', liveAdapterSrc],
      ['test', testSrc],
    ] as const) {
      expect(src, `${label} must have no explicit any`).not.toMatch(anyRe);
      expect(src, `${label} must have no suppression pragmas`).not.toMatch(pragmaRe);
      expect(src, `${label} must not call random`).not.toContain(mathRandStr);
      expect(src, `${label} must not use pure black/white hex`).not.toMatch(bwHexRe);
      expect(src, `${label} must not contain star glyph`).not.toContain(starGlyph);
      expect(src, `${label} must not contain raw hp-loss slang`).not.toContain(rawSlang);
      expect(src, `${label} must not use inner-html`).not.toContain(innerHtmlStr);
      expect(src, `${label} must not use classList`).not.toContain(classListStr);
      expect(src, `${label} must not use blur()`).not.toContain(blurCallStr);
      expect(findForbiddenTerm(src), `${label} forbidden term`).toBeNull();
    }

    const simImports = liveAdapterSrc.match(/from\s+['"]\.\.\/sim\/[^'"]+['"]/g) ?? [];
    expect(simImports.length).toBeGreaterThan(0);
    for (const imp of simImports) {
      expect(imp).toBe("from '../sim/index'");
    }
  });
});
