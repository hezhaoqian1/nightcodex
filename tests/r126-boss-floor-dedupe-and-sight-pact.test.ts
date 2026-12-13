import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { loadRunSave, saveRunState, type StorageLike } from '../src/save/storage';
import { updateFloorVisibility, validateDungeonFloor } from '../src/sim/dungeon';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type AltarNode,
  type ContentPack,
  type Direction,
  type DungeonFloor,
  type EncounterNode,
  type FloorEncounterEntry,
  type Point,
  type RunState,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    if (!Object.isFrozen(value)) {
      Object.freeze(value);
    }
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

function assertSaveRoundTrip(state: RunState, label: string): void {
  const storage = createMemoryStorage();
  expect(saveRunState(state, storage, () => 1_799_000_000_000), `${label}: saveRunState`).toEqual({
    ok: true,
  });
  const loaded = loadRunSave(storage);
  expect(loaded.status, `${label}: loadRunSave`).toBe('ok');
  if (loaded.status === 'ok') {
    expect(stateHash(loaded.data.state), `${label}: stateHash round-trip`).toBe(stateHash(state));
  }
}

function descendOneFloor(state: RunState, content: ContentPack = CONTENT_PACK): RunState {
  const ready: RunState = deepFreeze({
    ...state,
    phase: 'explore',
    battle: null,
    dungeon: {
      ...state.dungeon,
      playerPos: { ...state.dungeon.stairsPos },
      stairsUnlocked: true,
      encounters: state.dungeon.encounters.map((enc) =>
        enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
      ),
    },
  });
  return step(ready, { type: 'descend' }, content);
}

function descendToFloor(
  initial: RunState,
  targetFloor: number,
  content: ContentPack = CONTENT_PACK,
): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    state = descendOneFloor(state, content);
  }
  return state;
}

function stepIntoEncounter(
  state: RunState,
  encounter: EncounterNode,
  content: ContentPack = CONTENT_PACK,
): RunState {
  const { width, height, tiles, encounters } = state.dungeon;
  const otherOccupied = new Set(
    encounters
      .filter((e) => !e.resolved && e.id !== encounter.id)
      .map((e) => `${String(e.pos.x)},${String(e.pos.y)}`),
  );
  for (const d of DIRS) {
    const px = encounter.pos.x - d.dx;
    const py = encounter.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || otherOccupied.has(`${String(px)},${String(py)}`)) {
      continue;
    }
    const pre: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
      },
    };
    const next = step(pre, { type: 'move', dir: d.dir }, content);
    if (next.phase === 'battle' && next.battle !== null) {
      return next;
    }
  }
  throw new Error(
    `Could not step into encounter ${encounter.id} (${encounter.speciesId}) on floor ${String(state.floor)}`,
  );
}

function stepOntoTile(
  state: RunState,
  target: Point,
  content: ContentPack = CONTENT_PACK,
): RunState {
  const { width, height, tiles, encounters } = state.dungeon;
  const blockedEnc = new Set(
    encounters
      .filter((e) => !e.resolved)
      .map((e) => `${String(e.pos.x)},${String(e.pos.y)}`),
  );
  const activeTraps = new Set(
    (state.dungeon.traps ?? [])
      .filter((t) => !t.triggered && !t.disarmed)
      .map((t) => `${String(t.pos.x)},${String(t.pos.y)}`),
  );
  for (const d of DIRS) {
    const px = target.x - d.dx;
    const py = target.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    const key = `${String(px)},${String(py)}`;
    if (tiles[py * width + px] === 'wall' || blockedEnc.has(key) || activeTraps.has(key)) {
      continue;
    }
    const nextVisible = [...state.dungeon.visible];
    const nextExplored = [...state.dungeon.explored];
    nextVisible[py * width + px] = true;
    nextExplored[py * width + px] = true;
    const pre: RunState = deepFreeze({
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
        visible: nextVisible,
        explored: nextExplored,
      },
    });
    const next = step(pre, { type: 'move', dir: d.dir }, content);
    if (
      next.phase === 'explore' &&
      next.dungeon.playerPos.x === target.x &&
      next.dungeon.playerPos.y === target.y
    ) {
      return next;
    }
  }
  throw new Error(
    `Could not step onto tile (${String(target.x)}, ${String(target.y)}) on floor ${String(state.floor)}`,
  );
}

function findFullFeatureSightPactFloor(startSeed = 126_000): {
  readonly entered: RunState;
  readonly altar: AltarNode;
} {
  for (let seed = startSeed; seed < startSeed + 600; seed += 1) {
    const f1 = createRun(seed, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
      altarMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      eliteTrialMode: true,
      secretRoomMode: true,
      trapMode: true,
    });
    const f2 = descendToFloor(f1, 2, CONTENT_PACK);
    const altar = f2.dungeon.altars?.find((a) => !a.used && a.kind === 'sight_pact');
    if (altar === undefined) continue;
    if (
      f2.dungeon.shrines.length === 0 ||
      (f2.dungeon.sanctuaries?.length ?? 0) === 0 ||
      (f2.dungeon.vaults?.length ?? 0) === 0 ||
      (f2.dungeon.eliteTrials?.length ?? 0) === 0 ||
      (f2.dungeon.secretRooms?.length ?? 0) === 0 ||
      (f2.dungeon.traps?.length ?? 0) === 0
    ) {
      continue;
    }
    const cleanedF2: RunState = {
      ...f2,
      dungeon: {
        ...f2.dungeon,
        encounters: f2.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    };
    const entered = stepOntoTile(cleanedF2, altar.pos, CONTENT_PACK);
    if (entered.pendingAltarId === altar.id) {
      return { entered, altar };
    }
  }
  throw new Error('Could not find full-feature 2F sight_pact floor');
}

function markAllTrackedTiles(dungeon: DungeonFloor, value: boolean): boolean[] {
  const width = dungeon.width;
  const explored = [...dungeon.explored];
  const setTile = (pos: Point): void => {
    explored[pos.y * width + pos.x] = value;
  };
  setTile(dungeon.stairsPos);
  for (const s of dungeon.shrines) setTile(s.pos);
  for (const s of dungeon.sanctuaries ?? []) setTile(s.pos);
  for (const v of dungeon.vaults ?? []) setTile(v.pos);
  for (const a of dungeon.altars ?? []) setTile(a.pos);
  for (const t of dungeon.eliteTrials ?? []) setTile(t.pos);
  for (const sr of dungeon.secretRooms ?? []) {
    setTile(sr.revealed ? sr.pos : sr.crackedWallPos);
  }
  for (const trap of dungeon.traps ?? []) {
    setTile(trap.pos);
  }
  return explored;
}

function buildSyntheticPack(encounters: readonly FloorEncounterEntry[]): ContentPack {
  const neededSpecies = new Set<string>([
    'echo_eave',
    'corrode_moss',
    'ember_candle',
    'corrode_fume',
    'corrode_abyss',
    'ember_brazier',
    'seal_edict',
    'seal_jade',
    'echo_chime',
  ]);
  for (const enc of encounters) {
    neededSpecies.add(enc.speciesId.trim());
    if (enc.partnerSpeciesId !== undefined) {
      neededSpecies.add(enc.partnerSpeciesId.trim());
    }
    for (const slot of enc.enemySlots ?? []) {
      neededSpecies.add(slot.speciesId.trim());
    }
  }
  return {
    ...CONTENT_PACK,
    species: CONTENT_PACK.species.filter((sp) => neededSpecies.has(sp.id)),
    encounters,
  };
}

describe('[WORLD-AUD-26.1] Zero-RNG-Drift Boss-Floor Encounter Deduplication', () => {
  it('eliminates 5F and 3F boss+elite and boss+common same-species collisions across 300 seeds with ZERO rngState drift and 100% 5F reachability', () => {
    let offF5BossEliteSame = 0;
    let offF5BossCommonSame = 0;
    let onF5BossEliteSame = 0;
    let onF5BossCommonSame = 0;
    let onF5BossCompositionLeak = 0;

    let onF3BossEliteSame = 0;
    let onF3BossCommonSame = 0;
    let onF3BossCompositionLeak = 0;

    const onF5BossSpecies = new Set<string>();
    const onF5EliteSpecies = new Set<string>();

    for (let seed = 1; seed <= 300; seed += 1) {
      let offState = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
      });
      let onState = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
        dedupeFloorEncounters: true,
      });

      for (let floor = 1; floor <= 5; floor += 1) {
        expect(onState.rngState, `seed=${String(seed)} F${String(floor)} rngState`).toEqual(
          offState.rngState,
        );

        if (floor === 3 || floor === 5) {
          const offBosses = offState.dungeon.encounters.filter((e) => e.tier === 'boss');
          const onBosses = onState.dungeon.encounters.filter((e) => e.tier === 'boss');
          expect(onBosses, `seed=${String(seed)} F${String(floor)} bosses untouched`).toEqual(
            offBosses,
          );

          const offBossIds = new Set(offBosses.map((e) => e.speciesId));
          const onBossIds = new Set(onBosses.map((e) => e.speciesId));

          if (floor === 5) {
            if (offState.dungeon.encounters.some((e) => e.tier === 'elite' && offBossIds.has(e.speciesId))) {
              offF5BossEliteSame += 1;
            }
            if (offState.dungeon.encounters.some((e) => e.tier === 'common' && offBossIds.has(e.speciesId))) {
              offF5BossCommonSame += 1;
            }
            for (const b of onBosses) onF5BossSpecies.add(b.speciesId);
            for (const el of onState.dungeon.encounters) {
              if (el.tier === 'elite') onF5EliteSpecies.add(el.speciesId);
            }
          }

          for (const enc of onState.dungeon.encounters) {
            if (enc.tier === 'boss') continue;
            if (enc.tier === 'elite' && onBossIds.has(enc.speciesId)) {
              if (floor === 5) onF5BossEliteSame += 1;
              else onF3BossEliteSame += 1;
            }
            if (enc.tier === 'common' && onBossIds.has(enc.speciesId)) {
              if (floor === 5) onF5BossCommonSame += 1;
              else onF3BossCommonSame += 1;
            }
          }

          // Spot-check live battle composition, lead alignment, validateDungeonFloor, and save/load on first 40 seeds
          if (seed <= 40) {
            for (const enc of onState.dungeon.encounters) {
              if (enc.tier === 'boss') continue;
              const battle = stepIntoEncounter(onState, enc, CONTENT_PACK);
              const enemies = battle.battle!.enemies;
              expect(enemies[0]!.speciesId, `seed=${String(seed)} F${String(floor)} ${enc.id} lead`).toBe(
                enc.speciesId,
              );
              if (enemies.some((enemy) => onBossIds.has(enemy.speciesId))) {
                if (floor === 5) onF5BossCompositionLeak += 1;
                else onF3BossCompositionLeak += 1;
              }
            }
            const validation = validateDungeonFloor(onState.dungeon);
            expect(validation.ok, `seed=${String(seed)} F${String(floor)} validate`).toBe(true);
            assertSaveRoundTrip(onState, `seed=${String(seed)} F${String(floor)}`);
          }
        }

        if (floor < 5) {
          offState = descendOneFloor(offState, CONTENT_PACK);
          onState = descendOneFloor(onState, CONTENT_PACK);
        }
      }
    }

    // Non-vacuous baseline proves ~47% boss+elite and ~16% boss+common collisions existed without fix
    expect(offF5BossEliteSame).toBeGreaterThan(100);
    expect(offF5BossCommonSame).toBeGreaterThan(30);

    // After fix: ZERO collisions on both 5F and 3F!
    expect(onF5BossEliteSame).toBe(0);
    expect(onF5BossCommonSame).toBe(0);
    expect(onF5BossCompositionLeak).toBe(0);
    expect(onF3BossEliteSame).toBe(0);
    expect(onF3BossCommonSame).toBe(0);
    expect(onF3BossCompositionLeak).toBe(0);

    // 100% reachability: both 5F guardians still appear as BOTH boss AND elite across seeds
    expect([...onF5BossSpecies].sort()).toEqual(['corrode_fume', 'ember_brazier']);
    expect([...onF5EliteSpecies].sort()).toEqual(['corrode_fume', 'ember_brazier']);
  }, 30_000);

  it('preserves boss-floor entry-order invariance and graceful fallback on single-species or elite-only packs', () => {
    // 1. Reversed & rotated content.encounters produce bit-for-bit identical 3F and 5F encounters + stateHash
    const reversedPack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [...CONTENT_PACK.encounters].reverse(),
    };
    const pivot = Math.floor(CONTENT_PACK.encounters.length / 2);
    const rotatedPack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [
        ...CONTENT_PACK.encounters.slice(pivot),
        ...CONTENT_PACK.encounters.slice(0, pivot),
      ],
    };

    for (const seed of [7, 19, 42, 108] as const) {
      const baseF5 = descendToFloor(
        createRun(seed, {
          starterParty: DEFAULT_STARTERS,
          content: CONTENT_PACK,
          maxFloors: 5,
          dedupeFloorEncounters: true,
        }),
        5,
        CONTENT_PACK,
      );
      const revF5 = descendToFloor(
        createRun(seed, {
          starterParty: DEFAULT_STARTERS,
          content: reversedPack,
          maxFloors: 5,
          dedupeFloorEncounters: true,
        }),
        5,
        reversedPack,
      );
      const rotF5 = descendToFloor(
        createRun(seed, {
          starterParty: DEFAULT_STARTERS,
          content: rotatedPack,
          maxFloors: 5,
          dedupeFloorEncounters: true,
        }),
        5,
        rotatedPack,
      );
      expect(revF5.dungeon.encounters).toEqual(baseF5.dungeon.encounters);
      expect(stateHash(revF5)).toBe(stateHash(baseF5));
      expect(rotF5.dungeon.encounters).toEqual(baseF5.dungeon.encounters);
      expect(stateHash(rotF5)).toBe(stateHash(baseF5));
    }

    // 2. Single-species boss floor pack falls back gracefully with zero throw and zero RNG drift
    const singleBossPack = buildSyntheticPack([
      {
        floorMin: 1,
        floorMax: 5,
        speciesId: 'corrode_fume',
        weight: 20,
        tier: 'elite',
        encounterId: 'syn_single_elite',
        enemySlots: [
          { speciesId: 'corrode_fume', row: 'front', levelScaleBp: 5800 },
          { speciesId: 'corrode_abyss', row: 'back', levelScaleBp: 5200 },
        ],
      },
      {
        floorMin: 1,
        floorMax: 5,
        speciesId: 'corrode_fume',
        weight: 20,
        tier: 'common',
        encounterId: 'syn_single_common',
        enemySlots: [
          { speciesId: 'corrode_fume', row: 'front', levelScaleBp: 4800 },
          { speciesId: 'echo_chime', row: 'back', levelScaleBp: 4200 },
        ],
      },
    ]);
    const singleOffF3 = descendToFloor(
      createRun(99, { starterParty: DEFAULT_STARTERS, content: singleBossPack, maxFloors: 5 }),
      3,
      singleBossPack,
    );
    const singleOnF3 = descendToFloor(
      createRun(99, {
        starterParty: DEFAULT_STARTERS,
        content: singleBossPack,
        maxFloors: 5,
        dedupeFloorEncounters: true,
      }),
      3,
      singleBossPack,
    );
    expect(singleOnF3.rngState).toEqual(singleOffF3.rngState);
    expect(singleOnF3.dungeon.encounters).toEqual(singleOffF3.dungeon.encounters);

    // 3. Elite-only boss floor (0 common entries) still dedupes colliding elite against boss
    const eliteOnlyPack = buildSyntheticPack([
      {
        floorMin: 1,
        floorMax: 5,
        speciesId: 'corrode_fume',
        weight: 200,
        tier: 'boss',
        encounterId: 'syn_eo_boss',
        enemySlots: [
          { speciesId: 'corrode_fume', row: 'front', levelScaleBp: 6200 },
          { speciesId: 'corrode_abyss', row: 'back', levelScaleBp: 5200 },
        ],
      },
      {
        floorMin: 1,
        floorMax: 5,
        speciesId: 'corrode_fume',
        weight: 200,
        tier: 'elite',
        encounterId: 'syn_eo_elite_a',
        enemySlots: [
          { speciesId: 'corrode_fume', row: 'front', levelScaleBp: 5600 },
          { speciesId: 'corrode_abyss', row: 'back', levelScaleBp: 5000 },
        ],
      },
      {
        floorMin: 1,
        floorMax: 5,
        speciesId: 'ember_brazier',
        weight: 1,
        tier: 'elite',
        encounterId: 'syn_eo_elite_b',
        enemySlots: [
          { speciesId: 'ember_brazier', row: 'front', levelScaleBp: 5600 },
          { speciesId: 'seal_edict', row: 'back', levelScaleBp: 5000 },
        ],
      },
    ]);
    let verifiedEliteOnly = false;
    for (let s = 1; s <= 30; s += 1) {
      const eoOff = descendToFloor(
        createRun(s, { starterParty: DEFAULT_STARTERS, content: eliteOnlyPack, maxFloors: 5 }),
        3,
        eliteOnlyPack,
      );
      const hasCollidingElite = eoOff.dungeon.encounters.some(
        (e) => e.tier === 'elite' && e.speciesId === 'corrode_fume',
      );
      if (!hasCollidingElite) continue;
      const eoOn = descendToFloor(
        createRun(s, {
          starterParty: DEFAULT_STARTERS,
          content: eliteOnlyPack,
          maxFloors: 5,
          dedupeFloorEncounters: true,
        }),
        3,
        eliteOnlyPack,
      );
      expect(eoOn.rngState).toEqual(eoOff.rngState);
      const elitesOn = eoOn.dungeon.encounters.filter((e) => e.tier === 'elite');
      expect(elitesOn.length).toBeGreaterThan(0);
      expect(elitesOn.every((e) => e.speciesId === 'ember_brazier')).toBe(true);
      verifiedEliteOnly = true;
      break;
    }
    expect(verifiedEliteOnly).toBe(true);
  });

  it('[R2-P2-2] falls back to already-used boss-free commons when a small boss-floor pack exhausts unique boss-free pairKeys so 0 boss-species commons leak', () => {
    const smallBossPack = buildSyntheticPack([
      {
        floorMin: 1,
        floorMax: 5,
        speciesId: 'corrode_fume',
        weight: 100,
        tier: 'boss',
        encounterId: 'syn_small_boss',
        enemySlots: [
          { speciesId: 'corrode_fume', row: 'front', levelScaleBp: 6200 },
          { speciesId: 'corrode_abyss', row: 'back', levelScaleBp: 5200 },
        ],
      },
      {
        floorMin: 1,
        floorMax: 5,
        speciesId: 'ember_brazier',
        weight: 50,
        tier: 'elite',
        encounterId: 'syn_small_elite',
        enemySlots: [
          { speciesId: 'ember_brazier', row: 'front', levelScaleBp: 5600 },
          { speciesId: 'seal_edict', row: 'back', levelScaleBp: 5000 },
        ],
      },
      {
        floorMin: 1,
        floorMax: 5,
        speciesId: 'ember_candle',
        weight: 10,
        tier: 'common',
        encounterId: 'syn_small_c1',
        enemySlots: [{ speciesId: 'ember_candle', row: 'front', levelScaleBp: 4700 }],
      },
      {
        floorMin: 1,
        floorMax: 5,
        speciesId: 'echo_eave',
        weight: 10,
        tier: 'common',
        encounterId: 'syn_small_c2',
        enemySlots: [{ speciesId: 'echo_eave', row: 'front', levelScaleBp: 4700 }],
      },
      {
        floorMin: 1,
        floorMax: 5,
        speciesId: 'corrode_fume',
        weight: 40,
        tier: 'common',
        encounterId: 'syn_small_c3_boss',
        enemySlots: [{ speciesId: 'corrode_fume', row: 'front', levelScaleBp: 4700 }],
      },
    ]);

    let verifiedSmallPack = 0;
    for (let s = 1; s <= 60 && verifiedSmallPack < 10; s += 1) {
      const offF3 = descendToFloor(
        createRun(s, { starterParty: DEFAULT_STARTERS, content: smallBossPack, maxFloors: 5 }),
        3,
        smallBossPack,
      );
      const rawCommons = offF3.dungeon.encounters.filter((e) => e.tier === 'common');
      const hasBossCommon = rawCommons.some((e) => e.speciesId === 'corrode_fume');
      if (rawCommons.length < 3 || !hasBossCommon) continue;

      const onF3 = descendToFloor(
        createRun(s, {
          starterParty: DEFAULT_STARTERS,
          content: smallBossPack,
          maxFloors: 5,
          dedupeFloorEncounters: true,
        }),
        3,
        smallBossPack,
      );
      expect(onF3.rngState).toEqual(offF3.rngState);
      const dedupedCommons = onF3.dungeon.encounters.filter((e) => e.tier === 'common');
      expect(dedupedCommons.length).toBe(rawCommons.length);
      expect(
        dedupedCommons.some((e) => e.speciesId === 'corrode_fume'),
        `seed=${String(s)} F3 small pack must have 0 boss-species commons`,
      ).toBe(false);
      for (const enc of dedupedCommons) {
        expect(['ember_candle', 'echo_eave']).toContain(enc.speciesId);
      }
      verifiedSmallPack += 1;
    }
    expect(verifiedSmallPack).toBeGreaterThanOrEqual(5);
  });
});

describe('[WORLD-AUD-26.2] sight_pact Claimed/Used POI Filtering & Trap No-Effect Guard', () => {
  it('excludes claimed shrines, used sanctuaries, opened vaults, used/current altars, resolved eliteTrials, and claimed secretRooms in both sim and liveAdapter', () => {
    const { entered, altar } = findFullFeatureSightPactFloor(126_000);
    const d = entered.dungeon;
    const width = d.width;

    // Pick a far walkable tile for a second used altar so it stays strictly outside visionRadius=10
    const farTile = (() => {
      for (let y = 0; y < d.height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const dist = Math.abs(x - altar.pos.x) + Math.abs(y - altar.pos.y);
          if (d.tiles[y * width + x] === 'floor' && dist >= 12) {
            return { x, y };
          }
        }
      }
      return d.shrines[0]!.pos;
    })();

    const allSpentDungeonBase: DungeonFloor = {
      ...d,
      visionRadius: 10,
      shrines: d.shrines.map((s) => ({ ...s, claimed: true })),
      sanctuaries: (d.sanctuaries ?? []).map((s) => ({ ...s, used: true })),
      vaults: (d.vaults ?? []).map((v) => ({ ...v, opened: true })),
      altars: [
        ...(d.altars ?? []),
        {
          id: 'altar_spent_other',
          pos: farTile,
          kind: 'vitality_pact',
          used: true,
          hpCostPct: 20,
        },
      ],
      eliteTrials: (d.eliteTrials ?? []).map((t) => ({ ...t, resolved: true })),
      secretRooms: (d.secretRooms ?? []).map((sr) => ({ ...sr, claimed: true })),
      traps: (d.traps ?? []).map((t) => ({ ...t, visible: true })),
    };

    // Start with all tiles explored EXCEPT the spent POI tiles (keeping current playerPos/stairs/traps explored)
    const litBase = updateFloorVisibility(allSpentDungeonBase);
    const customExplored = markAllTrackedTiles(litBase, true);
    const spentPois: Point[] = [
      ...litBase.shrines.map((s) => s.pos),
      ...(litBase.sanctuaries ?? []).map((s) => s.pos),
      ...(litBase.vaults ?? []).map((v) => v.pos),
      farTile,
      ...(litBase.eliteTrials ?? []).map((t) => t.pos),
      ...(litBase.secretRooms ?? []).map((sr) => (sr.revealed ? sr.pos : sr.crackedWallPos)),
    ];
    // Mark every spent POI tile outside current FOV as explored === false
    const unexploredSpentPois: Point[] = [];
    for (const pt of spentPois) {
      const idx = pt.y * width + pt.x;
      if (litBase.visible[idx] !== true) {
        customExplored[idx] = false;
        unexploredSpentPois.push(pt);
      }
    }
    expect(unexploredSpentPois.length).toBeGreaterThanOrEqual(4);

    // 1. At visionRadius=10 with ONLY spent POIs unexplored -> BOTH liveAdapter and sim MUST block as no-effect!
    const spentOnlyAtCap: RunState = deepFreeze({
      ...entered,
      dungeon: {
        ...litBase,
        explored: customExplored,
      },
    });
    const vmBlocked = projectRunStateToViewModel(spentOnlyAtCap, { content: CONTENT_PACK });
    expect(vmBlocked.altarOffer?.offerBlockedReason).toContain('无需献血');
    expect(vmBlocked.altarOffer?.blessingDetail).toContain('本层特殊节点已尽数探明');

    const rejected = step(spentOnlyAtCap, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
    expect(rejected.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'choose_altar', reason: 'sight_pact_no_effect' },
    ]);
    expect(rejected.party).toEqual(spentOnlyAtCap.party);
    expect(rejected.pendingAltarId).toBe(altar.id);
    for (const pt of unexploredSpentPois) {
      expect(rejected.dungeon.explored[pt.y * width + pt.x]).toBe(false);
    }

    // 2. When sight_pact DOES execute via +2 vision (visionRadius=5 -> 7), spent POIs MUST still yield revealedNodes === 0
    //    and out-of-FOV spent POI tiles MUST NOT be marked explored!
    const lowVisFloor = updateFloorVisibility({ ...allSpentDungeonBase, visionRadius: 5 });
    const boostedPreviewVis = updateFloorVisibility({ ...allSpentDungeonBase, visionRadius: 7 }).visible;
    const lowVisExplored = markAllTrackedTiles(lowVisFloor, true);
    const farSpentPois: Point[] = [];
    for (const pt of spentPois) {
      const idx = pt.y * width + pt.x;
      if (lowVisFloor.visible[idx] !== true && boostedPreviewVis[idx] !== true) {
        lowVisExplored[idx] = false;
        farSpentPois.push(pt);
      }
    }
    expect(farSpentPois.length).toBeGreaterThanOrEqual(3);

    const spentWithVisionGain: RunState = deepFreeze({
      ...entered,
      dungeon: {
        ...lowVisFloor,
        explored: lowVisExplored,
      },
    });
    const vmVisionOnly = projectRunStateToViewModel(spentWithVisionGain, { content: CONTENT_PACK });
    expect(vmVisionOnly.altarOffer?.offerBlockedReason).toBeUndefined();
    expect(vmVisionOnly.altarOffer?.blessingDetail).toContain('本层特殊节点已尽数探明');

    const offeredVisionOnly = step(
      spentWithVisionGain,
      { type: 'choose_altar', choice: 'offer' },
      CONTENT_PACK,
    );
    const evVision = offeredVisionOnly.lastEvents[0];
    expect(evVision?.type).toBe('altar_resolved');
    if (evVision?.type === 'altar_resolved') {
      expect(evVision.effect).toBe('sight_reveal');
      expect(evVision.revealedNodes).toBe(0);
      expect(evVision.revealedTraps).toBe(0);
    }
    for (const pt of farSpentPois) {
      expect(
        offeredVisionOnly.dungeon.explored[pt.y * width + pt.x],
        `spent POI (${String(pt.x)},${String(pt.y)}) must NOT be marked explored`,
      ).toBe(false);
    }

    // 3. Mixed spent + unspent POIs: sim revealedNodes matches liveAdapter preview count 1:1
    const unspentShrineIdx = litBase.shrines.findIndex(
      (s) => litBase.visible[s.pos.y * width + s.pos.x] !== true,
    );
    expect(unspentShrineIdx).toBeGreaterThanOrEqual(0);
    const mixedState: RunState = deepFreeze({
      ...spentOnlyAtCap,
      dungeon: {
        ...spentOnlyAtCap.dungeon,
        shrines: spentOnlyAtCap.dungeon.shrines.map((s, i) =>
          i === unspentShrineIdx ? { ...s, claimed: false } : s,
        ),
      },
    });
    const vmMixed = projectRunStateToViewModel(mixedState, { content: CONTENT_PACK });
    expect(vmMixed.altarOffer?.offerBlockedReason).toBeUndefined();
    expect(vmMixed.altarOffer?.blessingDetail).toContain('显形 1 处未探节点');

    const offeredMixed = step(mixedState, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
    const evMixed = offeredMixed.lastEvents[0];
    expect(evMixed?.type).toBe('altar_resolved');
    if (evMixed?.type === 'altar_resolved') {
      expect(evMixed.revealedNodes).toBe(1);
    }
  });

  it('blocks already-visible unexplored traps at vision cap with sight_pact_no_effect while preserving hidden-trap and active-execution trap reveals', () => {
    const { entered, altar } = findFullFeatureSightPactFloor(126_050);
    const width = entered.dungeon.width;
    const atCapBase = updateFloorVisibility({ ...entered.dungeon, visionRadius: 10 });

    // Pick at least 1 active trap outside current FOV
    const outOfFovTrapIdx = (atCapBase.traps ?? []).findIndex(
      (t) => !t.triggered && !t.disarmed && atCapBase.visible[t.pos.y * width + t.pos.x] !== true,
    );
    expect(outOfFovTrapIdx).toBeGreaterThanOrEqual(0);
    const targetTrap = atCapBase.traps![outOfFovTrapIdx]!;
    const targetTrapIdx = targetTrap.pos.y * width + targetTrap.pos.x;

    // All special nodes already explored, target trap is active & unexplored & ALREADY visible: true
    const exploredAllNodesButTrap = markAllTrackedTiles(atCapBase, true);
    exploredAllNodesButTrap[targetTrapIdx] = false;

    const visionCapRelics = [
      ...entered.relics,
      {
        id: 'relic_night_lantern',
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      },
      {
        id: 'relic_shadow_compass',
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      },
    ] as const;

    const visibleTrapAtCapState: RunState = deepFreeze({
      ...entered,
      relics: visionCapRelics,
      dungeon: {
        ...atCapBase,
        explored: exploredAllNodesButTrap,
        traps: (atCapBase.traps ?? []).map((t, idx) =>
          idx === outOfFovTrapIdx
            ? { ...t, triggered: false, disarmed: false, visible: true }
            : { ...t, triggered: true, disarmed: false, visible: true },
        ),
      },
    });

    // Case A: visionGain === 0, revealedNodes === 0, ONLY already-visible (visible: true) unexplored trap -> sight_pact_no_effect!
    const vmVisibleTrapBlocked = projectRunStateToViewModel(visibleTrapAtCapState, {
      content: CONTENT_PACK,
    });
    expect(vmVisibleTrapBlocked.altarOffer?.offerBlockedReason).toContain('无需献血');
    expect(vmVisibleTrapBlocked.altarOffer?.blessingDetail).not.toContain('潜伏机关');

    const rejectedVisibleTrap = step(
      visibleTrapAtCapState,
      { type: 'choose_altar', choice: 'offer' },
      CONTENT_PACK,
    );
    expect(rejectedVisibleTrap.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'choose_altar', reason: 'sight_pact_no_effect' },
    ]);
    expect(rejectedVisibleTrap.party).toEqual(visibleTrapAtCapState.party);
    expect(rejectedVisibleTrap.stats.damageTaken).toBe(visibleTrapAtCapState.stats.damageTaken);
    expect(rejectedVisibleTrap.pendingAltarId).toBe(altar.id);
    expect(rejectedVisibleTrap.dungeon.altars?.find((a) => a.id === altar.id)?.used).toBe(false);
    assertSaveRoundTrip(rejectedVisibleTrap, '26.2 visible-trap no-effect rejected');

    // Case B: Flip that exact trap to visible: false -> genuine hidden trap -> MUST execute cleanly!
    const hiddenTrapAtCapState: RunState = deepFreeze({
      ...visibleTrapAtCapState,
      dungeon: {
        ...visibleTrapAtCapState.dungeon,
        traps: visibleTrapAtCapState.dungeon.traps!.map((t, idx) =>
          idx === outOfFovTrapIdx ? { ...t, visible: false } : t,
        ),
      },
    });
    const vmHiddenTrapAllowed = projectRunStateToViewModel(hiddenTrapAtCapState, {
      content: CONTENT_PACK,
    });
    expect(vmHiddenTrapAllowed.altarOffer?.offerBlockedReason).toBeUndefined();
    expect(vmHiddenTrapAllowed.altarOffer?.blessingDetail).toContain('识破 1 处潜伏机关');

    const offeredHiddenTrap = step(
      hiddenTrapAtCapState,
      { type: 'choose_altar', choice: 'offer' },
      CONTENT_PACK,
    );
    const evHidden = offeredHiddenTrap.lastEvents[0];
    expect(evHidden?.type).toBe('altar_resolved');
    if (evHidden?.type === 'altar_resolved') {
      expect(evHidden.effect).toBe('sight_reveal');
      expect(evHidden.revealedTraps).toBe(1);
      expect(evHidden.revealedNodes).toBe(0);
    }
    expect(offeredHiddenTrap.dungeon.traps![outOfFovTrapIdx]!.visible).toBe(true);
    expect(offeredHiddenTrap.dungeon.explored[targetTrapIdx]).toBe(true);

    // Case C: When sight_pact DOES execute via visionGain > 0, already-visible unexplored traps are STILL revealed & counted 1:1!
    const lowVisWithVisibleTrap: RunState = deepFreeze({
      ...visibleTrapAtCapState,
      dungeon: {
        ...visibleTrapAtCapState.dungeon,
        visionRadius: 8,
      },
    });
    const vmLowVis = projectRunStateToViewModel(lowVisWithVisibleTrap, { content: CONTENT_PACK });
    expect(vmLowVis.altarOffer?.offerBlockedReason).toBeUndefined();
    expect(vmLowVis.altarOffer?.blessingDetail).toContain('识破 1 处潜伏机关');

    const offeredLowVis = step(
      lowVisWithVisibleTrap,
      { type: 'choose_altar', choice: 'offer' },
      CONTENT_PACK,
    );
    const evLowVis = offeredLowVis.lastEvents[0];
    expect(evLowVis?.type).toBe('altar_resolved');
    if (evLowVis?.type === 'altar_resolved') {
      expect(evLowVis.effect).toBe('sight_reveal');
      expect(evLowVis.visionRadius).toBe(10);
      expect(evLowVis.revealedTraps).toBe(1);
      expect(evLowVis.revealedNodes).toBe(0);
    }
    expect(offeredLowVis.dungeon.explored[targetTrapIdx]).toBe(true);
  });

  it('[R2-P2-1] aligns sim and liveAdapter when an active visible trap shares an unexplored POI tile at vision cap and skips triggered hidden traps in revealedTraps', () => {
    const { entered } = findFullFeatureSightPactFloor(126_100);
    const width = entered.dungeon.width;
    const atCapBase = updateFloorVisibility({ ...entered.dungeon, visionRadius: 10 });

    const targetShrineIdx = atCapBase.shrines.findIndex(
      (s) => !s.claimed && atCapBase.visible[s.pos.y * width + s.pos.x] !== true,
    );
    expect(targetShrineIdx).toBeGreaterThanOrEqual(0);
    const targetShrinePos = atCapBase.shrines[targetShrineIdx]!.pos;
    const sharedIdx = targetShrinePos.y * width + targetShrinePos.x;

    // Explore everything except the shared shrine+trap coordinate; put an active visible:true trap on that exact POI tile.
    const customExplored = markAllTrackedTiles(atCapBase, true);
    customExplored[sharedIdx] = false;

    const colocatedState: RunState = deepFreeze({
      ...entered,
      dungeon: {
        ...atCapBase,
        explored: customExplored,
        traps: [
          {
            id: 'trap_shared_with_shrine',
            kind: 'spike_plate',
            pos: { ...targetShrinePos },
            triggered: false,
            disarmed: false,
            visible: true,
          },
        ],
      },
    });

    const vmColocated = projectRunStateToViewModel(colocatedState, { content: CONTENT_PACK });
    expect(vmColocated.altarOffer?.offerBlockedReason).toBeUndefined();
    expect(vmColocated.altarOffer?.blessingDetail).toContain('显形 1 处未探节点');
    expect(vmColocated.altarOffer?.blessingDetail).toContain('识破 1 处潜伏机关');

    const offeredColocated = step(
      colocatedState,
      { type: 'choose_altar', choice: 'offer' },
      CONTENT_PACK,
    );
    const evColocated = offeredColocated.lastEvents[0];
    expect(evColocated?.type).toBe('altar_resolved');
    if (evColocated?.type === 'altar_resolved') {
      expect(evColocated.effect).toBe('sight_reveal');
      expect(evColocated.revealedNodes).toBe(1);
      expect(evColocated.revealedTraps).toBe(1);
    }

    // Corrupted spent trap (triggered: true, visible: false) when visionGain > 0 must yield revealedTraps: 0 in BOTH liveAdapter and sim
    const spentHiddenTrapState: RunState = deepFreeze({
      ...entered,
      dungeon: {
        ...atCapBase,
        visionRadius: 8,
        explored: markAllTrackedTiles(atCapBase, true),
        traps: [
          {
            id: 'trap_corrupted_triggered_hidden',
            kind: 'spike_plate',
            pos: { ...targetShrinePos },
            triggered: true,
            disarmed: false,
            visible: false,
          },
        ],
      },
    });
    const vmSpentHidden = projectRunStateToViewModel(spentHiddenTrapState, {
      content: CONTENT_PACK,
    });
    expect(vmSpentHidden.altarOffer?.offerBlockedReason).toBeUndefined();
    expect(vmSpentHidden.altarOffer?.blessingDetail).not.toContain('潜伏机关');

    const offeredSpentHidden = step(
      spentHiddenTrapState,
      { type: 'choose_altar', choice: 'offer' },
      CONTENT_PACK,
    );
    const evSpentHidden = offeredSpentHidden.lastEvents[0];
    expect(evSpentHidden?.type).toBe('altar_resolved');
    if (evSpentHidden?.type === 'altar_resolved') {
      expect(evSpentHidden.revealedTraps).toBe(0);
    }
  });

  it('maintains strict sim runtime exports, purity, and zero forbidden terms', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const simIndex = fs.readFileSync(path.join(repoRoot, 'src', 'sim', 'index.ts'), 'utf8');
    expect(findForbiddenTerm(simIndex)).toBeNull();
    expect(simIndex).not.toMatch(/\bMath\.random\b/);
    expect(simIndex).not.toMatch(/\bDate\.now\b/);
    expect(simIndex).not.toMatch(/\blocaleCompare\b/);
    expect(simIndex).not.toMatch(/\.\.\/data\b/);
    expect(simIndex).not.toMatch(/[\u4e00-\u9fff]/);
  });
});
