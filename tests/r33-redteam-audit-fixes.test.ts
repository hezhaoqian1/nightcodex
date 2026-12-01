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
  type Direction,
  type EncounterNode,
  type RunState,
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

const TEST_PARTY = [
  { speciesId: 'seal_stele' },
  { speciesId: 'corrode_thorn' },
  { speciesId: 'ember_candle' },
] as const;

function writeHashValidSave(storage: StorageLike, state: RunState): void {
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796300000000,
      stateHash: stateHash(state),
      state,
    }),
  );
}

function descendToFloor(
  seed: number,
  targetFloor: number,
  extraOpts: Partial<Parameters<typeof createRun>[1]> = {},
): RunState {
  let state = createRun(seed, {
    starterParty: TEST_PARTY,
    content: CONTENT_PACK,
    maxFloors: 5,
    ...extraOpts,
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
    state = step(onStairs, { type: 'interact' }, CONTENT_PACK);
    expect(state.floor).toBe(floor + 1);
  }
  return state;
}

function stepOntoTile(state: RunState, targetPos: { readonly x: number; readonly y: number }): RunState {
  const { width, height, tiles, encounters, shrines, sanctuaries, vaults, altars } = state.dungeon;
  const blocked = new Set<string>([
    ...encounters
      .filter((e) => !e.resolved && (e.pos.x !== targetPos.x || e.pos.y !== targetPos.y))
      .map((e) => `${e.pos.x},${e.pos.y}`),
    ...shrines
      .filter((s) => !s.claimed && (s.pos.x !== targetPos.x || s.pos.y !== targetPos.y))
      .map((s) => `${s.pos.x},${s.pos.y}`),
    ...(sanctuaries ?? [])
      .filter((s) => !s.used && (s.pos.x !== targetPos.x || s.pos.y !== targetPos.y))
      .map((s) => `${s.pos.x},${s.pos.y}`),
    ...(vaults ?? [])
      .filter((v) => !v.opened && (v.pos.x !== targetPos.x || v.pos.y !== targetPos.y))
      .map((v) => `${v.pos.x},${v.pos.y}`),
    ...(altars ?? [])
      .filter((a) => !a.used && (a.pos.x !== targetPos.x || a.pos.y !== targetPos.y))
      .map((a) => `${a.pos.x},${a.pos.y}`),
  ]);
  for (const d of DIRS) {
    const px = targetPos.x - d.dx;
    const py = targetPos.y - d.dy;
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
    const next = step(pre, { type: 'move', dir: d.dir }, CONTENT_PACK);
    if (
      next.phase === 'battle' ||
      (next.dungeon.playerPos.x === targetPos.x && next.dungeon.playerPos.y === targetPos.y)
    ) {
      return next;
    }
  }
  throw new Error(`Could not step onto (${targetPos.x}, ${targetPos.y})`);
}

function stepIntoEncounter(state: RunState, encounter: EncounterNode): RunState {
  const next = stepOntoTile(state, encounter.pos);
  expect(next.phase).toBe('battle');
  expect(next.battle?.encounterId).toBe(encounter.id);
  return next;
}

describe('R33 RedTeam quality audit regression suite', () => {
  it('[R33-1][P1] resolveBossVictoryRewards preserves used sight_pact altar vision bonus when awarding boss trophy relic', () => {
    let setupState: RunState | null = null;
    let bossNode: EncounterNode | null = null;
    for (let seed = 1; seed <= 300; seed += 1) {
      const f3 = descendToFloor(seed, 3, { altarMode: true });
      const sightAltar = f3.dungeon.altars?.find((a) => !a.used && a.kind === 'sight_pact');
      const boss = f3.dungeon.encounters.find(
        (e) => e.tier === 'boss' && !e.resolved && e.speciesId === 'corrode_abyss',
      );
      if (sightAltar !== undefined && boss !== undefined) {
        const enteredAltar = stepOntoTile(f3, sightAltar.pos);
        if (enteredAltar.pendingAltarId === sightAltar.id) {
          setupState = step(
            enteredAltar,
            { type: 'choose_altar', choice: 'offer' },
            CONTENT_PACK,
          );
          bossNode = boss;
          break;
        }
      }
    }
    expect(setupState).not.toBeNull();
    expect(bossNode).not.toBeNull();

    const afterAltar = setupState!;
    expect(afterAltar.dungeon.visionRadius).toBe(9); // base 7 + sight_pact 2
    expect(afterAltar.dungeon.altars?.some((a) => a.used && a.kind === 'sight_pact')).toBe(true);

    // Enter F3 boss battle, place boss in Phase 2 at 1 HP with escort down, then finish Boss cleanly.
    const bossBattle = stepIntoEncounter(afterAltar, bossNode!);
    const finishSetup: RunState = {
      ...bossBattle,
      battle: {
        ...bossBattle.battle!,
        bossState: {
          ...bossBattle.battle!.bossState!,
          phase: 2,
          charge: null,
          turnsSinceCharge: 0,
        },
        enemies: bossBattle.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: 1, shield: 0 } : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const afterBossWin = step(
      finishSetup,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterBossWin.phase).toBe('explore');
    const defeatedEv = afterBossWin.lastEvents.find((ev) => ev.type === 'boss_defeated');
    expect(defeatedEv).toBeDefined();
    if (defeatedEv?.type === 'boss_defeated') {
      expect(defeatedEv.relicRewardGranted).toBe(true);
    }
    // Paid sight_pact (+2 vision) must NEVER be wiped back down to 7 on boss victory!
    expect(afterBossWin.dungeon.visionRadius).toBeGreaterThanOrEqual(9);
  });

  it('[R33-2][P1] saveRunState validates run shape before clearing existing save so malformed terminal/corrupted objects never destroy valid saves', () => {
    const storage = new MemoryStorage();
    const valid = createRun(11, {
      starterParty: TEST_PARTY,
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    expect(saveRunState(valid, storage, () => 1796300000000)).toEqual({ ok: true });
    expect(loadRunSave(storage).status).toBe('ok');

    // Malformed gameover shell with empty dungeon/codex/stats/rngState must NOT erase the valid save.
    const malformedTerminal = {
      version: 1,
      phase: 'gameover',
      party: { members: [] },
      dungeon: {},
      codex: {},
      stats: {},
      rngState: [],
    } as unknown as RunState;
    expect(saveRunState(malformedTerminal, storage, () => 1796300001000)).toEqual({
      ok: false,
      reason: 'invalid_run_fields',
    });
    expect(loadRunSave(storage).status).toBe('ok');

    // Empty-party state (even with otherwise valid fields) must be rejected non-destructively without erasing valid save.
    const emptyPartyValidShell: RunState = {
      ...valid,
      party: { ...valid.party, members: [], activeIndex: 0 },
    };
    expect(saveRunState(emptyPartyValidShell, storage, () => 1796300002000)).toEqual({
      ok: false,
      reason: 'invalid_run_fields',
    });
    expect(loadRunSave(storage).status).toBe('ok');

    // Genuine terminal gameover run (structurally valid) MUST still clear the stale run slot.
    const validGameover: RunState = {
      ...valid,
      phase: 'gameover',
      battle: null,
      party: {
        ...valid.party,
        members: valid.party.members.map((m) => ({ ...m, hp: 0 })),
      },
      stats: {
        ...valid.stats,
        deathFloor: 1,
        deathCause: 'party_defeated',
      },
    };
    expect(saveRunState(validGameover, storage, () => 1796300003000)).toEqual({
      ok: false,
      reason: 'invalid_phase',
    });
    expect(loadRunSave(storage).status).toBe('empty');
  });

  it('[R33-3][P1] stepping on a hidden trap (visible: false) reveals it (visible: true) so subsequent saveRunState succeeds', () => {
    let trapRun: RunState | null = null;
    let trapId = '';
    let trapPos: { readonly x: number; readonly y: number } | null = null;
    for (let seed = 1; seed <= 80; seed += 1) {
      const r = createRun(seed, {
        starterParty: TEST_PARTY,
        content: CONTENT_PACK,
        maxFloors: 5,
        trapMode: true,
      });
      const firstTrap = r.dungeon.traps?.[0];
      if (firstTrap !== undefined) {
        trapId = firstTrap.id;
        trapPos = firstTrap.pos;
        trapRun = {
          ...r,
          dungeon: {
            ...r.dungeon,
            traps: r.dungeon.traps!.map((t) =>
              t.id === firstTrap.id ? { ...t, triggered: false, disarmed: false, visible: false } : t,
            ),
          },
        };
        break;
      }
    }
    expect(trapRun).not.toBeNull();
    expect(trapPos).not.toBeNull();

    // Before stepping: hidden untriggered trap is save-valid.
    const preStorage = new MemoryStorage();
    expect(saveRunState(trapRun!, preStorage, () => 1796300000000)).toEqual({ ok: true });
    expect(loadRunSave(preStorage).status).toBe('ok');

    // Step onto hidden trap -> must set triggered: true AND visible: true so saveRunState stays valid.
    const afterTrap = stepOntoTile(trapRun!, trapPos!);
    const updatedTrap = afterTrap.dungeon.traps?.find((t) => t.id === trapId);
    expect(updatedTrap?.triggered).toBe(true);
    expect(updatedTrap?.visible).toBe(true);

    const postStorage = new MemoryStorage();
    expect(saveRunState(afterTrap, postStorage, () => 1796300001000)).toEqual({ ok: true });
    const loaded = loadRunSave(postStorage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(stateHash(loaded.data.state)).toBe(stateHash(afterTrap));
    }
  });

  it('[R33-4][P1] loadRunSave rejects forged battle.triggeredOnceKeys ownership and unbacked inflated dungeon.visionRadius', () => {
    const f1 = createRun(7, {
      starterParty: TEST_PARTY,
      content: CONTENT_PACK,
      maxFloors: 5,
    });

    // Tamper A: Floor 1 with 0 relics and 0 sight_pact altars forging dungeon.visionRadius = 12 (or 9).
    for (const forgedVision of [9, 12]) {
      const tamperedVision: RunState = {
        ...f1,
        dungeon: {
          ...f1.dungeon,
          visionRadius: forgedVision,
        },
      };
      const st = new MemoryStorage();
      writeHashValidSave(st, tamperedVision);
      expect(loadRunSave(st), `visionRadius=${forgedVision}`).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
      expect(saveRunState(tamperedVision, new MemoryStorage()).ok).toBe(false);
    }

    // Tamper B: Battle state forging triggeredOnceKeys for unowned relic or nonexistent participant/affix.
    const enc = f1.dungeon.encounters.find((e) => !e.resolved)!;
    const inBattle = stepIntoEncounter(f1, enc);
    const forgedRelicKeyBattle: RunState = {
      ...inBattle,
      battle: {
        ...inBattle.battle!,
        triggeredOnceKeys: ['relic:fake_relic:99'],
      },
    };
    const stRelic = new MemoryStorage();
    writeHashValidSave(stRelic, forgedRelicKeyBattle);
    expect(loadRunSave(stRelic)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    const forgedAffixKeyBattle: RunState = {
      ...inBattle,
      battle: {
        ...inBattle.battle!,
        triggeredOnceKeys: ['fake_uid:affix:fake_affix:99'],
      },
    };
    const stAffix = new MemoryStorage();
    writeHashValidSave(stAffix, forgedAffixKeyBattle);
    expect(loadRunSave(stAffix)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // Reject a real oncePerBattle affix key when the referenced participant does NOT own that affix.
    const realOnceAffix = CONTENT_PACK.affixes.find((a) =>
      (a.effects ?? []).some((e) => e.oncePerBattle === true),
    );
    expect(realOnceAffix).toBeDefined();
    const onceIdx = realOnceAffix!.effects!.findIndex((e) => e.oncePerBattle === true);
    const activeUid = inBattle.party.members[0]!.uid;
    const unownedAffixBattle: RunState = {
      ...inBattle,
      party: {
        ...inBattle.party,
        members: inBattle.party.members.map((m, idx) =>
          idx === 0 ? { ...m, affixes: m.affixes.filter((a) => a !== realOnceAffix!.id) } : m,
        ),
      },
      battle: {
        ...inBattle.battle!,
        triggeredOnceKeys: [`${activeUid}:affix:${realOnceAffix!.id}:${onceIdx}`],
      },
    };
    const stUnowned = new MemoryStorage();
    writeHashValidSave(stUnowned, unownedAffixBattle);
    expect(loadRunSave(stUnowned)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // Accept the same key when the battle participant genuinely owns that oncePerBattle affix.
    const ownedAffixBattle: RunState = {
      ...inBattle,
      party: {
        ...inBattle.party,
        members: inBattle.party.members.map((m, idx) =>
          idx === 0 ? { ...m, affixes: [...m.affixes.filter((a) => a !== realOnceAffix!.id), realOnceAffix!.id] } : m,
        ),
      },
      battle: {
        ...inBattle.battle!,
        triggeredOnceKeys: [`${activeUid}:affix:${realOnceAffix!.id}:${onceIdx}`],
      },
    };
    const stOwned = new MemoryStorage();
    expect(saveRunState(ownedAffixBattle, stOwned, () => 1796300000000)).toEqual({ ok: true });
    expect(loadRunSave(stOwned).status).toBe('ok');
  });

  it('[R33-5][P2] handleChooseAltar clamps NaN hpCostPct and NaN dungeon.visionRadius into legal [min, max] bounds', () => {
    let pendingVitality: RunState | null = null;
    let pendingSight: RunState | null = null;
    for (let seed = 1; seed <= 120 && (pendingVitality === null || pendingSight === null); seed += 1) {
      const f1 = createRun(seed, {
        starterParty: TEST_PARTY,
        content: CONTENT_PACK,
        maxFloors: 5,
        altarMode: true,
      });
      const altar = f1.dungeon.altars?.[0];
      if (altar === undefined) continue;
      const entered = stepOntoTile(f1, altar.pos);
      if (entered.pendingAltarId !== altar.id) continue;
      if (altar.kind === 'vitality_pact' && pendingVitality === null) {
        pendingVitality = entered;
      } else if (altar.kind === 'sight_pact' && pendingSight === null) {
        pendingSight = entered;
      }
    }
    expect(pendingVitality).not.toBeNull();
    expect(pendingSight).not.toBeNull();

    // NaN hpCostPct must clamp to MIN_ALTAR_HP_COST_PCT (10%), NOT fall back to 0 (which only sacrificed 1 HP/member).
    const nanCostAltar: RunState = {
      ...pendingVitality!,
      dungeon: {
        ...pendingVitality!.dungeon,
        altars: pendingVitality!.dungeon.altars!.map((a) =>
          a.id === pendingVitality!.pendingAltarId ? { ...a, hpCostPct: Number.NaN } : a,
        ),
      },
    };
    const resolvedCost = step(nanCostAltar, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
    const costEv = resolvedCost.lastEvents.find((ev) => ev.type === 'altar_resolved');
    expect(costEv?.type).toBe('altar_resolved');
    if (costEv?.type === 'altar_resolved') {
      // With 3 starters (~84-110 maxHp), 10% floor sacrifice across 3 members is >= 24 HP (far above 3 HP from 0%).
      expect(costEv.hpSacrificed).toBeGreaterThanOrEqual(20);
    }

    // NaN visionRadius on sight_pact must clamp base to MIN_VISION_RADIUS (3) -> boosted 5 (>= 3), NEVER 2!
    const nanVisionAltar: RunState = {
      ...pendingSight!,
      dungeon: {
        ...pendingSight!.dungeon,
        visionRadius: Number.NaN,
      },
    };
    const resolvedSight = step(nanVisionAltar, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
    expect(resolvedSight.dungeon.visionRadius).toBeGreaterThanOrEqual(5);
  });
});
