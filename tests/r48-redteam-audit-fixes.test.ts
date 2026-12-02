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

function makeRawStorageWithState(state: RunState): MemoryStorage {
  const storage = new MemoryStorage();
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1700000000000,
      stateHash: stateHash(state),
      state,
    }),
  );
  return storage;
}

function enterFloor3Boss(
  seed: number,
  leadSpeciesId: 'corrode_abyss' | 'ember_kiln' | 'corrode_fume',
  partySpeciesIds: readonly string[],
  prepareBeforeEnter?: (state: RunState) => RunState,
): RunState {
  let state = createRun(seed, {
    starterParty: partySpeciesIds.map((speciesId) => ({ speciesId })),
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  for (let floor = 1; floor < 3; floor += 1) {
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
    throw new Error(`No Floor 3 boss encounter for seed=${seed}`);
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
  throw new Error(`Could not enter Floor 3 boss ${leadSpeciesId} on seed=${seed}`);
}

function enterTurn1Phase2Abyss(seed = 4801): RunState {
  const entered = enterFloor3Boss(
    seed,
    'corrode_abyss',
    ['echo_chime', 'seal_jade', 'corrode_moss'],
    (st) => ({
      ...st,
      party: {
        ...st.party,
        members: st.party.members.map((m, idx) => (idx === 0 ? { ...m, atk: m.atk + 36 } : m)),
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
  expect(entered.lastEvents.some((ev) => ev.type === 'boss_phase_changed')).toBe(true);
  return entered;
}

describe('R48 Red-Team Save Validation Audit Fixes (R48-1 & R48-3)', () => {
  describe('R48-1 [P1]: Legitimate Turn-1 Phase-2 boss run remains saveable & loadable after non-advancing Turn-1 inputs', () => {
    it('allows saveRunState + loadRunSave after Turn-1 Phase-2 entry followed by failed boss flee', () => {
      const entered = enterTurn1Phase2Abyss(4801);
      const afterFlee = step(entered, { type: 'flee' }, CONTENT_PACK);

      expect(afterFlee.phase).toBe('battle');
      expect(afterFlee.battle?.turn).toBe(1);
      expect(afterFlee.battle?.bossState?.phase).toBe(2);
      expect(afterFlee.lastEvents).toEqual([
        { type: 'fled', succeeded: false, hostilityDelta: 0 },
      ]);

      const storage = new MemoryStorage();
      const saveRes = saveRunState(afterFlee, storage);
      expect(saveRes, `Expected Turn-1 Phase-2 post-flee save to succeed: ${JSON.stringify(saveRes)}`).toEqual({
        ok: true,
      });
      const loadRes = loadRunSave(storage);
      expect(loadRes.status).toBe('ok');
      if (loadRes.status === 'ok') {
        expect(loadRes.data.state.battle?.turn).toBe(1);
        expect(loadRes.data.state.battle?.bossState?.phase).toBe(2);
      }
    });

    it('allows saveRunState + loadRunSave after Turn-1 Phase-2 entry followed by ignored attempt_pact', () => {
      const entered = enterTurn1Phase2Abyss(4802);
      const afterPact = step(entered, { type: 'attempt_pact' }, CONTENT_PACK);

      expect(afterPact.phase).toBe('battle');
      expect(afterPact.battle?.turn).toBe(1);
      expect(afterPact.battle?.bossState?.phase).toBe(2);
      expect(afterPact.lastEvents).toHaveLength(1);
      expect(afterPact.lastEvents[0]?.type).toBe('action_ignored');

      const storage = new MemoryStorage();
      const saveRes = saveRunState(afterPact, storage);
      expect(saveRes, `Expected Turn-1 Phase-2 post-attempt_pact save to succeed: ${JSON.stringify(saveRes)}`).toEqual({
        ok: true,
      });
      const loadRes = loadRunSave(storage);
      expect(loadRes.status).toBe('ok');
    });

    it('allows saveRunState + loadRunSave after Turn-1 Phase-2 entry followed by ignored switch_active (same member)', () => {
      const entered = enterTurn1Phase2Abyss(4803);
      const afterSwitch = step(entered, { type: 'switch_active', memberIndex: 0 }, CONTENT_PACK);

      expect(afterSwitch.phase).toBe('battle');
      expect(afterSwitch.battle?.turn).toBe(1);
      expect(afterSwitch.battle?.bossState?.phase).toBe(2);
      expect(afterSwitch.lastEvents).toEqual([
        { type: 'action_ignored', inputType: 'switch_active', reason: 'member_already_active' },
      ]);

      const storage = new MemoryStorage();
      const saveRes = saveRunState(afterSwitch, storage);
      expect(saveRes, `Expected Turn-1 Phase-2 post-switch_active save to succeed: ${JSON.stringify(saveRes)}`).toEqual({
        ok: true,
      });
      const loadRes = loadRunSave(storage);
      expect(loadRes.status).toBe('ok');
    });

    it('still rejects forged Turn-1 Phase-2 saves with shield=0, empty lastEvents, encounter_triggered-only, invalid flee, or tampered boss_phase_changed', () => {
      const entered = enterTurn1Phase2Abyss(4804);
      const afterFlee = step(entered, { type: 'flee' }, CONTENT_PACK);
      const afterSwitch = step(entered, { type: 'switch_active', memberIndex: 0 }, CONTENT_PACK);

      // 1. Shield wiped to 0 (even with legitimate failed flee or action_ignored lastEvents)
      const forgedShieldZeroEntry: RunState = {
        ...entered,
        battle: {
          ...entered.battle!,
          enemies: entered.battle!.enemies.map((e, idx) => (idx === 0 ? { ...e, shield: 0 } : e)),
        },
      };
      const forgedShieldZeroFlee: RunState = {
        ...afterFlee,
        battle: {
          ...afterFlee.battle!,
          enemies: afterFlee.battle!.enemies.map((e, idx) => (idx === 0 ? { ...e, shield: 0 } : e)),
        },
      };
      const forgedShieldZeroIgnored: RunState = {
        ...afterSwitch,
        battle: {
          ...afterSwitch.battle!,
          enemies: afterSwitch.battle!.enemies.map((e, idx) => (idx === 0 ? { ...e, shield: 0 } : e)),
        },
      };

      // 2. Empty lastEvents
      const forgedEmptyEvents: RunState = {
        ...entered,
        lastEvents: [],
      };

      // 3. Only encounter_triggered / battle-entry events (missing boss_phase_changed)
      const encounterTriggeredEv = entered.lastEvents.find((ev) => ev.type === 'encounter_triggered');
      expect(encounterTriggeredEv).toBeDefined();
      const forgedEncounterTriggeredOnly: RunState = {
        ...entered,
        lastEvents: [encounterTriggeredEv!],
      };
      const forgedStrippedPhaseEv: RunState = {
        ...entered,
        lastEvents: entered.lastEvents.filter((ev) => ev.type !== 'boss_phase_changed'),
      };

      // 4. Tampered boss_phase_changed (wrong bossUid & wrong fromPhase)
      const forgedTamperedPhaseUid: RunState = {
        ...entered,
        lastEvents: entered.lastEvents.map((ev) =>
          ev.type === 'boss_phase_changed' ? { ...ev, bossUid: 'enemy_forged_uid' } : ev,
        ),
      };
      const forgedTamperedPhaseFrom: RunState = {
        ...entered,
        lastEvents: entered.lastEvents.map((ev) =>
          ev.type === 'boss_phase_changed' ? { ...ev, fromPhase: 2, toPhase: 2 } : ev,
        ),
      };

      // 5. Forged flee with succeeded: true or hostilityDelta > 0, or multi-event action_ignored + encounter_triggered
      const forgedFleeSucceeded: RunState = {
        ...entered,
        lastEvents: [{ type: 'fled', succeeded: true, hostilityDelta: 0 }],
      };
      const forgedFleeHostility: RunState = {
        ...entered,
        lastEvents: [{ type: 'fled', succeeded: false, hostilityDelta: 5 }],
      };
      const forgedMultiIgnored: RunState = {
        ...entered,
        lastEvents: [
          encounterTriggeredEv!,
          { type: 'action_ignored', inputType: 'switch_active', reason: 'member_already_active' },
        ],
      };

      const forgedCases: ReadonlyArray<readonly [string, RunState]> = [
        ['shield=0 on entry', forgedShieldZeroEntry],
        ['shield=0 after flee', forgedShieldZeroFlee],
        ['shield=0 after action_ignored', forgedShieldZeroIgnored],
        ['empty lastEvents', forgedEmptyEvents],
        ['encounter_triggered only', forgedEncounterTriggeredOnly],
        ['stripped boss_phase_changed', forgedStrippedPhaseEv],
        ['tampered boss_phase_changed bossUid', forgedTamperedPhaseUid],
        ['tampered boss_phase_changed fromPhase', forgedTamperedPhaseFrom],
        ['fled succeeded=true in battle', forgedFleeSucceeded],
        ['fled hostilityDelta=5 on boss', forgedFleeHostility],
        ['multi-event encounter_triggered + action_ignored', forgedMultiIgnored],
      ];

      for (const [label, forged] of forgedCases) {
        expect(
          saveRunState(forged, new MemoryStorage()).ok,
          `saveRunState must reject forged Turn-1 Phase-2 (${label})`,
        ).toBe(false);
        expect(
          loadRunSave(makeRawStorageWithState(forged)).status,
          `loadRunSave must reject forged Turn-1 Phase-2 (${label})`,
        ).toBe('corrupted');
      }
    });
  });

  describe('R48-3 [P2]: Rejects turnsSinceCharge=0 on post-ultimate battle saves while accepting real turnsSinceCharge=1', () => {
    it('accepts a genuine post-ultimate battle save (turnsSinceCharge===1) and rejects tampering turnsSinceCharge to 0', () => {
      // Buff party HP/DEF so the party survives the boss ultimate in a real battle while keeping boss alive
      let state = enterFloor3Boss(
        4810,
        'corrode_abyss',
        ['seal_jade', 'echo_eave', 'corrode_moss'],
        (st) => ({
          ...st,
          party: {
            ...st.party,
            members: st.party.members.map((m) => ({
              ...m,
              hp: 400,
              maxHp: 400,
              atk: 1,
              def: 40,
            })),
          },
        }),
      );

      let postUltState: RunState | null = null;
      for (let t = 0; t < 10 && state.phase === 'battle'; t += 1) {
        // Use slot 0 skill (weak atk=1 so we don't interrupt/kill boss before ultimate unleashes)
        state = step(state, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
        if (
          state.phase === 'battle' &&
          state.battle !== null &&
          state.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')
        ) {
          postUltState = state;
          break;
        }
      }

      expect(postUltState, 'Expected boss to unleash ultimate while battle continues').not.toBeNull();
      const legitPostUlt = postUltState!;
      expect(legitPostUlt.battle!.turn).toBeGreaterThanOrEqual(3);
      expect(legitPostUlt.battle!.enemies[0]!.hp).toBeGreaterThan(0);
      expect(legitPostUlt.battle!.bossState!.charge).toBeNull();
      expect(legitPostUlt.battle!.bossState!.turnsSinceCharge).toBe(1);

      // Genuine post-ultimate battle save MUST pass save + load
      const storage = new MemoryStorage();
      expect(saveRunState(legitPostUlt, storage)).toEqual({ ok: true });
      const loaded = loadRunSave(storage);
      expect(loaded.status).toBe('ok');
      if (loaded.status === 'ok') {
        expect(loaded.data.state.battle?.bossState?.turnsSinceCharge).toBe(1);
      }

      // Tampering turnsSinceCharge to 0 on that exact save MUST BE REJECTED
      const forgedZeroTsc: RunState = {
        ...legitPostUlt,
        battle: {
          ...legitPostUlt.battle!,
          bossState: {
            ...legitPostUlt.battle!.bossState!,
            turnsSinceCharge: 0,
          },
        },
      };
      expect(
        saveRunState(forgedZeroTsc, new MemoryStorage()),
        'Tampered turnsSinceCharge=0 on post-ultimate battle save must be rejected by saveRunState',
      ).toEqual({
        ok: false,
        reason: 'invalid_run_fields',
      });
      expect(
        loadRunSave(makeRawStorageWithState(forgedZeroTsc)),
        'Tampered turnsSinceCharge=0 on post-ultimate battle save must be rejected by loadRunSave',
      ).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    });
  });
});
