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
  buildEnemyIntents,
  computePactFactors,
  isBossTargetEnemy,
} from '../src/sim/battle/combat';
import { isBossPhaseLockedForPact } from '../src/sim/boss/index';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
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

function writeHashValidSave(storage: StorageLike, state: RunState): void {
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1797200000000,
      stateHash: stateHash(state),
      state,
    }),
  );
}

function assertRoundTripAccepted(
  state: RunState,
  label: string,
  content?: ContentPack,
): void {
  const mem = new MemoryStorage();
  const saveRes = saveRunState(
    state,
    mem,
    undefined,
    content !== undefined ? { content } : undefined,
  );
  expect(saveRes.ok, `${label}: saveRunState should succeed`).toBe(true);
  const loadRes = loadRunSave(mem, content !== undefined ? { content } : undefined);
  expect(loadRes.status, `${label}: loadRunSave should return 'ok'`).toBe('ok');
  if (loadRes.status === 'ok') {
    expect(stateHash(loadRes.data.state), `${label}: round-trip stateHash must match`).toBe(
      stateHash(state),
    );
  }
}

function assertTamperedSaveRejected(
  state: RunState,
  label: string,
  content?: ContentPack,
): void {
  const mem = new MemoryStorage();
  writeHashValidSave(mem, state);
  const loadRes = loadRunSave(mem, content !== undefined ? { content } : undefined);
  expect(loadRes.status, `${label}: tampered save must be 'corrupted'`).toBe('corrupted');
}

function enterBossBattle(
  seed: number,
  floor: 3 | 5,
  speciesId: string,
  party: readonly string[],
  content: ContentPack = CONTENT_PACK,
  mutateBeforeEntry?: (st: RunState) => RunState,
): RunState {
  let state = createRun(seed, {
    starterParty: party.map((id) => ({ speciesId: id })),
    content,
    maxFloors: 5,
  });
  for (let f = 1; f < floor; f += 1) {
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
      content,
    );
  }
  if (mutateBeforeEntry !== undefined) {
    state = mutateBeforeEntry(state);
  }
  const rawBoss = state.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
  if (rawBoss === undefined) {
    throw new Error(`No boss encounter on F${String(floor)} seed=${String(seed)}`);
  }
  const bossNode: EncounterNode = { ...rawBoss, speciesId };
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
        dungeon: { ...state.dungeon, playerPos: { x: px, y: py }, encounters, shrines },
      },
      { type: 'move', dir: d.dir },
      content,
    );
    if (entered.phase === 'battle' && entered.battle !== null) {
      return entered;
    }
  }
  throw new Error(`Could not enter F${String(floor)} ${speciesId}`);
}

/**
 * Reorders a freshly entered 2-enemy boss battle `[boss, escort]` into `[escort, boss]`
 * while preserving `bossState.bossUid === boss.uid` and keeping battle metadata
 * (`row`, `enemyIntents`, `pactTargetUid`, `pactFactors`) 100% consistent with `combat.ts`.
 */
function moveBossToSecondSlot(
  state: RunState,
  options?: {
    readonly frontRole?: 'escort' | 'boss';
    readonly content?: ContentPack;
  },
): RunState {
  if (state.battle === null || state.battle.bossState === undefined) {
    throw new Error('Expected active boss battle');
  }
  const content = options?.content ?? CONTENT_PACK;
  const frontRole = options?.frontRole ?? 'escort';
  const [boss, escort, ...rest] = state.battle.enemies;
  if (boss === undefined || escort === undefined) {
    throw new Error('Expected at least 2 enemies ([boss, escort])');
  }
  const reorderedEscort = { ...escort, row: frontRole === 'escort' ? ('front' as const) : ('back' as const) };
  const reorderedBoss = { ...boss, row: frontRole === 'boss' ? ('front' as const) : ('back' as const) };
  const enemies = [reorderedEscort, reorderedBoss, ...rest];
  const primaryEnemy = enemies.find((e) => e.hp > 0 && e.row === 'front') ?? enemies[0]!;
  const bossState = state.battle.bossState;
  expect(bossState.bossUid).toBe(reorderedBoss.uid);

  const pactFactors = computePactFactors(
    primaryEnemy,
    state.party,
    state.floorHostility,
    isBossTargetEnemy(true, enemies, primaryEnemy, bossState.bossUid),
    state.battle.enemyShieldBroken,
    enemies.filter((e) => e.hp > 0).length,
    content,
    state.battle.enemyAdvantageHits,
    0,
    state.battle.brokenEnemyUids,
    state.battle.enemyAdvantageHitsByUid,
    isBossPhaseLockedForPact(bossState, primaryEnemy),
  );
  const enemyIntents = buildEnemyIntents(
    enemies,
    state.party.members[state.party.activeIndex],
    state.battle.turn,
    content,
    state.battle.skillCooldowns,
    state.party.members.filter((m) => m.hp > 0).length,
    state.party.members,
    undefined,
    bossState,
  );
  return {
    ...state,
    battle: {
      ...state.battle,
      enemies,
      enemyIntents,
      pactTargetUid: primaryEnemy.uid,
      pactFactors,
    },
  };
}

/**
 * Custom ContentPack clone where `ember_kiln` has no explicit species `bondCondition`,
 * so `isBossTargetEnemy` directly decides between `null` (escort) and `{ kind: 'shield_broken' }` (boss).
 */
const NO_COND_KILN_CONTENT: ContentPack = {
  ...CONTENT_PACK,
  species: CONTENT_PACK.species.map((sp) => {
    if (sp.id !== 'ember_kiln') {
      return sp;
    }
    const { bondCondition: _removed, ...withoutBondCondition } = sp;
    return withoutBondCondition;
  }),
};

describe('Boss Audit R17 #2 [P1]: storage.ts non-first bossUid parity & anti-tamper', () => {
  it('① accepts saveRunState/loadRunSave with matching stateHash after real step() when enemies = [escort, boss] (incl. phase shift, summon, & charge interrupt)', () => {
    // Case A: f3_abyss with enemies = [corrode_rust (escort), corrode_abyss (boss)]
    // Exercises: Turn 1 -> Turn 2 charge start -> shield_break interrupt (backlash maxHp uses boss!) -> Phase 2 summon (powerScaleBp uses boss!)
    const enteredAbyss = enterBossBattle(
      17001,
      3,
      'corrode_abyss',
      ['echo_well', 'corrode_moss'],
      CONTENT_PACK,
      (st) => ({
        ...st,
        party: {
          ...st.party,
          members: st.party.members.map((m, idx) =>
            idx === 0
              ? { ...m, hp: 400, maxHp: 400, atk: 105, def: 45, spd: 40 }
              : { ...m, hp: 400, maxHp: 400, def: 45 },
          ),
        },
      }),
    );
    const nonFirstAbyss = moveBossToSecondSlot(enteredAbyss, { frontRole: 'escort' });
    expect(nonFirstAbyss.battle?.enemies[0]?.speciesId).toBe('corrode_rust');
    expect(nonFirstAbyss.battle?.enemies[1]?.speciesId).toBe('corrode_abyss');
    expect(nonFirstAbyss.battle?.bossState?.bossUid).toBe(nonFirstAbyss.battle?.enemies[1]?.uid);

    // Turn 1 initial non-first boss state
    assertRoundTripAccepted(nonFirstAbyss, 'f3_abyss non-first Turn 1');

    // Step 1: hit non-first boss (targetIndex: 1) -> boss starts Turn 1 EOT charge
    const afterT1 = step(
      nonFirstAbyss,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterT1.phase).toBe('battle');
    expect(afterT1.battle?.turn).toBe(2);
    expect(afterT1.battle?.enemies[1]?.uid).toBe(afterT1.battle?.bossState?.bossUid);
    assertRoundTripAccepted(afterT1, 'f3_abyss non-first after Turn 1 step()');

    // Step 2+: continue hitting non-first boss until BOTH charge interrupt (L9735 backlash)
    // AND Phase 2 summon (L9251 powerScaleBp) have occurred and round-tripped!
    let cur = afterT1;
    let sawInterrupt = false;
    let sawPhase2Summon = false;
    for (let i = 0; i < 6 && cur.phase === 'battle'; i += 1) {
      const bossIdx = cur.battle!.enemies.findIndex(
        (e) => e.uid === cur.battle!.bossState?.bossUid,
      );
      expect(bossIdx).toBe(1);
      cur = step(cur, { type: 'use_skill', skillIndex: 0, targetIndex: bossIdx }, CONTENT_PACK);
      if (cur.phase !== 'battle') {
        break;
      }
      if (cur.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')) {
        sawInterrupt = true;
      }
      if (
        cur.battle?.bossState?.phase === 2 &&
        cur.lastEvents.some((ev) => ev.type === 'boss_summoned')
      ) {
        sawPhase2Summon = true;
      }
      assertRoundTripAccepted(cur, `f3_abyss non-first after step #${String(i + 2)}`);
      if (sawInterrupt && sawPhase2Summon) {
        break;
      }
    }
    expect(sawInterrupt, 'must exercise non-first boss_charge_interrupted round-trip').toBe(true);
    expect(sawPhase2Summon, 'must exercise non-first Phase 2 boss_summoned round-trip').toBe(true);

    // Case B: f3_kiln Phase 2 element shift (earth -> fire) on enemies[1]
    // Directly exercises leadBossAllowedElements + activeBossEnemy + phase validation on slot 1
    const enteredKiln = enterBossBattle(
      17002,
      3,
      'ember_kiln',
      ['echo_well', 'corrode_moss'],
      CONTENT_PACK,
      (st) => ({
        ...st,
        party: {
          ...st.party,
          members: st.party.members.map((m, idx) =>
            idx === 0
              ? { ...m, hp: 360, maxHp: 360, atk: 90, def: 40, spd: 35 }
              : { ...m, hp: 360, maxHp: 360, def: 40 },
          ),
        },
      }),
    );
    const nonFirstKiln = moveBossToSecondSlot(enteredKiln, { frontRole: 'escort' });
    let kilnCur = nonFirstKiln;
    for (let i = 0; i < 4 && kilnCur.phase === 'battle'; i += 1) {
      kilnCur = step(kilnCur, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, CONTENT_PACK);
      assertRoundTripAccepted(kilnCur, `f3_kiln non-first step #${String(i + 1)}`);
      if (kilnCur.battle?.bossState?.phase === 2) {
        break;
      }
    }
    expect(kilnCur.phase).toBe('battle');
    expect(kilnCur.battle?.bossState?.phase).toBe(2);
    expect(kilnCur.battle?.enemies[1]?.element).toBe('fire');
    assertRoundTripAccepted(kilnCur, 'f3_kiln non-first Phase 2 shifted element');
  });

  it('② enforces pactFactors.bondCondition lockstep with combat.ts for both escort (enemies[0]) and boss (enemies[1])', () => {
    const entered = enterBossBattle(
      17003,
      3,
      'ember_kiln',
      ['echo_well', 'corrode_moss'],
      NO_COND_KILN_CONTENT,
      (st) => ({
        ...st,
        party: {
          ...st.party,
          members: st.party.members.map((m, idx) =>
            idx === 0
              ? { ...m, hp: 300, maxHp: 300, atk: 120, def: 40, spd: 35 }
              : { ...m, hp: 300, maxHp: 300, def: 40 },
          ),
        },
      }),
    );

    // Subcase A: pactTargetUid === escort.uid (enemies[0], no species bondCondition -> bondCondition MUST be null)
    const escortTargetState = moveBossToSecondSlot(entered, {
      frontRole: 'escort',
      content: NO_COND_KILN_CONTENT,
    });
    const escort = escortTargetState.battle!.enemies[0]!;
    const boss = escortTargetState.battle!.enemies[1]!;
    expect(escortTargetState.battle!.pactTargetUid).toBe(escort.uid);
    expect(escortTargetState.battle!.pactFactors.bondCondition).toBeNull();
    expect(escortTargetState.battle!.pactFactors.conditionMet).toBe(true);
    assertRoundTripAccepted(
      escortTargetState,
      'non-first boss battle targeting escort (bondCondition=null)',
      NO_COND_KILN_CONTENT,
    );

    // Tampered escort pactFactors claiming boss default { kind: 'shield_broken' } MUST be rejected
    const forgedEscortBossCond: RunState = {
      ...escortTargetState,
      battle: {
        ...escortTargetState.battle!,
        pactFactors: {
          ...escortTargetState.battle!.pactFactors,
          bondCondition: { kind: 'shield_broken' },
          conditionMet: false,
        },
      },
    };
    assertTamperedSaveRejected(
      forgedEscortBossCond,
      'forged escort bondCondition=shield_broken in non-first boss battle',
      NO_COND_KILN_CONTENT,
    );

    // Subcase B: pactTargetUid === boss.uid (enemies[1], no species bondCondition -> bondCondition MUST be { kind: 'shield_broken' })
    const bossTargetState = moveBossToSecondSlot(entered, {
      frontRole: 'boss',
      content: NO_COND_KILN_CONTENT,
    });
    expect(bossTargetState.battle!.pactTargetUid).toBe(boss.uid);
    expect(bossTargetState.battle!.pactFactors.bondCondition).toEqual({ kind: 'shield_broken' });
    expect(bossTargetState.battle!.pactFactors.conditionMet).toBe(false);
    assertRoundTripAccepted(
      bossTargetState,
      'non-first boss battle targeting boss at enemies[1] (bondCondition=shield_broken)',
      NO_COND_KILN_CONTENT,
    );

    // Also verify real step() killing escort at enemies[0] switches pactTargetUid to boss at enemies[1] with bondCondition={ kind: 'shield_broken' }
    const afterKillEscort = step(
      escortTargetState,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      NO_COND_KILN_CONTENT,
    );
    expect(afterKillEscort.phase).toBe('battle');
    expect(afterKillEscort.battle?.enemies[0]?.hp).toBe(0);
    expect(afterKillEscort.battle?.pactTargetUid).toBe(boss.uid);
    expect(afterKillEscort.battle?.pactFactors.bondCondition).toEqual({ kind: 'shield_broken' });
    assertRoundTripAccepted(
      afterKillEscort,
      'non-first boss battle after killing escort via step()',
      NO_COND_KILN_CONTENT,
    );

    // Tampered boss pactFactors claiming null bondCondition MUST be rejected
    const forgedBossNullCond: RunState = {
      ...bossTargetState,
      battle: {
        ...bossTargetState.battle!,
        pactFactors: {
          ...bossTargetState.battle!.pactFactors,
          bondCondition: null,
          conditionMet: false,
        },
      },
    };
    assertTamperedSaveRejected(
      forgedBossNullCond,
      'forged boss bondCondition=null at enemies[1]',
      NO_COND_KILN_CONTENT,
    );
  });

  it('③ validates codex against boss species (not escort species) when non-first boss has bossPacted: true while escort stays alive', () => {
    // Enter F3 kiln battle with enemies = [seal_vermilion (escort), ember_kiln (boss)],
    // push ember_kiln to Phase 2 and < 50% HP, then pact ember_kiln via real step() while seal_vermilion lives!
    let pactedState: RunState | null = null;
    for (let seed = 17100; seed < 17160 && pactedState === null; seed += 1) {
      const entered = enterBossBattle(
        seed,
        3,
        'ember_kiln',
        ['ember_candle', 'ember_shrine'],
        CONTENT_PACK,
        (st) => ({
          ...st,
          party: {
            ...st.party,
            members: st.party.members.map((m, idx) =>
              idx === 0
                ? { ...m, hp: 500, maxHp: 500, atk: 42, def: 50, spd: 40 }
                : { ...m, hp: 500, maxHp: 500, def: 50 },
            ),
          },
        }),
      );
      let cur = moveBossToSecondSlot(entered, { frontRole: 'escort' });
      // Drive ember_kiln (index 1) into Phase 2 with HP strictly below 50%
      for (let t = 0; t < 10 && cur.phase === 'battle'; t += 1) {
        const bossNow = cur.battle!.enemies[1]!;
        if (
          cur.battle!.bossState?.phase === 2 &&
          bossNow.hp > 0 &&
          bossNow.hp * 100 < bossNow.maxHp * 50
        ) {
          break;
        }
        cur = step(cur, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, CONTENT_PACK);
      }
      if (
        cur.phase !== 'battle' ||
        cur.battle === null ||
        cur.battle.bossState?.phase !== 2 ||
        cur.battle.enemies[0]!.hp <= 0 ||
        cur.battle.enemies[1]!.hp <= 0 ||
        cur.battle.enemies[1]!.hp * 100 >= cur.battle.enemies[1]!.maxHp * 50
      ) {
        continue;
      }
      // Attempt pact on ember_kiln (index 1) up to 3 times while seal_vermilion (index 0) stays alive
      for (let p = 0; p < 3 && cur.phase === 'battle'; p += 1) {
        cur = step(cur, { type: 'attempt_pact', targetIndex: 1 }, CONTENT_PACK);
        if (
          cur.phase === 'battle' &&
          cur.battle?.bossState?.bossPacted === true &&
          cur.battle.enemies[0]!.hp > 0 &&
          cur.battle.enemies[1]!.hp === 0
        ) {
          pactedState = cur;
          break;
        }
      }
    }

    expect(pactedState, 'must produce a genuine non-first bossPacted state with living escort').not.toBeNull();
    const state = pactedState!;
    const escort = state.battle!.enemies[0]!;
    const boss = state.battle!.enemies[1]!;
    expect(escort.speciesId).toBe('seal_vermilion');
    expect(escort.hp).toBeGreaterThan(0);
    expect(boss.speciesId).toBe('ember_kiln');
    expect(boss.hp).toBe(0);
    expect(boss.shield).toBe(0);
    expect(state.battle!.bossState?.bossUid).toBe(boss.uid);
    expect(state.battle!.bossState?.bossPacted).toBe(true);
    expect(state.codex.entries[boss.speciesId]?.pactedCount).toBeGreaterThanOrEqual(1);
    expect(state.codex.entries[escort.speciesId]?.pactedCount ?? 0).toBe(0);

    // Must pass save/load round-trip even though escort (enemies[0]) is NOT pacted in codex!
    assertRoundTripAccepted(state, 'non-first bossPacted=true with living unpacted escort');
    // Baseline with cleared lastEvents also passes, isolating the codex check below
    assertRoundTripAccepted(
      { ...state, lastEvents: [] },
      'non-first bossPacted=true with cleared lastEvents',
    );

    // Anti-tamper对照: remove boss from codex and put escort in codex instead -> MUST be rejected!
    const forgedCodexEntries = { ...state.codex.entries };
    delete forgedCodexEntries[boss.speciesId];
    forgedCodexEntries[escort.speciesId] = {
      speciesId: escort.speciesId,
      seenCount: 1,
      pactedCount: 1,
      discoveredAffixes: [],
    };
    const forgedPactedSpeciesCount = Object.values(forgedCodexEntries).filter(
      (entry) => entry.pactedCount >= 1,
    ).length;
    const forgedUnpactedBossState: RunState = {
      ...state,
      codex: {
        ...state.codex,
        entries: forgedCodexEntries,
        pactedSpeciesCount: forgedPactedSpeciesCount,
      },
      // Clear lastEvents so rejection specifically tests the bossPacted codex check (L7084-7101)
      lastEvents: [],
    };
    assertTamperedSaveRejected(
      forgedUnpactedBossState,
      'forged bossPacted=true when boss species missing from codex (even if escort is in codex)',
    );
  });

  it('④ strictly rejects anti-tamper mutations on non-first boss saves (forged bossUid, boss shield/phase/element, stripped bossState, & boss_summoned scaleBp)', () => {
    const enteredAbyss = enterBossBattle(
      17201,
      3,
      'corrode_abyss',
      ['echo_well', 'corrode_moss'],
      CONTENT_PACK,
      (st) => ({
        ...st,
        party: {
          ...st.party,
          members: st.party.members.map((m, idx) =>
            idx === 0
              ? { ...m, hp: 320, maxHp: 320, atk: 35, def: 35, spd: 30 }
              : { ...m, hp: 320, maxHp: 320, def: 35 },
          ),
        },
      }),
    );
    const nonFirstAbyss = moveBossToSecondSlot(enteredAbyss, { frontRole: 'escort' });
    const afterT1 = step(
      nonFirstAbyss,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterT1.phase).toBe('battle');
    expect(afterT1.battle?.bossState?.charge).not.toBeNull();
    assertRoundTripAccepted(afterT1, 'baseline non-first f3_abyss charging state');

    // 4a. Forged nonexistent / blank / summon bossUid
    for (const forgedUid of ['nonexistent_boss_999', '', '   ', 'enemy_summon_1']) {
      const tamperedUid: RunState = {
        ...afterT1,
        battle: {
          ...afterT1.battle!,
          bossState: {
            ...afterT1.battle!.bossState!,
            bossUid: forgedUid,
          },
        },
      };
      assertTamperedSaveRejected(tamperedUid, `forged bossUid=${JSON.stringify(forgedUid)}`);
    }

    // 4b. Forged boss shield = 0 during active shield_break-interruptible charge
    //     (even when escort at enemies[0] has huge shield = 99!)
    const tamperedChargeShield: RunState = {
      ...afterT1,
      battle: {
        ...afterT1.battle!,
        enemies: afterT1.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, shield: 99 } : { ...e, shield: 0 },
        ),
      },
    };
    assertTamperedSaveRejected(
      tamperedChargeShield,
      'forged non-first boss shield=0 while shield_break charge active (escort has shield=99)',
    );

    // 4c. Forged phase skip: Phase 1 non-first boss with HP <= 50% threshold
    //     (even when escort at enemies[0] has full HP!)
    const bossT1 = nonFirstAbyss.battle!.enemies[1]!;
    const tamperedPhaseSkip: RunState = {
      ...nonFirstAbyss,
      battle: {
        ...nonFirstAbyss.battle!,
        enemies: nonFirstAbyss.battle!.enemies.map((e, idx) =>
          idx === 1 ? { ...e, hp: Math.floor(bossT1.maxHp / 2) } : e,
        ),
      },
    };
    assertTamperedSaveRejected(
      tamperedPhaseSkip,
      'forged Phase 1 non-first boss HP <= 50% threshold',
    );

    // 4d. Forged Turn-1 Phase-2 jump on non-first boss without phase transition
    const tamperedTurn1Phase2: RunState = {
      ...nonFirstAbyss,
      battle: {
        ...nonFirstAbyss.battle!,
        bossState: {
          ...nonFirstAbyss.battle!.bossState!,
          phase: 2,
        },
      },
    };
    assertTamperedSaveRejected(
      tamperedTurn1Phase2,
      'forged Turn-1 Phase-2 on non-first boss',
    );

    // 4e. Forged Phase-2 shield = 0 right after boss_phase_changed (without shield_broken)
    //     while escort at enemies[0] has shield > 0 (tests L8584 + L9063!)
    const enteredKiln = enterBossBattle(
      17202,
      3,
      'ember_kiln',
      ['echo_well', 'corrode_moss'],
      CONTENT_PACK,
      (st) => ({
        ...st,
        party: {
          ...st.party,
          members: st.party.members.map((m, idx) =>
            idx === 0
              ? { ...m, hp: 360, maxHp: 360, atk: 90, def: 40, spd: 35 }
              : { ...m, hp: 360, maxHp: 360, def: 40 },
          ),
        },
      }),
    );
    let kilnP2 = moveBossToSecondSlot(enteredKiln, { frontRole: 'escort' });
    for (let i = 0; i < 4 && kilnP2.phase === 'battle'; i += 1) {
      kilnP2 = step(kilnP2, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, CONTENT_PACK);
      if (
        kilnP2.battle?.bossState?.phase === 2 &&
        kilnP2.lastEvents.some((ev) => ev.type === 'boss_phase_changed')
      ) {
        break;
      }
    }
    expect(kilnP2.battle?.bossState?.phase).toBe(2);
    expect(kilnP2.lastEvents.some((ev) => ev.type === 'boss_phase_changed')).toBe(true);
    const tamperedPostPhaseShield: RunState = {
      ...kilnP2,
      battle: {
        ...kilnP2.battle!,
        enemies: kilnP2.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, shield: 50 } : { ...e, shield: 0 },
        ),
      },
    };
    assertTamperedSaveRejected(
      tamperedPostPhaseShield,
      'forged non-first boss shield=0 after boss_phase_changed without shield_broken (escort shield=50)',
    );

    // 4f. Forged escort element at enemies[0] trying to borrow boss's Phase-1 element ('earth')
    //     from leadBossAllowedElements (kilnP2's escort is seal_vermilion ('fire'); ember_kiln shifts 'earth' -> 'fire')
    expect(kilnP2.battle?.enemies[0]?.speciesId).toBe('seal_vermilion');
    expect(kilnP2.battle?.enemies[0]?.element).toBe('fire');
    const forgedEscortElement: RunState = {
      ...kilnP2,
      battle: {
        ...kilnP2.battle!,
        enemies: kilnP2.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, element: 'earth' } : e,
        ),
      },
    };
    assertTamperedSaveRejected(
      forgedEscortElement,
      'forged escort element at enemies[0] using boss phase element',
    );

    // 4g. Forged Turn-1 brokenEnemyUids on non-first boss without explicit bondCondition (tests L6876 isBossLead)
    const enteredNoCondKiln = enterBossBattle(
      17203,
      3,
      'ember_kiln',
      ['echo_well', 'corrode_moss'],
      NO_COND_KILN_CONTENT,
    );
    const nonFirstNoCondKiln = moveBossToSecondSlot(enteredNoCondKiln, {
      frontRole: 'escort',
      content: NO_COND_KILN_CONTENT,
    });
    const noCondBoss = nonFirstNoCondKiln.battle!.enemies[1]!;
    const forgedTurn1BossBreak: RunState = {
      ...nonFirstNoCondKiln,
      battle: {
        ...nonFirstNoCondKiln.battle!,
        enemyShieldBroken: true,
        brokenEnemyUids: [noCondBoss.uid],
      },
    };
    assertTamperedSaveRejected(
      forgedTurn1BossBreak,
      'forged Turn-1 brokenEnemyUids targeting non-first boss when party cannot break on enter (L6876)',
      NO_COND_KILN_CONTENT,
    );

    // 4h. Forged boss_charge_interrupted selfDamage above non-first boss backlash cap (tests L9735)
    let interruptBaseline: RunState = {
      ...afterT1,
      party: {
        ...afterT1.party,
        members: afterT1.party.members.map((m, idx) =>
          idx === 0 ? { ...m, atk: 120 } : m,
        ),
      },
    };
    for (let i = 0; i < 3 && interruptBaseline.phase === 'battle'; i += 1) {
      interruptBaseline = step(
        interruptBaseline,
        { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
        CONTENT_PACK,
      );
      if (interruptBaseline.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')) {
        break;
      }
    }
    const interruptEv = interruptBaseline.lastEvents.find(
      (ev) => ev.type === 'boss_charge_interrupted',
    );
    expect(interruptEv, 'must produce genuine non-first boss_charge_interrupted event').toBeDefined();
    assertRoundTripAccepted(interruptBaseline, 'genuine non-first boss_charge_interrupted state');
    const bossForBacklash = interruptBaseline.battle!.enemies[1]!;
    const maxBossBacklash = Math.max(1, Math.floor((bossForBacklash.maxHp * 1200) / 10000));
    const forgedBacklashDamage: RunState = {
      ...interruptBaseline,
      stats: {
        ...interruptBaseline.stats,
        damageDealt: Math.max(interruptBaseline.stats.damageDealt, maxBossBacklash + 50),
      },
      lastEvents: interruptBaseline.lastEvents.map((ev) =>
        ev.type === 'boss_charge_interrupted'
          ? { ...ev, selfDamage: maxBossBacklash + 1 }
          : ev,
      ),
    };
    assertTamperedSaveRejected(
      forgedBacklashDamage,
      'forged boss_charge_interrupted selfDamage exceeding non-first boss backlash cap (L9735)',
    );

    // 4i. Stripped bossState on registered boss saves MUST be rejected (first-slot AND non-first [escort, boss])
    const strippedFirstSlot: RunState = {
      ...enteredAbyss,
      battle: {
        ...enteredAbyss.battle!,
        bossState: undefined,
      },
    };
    assertTamperedSaveRejected(
      strippedFirstSlot,
      'stripped bossState on first-slot registered boss',
    );

    // Build stealthy non-first stripped-bossState save with pactFactors & enemyIntents recomputed
    // as if bossState were absent (so rejection MUST come from rawBossState === undefined check, not pactFactors!)
    const nonFirstEscort = nonFirstAbyss.battle!.enemies[0]!;
    const strippedNonFirstPactFactors = computePactFactors(
      nonFirstEscort,
      nonFirstAbyss.party,
      nonFirstAbyss.floorHostility,
      isBossTargetEnemy(true, nonFirstAbyss.battle!.enemies, nonFirstEscort, undefined),
      nonFirstAbyss.battle!.enemyShieldBroken,
      nonFirstAbyss.battle!.enemies.filter((e) => e.hp > 0).length,
      CONTENT_PACK,
      nonFirstAbyss.battle!.enemyAdvantageHits,
      0,
      nonFirstAbyss.battle!.brokenEnemyUids,
      nonFirstAbyss.battle!.enemyAdvantageHitsByUid,
      false,
    );
    const strippedNonFirstIntents = buildEnemyIntents(
      nonFirstAbyss.battle!.enemies,
      nonFirstAbyss.party.members[nonFirstAbyss.party.activeIndex],
      nonFirstAbyss.battle!.turn,
      CONTENT_PACK,
      nonFirstAbyss.battle!.skillCooldowns,
      nonFirstAbyss.party.members.filter((m) => m.hp > 0).length,
      nonFirstAbyss.party.members,
      undefined,
      undefined,
    );
    // 4i-(i): Non-first [escort, boss] with bossState stripped while keeping matchedEnc.speciesId as boss
    const strippedNonFirstKeepEnc: RunState = {
      ...nonFirstAbyss,
      battle: {
        ...nonFirstAbyss.battle!,
        bossState: undefined,
        pactFactors: strippedNonFirstPactFactors,
        enemyIntents: strippedNonFirstIntents,
      },
    };
    assertTamperedSaveRejected(
      strippedNonFirstKeepEnc,
      'stripped bossState on non-first [escort, boss] keeping matchedEnc.speciesId as boss',
    );
    // 4i-(ii): Non-first [escort, boss] with bossState stripped AND matchedEnc.speciesId rewritten to escort species
    //          (validatedEnemies.some(...) must still catch the registered boss at enemies[1]!)
    const strippedNonFirstEscortEnc: RunState = {
      ...strippedNonFirstKeepEnc,
      dungeon: {
        ...strippedNonFirstKeepEnc.dungeon,
        encounters: strippedNonFirstKeepEnc.dungeon.encounters.map((enc) =>
          enc.id === strippedNonFirstKeepEnc.battle!.encounterId
            ? { ...enc, speciesId: nonFirstEscort.speciesId }
            : enc,
        ),
      },
    };
    assertTamperedSaveRejected(
      strippedNonFirstEscortEnc,
      'stripped bossState on non-first [escort, boss] with matchedEnc.speciesId rewritten to escort',
    );

    // 4j. Forged boss_summoned.scaleBp computed from escort powerScaleBp instead of non-first boss powerScaleBp
    //     MUST be rejected (locks boss_summoned event expectedSummonScaleBp lookup using bossUid!)
    const enteredSummonAbyss = enterBossBattle(
      17204,
      3,
      'corrode_abyss',
      ['echo_well', 'corrode_moss'],
      CONTENT_PACK,
      (st) => ({
        ...st,
        party: {
          ...st.party,
          members: st.party.members.map((m, idx) =>
            idx === 0
              ? { ...m, hp: 400, maxHp: 400, atk: 105, def: 45, spd: 40 }
              : { ...m, hp: 400, maxHp: 400, def: 45 },
          ),
        },
      }),
    );
    let summonBaseline = moveBossToSecondSlot(enteredSummonAbyss, { frontRole: 'escort' });
    for (let i = 0; i < 6 && summonBaseline.phase === 'battle'; i += 1) {
      summonBaseline = step(
        summonBaseline,
        { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
        CONTENT_PACK,
      );
      if (
        summonBaseline.battle?.bossState?.phase === 2 &&
        summonBaseline.lastEvents.some((ev) => ev.type === 'boss_summoned')
      ) {
        break;
      }
    }
    const summonEv = summonBaseline.lastEvents.find((ev) => ev.type === 'boss_summoned');
    expect(summonEv, 'must produce genuine non-first Phase 2 boss_summoned event').toBeDefined();
    assertRoundTripAccepted(summonBaseline, 'genuine non-first boss_summoned state');
    const summonEscort = summonBaseline.battle!.enemies[0]!;
    const summonBoss = summonBaseline.battle!.enemies[1]!;
    expect(summonEscort.speciesId).toBe('corrode_rust');
    expect(summonBoss.speciesId).toBe('corrode_abyss');
    expect(summonEscort.powerScaleBp).toBeDefined();
    expect(summonBoss.powerScaleBp).toBeDefined();
    expect(summonEscort.powerScaleBp).not.toBe(summonBoss.powerScaleBp);
    const escortDerivedScaleBp = Math.max(
      2500,
      Math.min(30000, Math.floor((summonEscort.powerScaleBp! * 7200 + 5000) / 10000)),
    );
    expect(summonEv!.type === 'boss_summoned' ? summonEv!.scaleBp : -1).not.toBe(
      escortDerivedScaleBp,
    );
    const forgedSummonScaleBp: RunState = {
      ...summonBaseline,
      lastEvents: summonBaseline.lastEvents.map((ev) =>
        ev.type === 'boss_summoned' ? { ...ev, scaleBp: escortDerivedScaleBp } : ev,
      ),
    };
    assertTamperedSaveRejected(
      forgedSummonScaleBp,
      'forged boss_summoned.scaleBp computed from escort powerScaleBp instead of non-first boss powerScaleBp',
    );
  });
});
