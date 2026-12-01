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
  type ContentPack,
  type Direction,
  type EncounterNode,
  type RunState,
  type SkillDef,
} from '../src/sim/index';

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

const BOSS_TEST_PARTY = [
  { speciesId: 'seal_stele' },
  { speciesId: 'corrode_thorn' },
  { speciesId: 'ember_candle' },
] as const;

function writeHashValidSave(storage: StorageLike, state: RunState): void {
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796200000000,
      stateHash: stateHash(state),
      state,
    }),
  );
}

function descendToFloor(
  seed: number,
  targetFloor: number,
  starterParty: readonly { readonly speciesId: string }[] = BOSS_TEST_PARTY,
  content: ContentPack = CONTENT_PACK,
): RunState {
  let state = createRun(seed, {
    starterParty,
    content,
    maxFloors: 5,
  });
  for (let floor = 1; floor < targetFloor; floor += 1) {
    const onStairs: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: state.dungeon.stairsPos,
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((enc) =>
          enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
        ),
      },
    };
    state = step(onStairs, { type: 'interact' }, content);
    expect(state.floor).toBe(floor + 1);
  }
  return state;
}

function stepIntoEncounter(
  state: RunState,
  encounter: EncounterNode,
  content: ContentPack = CONTENT_PACK,
): RunState {
  const { width, height, tiles, encounters, shrines, sanctuaries, vaults } = state.dungeon;
  const blocked = new Set<string>([
    ...encounters
      .filter((e) => !e.resolved && e.id !== encounter.id)
      .map((e) => `${e.pos.x},${e.pos.y}`),
    ...shrines.filter((s) => !s.claimed).map((s) => `${s.pos.x},${s.pos.y}`),
    ...(sanctuaries ?? []).filter((s) => !s.used).map((s) => `${s.pos.x},${s.pos.y}`),
    ...(vaults ?? []).filter((v) => !v.opened).map((v) => `${v.pos.x},${v.pos.y}`),
  ]);
  for (const d of DIRS) {
    const px = encounter.pos.x - d.dx;
    const py = encounter.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || blocked.has(`${px},${py}`)) continue;
    const preIdx = py * width + px;
    const nextVisible = [...state.dungeon.visible];
    const nextExplored = [...state.dungeon.explored];
    nextVisible[preIdx] = true;
    nextExplored[preIdx] = true;
    const pre: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
        visible: nextVisible,
        explored: nextExplored,
      },
    };
    const next = step(pre, { type: 'move', dir: d.dir }, content);
    if (next.phase === 'battle' && next.battle?.encounterId === encounter.id) {
      return next;
    }
  }
  throw new Error(`Could not enter encounter ${encounter.id} (${encounter.speciesId})`);
}

function findFloor3AbyssBossSeed(): { readonly seed: number; readonly exploreState: RunState; readonly bossNode: EncounterNode } {
  for (let seed = 1; seed <= 300; seed += 1) {
    const f3 = descendToFloor(seed, 3);
    const bossNode = f3.dungeon.encounters.find(
      (e) => e.tier === 'boss' && !e.resolved && e.speciesId === 'corrode_abyss',
    );
    if (bossNode !== undefined) {
      return { seed, exploreState: f3, bossNode };
    }
  }
  throw new Error('Could not find Floor 3 corrode_abyss boss seed within scan bound');
}

describe('R32 RedTeam quality audit regression suite', () => {
  it('[R32-1][P1] full-party pact replacement prunes departed bench member skillCooldowns so mid-battle saves stay valid', () => {
    // Find a 2-enemy battle so pacting enemy 0 keeps the battle alive on enemy 1.
    let battleState: RunState | null = null;
    for (let seed = 1; seed <= 120 && battleState === null; seed += 1) {
      const f2 = descendToFloor(seed, 2, [
        { speciesId: 'corrode_silt' },
        { speciesId: 'seal_stele' },
        { speciesId: 'ember_candle' },
      ]);
      for (const enc of f2.dungeon.encounters) {
        if (enc.resolved || enc.tier === 'boss') continue;
        const entered = stepIntoEncounter(f2, enc);
        if ((entered.battle?.enemies.length ?? 0) >= 2) {
          battleState = entered;
          break;
        }
      }
    }
    expect(battleState).not.toBeNull();
    const startBattle = battleState!;
    const siltUid = startBattle.party.members[0]!.uid;
    const nightTideIdx = startBattle.party.members[0]!.skillIds.indexOf('uni_night_tide');
    expect(nightTideIdx).toBeGreaterThanOrEqual(0);

    // Put active corrode_silt at 1 HP (0 shield) with high SPD so it casts uni_night_tide (cooldown: 2),
    // then gets KO'd by the enemy on Turn 1 and auto-switches to bench slot 1 while its cooldown remains 2.
    const turn1Setup: RunState = {
      ...startBattle,
      party: {
        ...startBattle.party,
        activeIndex: 0,
        members: startBattle.party.members.map((m, idx) =>
          idx === 0
            ? { ...m, hp: 1, shield: 0, spd: 99 }
            : { ...m, hp: m.maxHp, shield: 40 },
        ),
      },
      battle: {
        ...startBattle.battle!,
        enemies: startBattle.battle!.enemies.map((e, idx) =>
          idx === 0
            ? { ...e, hp: e.maxHp, shield: 0, atk: 60 }
            : { ...e, hp: e.maxHp, shield: 10 },
        ),
      },
    };
    const afterTurn1 = step(
      turn1Setup,
      { type: 'use_skill', skillIndex: nightTideIdx, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterTurn1.phase).toBe('battle');
    expect(afterTurn1.party.activeIndex).not.toBe(0);
    expect(afterTurn1.party.members[0]!.hp).toBe(0);
    expect(afterTurn1.battle!.skillCooldowns[`${siltUid}:uni_night_tide`]).toBe(2);

    // Prepare enemy 0 to be pacted with 100% chance while enemy 1 remains healthy so battle continues.
    const turn2Setup: RunState = {
      ...afterTurn1,
      floorHostility: 0,
      battle: {
        ...afterTurn1.battle!,
        enemies: afterTurn1.battle!.enemies.map((e, idx) =>
          idx === 0
            ? {
                ...e,
                hp: 1,
                shield: 0,
                hostility: 0,
                weakness: 5,
                statuses: [{ id: 'weakness', stacks: 5, duration: 0 }],
              }
            : { ...e, hp: e.maxHp, shield: 20 },
        ),
      },
    };
    const afterPact = step(
      turn2Setup,
      { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: 0 },
      CONTENT_PACK,
    );

    expect(afterPact.phase).toBe('battle');
    expect(afterPact.party.members.every((m) => m.uid !== siltUid)).toBe(true);
    expect(
      Object.keys(afterPact.battle!.skillCooldowns).filter((k) => k.startsWith(`${siltUid}:`)),
    ).toEqual([]);

    const storage = new MemoryStorage();
    expect(saveRunState(afterPact, storage, () => 1796200000000)).toEqual({ ok: true });
    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(stateHash(loaded.data.state)).toBe(stateHash(afterPact));
    }
  });

  it('[R32-2][P1] boss save validation enforces summonCount === actual enemy_summon_* count and turn-1 / charging turnsSinceCharge invariants', () => {
    const { exploreState, bossNode } = findFloor3AbyssBossSeed();
    const turn1 = stepIntoEncounter(exploreState, bossNode);
    expect(turn1.phase).toBe('battle');
    expect(turn1.battle?.turn).toBe(1);
    expect(turn1.battle?.bossState?.phase).toBe(1);
    expect(turn1.battle?.bossState?.charge).toBeNull();
    expect(turn1.battle?.bossState?.turnsSinceCharge).toBe(0);

    // Advance 1 turn -> Turn 2 should legitimately enter Phase 1 charging (turnsSinceCharge === 0).
    const turn2 = step(turn1, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(turn2.phase).toBe('battle');
    expect(turn2.battle?.turn).toBe(2);
    expect(turn2.battle?.bossState?.charge).not.toBeNull();
    expect(turn2.battle?.bossState?.turnsSinceCharge).toBe(0);

    // Push boss to Phase 2 so a real summon is created.
    const boss0 = turn2.battle!.enemies[0]!;
    const thresholdHp = Math.max(1, Math.floor((boss0.maxHp * 5000) / 10000));
    const prePhase2: RunState = {
      ...turn2,
      party: {
        ...turn2.party,
        members: turn2.party.members.map((m) => ({ ...m, hp: m.maxHp, shield: 60, atk: 80 })),
      },
      battle: {
        ...turn2.battle!,
        enemies: turn2.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: thresholdHp + 1, shield: 0 } : e,
        ),
      },
    };
    const phase2 = step(
      prePhase2,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(phase2.phase).toBe('battle');
    expect(phase2.battle?.bossState?.phase).toBe(2);
    expect(phase2.battle?.bossState?.summonCount).toBe(1);
    const summonEnemy = phase2.battle!.enemies.find((e) => e.uid.startsWith('enemy_summon_'));
    expect(summonEnemy).toBeDefined();

    // Baseline genuine saves must still pass.
    for (const genuine of [turn1, turn2, phase2]) {
      const st = new MemoryStorage();
      expect(saveRunState(genuine, st, () => 1796200000000)).toEqual({ ok: true });
      expect(loadRunSave(st).status).toBe('ok');
    }

    // Tamper A: phase 2 claims summonCount: 1 while battle.enemies has 0 enemy_summon_* entries
    // (keep 3 living enemies so pactFactors stays valid and only summonCount cross-check rejects it).
    const renamedRegularUid = 'enemy_regular_add';
    const tamperedMissingSummon: RunState = {
      ...phase2,
      battle: {
        ...phase2.battle!,
        enemies: phase2.battle!.enemies.map((e) =>
          e.uid === summonEnemy!.uid ? { ...e, uid: renamedRegularUid } : e,
        ),
        enemyIntents: phase2.battle!.enemyIntents.map((i) =>
          i.actorUid === summonEnemy!.uid ? { ...i, actorUid: renamedRegularUid } : i,
        ),
      },
    };
    const stA = new MemoryStorage();
    writeHashValidSave(stA, tamperedMissingSummon);
    expect(loadRunSave(stA)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
    expect(saveRunState(tamperedMissingSummon, new MemoryStorage()).ok).toBe(false);

    // Tamper B: enemies contains enemy_summon_* while bossState.summonCount is forged to 0.
    const tamperedZeroSummonCount: RunState = {
      ...phase2,
      battle: {
        ...phase2.battle!,
        bossState: {
          ...phase2.battle!.bossState!,
          summonCount: 0,
        },
      },
    };
    const stB = new MemoryStorage();
    writeHashValidSave(stB, tamperedZeroSummonCount);
    expect(loadRunSave(stB)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
    expect(saveRunState(tamperedZeroSummonCount, new MemoryStorage()).ok).toBe(false);

    // Tamper C: battle.turn === 1 with forged non-null charge copied from Turn 2.
    const tamperedTurn1Charge: RunState = {
      ...turn1,
      battle: {
        ...turn1.battle!,
        bossState: {
          ...turn1.battle!.bossState!,
          charge: turn2.battle!.bossState!.charge,
        },
      },
    };
    const stC = new MemoryStorage();
    writeHashValidSave(stC, tamperedTurn1Charge);
    expect(loadRunSave(stC)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
    expect(saveRunState(tamperedTurn1Charge, new MemoryStorage()).ok).toBe(false);

    // Tamper D: battle.turn === 1 with forged turnsSinceCharge: 99999.
    const tamperedTurn1Counter: RunState = {
      ...turn1,
      battle: {
        ...turn1.battle!,
        bossState: {
          ...turn1.battle!.bossState!,
          turnsSinceCharge: 99999,
        },
      },
    };
    const stD = new MemoryStorage();
    writeHashValidSave(stD, tamperedTurn1Counter);
    expect(loadRunSave(stD)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
    expect(saveRunState(tamperedTurn1Counter, new MemoryStorage()).ok).toBe(false);

    // Tamper E: active charging state (charge !== null) with forged non-zero turnsSinceCharge.
    const tamperedChargingCounter: RunState = {
      ...turn2,
      battle: {
        ...turn2.battle!,
        bossState: {
          ...turn2.battle!.bossState!,
          turnsSinceCharge: 1,
        },
      },
    };
    const stE = new MemoryStorage();
    writeHashValidSave(stE, tamperedChargingCounter);
    expect(loadRunSave(stE)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
    expect(saveRunState(tamperedChargingCounter, new MemoryStorage()).ok).toBe(false);

    // Tamper F: non-charging phase 2 state with turnsSinceCharge >= battle.turn (e.g. 99999).
    const tamperedUnboundedCounter: RunState = {
      ...phase2,
      battle: {
        ...phase2.battle!,
        bossState: {
          ...phase2.battle!.bossState!,
          turnsSinceCharge: 99999,
        },
      },
    };
    const stF = new MemoryStorage();
    writeHashValidSave(stF, tamperedUnboundedCounter);
    expect(loadRunSave(stF)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
    expect(saveRunState(tamperedUnboundedCounter, new MemoryStorage()).ok).toBe(false);
  });

  it('[R32-3][P2] enterBattle skips boss phase transition and summon when sole living ally dies during on_enter passives', () => {
    const { exploreState, bossNode } = findFloor3AbyssBossSeed();

    // Synthetic pack extending CONTENT_PACK with two deterministic on_enter passives:
    // 1) Player sole survivor deals heavy on_enter damage pushing corrode_abyss down to its 50% phase threshold;
    // 2) Boss on_enter retaliates and KOs the 1-HP sole player before Turn 1 starts.
    const playerEnterBurst: SkillDef = {
      id: 'test_r32_enter_burst',
      name: 'Enter Burst',
      description: 'Synthetic on_enter damage for R32-3 regression',
      clan: 'ember',
      element: 'earth',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 240,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 240, pierceShield: true }],
    };
    const bossEnterRetaliate: SkillDef = {
      id: 'test_r32_boss_enter_ko',
      name: 'Boss Enter KO',
      description: 'Synthetic boss on_enter retaliation for R32-3 regression',
      clan: 'corrode',
      element: 'water',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 120,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 120, pierceShield: true }],
    };
    const syntheticPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, playerEnterBurst, bossEnterRetaliate],
      species: CONTENT_PACK.species.map((sp) => {
        if (sp.id === 'seal_stele') {
          return { ...sp, skillIds: [...sp.skillIds, playerEnterBurst.id] };
        }
        if (sp.id === 'corrode_abyss') {
          return { ...sp, skillIds: [...sp.skillIds, bossEnterRetaliate.id] };
        }
        return sp;
      }),
    };

    // Strip corrode_silt from codex entries so any accidental phase-2 summon pollutes codex visibly,
    // and leave seal_stele as sole 1-HP survivor with high ATK so its on_enter pushes Boss to <=50%.
    const cleanedEntries = { ...exploreState.codex.entries };
    delete cleanedEntries['corrode_silt'];
    const soleSurvivorPreBattle: RunState = {
      ...exploreState,
      party: {
        ...exploreState.party,
        activeIndex: 0,
        members: [
          {
            ...exploreState.party.members[0]!,
            hp: 1,
            shield: 0,
            atk: 90,
            skillIds: [...exploreState.party.members[0]!.skillIds, playerEnterBurst.id],
          },
        ],
      },
      codex: {
        ...exploreState.codex,
        entries: cleanedEntries,
      },
    };

    const { width, height, tiles, encounters, shrines, sanctuaries, vaults } =
      soleSurvivorPreBattle.dungeon;
    const blocked = new Set<string>([
      ...encounters
        .filter((e) => !e.resolved && e.id !== bossNode.id)
        .map((e) => `${e.pos.x},${e.pos.y}`),
      ...shrines.filter((s) => !s.claimed).map((s) => `${s.pos.x},${s.pos.y}`),
      ...(sanctuaries ?? []).filter((s) => !s.used).map((s) => `${s.pos.x},${s.pos.y}`),
      ...(vaults ?? []).filter((v) => !v.opened).map((v) => `${v.pos.x},${v.pos.y}`),
    ]);
    let postEnter: RunState | null = null;
    for (const d of DIRS) {
      const px = bossNode.pos.x - d.dx;
      const py = bossNode.pos.y - d.dy;
      if (px < 0 || py < 0 || px >= width || py >= height) continue;
      if (tiles[py * width + px] === 'wall' || blocked.has(`${px},${py}`)) continue;
      const pre: RunState = {
        ...soleSurvivorPreBattle,
        dungeon: {
          ...soleSurvivorPreBattle.dungeon,
          playerPos: { x: px, y: py },
        },
      };
      const next = step(pre, { type: 'move', dir: d.dir }, syntheticPack);
      if (next.phase === 'gameover') {
        postEnter = next;
        break;
      }
    }

    expect(postEnter).not.toBeNull();
    const wiped = postEnter!;
    expect(wiped.phase).toBe('gameover');
    expect(wiped.battle).toBeNull();
    expect(wiped.lastEvents.some((ev) => ev.type === 'boss_phase_changed')).toBe(false);
    expect(wiped.lastEvents.some((ev) => ev.type === 'boss_summoned')).toBe(false);
    expect(wiped.codex.entries['corrode_silt']).toBeUndefined();
  });
});
