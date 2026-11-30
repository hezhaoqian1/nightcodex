import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../../src/data/content-pack';
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../../src/save/storage';
import {
  createRun,
  stateHash,
  step,
  type Direction,
  type EncounterNode,
  type RunState,
} from '../../src/sim/index';
import { projectRunStateToViewModel } from '../../src/ui/liveAdapter';

class MemoryStorage implements StorageLike {
  private readonly store = new Map<string, string>();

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

function descendToFloor(seed: number, targetFloor: number, maxFloors = 5): RunState {
  let state = createRun(seed, {
    starterParty: DEFAULT_STARTERS,
    content: CONTENT_PACK,
    maxFloors,
  });

  for (let floor = 1; floor < targetFloor; floor += 1) {
    const readyToDescend: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: state.dungeon.stairsPos,
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((e) =>
          e.tier === 'boss' ? { ...e, resolved: true } : e,
        ),
      },
    };
    state = step(readyToDescend, { type: 'interact' }, CONTENT_PACK);
    expect(state.floor).toBe(floor + 1);
  }

  return state;
}

function stepIntoEncounter(state: RunState, encounter: EncounterNode): RunState {
  const { width, height, tiles, encounters } = state.dungeon;
  const otherOccupied = new Set(
    encounters
      .filter((e) => !e.resolved && e.id !== encounter.id)
      .map((e) => `${e.pos.x},${e.pos.y}`),
  );
  for (const d of DIRS) {
    const px = encounter.pos.x - d.dx;
    const py = encounter.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || otherOccupied.has(`${px},${py}`)) continue;
    const pre: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
      },
    };
    const next = step(pre, { type: 'move', dir: d.dir }, CONTENT_PACK);
    if (next.phase === 'battle' && next.battle !== null) {
      return next;
    }
  }
  throw new Error(`Could not step into encounter ${encounter.id} (${encounter.speciesId})`);
}

function writeHashValidRunSave(storage: StorageLike, tamperedState: RunState): void {
  const payload = {
    schemaVersion: SAVE_SCHEMA_VERSION,
    savedAt: 1796100400000,
    stateHash: stateHash(tamperedState),
    state: tamperedState,
  };
  storage.setItem(RUN_STORAGE_KEY, JSON.stringify(payload));
}

describe('Regression Guard #3: Floor 3 & Floor 5 Boss lead-slot alignment, scaling & stairs anti-tamper (d854aaf, 9803f47, 52f5214)', () => {
  it('locks stairs until boss resolution and aligns Floor 3 & Floor 5 Boss enemies[0] with announced species, levelScaleBp, and extraShield swap across seeds', () => {
    const seeds = [42, 101, 20261128] as const;

    let seed42SealEdictFrontShield = -1;
    let seed42EmberBrazierBackShield = -1;
    let seed20261128EmberBrazierFrontShield = -1;
    let seed20261128SealEdictBackShield = -1;

    for (const seed of seeds) {
      // Floor 1 common enemy effective HP baseline for monotonicity check.
      const floor1 = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
      });
      const floor1Common = floor1.dungeon.encounters.find((e) => e.tier === 'common');
      expect(floor1Common, `seed=${seed} Floor 1 common`).toBeDefined();
      const floor1Battle = stepIntoEncounter(floor1, floor1Common!);
      const floor1Lead = floor1Battle.battle?.enemies[0];
      expect(floor1Lead).toBeDefined();
      const floor1EffectiveHp = (floor1Lead?.maxHp ?? 0) + (floor1Lead?.shield ?? 0);

      // Floor 3 Boss floor checks.
      const floor3 = descendToFloor(seed, 3, 5);
      expect(floor3.dungeon.isBossFloor, `seed=${seed} F3 isBossFloor`).toBe(true);
      expect(floor3.dungeon.stairsUnlocked, `seed=${seed} F3 stairs locked`).toBe(false);

      const f3OnStairs: RunState = {
        ...floor3,
        dungeon: { ...floor3.dungeon, playerPos: floor3.dungeon.stairsPos },
      };
      const f3InteractBlocked = step(f3OnStairs, { type: 'interact' }, CONTENT_PACK);
      expect(f3InteractBlocked.floor).toBe(3);
      expect(f3InteractBlocked.phase).toBe('explore');
      expect(
        f3InteractBlocked.lastEvents.some(
          (ev) => ev.type === 'action_ignored' && ev.reason === 'boss_locks_stairs',
        ),
      ).toBe(true);
      const f3DescendBlocked = step(f3OnStairs, { type: 'descend' }, CONTENT_PACK);
      expect(f3DescendBlocked.floor).toBe(3);
      expect(f3DescendBlocked.phase).toBe('explore');
      expect(
        f3DescendBlocked.lastEvents.some(
          (ev) => ev.type === 'action_ignored' && ev.reason === 'boss_locks_stairs',
        ),
      ).toBe(true);

      const f3BossNode = floor3.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
      expect(f3BossNode, `seed=${seed} F3 boss node`).toBeDefined();
      const f3BossBattle = stepIntoEncounter(floor3, f3BossNode!);
      expect(f3BossBattle.battle?.isBoss).toBe(true);

      const f3BossLead = f3BossBattle.battle?.enemies[0];
      expect(f3BossLead?.speciesId, `seed=${seed} F3 lead species`).toBe(f3BossNode!.speciesId);
      expect(f3BossLead?.row, `seed=${seed} F3 lead row`).toBe('front');
      expect(f3BossLead?.hp, `seed=${seed} F3 lead hp`).toBeGreaterThan(0);
      for (let i = 1; i < (f3BossBattle.battle?.enemies.length ?? 0); i += 1) {
        expect(f3BossBattle.battle?.enemies[i]?.row).toBe('back');
      }
      const f3Appeared = f3BossBattle.lastEvents.find((ev) => ev.type === 'boss_appeared');
      expect(f3Appeared?.type === 'boss_appeared' ? f3Appeared.speciesId : undefined).toBe(
        f3BossNode!.speciesId,
      );
      const f3EffectiveHp = (f3BossLead?.maxHp ?? 0) + (f3BossLead?.shield ?? 0);

      // Floor 5 Boss floor checks.
      const floor5 = descendToFloor(seed, 5, 5);
      expect(floor5.dungeon.isBossFloor, `seed=${seed} F5 isBossFloor`).toBe(true);
      expect(floor5.dungeon.stairsUnlocked, `seed=${seed} F5 stairs locked`).toBe(false);

      const f5OnStairs: RunState = {
        ...floor5,
        dungeon: { ...floor5.dungeon, playerPos: floor5.dungeon.stairsPos },
      };
      const f5InteractBlocked = step(f5OnStairs, { type: 'interact' }, CONTENT_PACK);
      expect(f5InteractBlocked.floor).toBe(5);
      expect(f5InteractBlocked.phase).toBe('explore');
      expect(
        f5InteractBlocked.lastEvents.some(
          (ev) => ev.type === 'action_ignored' && ev.reason === 'boss_locks_stairs',
        ),
      ).toBe(true);
      const f5DescendBlocked = step(f5OnStairs, { type: 'descend' }, CONTENT_PACK);
      expect(f5DescendBlocked.floor).toBe(5);
      expect(f5DescendBlocked.phase).toBe('explore');
      expect(
        f5DescendBlocked.lastEvents.some(
          (ev) => ev.type === 'action_ignored' && ev.reason === 'boss_locks_stairs',
        ),
      ).toBe(true);

      const f5BossNode = floor5.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
      expect(f5BossNode, `seed=${seed} F5 boss node`).toBeDefined();
      const f5BossBattle = stepIntoEncounter(floor5, f5BossNode!);
      expect(f5BossBattle.battle?.isBoss).toBe(true);

      const f5BossLead = f5BossBattle.battle?.enemies[0];
      expect(f5BossLead?.speciesId, `seed=${seed} F5 lead species`).toBe(f5BossNode!.speciesId);
      expect(f5BossLead?.row, `seed=${seed} F5 lead row`).toBe('front');
      expect(f5BossLead?.hp, `seed=${seed} F5 lead hp`).toBeGreaterThan(0);
      for (let i = 1; i < (f5BossBattle.battle?.enemies.length ?? 0); i += 1) {
        expect(f5BossBattle.battle?.enemies[i]?.row).toBe('back');
      }
      const f5Appeared = f5BossBattle.lastEvents.find((ev) => ev.type === 'boss_appeared');
      expect(f5Appeared?.type === 'boss_appeared' ? f5Appeared.speciesId : undefined).toBe(
        f5BossNode!.speciesId,
      );

      // ViewModel boss tag must align with enemies[0] (never a weak back-row partner).
      const f5Vm = projectRunStateToViewModel(f5BossBattle, { content: CONTENT_PACK });
      expect(f5Vm.battle?.foes[0]?.isBoss).toBe(true);
      expect(f5Vm.battle?.foes[0]?.speciesId).toBe(f5BossNode!.speciesId);
      if (f5Vm.battle !== null && f5Vm.battle.foes.length > 1) {
        expect(f5Vm.battle.foes[1]?.isBoss).toBe(false);
      }

      // Scaling monotonicity: Floor 5 boss carries full front-boss scaling (strictly above Floor 3 boss
      // and back-row partner), and its effective HP (maxHp + shield) exceeds Floor 1 common enemies.
      const f5EffectiveHp = (f5BossLead?.maxHp ?? 0) + (f5BossLead?.shield ?? 0);
      expect(f5EffectiveHp, `seed=${seed} F5 boss effective HP vs F1 common`).toBeGreaterThan(
        floor1EffectiveHp,
      );
      expect(
        f5BossLead?.powerScaleBp ?? 0,
        `seed=${seed} F5 boss scale vs F3 boss scale`,
      ).toBeGreaterThan(f3BossLead?.powerScaleBp ?? 0);
      const f5Partner = f5BossBattle.battle?.enemies[1];
      if (f5Partner !== undefined) {
        expect(
          f5BossLead?.powerScaleBp ?? 0,
          `seed=${seed} promoted F5 lead must inherit boss powerScaleBp above back partner`,
        ).toBeGreaterThan(f5Partner.powerScaleBp ?? 0);
      }

      // Specific historical regression pin (d854aaf + 9803f47):
      // seed=42 Floor 5 boss promotes `seal_edict` from back slot (0.52, extraShield 3) to front boss
      // slot (0.61, extraShield 6), demoting `ember_brazier` to back slot (0.52, extraShield 3).
      const expectedScaledShield = (speciesId: string, scaleBp: number, extraShield: number): number => {
        const baseShield =
          CONTENT_PACK.species.find((sp) => sp.id === speciesId)?.startingShield ?? 0;
        return Math.max(0, Math.floor((baseShield * scaleBp + 5000) / 10000) + extraShield);
      };

      if (seed === 42) {
        expect(f5BossNode!.speciesId).toBe('seal_edict');
        expect(f5BossLead?.speciesId).toBe('seal_edict');
        expect(f5BossLead?.powerScaleBp).toBe(6100);
        expect(f5BossLead?.shield).toBe(27);
        expect(f5EffectiveHp).toBeGreaterThan(f3EffectiveHp);
        expect(f5Partner?.speciesId).toBe('ember_brazier');
        expect(f5Partner?.powerScaleBp).toBe(5200);
        expect(f5Partner?.shield).toBe(expectedScaledShield('ember_brazier', 5200, 3));
        seed42SealEdictFrontShield = f5BossLead?.shield ?? -1;
        seed42EmberBrazierBackShield = f5Partner?.shield ?? -1;
      }

      if (seed === 20261128) {
        expect(f5BossNode!.speciesId).toBe('ember_brazier');
        expect(f5BossLead?.speciesId).toBe('ember_brazier');
        expect(f5BossLead?.powerScaleBp).toBe(6100);
        expect(f5BossLead?.shield).toBe(expectedScaledShield('ember_brazier', 6100, 6));
        expect(f5EffectiveHp).toBeGreaterThan(f3EffectiveHp);
        expect(f5Partner?.speciesId).toBe('seal_edict');
        expect(f5Partner?.powerScaleBp).toBe(5200);
        expect(f5Partner?.shield).toBe(21);
        seed20261128EmberBrazierFrontShield = f5BossLead?.shield ?? -1;
        seed20261128SealEdictBackShield = f5Partner?.shield ?? -1;
      }
    }

    // Cross-seed proof that `alignEncounterSlotsToLead` swaps `extraShield` (+6 front vs +3 back)
    // alongside `levelScaleBp` (6100 vs 5200) rather than leaving front extraShield on the demoted unit.
    expect(seed42SealEdictFrontShield).toBeGreaterThan(seed20261128SealEdictBackShield + 3);
    expect(seed20261128EmberBrazierFrontShield).toBeGreaterThan(seed42EmberBrazierBackShield + 3);
  });

  it('rejects hash-valid tampered boss-floor saves where stairsUnlocked is true while boss encounter remains unresolved', () => {
    for (const targetFloor of [3, 5] as const) {
      const bossFloorState = descendToFloor(42, targetFloor, 5);
      expect(bossFloorState.dungeon.stairsUnlocked).toBe(false);
      expect(
        bossFloorState.dungeon.encounters.some((e) => e.tier === 'boss' && !e.resolved),
      ).toBe(true);

      // Control: untampered boss floor saves and reloads cleanly.
      const cleanStorage = new MemoryStorage();
      expect(saveRunState(bossFloorState, cleanStorage, () => 1796100400000)).toEqual({ ok: true });
      const cleanLoaded = loadRunSave(cleanStorage);
      expect(cleanLoaded.status, `Floor ${targetFloor} untampered load`).toBe('ok');

      // Tamper: unlock stairs while boss is still unresolved, with freshly recomputed valid stateHash.
      const tamperedState: RunState = {
        ...bossFloorState,
        dungeon: {
          ...bossFloorState.dungeon,
          stairsUnlocked: true,
        },
      };
      const tamperedStorage = new MemoryStorage();
      writeHashValidRunSave(tamperedStorage, tamperedState);

      const tamperedLoaded = loadRunSave(tamperedStorage);
      expect(tamperedLoaded, `Floor ${targetFloor} tampered stairsUnlocked`).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
      expect(tamperedStorage.getItem(RUN_STORAGE_KEY)).toBeNull();
    }

    // Also guard the inverse: non-boss Floor 1 tampered to stairsUnlocked: false is rejected.
    const floor1 = createRun(42, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const tamperedFloor1: RunState = {
      ...floor1,
      dungeon: {
        ...floor1.dungeon,
        stairsUnlocked: false,
      },
    };
    const floor1Storage = new MemoryStorage();
    writeHashValidRunSave(floor1Storage, tamperedFloor1);
    expect(loadRunSave(floor1Storage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
  });
});
