import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import {
  createRun,
  stateHash,
  step,
  type AltarNode,
  type Direction,
  type Point,
  type RunState,
} from '../src/sim/index';

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

const MAX_ALTARS = 4;

function createMemoryStorage(): StorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

function writeRawRunPayload(storage: StorageLike, state: unknown, hash = 'deadbeef'): void {
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1_700_000_000_000,
      stateHash: hash,
      state,
    }),
  );
}

function findSeedWithSightPactAltar(): {
  readonly seed: number;
  readonly state: RunState;
  readonly altar: AltarNode;
} {
  for (let seed = 2000; seed < 2600; seed += 1) {
    const state = createRun(seed, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
      altarMode: true,
    });
    const altar = state.dungeon.altars?.find((a) => !a.used && a.kind === 'sight_pact');
    if (altar !== undefined) {
      return { seed, state, altar };
    }
  }
  throw new Error('Could not find a seed with an unused sight_pact altar on floor 1');
}

function stepOntoTile(state: RunState, target: Point): RunState {
  const { width, height, tiles, encounters } = state.dungeon;
  const blockedEnc = new Set(
    encounters
      .filter((e) => !e.resolved)
      .map((e) => `${String(e.pos.x)},${String(e.pos.y)}`),
  );
  for (const d of DIRS) {
    const px = target.x - d.dx;
    const py = target.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || blockedEnc.has(`${String(px)},${String(py)}`)) {
      continue;
    }
    const nextVisible = [...state.dungeon.visible];
    const nextExplored = [...state.dungeon.explored];
    nextVisible[py * width + px] = true;
    nextExplored[py * width + px] = true;
    const pre: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
        visible: nextVisible,
        explored: nextExplored,
      },
    };
    const next = step(pre, { type: 'move', dir: d.dir }, CONTENT_PACK);
    if (
      next.phase === 'explore' &&
      next.dungeon.playerPos.x === target.x &&
      next.dungeon.playerPos.y === target.y
    ) {
      return next;
    }
  }
  throw new Error(`Could not step onto tile (${String(target.x)}, ${String(target.y)})`);
}

function enterCommonBattle(state: RunState): RunState {
  const { width, height, tiles, encounters } = state.dungeon;
  for (const enc of encounters) {
    if (enc.resolved || enc.tier === 'boss') continue;
    for (const d of DIRS) {
      const px = enc.pos.x - d.dx;
      const py = enc.pos.y - d.dy;
      if (px < 0 || py < 0 || px >= width || py >= height) continue;
      if (tiles[py * width + px] === 'wall') continue;
      const occupied = encounters.some(
        (other) => !other.resolved && other.pos.x === px && other.pos.y === py,
      );
      if (occupied) continue;
      const nextVisible = [...state.dungeon.visible];
      const nextExplored = [...state.dungeon.explored];
      nextVisible[py * width + px] = true;
      nextExplored[py * width + px] = true;
      const entered = step(
        {
          ...state,
          dungeon: {
            ...state.dungeon,
            playerPos: { x: px, y: py },
            visible: nextVisible,
            explored: nextExplored,
          },
        },
        { type: 'move', dir: d.dir },
        CONTENT_PACK,
      );
      if (entered.phase === 'battle' && entered.battle !== null) {
        return entered;
      }
    }
  }
  throw new Error('Could not enter a common battle');
}

describe('[R129-1][P0] Corrupted altars boot-brick & pre-validation save hardening', () => {
  it('loadRunSave degrades cleanly and purges storage for corrupted/oversized dungeon.altars without throwing', () => {
    const { state: baseState, altar } = findSeedWithSightPactAltar();

    const corruptedAltarsCases: ReadonlyArray<{
      readonly label: string;
      readonly altars: unknown;
      readonly visionRadius?: number;
    }> = [
      { label: '[null]', altars: [null] },
      { label: '[123]', altars: [123] },
      { label: '["bad"]', altars: ['bad'] },
      { label: '[{}]', altars: [{}] },
      { label: '[validSightAltar, null]', altars: [{ ...altar, used: true }, null], visionRadius: 9 },
      {
        label: 'oversized MAX_ALTARS + 50 valid-looking sight_pact entries',
        altars: Array.from({ length: MAX_ALTARS + 50 }, (_, idx) => ({
          ...altar,
          id: `altar_overflow_${String(idx)}`,
          used: true,
        })),
        visionRadius: 10,
      },
      {
        label: 'oversized MAX_ALTARS + 50 entries containing null',
        altars: Array.from({ length: MAX_ALTARS + 50 }, (_, idx) =>
          idx === MAX_ALTARS + 10 ? null : { ...altar, id: `altar_null_${String(idx)}`, used: true },
        ),
      },
    ];

    for (const tc of corruptedAltarsCases) {
      const storage = createMemoryStorage();
      const corruptedState = {
        ...baseState,
        dungeon: {
          ...baseState.dungeon,
          ...(tc.visionRadius !== undefined ? { visionRadius: tc.visionRadius } : {}),
          altars: tc.altars,
        },
      };
      writeRawRunPayload(storage, corruptedState);
      expect(storage.getItem(RUN_STORAGE_KEY), `${tc.label}: seeded storage`).not.toBeNull();

      let loaded: ReturnType<typeof loadRunSave> | undefined;
      expect(() => {
        loaded = loadRunSave(storage);
      }, `${tc.label}: loadRunSave must not throw`).not.toThrow();

      expect(loaded, `${tc.label}: status must be corrupted`).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
      expect(storage.getItem(RUN_STORAGE_KEY), `${tc.label}: must purge corrupted slot`).toBeNull();

      // Subsequent boot/reload MUST recover cleanly with empty slot instead of boot-bricking
      const afterPurge = loadRunSave(storage);
      expect(afterPurge, `${tc.label}: subsequent loadRunSave must be empty`).toEqual({
        status: 'empty',
        reason: 'not_found',
      });
    }
  });

  it('saveRunState fails closed without throwing or corrupting existing storage on malformed/sparse dungeon.altars', () => {
    const { state: baseState, altar } = findSeedWithSightPactAltar();
    const storage = createMemoryStorage();

    // Seed storage with a valid run first to confirm failed saves never overwrite or corrupt it.
    const initialSave = saveRunState(baseState, storage);
    expect(initialSave).toEqual({ ok: true });
    const baselineRaw = storage.getItem(RUN_STORAGE_KEY);
    expect(baselineRaw).not.toBeNull();

    const sparseAltars = new Array(2);
    const nullProtoObj = Object.create(null) as Record<string, unknown>;
    nullProtoObj['used'] = true;
    nullProtoObj['kind'] = 'sight_pact';

    const malformedAltarsCases: ReadonlyArray<{ readonly label: string; readonly altars: unknown }> = [
      { label: '[null]', altars: [null] },
      { label: 'sparse new Array(2)', altars: sparseAltars },
      { label: '[123]', altars: [123] },
      { label: '["bad"]', altars: ['bad'] },
      { label: '[{}]', altars: [{}] },
      { label: '[Symbol]', altars: [Symbol('bad_altar')] },
      { label: '[Object.create(null)]', altars: [nullProtoObj] },
      {
        label: 'oversized MAX_ALTARS + 50',
        altars: Array.from({ length: MAX_ALTARS + 50 }, (_, idx) => ({
          ...altar,
          id: `altar_save_overflow_${String(idx)}`,
          used: true,
        })),
      },
    ];

    for (const tc of malformedAltarsCases) {
      const badState = {
        ...baseState,
        dungeon: {
          ...baseState.dungeon,
          altars: tc.altars,
        },
      } as unknown as RunState;

      let res: ReturnType<typeof saveRunState> | undefined;
      expect(() => {
        res = saveRunState(badState, storage);
      }, `${tc.label}: saveRunState must not throw`).not.toThrow();

      expect(res, `${tc.label}: saveRunState must fail closed`).toEqual({
        ok: false,
        reason: 'invalid_run_fields',
      });
      expect(storage.getItem(RUN_STORAGE_KEY), `${tc.label}: existing valid save untouched`).toBe(
        baselineRaw,
      );
    }

    // Existing valid save still loads cleanly
    const reloaded = loadRunSave(storage);
    expect(reloaded.status).toBe('ok');
  });

  it('preserves exact expectedMaxVisionRadius and clean round-trip for valid sight_pact altar (used: false vs true)', () => {
    const { state: baseState, altar } = findSeedWithSightPactAltar();

    // 1) Unused sight_pact altar: base visionRadius (7) round-trips cleanly
    expect(altar.used).toBe(false);
    expect(baseState.dungeon.visionRadius).toBe(7);

    const unusedStorage = createMemoryStorage();
    expect(saveRunState(baseState, unusedStorage)).toEqual({ ok: true });
    const loadedUnused = loadRunSave(unusedStorage);
    expect(loadedUnused.status).toBe('ok');
    if (loadedUnused.status === 'ok') {
      expect(loadedUnused.data.state.dungeon.visionRadius).toBe(7);
      expect(stateHash(loadedUnused.data.state)).toBe(stateHash(baseState));
    }

    // Tampered visionRadius = 9 while sight_pact is still unused MUST be rejected & purged
    const tamperedUnused: RunState = {
      ...baseState,
      dungeon: {
        ...baseState.dungeon,
        visionRadius: 9,
      },
    };
    const tamperedUnusedStorage = createMemoryStorage();
    writeRawRunPayload(tamperedUnusedStorage, tamperedUnused, stateHash(tamperedUnused));
    expect(loadRunSave(tamperedUnusedStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
    expect(tamperedUnusedStorage.getItem(RUN_STORAGE_KEY)).toBeNull();

    // 2) Resolve sight_pact altar via real sim step -> used: true, visionRadius: 9
    const entered = stepOntoTile(baseState, altar.pos);
    expect(entered.pendingAltarId).toBe(altar.id);
    const resolved = step(entered, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
    const usedAltar = resolved.dungeon.altars?.find((a) => a.id === altar.id);
    expect(usedAltar?.used).toBe(true);
    expect(resolved.dungeon.visionRadius).toBe(9);

    const usedStorage = createMemoryStorage();
    expect(saveRunState(resolved, usedStorage)).toEqual({ ok: true });
    const loadedUsed = loadRunSave(usedStorage);
    expect(loadedUsed.status).toBe('ok');
    if (loadedUsed.status === 'ok') {
      expect(loadedUsed.data.state.dungeon.visionRadius).toBe(9);
      expect(stateHash(loadedUsed.data.state)).toBe(stateHash(resolved));
    }

    // Tampered visionRadius = 10 (exceeding expectedMaxVisionRadius === 9) MUST still be rejected
    const overVisionUsed: RunState = {
      ...resolved,
      dungeon: {
        ...resolved.dungeon,
        visionRadius: 10,
      },
    };
    const overVisionStorage = createMemoryStorage();
    writeRawRunPayload(overVisionStorage, overVisionUsed, stateHash(overVisionUsed));
    expect(loadRunSave(overVisionStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
    expect(overVisionStorage.getItem(RUN_STORAGE_KEY)).toBeNull();
  });

  it('sibling sweep: rejects sparse arrays across isValidRunStateShape without throwing TypeError', () => {
    const { state: baseState } = findSeedWithSightPactAltar();
    const battleState = enterCommonBattle(baseState);
    const storage = createMemoryStorage();

    // Sparse tiles/explored/visible: copy valid arrays and delete one non-player, non-stairs index
    const spareIdx = baseState.dungeon.tiles.findIndex(
      (_t, idx) =>
        idx !== baseState.dungeon.playerPos.y * baseState.dungeon.width + baseState.dungeon.playerPos.x &&
        idx !== baseState.dungeon.stairsPos.y * baseState.dungeon.width + baseState.dungeon.stairsPos.x,
    );
    expect(spareIdx).toBeGreaterThanOrEqual(0);
    const sparseTiles = [...baseState.dungeon.tiles];
    delete (sparseTiles as unknown[])[spareIdx];
    const sparseVisible = [...baseState.dungeon.visible];
    delete (sparseVisible as unknown[])[spareIdx];
    const sparseExplored = [...baseState.dungeon.explored];
    delete (sparseExplored as unknown[])[spareIdx];

    const sparseEnemies = [...(battleState.battle?.enemies ?? [])];
    sparseEnemies.length = sparseEnemies.length + 1; // trailing sparse hole

    const sparseCases: ReadonlyArray<{ readonly label: string; readonly state: unknown }> = [
      {
        label: 'sparse dungeon.encounters',
        state: {
          ...baseState,
          dungeon: { ...baseState.dungeon, encounters: new Array(1) },
        },
      },
      {
        label: 'sparse dungeon.shrines',
        state: {
          ...baseState,
          dungeon: { ...baseState.dungeon, shrines: new Array(1) },
        },
      },
      {
        label: 'sparse dungeon.rooms',
        state: {
          ...baseState,
          dungeon: { ...baseState.dungeon, rooms: new Array(1) },
        },
      },
      {
        label: 'sparse relics',
        state: {
          ...baseState,
          relics: new Array(1),
        },
      },
      {
        label: 'sparse lastEvents',
        state: {
          ...baseState,
          lastEvents: new Array(1),
        },
      },
      {
        label: 'sparse dungeon.tiles',
        state: {
          ...baseState,
          dungeon: { ...baseState.dungeon, tiles: sparseTiles },
        },
      },
      {
        label: 'sparse dungeon.visible',
        state: {
          ...baseState,
          dungeon: { ...baseState.dungeon, visible: sparseVisible },
        },
      },
      {
        label: 'sparse dungeon.explored',
        state: {
          ...baseState,
          dungeon: { ...baseState.dungeon, explored: sparseExplored },
        },
      },
      {
        label: 'sparse battle.enemies',
        state: {
          ...battleState,
          battle: { ...battleState.battle!, enemies: sparseEnemies },
        },
      },
      {
        label: 'sparse battle.enemyIntents',
        state: {
          ...battleState,
          battle: { ...battleState.battle!, enemyIntents: new Array(1) },
        },
      },
    ];

    for (const tc of sparseCases) {
      let res: ReturnType<typeof saveRunState> | undefined;
      expect(() => {
        res = saveRunState(tc.state as RunState, storage);
      }, `${tc.label}: saveRunState must not throw`).not.toThrow();

      expect(res, `${tc.label}: sparse array must be rejected`).toEqual({
        ok: false,
        reason: 'invalid_run_fields',
      });
    }
    expect(storage.getItem(RUN_STORAGE_KEY)).toBeNull();
  });

  it('sibling sweep: bounds oversized pre-validation arrays (party.members, lastEvents) cleanly', () => {
    const { state: baseState } = findSeedWithSightPactAltar();

    // Oversized party.members in JSON -> loadRunSave rejects and purges cleanly
    const oversizedMembersStorage = createMemoryStorage();
    writeRawRunPayload(oversizedMembersStorage, {
      ...baseState,
      party: {
        ...baseState.party,
        members: Array.from({ length: 200 }, () => ({ speciesId: 'echo_eave', skillIds: [] })),
      },
    });
    expect(loadRunSave(oversizedMembersStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
    expect(oversizedMembersStorage.getItem(RUN_STORAGE_KEY)).toBeNull();

    // Oversized party.members in saveRunState -> fails closed immediately
    const saveStorage = createMemoryStorage();
    const oversizedSaveRes = saveRunState(
      {
        ...baseState,
        party: {
          ...baseState.party,
          members: Array.from({ length: 5000 }, () => baseState.party.members[0]!),
        },
      } as unknown as RunState,
      saveStorage,
    );
    expect(oversizedSaveRes).toEqual({ ok: false, reason: 'invalid_run_fields' });
    expect(saveStorage.getItem(RUN_STORAGE_KEY)).toBeNull();

    // Oversized lastEvents (> MAX_LAST_EVENTS = 512) -> loadRunSave rejects and purges cleanly
    const oversizedEventsStorage = createMemoryStorage();
    writeRawRunPayload(oversizedEventsStorage, {
      ...baseState,
      lastEvents: Array.from({ length: 600 }, () => ({ type: 'waited', tick: 0 })),
    });
    expect(loadRunSave(oversizedEventsStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
    expect(oversizedEventsStorage.getItem(RUN_STORAGE_KEY)).toBeNull();
  });
});
