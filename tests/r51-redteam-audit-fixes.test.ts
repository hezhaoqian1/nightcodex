import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { buildEnemyIntents, computePactFactors } from '../src/sim/battle/combat';
import {
  createRun,
  stateHash,
  step,
  type Direction,
  type EncounterNode,
  type RelicInstance,
  type RunState,
} from '../src/sim/index';

class MemoryStorage implements StorageLike {
  private readonly map = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  public setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  public removeItem(key: string): void {
    this.map.delete(key);
  }
}

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function makeRelic(id: string): RelicInstance {
  return {
    id,
    active: true,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  };
}

function makeResignedStorage(state: RunState): MemoryStorage {
  const storage = new MemoryStorage();
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1_796_083_200_000,
      stateHash: stateHash(state),
      state,
    }),
  );
  return storage;
}

function enterBossOnFloor(
  seed: number,
  targetFloor: number,
  leadSpeciesId: 'corrode_abyss' | 'ember_brazier',
  partySpeciesIds: readonly string[],
  prepareBeforeEnter?: (state: RunState) => RunState,
): RunState {
  let state = createRun(seed, {
    starterParty: partySpeciesIds.map((speciesId) => ({ speciesId })),
    content: CONTENT_PACK,
    maxFloors: 5,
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
  if (prepareBeforeEnter !== undefined) {
    state = prepareBeforeEnter(state);
  }
  const rawBoss = state.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
  if (rawBoss === undefined) {
    throw new Error(`No Floor ${targetFloor} boss encounter for seed=${seed}`);
  }
  const bossNode: EncounterNode = { ...rawBoss, speciesId: leadSpeciesId };
  const encounters = state.dungeon.encounters.map((e) =>
    e.id === bossNode.id ? bossNode : { ...e, resolved: true },
  );
  const shrines = state.dungeon.shrines.map((s) => ({ ...s, claimed: true }));
  const { width, height, tiles } = state.dungeon;
  for (const d of DIRS) {
    const px = bossNode.pos.x - d.dx;
    const py = bossNode.pos.y - d.dy;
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
  throw new Error(`Could not enter Floor ${targetFloor} boss ${leadSpeciesId} on seed=${seed}`);
}

/**
 * Enters Floor 5 `f5_warden_brazier` with a legitimate high-ATK `echo_torch` lead whose `on_enter`
 * passive triggers Phase 2 on Turn 1 entry (spawning `ember_candle` summon), then uses slot-0 single-target
 * attack on boss on Turn 1 to push `f5_warden_brazier` into Phase 3 while leaving the summon alive.
 * Result: `battle.turn === 2`, `bossState.phase === 3`, living summon, `stats.damageDealt > 0`.
 */
function buildLegitTurn2Phase3Brazier(seed = 5101): RunState {
  const entered = enterBossOnFloor(
    seed,
    5,
    'ember_brazier',
    ['echo_torch', 'seal_jade', 'corrode_moss'],
    (st) => ({
      ...st,
      party: {
        ...st.party,
        members: st.party.members.map((m, idx) =>
          idx === 0
            ? { ...m, hp: 300, maxHp: 300, atk: 120, def: 40, spd: 30 }
            : { ...m, hp: 300, maxHp: 300, def: 40 },
        ),
      },
    }),
  );

  expect(entered.phase).toBe('battle');
  expect(entered.battle?.turn).toBe(1);
  expect(entered.battle?.bossState?.archetypeId).toBe('f5_warden_brazier');
  expect(entered.battle?.bossState?.phase).toBe(2);

  // Single-target Turn-1 attack on boss pushes Phase 2 -> Phase 3 while keeping summon alive
  const t2P3 = step(entered, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
  expect(t2P3.phase).toBe('battle');
  expect(t2P3.battle?.turn).toBe(2);
  expect(t2P3.battle?.bossState?.archetypeId).toBe('f5_warden_brazier');
  expect(t2P3.battle?.bossState?.phase).toBe(3);
  expect(t2P3.battle?.enemies[0]?.hp).toBeGreaterThan(0);
  expect(t2P3.battle?.enemies[0]?.element).toBe('earth');
  expect(t2P3.stats.damageDealt).toBeGreaterThan(0);
  // Ensure any summoned add is still alive so Case A isolates the Turn-2 Phase-3 guard cleanly
  const summons = (t2P3.battle?.enemies ?? []).filter((e) => e.uid.startsWith('enemy_summon_'));
  for (const s of summons) {
    expect(s.hp).toBeGreaterThan(0);
  }
  expect(
    t2P3.lastEvents.some(
      (ev) => ev.type === 'boss_phase_changed' && ev.fromPhase === 2 && ev.toPhase === 3,
    ),
  ).toBe(true);
  expect(
    t2P3.lastEvents.some((ev) => ev.type === 'boss_element_shifted' && ev.phase === 3),
  ).toBe(true);

  // Baseline Turn-2 Phase-3 state right after Turn 1 must already save & load cleanly
  const baselineStorage = new MemoryStorage();
  expect(saveRunState(t2P3, baselineStorage)).toEqual({ ok: true });
  expect(loadRunSave(baselineStorage).status).toBe('ok');

  return t2P3;
}

/**
 * Enters Floor 3 `f3_abyss` in Turn-1 Phase-2 (spawning living `enemy_summon_*` `corrode_silt`),
 * then kills the summoned add on Turn 1 while keeping the boss alive.
 * Result: `battle.turn === 2`, `bossState.phase === 2`, dead `enemy_summon_*` (`hp === 0`),
 * `stats.damageDealt > 0`.
 */
function buildLegitTurn1Phase2AbyssWithLiveSummon(seed = 5110): RunState {
  const entered = enterBossOnFloor(
    seed,
    3,
    'corrode_abyss',
    ['echo_chime', 'seal_jade', 'corrode_moss'],
    (st) => ({
      ...st,
      party: {
        ...st.party,
        members: st.party.members.map((m, idx) =>
          idx === 0
            ? { ...m, hp: 300, maxHp: 300, atk: m.atk + 36, def: 40, spd: 30 }
            : { ...m, hp: 300, maxHp: 300, def: 40 },
        ),
      },
      relics: [
        ...st.relics,
        makeRelic('relic_loess_seal'),
        makeRelic('relic_wutong_se'),
        makeRelic('relic_ruin_pestle'),
        makeRelic('relic_bronze_plectrum'),
      ],
    }),
  );

  expect(entered.phase).toBe('battle');
  expect(entered.battle?.turn).toBe(1);
  expect(entered.battle?.bossState?.archetypeId).toBe('f3_abyss');
  expect(entered.battle?.bossState?.phase).toBe(2);
  const summon = entered.battle?.enemies.find((e) => e.uid.startsWith('enemy_summon_'));
  expect(summon, 'Expected Phase-2 boss entry to spawn an enemy_summon_*').toBeDefined();
  expect(summon!.hp).toBeGreaterThan(0);
  expect(entered.stats.damageDealt).toBeGreaterThan(0);
  return entered;
}

function buildLegitTurn2DeadSummonAbyss(seed = 5111): RunState {
  const entered = buildLegitTurn1Phase2AbyssWithLiveSummon(seed);
  const summonIdx = entered.battle!.enemies.findIndex((e) => e.uid.startsWith('enemy_summon_'));
  expect(summonIdx).toBeGreaterThan(0);
  const summonUid = entered.battle!.enemies[summonIdx]!.uid;

  // Kill the Turn-1 summon on Turn 1 while leaving boss alive
  const t2DeadSummon = step(
    entered,
    { type: 'use_skill', skillIndex: 0, targetIndex: summonIdx },
    CONTENT_PACK,
  );
  expect(t2DeadSummon.phase).toBe('battle');
  expect(t2DeadSummon.battle?.turn).toBe(2);
  expect(t2DeadSummon.battle?.bossState?.phase).toBe(2);
  expect(t2DeadSummon.battle?.enemies[0]?.hp).toBeGreaterThan(0);
  const deadSummon = t2DeadSummon.battle?.enemies.find((e) => e.uid === summonUid);
  expect(deadSummon).toBeDefined();
  expect(deadSummon!.hp).toBe(0);
  expect(t2DeadSummon.stats.damageDealt).toBeGreaterThan(0);
  expect(
    t2DeadSummon.lastEvents.some(
      (ev) => ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid === summonUid,
    ),
  ).toBe(true);

  // Baseline Turn-2 Dead-Summon state right after Turn 1 must already save & load cleanly
  const baselineStorage = new MemoryStorage();
  expect(saveRunState(t2DeadSummon, baselineStorage)).toEqual({ ok: true });
  expect(loadRunSave(baselineStorage).status).toBe('ok');

  return t2DeadSummon;
}

describe('R51 Scoped Read-Only Audit Fixes ([R51-1][P1]: Turn-2 Boss Phase-3 & Dead-Summon saves after non-advancing Turn-2 inputs)', () => {
  describe('Legitimate Case A: Turn-2 Phase-3 f5_warden_brazier save after non-advancing Turn-2 input', () => {
    it('allows saveRunState + loadRunSave after failed boss flee on Turn 2 Phase 3', () => {
      const t2P3 = buildLegitTurn2Phase3Brazier(5101);
      const afterFlee = step(t2P3, { type: 'flee' }, CONTENT_PACK);

      expect(afterFlee.phase).toBe('battle');
      expect(afterFlee.battle?.turn).toBe(2);
      expect(afterFlee.battle?.bossState?.phase).toBe(3);
      expect(afterFlee.lastEvents).toEqual([
        { type: 'fled', succeeded: false, hostilityDelta: 0 },
      ]);

      const storage = new MemoryStorage();
      const saveRes = saveRunState(afterFlee, storage);
      expect(saveRes, `Expected Turn-2 Phase-3 post-flee save to succeed: ${JSON.stringify(saveRes)}`).toEqual({
        ok: true,
      });
      const loadRes = loadRunSave(storage);
      expect(loadRes.status).toBe('ok');
      if (loadRes.status === 'ok') {
        expect(loadRes.data.state.battle?.turn).toBe(2);
        expect(loadRes.data.state.battle?.bossState?.phase).toBe(3);
      }
    });

    it('allows saveRunState + loadRunSave after ignored switch_active (same member) on Turn 2 Phase 3', () => {
      const t2P3 = buildLegitTurn2Phase3Brazier(5102);
      const afterIgnored = step(
        t2P3,
        { type: 'switch_active', memberIndex: t2P3.party.activeIndex },
        CONTENT_PACK,
      );

      expect(afterIgnored.phase).toBe('battle');
      expect(afterIgnored.battle?.turn).toBe(2);
      expect(afterIgnored.battle?.bossState?.phase).toBe(3);
      expect(afterIgnored.lastEvents).toEqual([
        { type: 'action_ignored', inputType: 'switch_active', reason: 'member_already_active' },
      ]);

      const storage = new MemoryStorage();
      const saveRes = saveRunState(afterIgnored, storage);
      expect(
        saveRes,
        `Expected Turn-2 Phase-3 post-action_ignored save to succeed: ${JSON.stringify(saveRes)}`,
      ).toEqual({ ok: true });
      const loadRes = loadRunSave(storage);
      expect(loadRes.status).toBe('ok');
      if (loadRes.status === 'ok') {
        expect(loadRes.data.state.battle?.turn).toBe(2);
        expect(loadRes.data.state.battle?.bossState?.phase).toBe(3);
      }
    });
  });

  describe('Legitimate Case B: Turn-2 Dead-Summon boss save after non-advancing Turn-2 input', () => {
    it('allows saveRunState + loadRunSave after failed boss flee on Turn 2 with a Turn-1-killed summon', () => {
      const t2DeadSummon = buildLegitTurn2DeadSummonAbyss(5111);
      const afterFlee = step(t2DeadSummon, { type: 'flee' }, CONTENT_PACK);

      expect(afterFlee.phase).toBe('battle');
      expect(afterFlee.battle?.turn).toBe(2);
      expect(
        afterFlee.battle?.enemies.some((e) => e.uid.startsWith('enemy_summon_') && e.hp === 0),
      ).toBe(true);
      expect(afterFlee.lastEvents).toEqual([
        { type: 'fled', succeeded: false, hostilityDelta: 0 },
      ]);

      const storage = new MemoryStorage();
      const saveRes = saveRunState(afterFlee, storage);
      expect(
        saveRes,
        `Expected Turn-2 dead-summon post-flee save to succeed: ${JSON.stringify(saveRes)}`,
      ).toEqual({ ok: true });
      const loadRes = loadRunSave(storage);
      expect(loadRes.status).toBe('ok');
      if (loadRes.status === 'ok') {
        expect(loadRes.data.state.battle?.turn).toBe(2);
        expect(
          loadRes.data.state.battle?.enemies.some(
            (e) => e.uid.startsWith('enemy_summon_') && e.hp === 0,
          ),
        ).toBe(true);
      }
    });

    it('allows saveRunState + loadRunSave after ignored switch_active (same member) on Turn 2 with a Turn-1-killed summon', () => {
      const t2DeadSummon = buildLegitTurn2DeadSummonAbyss(5112);
      const afterIgnored = step(
        t2DeadSummon,
        { type: 'switch_active', memberIndex: t2DeadSummon.party.activeIndex },
        CONTENT_PACK,
      );

      expect(afterIgnored.phase).toBe('battle');
      expect(afterIgnored.battle?.turn).toBe(2);
      expect(
        afterIgnored.battle?.enemies.some((e) => e.uid.startsWith('enemy_summon_') && e.hp === 0),
      ).toBe(true);
      expect(afterIgnored.lastEvents).toEqual([
        { type: 'action_ignored', inputType: 'switch_active', reason: 'member_already_active' },
      ]);

      const storage = new MemoryStorage();
      const saveRes = saveRunState(afterIgnored, storage);
      expect(
        saveRes,
        `Expected Turn-2 dead-summon post-action_ignored save to succeed: ${JSON.stringify(saveRes)}`,
      ).toEqual({ ok: true });
      const loadRes = loadRunSave(storage);
      expect(loadRes.status).toBe('ok');
      if (loadRes.status === 'ok') {
        expect(loadRes.data.state.battle?.turn).toBe(2);
        expect(
          loadRes.data.state.battle?.enemies.some(
            (e) => e.uid.startsWith('enemy_summon_') && e.hp === 0,
          ),
        ).toBe(true);
      }
    });
  });

  describe('Anti-tamper negative controls (MUST STILL REJECT on both saveRunState & re-signed loadRunSave)', () => {
    it('rejects forged Turn-2 Phase-3 saves with damageDealt=0, empty lastEvents, invalid flee, or multi-event lastEvents', () => {
      const t2P3 = buildLegitTurn2Phase3Brazier(5121);
      const afterFlee = step(t2P3, { type: 'flee' }, CONTENT_PACK);
      const afterIgnored = step(
        t2P3,
        { type: 'switch_active', memberIndex: t2P3.party.activeIndex },
        CONTENT_PACK,
      );

      const forgedCases: ReadonlyArray<readonly [string, RunState]> = [
        [
          'Turn-2 Phase-3 damageDealt=0 + flee',
          { ...afterFlee, stats: { ...afterFlee.stats, damageDealt: 0 } },
        ],
        [
          'Turn-2 Phase-3 damageDealt=0 + action_ignored',
          { ...afterIgnored, stats: { ...afterIgnored.stats, damageDealt: 0 } },
        ],
        [
          'Turn-2 Phase-3 empty lastEvents',
          { ...afterFlee, lastEvents: [] },
        ],
        [
          'Turn-2 Phase-3 forged fled(succeeded: true)',
          { ...afterFlee, lastEvents: [{ type: 'fled', succeeded: true, hostilityDelta: 0 }] },
        ],
        [
          'Turn-2 Phase-3 forged fled(hostilityDelta: 5)',
          { ...afterFlee, lastEvents: [{ type: 'fled', succeeded: false, hostilityDelta: 5 }] },
        ],
        [
          'Turn-2 Phase-3 multi-event [fled, action_ignored]',
          {
            ...afterFlee,
            lastEvents: [
              { type: 'fled', succeeded: false, hostilityDelta: 0 },
              {
                type: 'action_ignored',
                inputType: 'switch_active',
                reason: 'member_already_active',
              },
            ],
          },
        ],
      ];

      for (const [label, forged] of forgedCases) {
        expect(
          saveRunState(forged, new MemoryStorage()),
          `saveRunState must reject (${label})`,
        ).toEqual({ ok: false, reason: 'invalid_run_fields' });
        expect(
          loadRunSave(makeResignedStorage(forged)),
          `loadRunSave must reject (${label})`,
        ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
      }
    });

    it('still rejects Turn-1 (battle.turn === 1) dead enemy_summon_* even with valid flee/action_ignored and damageDealt > 0', () => {
      const t1Live = buildLegitTurn1Phase2AbyssWithLiveSummon(5122);
      const t1Flee = step(t1Live, { type: 'flee' }, CONTENT_PACK);
      const t1Ignored = step(
        t1Live,
        { type: 'switch_active', memberIndex: t1Live.party.activeIndex },
        CONTENT_PACK,
      );

      // Non-vacuous positive control: live-summon Turn-1 post-flee & post-action_ignored MUST PASS
      expect(saveRunState(t1Flee, new MemoryStorage())).toEqual({ ok: true });
      expect(loadRunSave(makeResignedStorage(t1Flee)).status).toBe('ok');
      expect(saveRunState(t1Ignored, new MemoryStorage())).toEqual({ ok: true });
      expect(loadRunSave(makeResignedStorage(t1Ignored)).status).toBe('ok');

      const killSummonCleanly = (base: RunState): RunState => {
        const battle = base.battle!;
        const deadEnemies = battle.enemies.map((e) =>
          e.uid.startsWith('enemy_summon_') ? { ...e, hp: 0, shield: 0 } : e,
        );
        const livingCount = deadEnemies.filter((e) => e.hp > 0).length;
        const bossEnemy = deadEnemies[0]!;
        const pactFactors = computePactFactors(
          bossEnemy,
          base.party,
          base.floorHostility,
          true,
          false,
          livingCount,
          CONTENT_PACK,
          0,
          0,
          undefined,
          undefined,
          false,
        );
        const enemyIntents = buildEnemyIntents(
          deadEnemies,
          base.party.members[base.party.activeIndex]!,
          battle.turn,
          CONTENT_PACK,
          battle.skillCooldowns,
          base.party.members.filter((m) => m.hp > 0).length,
          base.party.members,
          0,
          battle.bossState,
        );
        return {
          ...base,
          battle: {
            ...battle,
            enemies: deadEnemies,
            pactFactors,
            enemyIntents,
          },
        };
      };

      const forgedT1DeadFlee = killSummonCleanly(t1Flee);
      const forgedT1DeadIgnored = killSummonCleanly(t1Ignored);

      expect(forgedT1DeadFlee.battle?.turn).toBe(1);
      expect(forgedT1DeadFlee.stats.damageDealt).toBeGreaterThan(0);
      expect(forgedT1DeadIgnored.battle?.turn).toBe(1);
      expect(forgedT1DeadIgnored.stats.damageDealt).toBeGreaterThan(0);

      for (const [label, forged] of [
        ['Turn-1 dead summon + flee + damageDealt > 0', forgedT1DeadFlee],
        ['Turn-1 dead summon + action_ignored + damageDealt > 0', forgedT1DeadIgnored],
      ] as const) {
        expect(
          saveRunState(forged, new MemoryStorage()),
          `saveRunState must reject (${label})`,
        ).toEqual({ ok: false, reason: 'invalid_run_fields' });
        expect(
          loadRunSave(makeResignedStorage(forged)),
          `loadRunSave must reject (${label})`,
        ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
      }
    });

    it('still rejects forged Turn-2 dead enemy_summon_* with damageDealt=0, empty lastEvents, invalid flee, or multi-event lastEvents', () => {
      const t2DeadSummon = buildLegitTurn2DeadSummonAbyss(5123);
      const afterFlee = step(t2DeadSummon, { type: 'flee' }, CONTENT_PACK);
      const afterIgnored = step(
        t2DeadSummon,
        { type: 'switch_active', memberIndex: t2DeadSummon.party.activeIndex },
        CONTENT_PACK,
      );

      const forgedCases: ReadonlyArray<readonly [string, RunState]> = [
        [
          'Turn-2 dead summon damageDealt=0 + flee',
          { ...afterFlee, stats: { ...afterFlee.stats, damageDealt: 0 } },
        ],
        [
          'Turn-2 dead summon damageDealt=0 + action_ignored',
          { ...afterIgnored, stats: { ...afterIgnored.stats, damageDealt: 0 } },
        ],
        [
          'Turn-2 dead summon empty lastEvents',
          { ...afterFlee, lastEvents: [] },
        ],
        [
          'Turn-2 dead summon forged fled(succeeded: true)',
          { ...afterFlee, lastEvents: [{ type: 'fled', succeeded: true, hostilityDelta: 0 }] },
        ],
        [
          'Turn-2 dead summon forged fled(hostilityDelta: 5)',
          { ...afterFlee, lastEvents: [{ type: 'fled', succeeded: false, hostilityDelta: 5 }] },
        ],
        [
          'Turn-2 dead summon multi-event [fled, action_ignored]',
          {
            ...afterFlee,
            lastEvents: [
              { type: 'fled', succeeded: false, hostilityDelta: 0 },
              {
                type: 'action_ignored',
                inputType: 'switch_active',
                reason: 'member_already_active',
              },
            ],
          },
        ],
      ];

      for (const [label, forged] of forgedCases) {
        expect(
          saveRunState(forged, new MemoryStorage()),
          `saveRunState must reject (${label})`,
        ).toEqual({ ok: false, reason: 'invalid_run_fields' });
        expect(
          loadRunSave(makeResignedStorage(forged)),
          `loadRunSave must reject (${label})`,
        ).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
      }
    });
  });
});
