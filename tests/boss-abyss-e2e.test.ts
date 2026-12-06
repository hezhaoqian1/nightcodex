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
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type Input,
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

function getStatusStacks(unit: CreatureInstance, statusId: string): number {
  if (statusId === 'weakness') {
    return unit.weakness;
  }
  return unit.statuses.find((s) => s.id === statusId)?.stacks ?? 0;
}

function descendToFloor(seed: number, targetFloor: number, maxFloors = 5): RunState {
  let state = createRun(seed, {
    starterParty: TEST_PARTY,
    content: CONTENT_PACK,
    maxFloors,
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

function stepIntoEncounter(state: RunState, encounter: EncounterNode): RunState {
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
    const next = step(pre, { type: 'move', dir: d.dir }, CONTENT_PACK);
    if (next.phase === 'battle' && next.battle?.encounterId === encounter.id) {
      return next;
    }
  }
  throw new Error(`Could not enter encounter ${encounter.id} (${encounter.speciesId})`);
}

function findFloor3BossBattle(
  speciesPredicate: (speciesId: string) => boolean,
): { readonly seed: number; readonly state: RunState } {
  for (let seed = 1; seed <= 300; seed += 1) {
    const f3 = descendToFloor(seed, 3, 5);
    const bossNode = f3.dungeon.encounters.find(
      (e) => e.tier === 'boss' && !e.resolved && speciesPredicate(e.speciesId),
    );
    if (bossNode !== undefined) {
      return { seed, state: stepIntoEncounter(f3, bossNode) };
    }
  }
  throw new Error('Could not find matching Floor 3 boss seed within scan bound');
}

function writeHashValidSave(storage: StorageLike, tampered: RunState): void {
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796100400000,
      stateHash: stateHash(tampered),
      state: tampered,
    }),
  );
}

describe('Floor 3 boss f3_abyss E2E combat loop & save validation', () => {
  const abyssSeedBundle = findFloor3BossBattle((sp) => sp === 'corrode_abyss');

  it('1. initializes f3_abyss bossState without mutating entry stats and omits bossState on non-boss / unregistered / synthetic battles', () => {
    const bossBattle = abyssSeedBundle.state.battle!;
    expect(bossBattle.isBoss).toBe(true);
    expect(bossBattle.bossState).toEqual({
      archetypeId: 'f3_abyss',
      bossUid: bossBattle.enemies[0]!.uid,
      phase: 1,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    });

    // Exact baseline Floor 3 corrode_abyss stats must stay untouched on entry.
    const lead = bossBattle.enemies[0]!;
    expect(lead.speciesId).toBe('corrode_abyss');
    expect(lead.maxHp).toBe(59);
    expect(lead.hp).toBe(59);
    expect(lead.atk).toBe(11);
    expect(lead.def).toBe(6);
    expect(lead.spd).toBe(15);
    expect(lead.shield).toBe(11);
    expect(lead.powerScaleBp).toBe(5900);

    // Every Floor 5 boss encounter now resolves to a registered 5F climax boss (f5_warden_brazier or f5_abyss_fume);
    // Floor 5 non-boss (common/elite) encounters still omit bossState completely.
    let f5RegisteredBossCount = 0;
    let f5NonBossChecked = false;
    for (let s = 1; s <= 12; s += 1) {
      const f5Run = descendToFloor(s, 5);
      const f5Boss = f5Run.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
      if (f5Boss !== undefined) {
        const f5BossBattle = stepIntoEncounter(f5Run, f5Boss);
        expect(['f5_warden_brazier', 'f5_abyss_fume']).toContain(
          f5BossBattle.battle!.bossState?.archetypeId,
        );
        f5RegisteredBossCount += 1;
      }
      if (!f5NonBossChecked) {
        const f5NonBoss = f5Run.dungeon.encounters.find((e) => e.tier !== 'boss' && !e.resolved);
        if (f5NonBoss !== undefined) {
          const f5NonBossBattle = stepIntoEncounter(f5Run, f5NonBoss);
          expect('bossState' in f5NonBossBattle.battle!).toBe(false);
          f5NonBossChecked = true;
        }
      }
    }
    expect(f5RegisteredBossCount).toBe(12);
    expect(f5NonBossChecked).toBe(true);

    // Floor 1 normal battle omits bossState completely.
    const f1 = createRun(abyssSeedBundle.seed, {
      starterParty: TEST_PARTY,
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const f1Common = f1.dungeon.encounters.find((e) => e.tier === 'common')!;
    const f1Battle = stepIntoEncounter(f1, f1Common);
    expect('bossState' in f1Battle.battle!).toBe(false);

    // Synthetic no-pack battle omits bossState completely.
    const synthRun = createRun(42, { starterParty: [{ speciesId: 'starter_echo' }] });
    const synthEnc = synthRun.dungeon.encounters[0]!;
    const synthBattle = stepIntoEncounter(synthRun, synthEnc);
    expect('bossState' in synthBattle.battle!).toBe(false);
  });

  it('2. telegraphs abyss_deluge at Turn 1 end with boss_charge_started (refresh to 24 shield, remainingTurns: 2)', () => {
    // Active seal_stele casts seal_bulwark (index 1, self-shield, zero boss damage -> boss stays at 11 shield).
    const turn2 = step(
      abyssSeedBundle.state,
      { type: 'use_skill', skillIndex: 1 },
      CONTENT_PACK,
    );
    expect(turn2.phase).toBe('battle');
    expect(turn2.battle?.turn).toBe(2);

    const boss = turn2.battle!.enemies[0]!;
    expect(boss.shield).toBe(46); // refresh-capped from 11 -> 46 (shieldGained: 35)
    expect(turn2.battle?.bossState?.charge).toEqual({
      ultimateId: 'abyss_deluge',
      element: 'water',
      targetRow: 'all',
      basePower: 150,
      pierceShield: false,
      remainingTurns: 2,
      totalTurns: 2,
      interruptKinds: ['shield_break'],
      backlashDamageBp: 1200,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyCorrode: 2,
      applyWeakness: 1,
    });
    expect(turn2.lastEvents).toContainEqual({
      type: 'boss_charge_started',
      bossUid: boss.uid,
      ultimateId: 'abyss_deluge',
      element: 'water',
      remainingTurns: 2,
      shieldGained: 35,
      interruptKinds: ['shield_break'],
    });
  });

  it('3. interrupts abyss_deluge on release-turn shield_break with 1200 bp backlash, +2 weakness, +2 vulnerable and prevents ultimate', () => {
    // Turn 1: seal_etch on partner -> Turn 1 EOT starts 2-turn charge (remainingTurns: 2, shield 40).
    const turn2 = step(
      abyssSeedBundle.state,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    // Turn 2: seal_etch chips boss shield during channeling window -> Turn 2 EOT ticks remainingTurns 2 -> 1 (release turn!).
    const releaseTurn = step(
      turn2,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    const bossBefore = releaseTurn.battle!.enemies[0]!;
    expect(bossBefore.shield).toBeGreaterThan(0);
    expect(bossBefore.shield).toBeLessThan(40);
    expect(releaseTurn.battle?.bossState?.charge?.remainingTurns).toBe(1);

    // Turn 3 (release turn): unmodified Floor 3 seal_stele breaks the remaining charge shield cleanly and prevents ultimate + boss turn!
    const turn4 = step(
      releaseTurn,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(turn4.phase).toBe('battle');
    expect(turn4.battle?.bossState?.charge).toBeNull();
    expect(turn4.battle?.bossState?.phase).toBe(1);

    const bossAfter = turn4.battle!.enemies[0]!;
    expect(bossAfter.shield).toBe(0);
    expect(bossAfter.weakness).toBe(2);
    expect(getStatusStacks(bossAfter, 'vulnerable')).toBe(2);

    expect(turn4.lastEvents).toContainEqual({
      type: 'boss_charge_interrupted',
      bossUid: bossBefore.uid,
      ultimateId: 'abyss_deluge',
      reason: 'shield_break',
      selfDamage: 7, // floor(59 * 1200 / 10000)
      weaknessApplied: 2,
      vulnerableApplied: 2,
      phase: 1,
    });
    expect(turn4.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(false);
    // Boss must not execute an active skill or ultimate on its interrupted release turn (only on_turn_end passive corrode_seep may tick).
    expect(
      turn4.lastEvents.some(
        (ev) =>
          ev.type === 'attack_resolved' &&
          ev.actorUid === bossBefore.uid &&
          ev.skillId !== 'corrode_seep',
      ),
    ).toBe(false);
  });

  it('4. unleashes abyss_deluge AFTER slow player action when shield is not broken, hitting full party with corrode + weakness', () => {
    const turn2 = step(
      abyssSeedBundle.state,
      { type: 'use_skill', skillIndex: 1 },
      CONTENT_PACK,
    );
    // Turn 2: seal_etch on back add -> Turn 2 EOT ticks remainingTurns 2 -> 1 (release turn).
    const releaseTurn = step(
      turn2,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    const active = releaseTurn.party.members[releaseTurn.party.activeIndex]!;
    const boss = releaseTurn.battle!.enemies[0]!;
    expect(active.spd).toBeLessThan(boss.spd); // seal_stele spd 8 < boss spd 15
    expect(releaseTurn.battle?.bossState?.charge?.remainingTurns).toBe(1);

    // Turn 3: cast seal_etch on back-row partner (targetIndex: 1) so boss's 24 shield remains unbroken and slow seal_stele acts before abyss_deluge!
    const afterRelease = step(
      releaseTurn,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterRelease.phase).toBe('battle');
    expect(afterRelease.battle?.bossState?.charge).toBeNull();

    const playerActIdx = afterRelease.lastEvents.findIndex(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === active.uid,
    );
    const ultIdx = afterRelease.lastEvents.findIndex((ev) => ev.type === 'boss_ultimate_unleashed');
    expect(playerActIdx).toBeGreaterThanOrEqual(0);
    expect(ultIdx).toBeGreaterThan(playerActIdx);

    const delugeHits = afterRelease.lastEvents.filter(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === boss.uid &&
        ev.skillId === 'abyss_deluge',
    );
    expect(delugeHits).toHaveLength(3);

    const ultEv = afterRelease.lastEvents[ultIdx];
    expect(ultEv).toMatchObject({
      type: 'boss_ultimate_unleashed',
      bossUid: boss.uid,
      ultimateId: 'abyss_deluge',
      element: 'water',
      targetsHit: 3,
    });

    // Surviving party members received corrode (2 -> decayed to 1 at EOT) and weakness (>= 1).
    for (const member of afterRelease.party.members) {
      if (member.hp > 0) {
        expect(member.weakness).toBeGreaterThanOrEqual(1);
        expect(getStatusStacks(member, 'corrode')).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it('5. clamps overkill multi-hit damage at 50% threshold (29 HP), triggers Phase 2 + summon, preserves weakness and same-action interrupt vulnerable', () => {
    const turn2 = step(
      abyssSeedBundle.state,
      { type: 'use_skill', skillIndex: 1 },
      CONTENT_PACK,
    );
    const bossBefore = turn2.battle!.enemies[0]!;

    // Switch active to corrode_thorn (index 1, corrode_briar = strip_shield 12 + 2-hit 5 wood dmg)
    // with high ATK so multi-hit would overkill past 0 HP, while boss is charging with 8 shield,
    // 34 HP, 1 weakness, and 2 corrode (debuff that Phase 2 must cleanse).
    const setupState: RunState = {
      ...turn2,
      party: {
        ...turn2.party,
        activeIndex: 1,
        members: turn2.party.members.map((m, idx) =>
          idx === 1
            ? { ...m, row: 'front' as const, atk: 140, hp: m.maxHp }
            : { ...m, row: 'back' as const, hp: m.maxHp },
        ),
      },
      battle: {
        ...turn2.battle!,
        enemies: turn2.battle!.enemies.map((e, idx) =>
          idx === 0
            ? {
                ...e,
                hp: 34,
                shield: 8,
                weakness: 1,
                statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
              }
            : e,
        ),
      },
    };

    const phase2State = step(
      setupState,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(phase2State.phase).toBe('battle');
    expect(phase2State.battle?.bossState).toMatchObject({
      archetypeId: 'f3_abyss',
      bossUid: bossBefore.uid,
      phase: 2,
      maxPhases: 2,
      summonCount: 1,
      charge: null,
    });

    // Boss HP clamped at exactly 29 HP, no premature unit_fainted on boss, refresh-capped 84 shield, spd 15 -> 16.
    const bossP2 = phase2State.battle!.enemies[0]!;
    expect(bossP2.hp).toBe(29);
    expect(bossP2.shield).toBe(84);
    expect(bossP2.spd).toBe(16);
    expect(
      phase2State.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.uid === bossBefore.uid,
      ),
    ).toBe(false);

    // Interrupt + Phase 2 + Summon events emitted cleanly.
    expect(phase2State.lastEvents).toContainEqual({
      type: 'boss_charge_interrupted',
      bossUid: bossBefore.uid,
      ultimateId: 'abyss_deluge',
      reason: 'shield_break',
      selfDamage: 0,
      weaknessApplied: 2,
      vulnerableApplied: 2,
      phase: 1,
    });
    expect(phase2State.lastEvents).toContainEqual({
      type: 'boss_phase_changed',
      bossUid: bossBefore.uid,
      archetypeId: 'f3_abyss',
      fromPhase: 1,
      toPhase: 2,
      shieldGained: 84,
      spdDelta: 1,
    });

    const summonEv = phase2State.lastEvents.find((ev) => ev.type === 'boss_summoned');
    expect(summonEv).toMatchObject({
      type: 'boss_summoned',
      bossUid: bossBefore.uid,
      speciesId: 'corrode_silt',
      row: 'back',
    });
    expect(phase2State.battle!.enemies).toHaveLength(3);
    const summoned = phase2State.battle!.enemies[2]!;
    expect(summoned.speciesId).toBe('corrode_silt');
    expect(summoned.row).toBe('back');
    expect(phase2State.codex.entries['corrode_silt']?.seenCount).toBeGreaterThanOrEqual(1);

    // Pre-existing corrode cleansed; weakness (1 + 2 = 3) preserved; same-action interrupt vulnerable (2) preserved!
    expect(getStatusStacks(bossP2, 'corrode')).toBe(0);
    expect(bossP2.weakness).toBe(3);
    expect(getStatusStacks(bossP2, 'vulnerable')).toBe(2);
  });

  it('6. grants Floor 3 boss victory rewards, passes save/load across all boss phases, rejects tampered bossState, and replays with bit-identical stateHash', () => {
    // Run two independent replays from the same seed and verify bit-identical stateHash every step.
    const driveFight = (): {
      readonly hashes: readonly string[];
      readonly phase1Charging: RunState;
      readonly phase2Summoned: RunState;
      readonly postVictory: RunState;
      readonly preVictoryHostility: number;
      readonly preVictoryRelicIds: readonly string[];
    } => {
      const start = findFloor3BossBattle((sp) => sp === 'corrode_abyss').state;
      // Set Floor 3 hostility = 18 and strong party (with missing HP) so Phase 2 + trophy heal + hostility relief are verified cleanly.
      let s: RunState = {
        ...start,
        floorHostility: 18,
        party: {
          ...start.party,
          members: start.party.members.map((m) => ({
            ...m,
            atk: 140,
            hp: Math.max(1, m.maxHp - 15),
          })),
        },
      };
      const hashes: string[] = [stateHash(s)];

      // Turn 1: seal_bulwark -> Turn 1 end starts abyss_deluge charge.
      s = step(s, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
      hashes.push(stateHash(s));
      const phase1Charging = s;

      // Turn 2: seal_etch breaks shield & clamps HP to 29 -> Phase 2 + corrode_silt summon!
      s = step(s, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
      hashes.push(stateHash(s));
      const phase2Summoned = s;

      // Clear all remaining enemies in Phase 2 cleanly (switch if active fainted).
      let preVictoryHostility = s.floorHostility;
      let preVictoryRelicIds = s.relics.map((r) => r.id);
      let guard = 0;
      while (s.phase === 'battle' && guard < 12) {
        guard += 1;
        preVictoryHostility = s.floorHostility;
        preVictoryRelicIds = s.relics.map((r) => r.id);
        const activeMem = s.party.members[s.party.activeIndex];
        if (activeMem === undefined || activeMem.hp <= 0) {
          const nextAlive = s.party.members.findIndex((m) => m.hp > 0);
          if (nextAlive < 0) break;
          s = step(s, { type: 'switch_active', memberIndex: nextAlive }, CONTENT_PACK);
          hashes.push(stateHash(s));
          continue;
        }
        const livingIdx = s.battle!.enemies.findIndex((e) => e.hp > 0);
        const action: Input = { type: 'use_skill', skillIndex: 0, targetIndex: livingIdx };
        s = step(s, action, CONTENT_PACK);
        hashes.push(stateHash(s));
      }
      return {
        hashes,
        phase1Charging,
        phase2Summoned,
        postVictory: s,
        preVictoryHostility,
        preVictoryRelicIds,
      };
    };

    const replayA = driveFight();
    const replayB = driveFight();
    expect(replayA.hashes).toEqual(replayB.hashes);

    const { phase1Charging, phase2Summoned, postVictory, preVictoryHostility, preVictoryRelicIds } =
      replayA;
    expect(phase1Charging.battle?.bossState?.charge?.ultimateId).toBe('abyss_deluge');
    expect(phase2Summoned.battle?.bossState?.phase).toBe(2);
    expect(phase2Summoned.battle?.bossState?.summonCount).toBe(1);

    // Victory assertions: boss_defeated, trophy heal, hostility -10, deterministic unowned rare/uncommon relic.
    expect(postVictory.phase).toBe('explore');
    expect(postVictory.battle).toBeNull();
    expect(postVictory.dungeon.stairsUnlocked).toBe(true);
    expect(postVictory.floorHostility).toBe(Math.max(0, preVictoryHostility - 10));
    expect(postVictory.relics.length).toBe(preVictoryRelicIds.length + 1);
    const grantedRelicId = postVictory.relics[postVictory.relics.length - 1]!.id;
    expect(preVictoryRelicIds).not.toContain(grantedRelicId);
    const grantedDef = CONTENT_PACK.relics.find((r) => r.id === grantedRelicId);
    expect(grantedDef?.rarity === 'rare' || grantedDef?.rarity === 'uncommon').toBe(true);

    const defeatedEv = postVictory.lastEvents.find((ev) => ev.type === 'boss_defeated');
    expect(defeatedEv).toMatchObject({
      type: 'boss_defeated',
      archetypeId: 'f3_abyss',
      floor: 3,
      finalPhase: 2,
      outcome: 'slain',
      relicRewardGranted: true,
    });
    if (defeatedEv?.type === 'boss_defeated') {
      expect(defeatedEv.partyHealAmount).toBeGreaterThan(0);
    }

    // Save/load round-trips pass cleanly in Phase 1 charging, Phase 2 with summon, and post-victory.
    for (const [label, snapshot] of [
      ['phase1_charging', phase1Charging],
      ['phase2_summoned', phase2Summoned],
      ['post_victory', postVictory],
    ] as const) {
      const storage = new MemoryStorage();
      expect(saveRunState(snapshot, storage, () => 1796100400000), label).toEqual({ ok: true });
      const loaded = loadRunSave(storage);
      expect(loaded.status, `${label} load status`).toBe('ok');
      if (loaded.status === 'ok') {
        expect(stateHash(loaded.data.state)).toBe(stateHash(snapshot));
      }
    }

    // Reject tampered bossState: forged basePower in charge with freshly recomputed valid stateHash.
    const forgedChargeState: RunState = {
      ...phase1Charging,
      battle: {
        ...phase1Charging.battle!,
        bossState: {
          ...phase1Charging.battle!.bossState!,
          charge: {
            ...phase1Charging.battle!.bossState!.charge!,
            basePower: 999,
          },
        },
      },
    };
    const forgedChargeStorage = new MemoryStorage();
    writeHashValidSave(forgedChargeStorage, forgedChargeState);
    expect(loadRunSave(forgedChargeStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // Reject tampered bossState injected onto a non-boss battle.
    const f1Run = createRun(abyssSeedBundle.seed, {
      starterParty: TEST_PARTY,
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const f1Common = f1Run.dungeon.encounters.find((e) => e.tier === 'common')!;
    const f1Battle = stepIntoEncounter(f1Run, f1Common);
    const injectedBossState: RunState = {
      ...f1Battle,
      battle: {
        ...f1Battle.battle!,
        bossState: {
          archetypeId: 'f3_abyss',
          bossUid: f1Battle.battle!.enemies[0]!.uid,
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: null,
        },
      },
    };
    const injectedStorage = new MemoryStorage();
    writeHashValidSave(injectedStorage, injectedBossState);
    expect(loadRunSave(injectedStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
  });

  it('[Repro P0-1] multi-turn boss pact victory preserves outcome: pacted across turns and validates bossPacted in saves', () => {
    const start = abyssSeedBundle.state;
    const boss0 = start.battle!.enemies[0]!;
    const add0 = start.battle!.enemies[1]!;
    expect(add0.hp).toBeGreaterThan(0);

    // Prepare Phase 2 state where corrode_abyss meets min_weakness (3) with 95% pact chance and living corrode_rust add.
    const summonedSiltP2 = {
      ...add0,
      uid: 'enemy_summon_1_deadbeef',
      speciesId: 'corrode_silt',
      element: 'water' as const,
      clan: 'corrode' as const,
      row: 'back' as const,
      hp: 0,
      shield: 0,
      powerScaleBp: Math.max(1000, Math.floor(((boss0.powerScaleBp ?? 10000) * 7200 + 5000) / 10000)),
    };
    let afterPact: RunState | null = null;
    for (let lane = 1; lane <= 32; lane += 1) {
      const pactReady: RunState = {
        ...start,
        rngState: [lane, lane * 3 + 1, lane * 7 + 2, lane * 11 + 3],
        floorHostility: 0,
        battle: {
          ...start.battle!,
          bossState: { ...start.battle!.bossState!, phase: 2, summonCount: 1, charge: null },
          enemies: [
            { ...boss0, hp: Math.floor(boss0.maxHp / 2), spd: boss0.spd + 1, def: boss0.def + 16, weakness: 5, hostility: 0, shield: 0 },
            { ...add0, hp: 10, shield: 0 },
            summonedSiltP2,
          ],
        },
      };
      const candidate = step(pactReady, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK);
      if (
        candidate.lastEvents.some(
          (ev) => ev.type === 'pact_resolved' && ev.speciesId === 'corrode_abyss' && ev.succeeded,
        )
      ) {
        afterPact = candidate;
        break;
      }
    }
    expect(afterPact).not.toBeNull();
    const pactedMidBattle = afterPact!;
    expect(pactedMidBattle.phase).toBe('battle');
    expect(pactedMidBattle.battle!.enemies[0]!.hp).toBe(0);
    expect(pactedMidBattle.battle!.enemies[1]!.hp).toBeGreaterThan(0);

    // Defeat the remaining add on Turn 2 -> boss_defeated must report outcome: 'pacted'!
    const victoryState = step(
      pactedMidBattle,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    expect(victoryState.phase).toBe('explore');
    const defeatedEv = victoryState.lastEvents.find((ev) => ev.type === 'boss_defeated');
    expect(defeatedEv).toMatchObject({
      type: 'boss_defeated',
      bossUid: boss0.uid,
      archetypeId: 'f3_abyss',
      outcome: 'pacted',
    });

    // Mid-battle state carries bossPacted: true and round-trips through save/load cleanly.
    expect((pactedMidBattle.battle!.bossState as { readonly bossPacted?: true } | undefined)?.bossPacted).toBe(true);
    const validMidStorage = new MemoryStorage();
    expect(saveRunState(pactedMidBattle, validMidStorage, () => 1796100400000)).toEqual({ ok: true });
    expect(loadRunSave(validMidStorage).status).toBe('ok');

    // Forged bossPacted: true on a LIVING boss must be rejected.
    const forgedLivingPacted: RunState = {
      ...start,
      battle: {
        ...start.battle!,
        bossState: {
          ...start.battle!.bossState!,
          ...({ bossPacted: true } as Record<string, unknown>),
        } as NonNullable<NonNullable<RunState['battle']>['bossState']>,
      },
    };
    const forgedLivingStorage = new MemoryStorage();
    writeHashValidSave(forgedLivingStorage, forgedLivingPacted);
    expect(loadRunSave(forgedLivingStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // Forged bossPacted: false on a dead boss must be rejected.
    const forgedFalsePacted: RunState = {
      ...pactedMidBattle,
      battle: {
        ...pactedMidBattle.battle!,
        bossState: {
          ...pactedMidBattle.battle!.bossState!,
          ...({ bossPacted: false } as Record<string, unknown>),
        } as NonNullable<NonNullable<RunState['battle']>['bossState']>,
      },
    };
    const forgedFalseStorage = new MemoryStorage();
    writeHashValidSave(forgedFalseStorage, forgedFalsePacted);
    expect(loadRunSave(forgedFalseStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
  });

  it('[Repro P0-2] pre-damage bossHpFloor keeps boss alive mid-skill so relic_shatter_net, uni_iron_break, and same-skill debuffs fire cleanly without 0-damage rewrites', () => {
    const start = abyssSeedBundle.state;
    const boss0 = start.battle!.enemies[0]!;
    const shatterSetup: RunState = {
      ...start,
      relics: [
        ...start.relics,
        { id: 'relic_shatter_net', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ],
      party: {
        ...start.party,
        members: start.party.members.map((m, idx) =>
          idx === 0 ? { ...m, atk: 80, hp: m.maxHp } : m,
        ),
      },
      battle: {
        ...start.battle!,
        enemies: start.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: 34, shield: 8, weakness: 0 } : e,
        ),
      },
    };
    const afterHit = step(
      shatterSetup,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterHit.phase).toBe('battle');
    expect(afterHit.battle!.bossState?.phase).toBe(2);
    const phase2Boss = afterHit.battle!.enemies[0]!;
    expect(phase2Boss.hp).toBe(29);
    // relic_shatter_net MUST apply +2 weakness on break (not dropped by false mid-skill faint!).
    expect(phase2Boss.weakness).toBe(2);
    expect(
      afterHit.lastEvents.some((ev) => ev.type === 'unit_fainted' && ev.uid === boss0.uid),
    ).toBe(false);
    expect(
      afterHit.lastEvents.some(
        (ev) =>
          ev.type === 'attack_resolved' &&
          ev.targetUid === boss0.uid &&
          ev.damage === 0 &&
          ev.blockedByShield === 0,
      ),
    ).toBe(false);
  });

  it('[Repro P0-3] enemyIntents accurately telegraphs abyss_deluge on boss ultimate release turn and storage validates it strictly', () => {
    const turn2 = step(
      abyssSeedBundle.state,
      { type: 'use_skill', skillIndex: 1 },
      CONTENT_PACK,
    );
    const turn3 = step(turn2, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, CONTENT_PACK);
    const boss = turn3.battle!.enemies[0]!;
    const add = turn3.battle!.enemies[1]!;
    const bossIntent = turn3.battle!.enemyIntents.find((i) => i.actorUid === boss.uid);
    expect(bossIntent).toBeDefined();
    expect(bossIntent?.skillId).toBe('abyss_deluge');
    expect(bossIntent?.targetSide).toBe('player');
    expect(bossIntent?.targetRow).toBe('all');
    expect(bossIntent?.estimatedDamage).toBeGreaterThanOrEqual(20);

    // Legitimate charging-turn save/load passes (both remainingTurns: 2 and release turn remainingTurns: 1).
    const validStorage2 = new MemoryStorage();
    expect(saveRunState(turn2, validStorage2, () => 1796100390000)).toEqual({ ok: true });
    expect(loadRunSave(validStorage2).status).toBe('ok');
    const validStorage = new MemoryStorage();
    expect(saveRunState(turn3, validStorage, () => 1796100400000)).toEqual({ ok: true });
    expect(loadRunSave(validStorage).status).toBe('ok');

    // Forged abyss_deluge intent on a non-charging turn (Turn 1) is rejected.
    const forgedTurn1Intent: RunState = {
      ...abyssSeedBundle.state,
      battle: {
        ...abyssSeedBundle.state.battle!,
        enemyIntents: abyssSeedBundle.state.battle!.enemyIntents.map((intent) =>
          intent.actorUid === boss.uid ? { ...intent, skillId: 'abyss_deluge' } : intent,
        ),
      },
    };
    const forgedTurn1Storage = new MemoryStorage();
    writeHashValidSave(forgedTurn1Storage, forgedTurn1Intent);
    expect(loadRunSave(forgedTurn1Storage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // Forged abyss_deluge intent on a non-boss add during boss ultimate turn is rejected.
    const forgedAddIntent: RunState = {
      ...turn3,
      battle: {
        ...turn3.battle!,
        enemyIntents: turn3.battle!.enemyIntents.map((intent) =>
          intent.actorUid === add.uid ? { ...intent, skillId: 'abyss_deluge' } : intent,
        ),
      },
    };
    const forgedAddStorage = new MemoryStorage();
    writeHashValidSave(forgedAddStorage, forgedAddIntent);
    expect(loadRunSave(forgedAddStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
  });

  it('[Repro P0-4] storage closes bossState strip, phase/summon/HP/uid mismatches, and forged boss events on Floor 1', () => {
    const start = abyssSeedBundle.state;
    const { bossState: _stripped, ...battleWithoutBossState } = start.battle!;
    void _stripped;

    // 1. Stripped bossState on Floor 3 f3_abyss must be rejected.
    const strippedStorage = new MemoryStorage();
    writeHashValidSave(strippedStorage, { ...start, battle: battleWithoutBossState });
    expect(loadRunSave(strippedStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // 2. Phase 1 with summonCount: 16 must be rejected.
    const forgedSummonStorage = new MemoryStorage();
    writeHashValidSave(forgedSummonStorage, {
      ...start,
      battle: {
        ...start.battle!,
        bossState: { ...start.battle!.bossState!, phase: 1, summonCount: 16 },
      },
    });
    expect(loadRunSave(forgedSummonStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // 3. Phase 2 at 59 HP (above 29 HP threshold) must be rejected.
    const forgedPhase2HpStorage = new MemoryStorage();
    writeHashValidSave(forgedPhase2HpStorage, {
      ...start,
      battle: {
        ...start.battle!,
        bossState: { ...start.battle!.bossState!, phase: 2, summonCount: 0 },
      },
    });
    expect(loadRunSave(forgedPhase2HpStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // 4. bossUid pointing to enemies[1] instead of enemies[0] must be rejected.
    const forgedUidStorage = new MemoryStorage();
    const swappedBossAdd: RunState = {
      ...start,
      battle: {
        ...start.battle!,
        enemies: [
          start.battle!.enemies[0]!,
          { ...start.battle!.enemies[1]!, speciesId: 'corrode_abyss' },
        ],
        bossState: { ...start.battle!.bossState!, bossUid: start.battle!.enemies[1]!.uid },
      },
    };
    writeHashValidSave(forgedUidStorage, swappedBossAdd);
    expect(loadRunSave(forgedUidStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // 5. Forged boss_defeated on Floor 1 must be rejected.
    const f1Run = createRun(abyssSeedBundle.seed, {
      starterParty: TEST_PARTY,
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const forgedF1Defeated: RunState = {
      ...f1Run,
      lastEvents: [
        {
          type: 'boss_defeated',
          bossUid: 'enemy_fake',
          archetypeId: 'f3_abyss',
          floor: 1,
          finalPhase: 2,
          outcome: 'slain',
          partyHealAmount: 0,
          relicRewardGranted: false,
        },
      ],
    };
    const forgedF1DefeatedStorage = new MemoryStorage();
    writeHashValidSave(forgedF1DefeatedStorage, forgedF1Defeated);
    expect(loadRunSave(forgedF1DefeatedStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // 6. Forged unregistered f5_warden_brazier boss_phase_changed on Floor 1 must be rejected.
    const forgedF5EventStorage = new MemoryStorage();
    writeHashValidSave(forgedF5EventStorage, {
      ...f1Run,
      lastEvents: [
        {
          type: 'boss_phase_changed',
          bossUid: 'enemy_fake',
          archetypeId: 'f5_warden_brazier',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 20,
          spdDelta: 1,
        },
      ],
    });
    expect(loadRunSave(forgedF5EventStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // 7. Phase-1 dead boss (hp = 0) WITHOUT bossPacted: true must be rejected (cannot skip Phase 2!).
    const forgedPhase1DeadStorage = new MemoryStorage();
    writeHashValidSave(forgedPhase1DeadStorage, {
      ...start,
      battle: {
        ...start.battle!,
        enemies: start.battle!.enemies.map((e, idx) => (idx === 0 ? { ...e, hp: 0, shield: 0 } : e)),
        bossState: { ...start.battle!.bossState!, phase: 1, summonCount: 0, charge: null },
      },
    });
    expect(loadRunSave(forgedPhase1DeadStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // 8. Forged boss_defeated on Floor 3 BEFORE stairsUnlocked / boss encounter resolved must be rejected.
    const forgedF3UnresolvedDefeatStorage = new MemoryStorage();
    writeHashValidSave(forgedF3UnresolvedDefeatStorage, {
      ...abyssSeedBundle.state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...abyssSeedBundle.state.dungeon,
        stairsUnlocked: false,
      },
      lastEvents: [
        {
          type: 'boss_defeated',
          bossUid: 'enemy_fake',
          archetypeId: 'f3_abyss',
          floor: 3,
          finalPhase: 2,
          outcome: 'slain',
          partyHealAmount: 0,
          relicRewardGranted: false,
        },
      ],
    });
    expect(loadRunSave(forgedF3UnresolvedDefeatStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
  });

  it('[Repro P1-1] refresh-capped charge shields never snowball and real unmodified Floor 3 party cleanly interrupts Phase 1 & Phase 2', () => {
    // Build a real unmodified Floor 3 party: seal_stele, corrode_rust, echo_eave (ZERO atk hacks!).
    let realF3 = createRun(abyssSeedBundle.seed, {
      starterParty: [
        { speciesId: 'seal_stele' },
        { speciesId: 'corrode_rust' },
        { speciesId: 'echo_eave' },
      ],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    for (let floor = 1; floor < 3; floor += 1) {
      realF3 = step(
        {
          ...realF3,
          dungeon: {
            ...realF3.dungeon,
            playerPos: realF3.dungeon.stairsPos,
            stairsUnlocked: true,
            encounters: realF3.dungeon.encounters.map((enc) =>
              enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
            ),
          },
        },
        { type: 'interact' },
        CONTENT_PACK,
      );
    }
    const bossNode = realF3.dungeon.encounters.find(
      (e) => e.tier === 'boss' && !e.resolved && e.speciesId === 'corrode_abyss',
    )!;
    expect(bossNode).toBeDefined();
    const battleStart = stepIntoEncounter(realF3, bossNode);

    // Turn 1: seal_etch on partner -> boss keeps 11 shield, then refreshes to 46 at Turn 1 end (NOT additive 57!).
    const t2 = step(battleStart, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, CONTENT_PACK);
    expect(t2.battle!.enemies[0]!.shield).toBe(46);
    expect(t2.lastEvents).toContainEqual(
      expect.objectContaining({ type: 'boss_charge_started', shieldGained: 35 }),
    );

    // Branch A: Unmodified seal_stele (seal_etch = Earth advantage) breaks Phase 1's 40 shield cleanly across the 2-turn window!
    const t2Chip = step(t2, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    const t3Interrupt = step(t2Chip, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(t3Interrupt.lastEvents).toContainEqual(
      expect.objectContaining({ type: 'boss_charge_interrupted', reason: 'shield_break' }),
    );
    expect(t3Interrupt.battle!.enemies[0]!.shield).toBe(0);

    // Branch C: Even when Phase 2 charges with 26 shield, unmodified corrode_rust (strip_shield 26 + damage) breaks it in 1 turn!
    const t2SwitchRust = step(t2, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const p2ChargeState: RunState = {
      ...t2SwitchRust,
      battle: {
        ...t2SwitchRust.battle!,
        enemies: t2SwitchRust.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: 29, shield: 26 } : e,
        ),
        bossState: {
          ...t2SwitchRust.battle!.bossState!,
          phase: 2,
          summonCount: 1,
          charge: {
            ultimateId: 'abyss_deluge',
            element: 'water',
            targetRow: 'all',
            basePower: 48,
            pierceShield: false,
            remainingTurns: 1,
            totalTurns: 1,
            interruptKinds: ['shield_break'],
            backlashDamageBp: 800,
            backlashWeakness: 2,
            backlashVulnerable: 1,
            applyCorrode: 2,
            applyWeakness: 1,
          },
        },
      },
    };
    const p2Interrupt = step(
      p2ChargeState,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(p2Interrupt.lastEvents).toContainEqual(
      expect.objectContaining({ type: 'boss_charge_interrupted', reason: 'shield_break' }),
    );
    expect(p2Interrupt.battle!.enemies[0]!.shield).toBe(0);

    // Branch B: Skip Turn 2 & Turn 3 break (hit back add instead) -> shield must NEVER snowball past 24 on next Phase 1 charge!
    const t3Skip = step(t2, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, CONTENT_PACK);
    let skipState = step(t3Skip, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, CONTENT_PACK);
    expect(skipState.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(true);
    let maxObservedP1Shield = skipState.battle!.enemies[0]!.shield;
    for (let i = 0; i < 4 && skipState.phase === 'battle' && skipState.battle!.bossState?.phase === 1; i += 1) {
      skipState = step(skipState, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, CONTENT_PACK);
      if (skipState.phase === 'battle') {
        maxObservedP1Shield = Math.max(maxObservedP1Shield, skipState.battle!.enemies[0]!.shield);
      }
    }
    expect(maxObservedP1Shield).toBeLessThanOrEqual(46);
  });

  it('[Repro P1-2] boss trophy relic emits boss_defeated.relicId and updates floor visionRadius immediately', () => {
    const start = abyssSeedBundle.state;
    // Own every rare & uncommon relic EXCEPT relic_shadow_compass (uncommon, visionRadiusDelta = +2).
    const preOwnedRelics = CONTENT_PACK.relics
      .filter(
        (r) =>
          (r.rarity === 'rare' || r.rarity === 'uncommon') &&
          r.id !== 'relic_shadow_compass',
      )
      .map((r) => ({
        id: r.id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      }));
    const finishSetup: RunState = {
      ...start,
      relics: preOwnedRelics,
      dungeon: { ...start.dungeon, visionRadius: 7 },
      battle: {
        ...start.battle!,
        bossState: { ...start.battle!.bossState!, phase: 2, summonCount: 1 },
        enemies: start.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: 5, shield: 0 } : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const postWin = step(
      finishSetup,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(postWin.phase).toBe('explore');
    const addedRelic = postWin.relics[postWin.relics.length - 1];
    expect(addedRelic?.id).toBe('relic_shadow_compass');
    const defeatedEv = postWin.lastEvents.find((ev) => ev.type === 'boss_defeated');
    expect(defeatedEv).toMatchObject({
      type: 'boss_defeated',
      relicRewardGranted: true,
      relicId: 'relic_shadow_compass',
    });
    expect(postWin.dungeon.visionRadius).toBeGreaterThan(7);
  });

  it('[Repro P1-3] abyss_deluge triggers player on_hit counter-tank passives (ember_shrine & corrode_salt)', () => {
    let counterF3 = createRun(abyssSeedBundle.seed, {
      starterParty: [
        { speciesId: 'seal_stele' },
        { speciesId: 'ember_shrine' },
        { speciesId: 'corrode_salt' },
      ],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    for (let floor = 1; floor < 3; floor += 1) {
      counterF3 = step(
        {
          ...counterF3,
          dungeon: {
            ...counterF3.dungeon,
            playerPos: counterF3.dungeon.stairsPos,
            stairsUnlocked: true,
            encounters: counterF3.dungeon.encounters.map((enc) =>
              enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
            ),
          },
        },
        { type: 'interact' },
        CONTENT_PACK,
      );
    }
    const bossNode = counterF3.dungeon.encounters.find(
      (e) => e.tier === 'boss' && !e.resolved && e.speciesId === 'corrode_abyss',
    )!;
    const t1 = stepIntoEncounter(counterF3, bossNode);
    // Turn 1: seal_bulwark so boss starts 2-turn charge at Turn 1 end (remainingTurns: 2); Turn 2 hits back add -> ticks 2 -> 1 (release turn).
    const t2 = step(t1, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    const t2Release = step(t2, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, CONTENT_PACK);
    expect(t2Release.battle!.bossState?.charge?.ultimateId).toBe('abyss_deluge');
    expect(t2Release.battle!.bossState?.charge?.remainingTurns).toBe(1);

    // Clear bench shields/statuses so only abyss_deluge (AoE) deals HP damage to bench ember_shrine & corrode_salt.
    const t2NoShield: RunState = {
      ...t2Release,
      party: {
        ...t2Release.party,
        members: t2Release.party.members.map((m, idx) => ({
          ...m,
          hp: m.maxHp,
          shield: idx === 0 ? 22 : 0,
          statuses: [],
        })),
      },
      battle: {
        ...t2Release.battle!,
        enemies: t2Release.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, weakness: 0 } : e,
        ),
      },
    };
    // Turn 2: seal_etch on back add so abyss_deluge unleashes onto full party!
    const t3 = step(t2NoShield, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, CONTENT_PACK);
    const ultIdx = t3.lastEvents.findIndex((ev) => ev.type === 'boss_ultimate_unleashed');
    expect(ultIdx).toBeGreaterThanOrEqual(0);
    const shrine = t3.party.members[1]!;
    const salt = t3.party.members[2]!;
    const bossAfter = t3.battle!.enemies[0]!;
    // ember_flare (+1 ember on_hit) and uni_rubble_ward (+1 weakness on boss) MUST trigger IMMEDIATELY
    // after abyss_deluge (strictly BEFORE EOT corrode_seep!).
    const bossSeepIdx = t3.lastEvents.findIndex(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === bossAfter.uid && ev.skillId === 'corrode_seep',
    );
    const shrineEmberIdx = t3.lastEvents.findIndex(
      (ev) => ev.type === 'status_applied' && ev.targetUid === shrine.uid && ev.statusId === 'ember',
    );
    const bossWeakIdx = t3.lastEvents.findIndex(
      (ev) => ev.type === 'weakness_applied' && ev.targetUid === bossAfter.uid,
    );
    expect(shrineEmberIdx).toBeGreaterThan(ultIdx);
    expect(bossWeakIdx).toBeGreaterThan(ultIdx);
    expect(bossSeepIdx).toBeGreaterThan(shrineEmberIdx);
    expect(bossSeepIdx).toBeGreaterThan(bossWeakIdx);
    expect(getStatusStacks(shrine, 'ember')).toBeGreaterThanOrEqual(1);
    expect(salt.shield).toBeGreaterThan(0);
    expect(bossAfter.weakness).toBeGreaterThanOrEqual(1);
  });

  it('[Repro P1-4] active EOT corrode KO -> bench echo_chime on_enter and enemy corrode DoT both trigger Phase 2 before enemy corrode_seep', () => {
    // Part A: Active dies to EOT corrode -> bench echo_chime enters and pushes boss 31 -> 29 HP -> Phase 2 before enemy corrode / corrode_seep!
    let eotF3 = createRun(abyssSeedBundle.seed, {
      starterParty: [
        { speciesId: 'seal_stele' },
        { speciesId: 'echo_chime' },
        { speciesId: 'corrode_moss' },
      ],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    for (let floor = 1; floor < 3; floor += 1) {
      eotF3 = step(
        {
          ...eotF3,
          dungeon: {
            ...eotF3.dungeon,
            playerPos: eotF3.dungeon.stairsPos,
            stairsUnlocked: true,
            encounters: eotF3.dungeon.encounters.map((enc) =>
              enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
            ),
          },
        },
        { type: 'interact' },
        CONTENT_PACK,
      );
    }
    const bossNode = eotF3.dungeon.encounters.find(
      (e) => e.tier === 'boss' && !e.resolved && e.speciesId === 'corrode_abyss',
    )!;
    const bStart = stepIntoEncounter(eotF3, bossNode);
    const boss0 = bStart.battle!.enemies[0]!;
    const setupA: RunState = {
      ...bStart,
      party: {
        ...bStart.party,
        members: bStart.party.members.map((m, idx) =>
          idx === 0
            ? { ...m, hp: 3, shield: 0, spd: 25, statuses: [{ id: 'corrode', stacks: 3, duration: 3 }] }
            : { ...m, hp: m.maxHp, shield: 0 },
        ),
      },
      battle: {
        ...bStart.battle!,
        enemies: bStart.battle!.enemies.map((e, idx) =>
          idx === 0
            ? { ...e, hp: 31, shield: 0, atk: 1, statuses: [{ id: 'corrode', stacks: 2, duration: 2 }] }
            : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    // seal_stele hits boss? No — use non-boss target or let's keep add alive with atk: 0 so seal_stele survives enemy turn and dies specifically to EOT corrode!
    const setupAWithHarmlessAdd: RunState = {
      ...setupA,
      battle: {
        ...setupA.battle!,
        enemies: [
          { ...boss0, hp: 31, shield: 0, spd: 5, atk: 1, statuses: [{ id: 'corrode', stacks: 2, duration: 2 }] },
          { ...bStart.battle!.enemies[1]!, hp: 50, shield: 0, spd: 5, atk: 1 },
        ],
      },
    };
    // Give seal_stele 1 shield vs enemy turn? Better: seal_stele hp: 18, boss/add deal ~12 total -> survives with <= 6 HP, corrode: 4 (9 dmg) kills seal_stele at EOT!
    // Even cleaner: seal_stele has hp: 4, shield: 20? No, seal_bulwark gives 22 shield; let's have enemies spend turn on shield/low dmg by setting boss atk: 0, add atk: 0 and seal_stele hp: 2, shield: 0, corrode: 3 (7 dmg) — wait, min skill damage is 1, so boss (1) + add (1) = 2 dmg; set seal_stele hp: 5 so after 1+1=2 dmg it has 3 HP, then corrode 3 (7 dmg) kills it at player EOT!
    const exactEotKoSetup: RunState = {
      ...setupAWithHarmlessAdd,
      party: {
        ...setupAWithHarmlessAdd.party,
        members: setupAWithHarmlessAdd.party.members.map((m, idx) =>
          idx === 0
            ? { ...m, hp: 5, shield: 0, spd: 25, def: 100, statuses: [{ id: 'corrode', stacks: 3, duration: 3 }] }
            : { ...m, hp: m.maxHp, shield: 0 },
        ),
      },
      battle: {
        ...setupAWithHarmlessAdd.battle!,
        enemies: [
          { ...boss0, hp: 31, shield: 0, spd: 5, atk: 1, skillIds: ['basic_strike', 'corrode_seep'], statuses: [{ id: 'corrode', stacks: 2, duration: 2 }] },
          { ...bStart.battle!.enemies[1]!, hp: 50, shield: 0, spd: 5, atk: 1, skillIds: ['basic_strike'] },
        ],
      },
    };
    const afterEotKo = step(
      exactEotKoSetup,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterEotKo.battle!.bossState?.phase).toBe(2);
    const phaseIdxA = afterEotKo.lastEvents.findIndex((ev) => ev.type === 'boss_phase_changed');
    const bossSeepIdxA = afterEotKo.lastEvents.findIndex(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === boss0.uid && ev.skillId === 'corrode_seep',
    );
    expect(phaseIdxA).toBeGreaterThanOrEqual(0);
    if (bossSeepIdxA >= 0) {
      expect(phaseIdxA).toBeLessThan(bossSeepIdxA);
    }
    // Boss's pre-existing corrode was cleansed by Phase 2 BEFORE enemy EOT corrode could tick!
    expect(
      afterEotKo.lastEvents.some(
        (ev) => ev.type === 'status_damage' && ev.targetUid === boss0.uid && ev.statusId === 'corrode',
      ),
    ).toBe(false);

    // Part B: Enemy EOT corrode DoT pushing boss 31 -> 29 HP transitions Phase 2 BEFORE boss corrode_seep!
    const enemyCorrodeSetup: RunState = {
      ...bStart,
      battle: {
        ...bStart.battle!,
        enemies: bStart.battle!.enemies.map((e, idx) =>
          idx === 0
            ? { ...e, hp: 31, shield: 0, statuses: [{ id: 'corrode', stacks: 2, duration: 2 }] }
            : e,
        ),
      },
    };
    const afterEnemyCorrode = step(
      enemyCorrodeSetup,
      { type: 'use_skill', skillIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterEnemyCorrode.battle!.bossState?.phase).toBe(2);
    const phaseIdxB = afterEnemyCorrode.lastEvents.findIndex((ev) => ev.type === 'boss_phase_changed');
    const bossSeepIdxB = afterEnemyCorrode.lastEvents.findIndex(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === boss0.uid && ev.skillId === 'corrode_seep',
    );
    expect(phaseIdxB).toBeGreaterThanOrEqual(0);
    expect(bossSeepIdxB).toBeGreaterThan(phaseIdxB);
  });

  it('[Compat] Floor 3 f3_abyss victory with battleRewardMode: true defers relic choice to pendingBattleReward without double-granting and round-trips save/load', () => {
    let rewardRun = createRun(abyssSeedBundle.seed, {
      starterParty: [
        { speciesId: 'seal_stele' },
        { speciesId: 'echo_chime' },
        { speciesId: 'corrode_moss' },
      ],
      content: CONTENT_PACK,
      maxFloors: 5,
      battleRewardMode: true,
    });
    for (let floor = 1; floor < 3; floor += 1) {
      rewardRun = step(
        {
          ...rewardRun,
          dungeon: {
            ...rewardRun.dungeon,
            playerPos: rewardRun.dungeon.stairsPos,
            stairsUnlocked: true,
            encounters: rewardRun.dungeon.encounters.map((enc) =>
              enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
            ),
          },
        },
        { type: 'interact' },
        CONTENT_PACK,
      );
    }
    const bossNode = rewardRun.dungeon.encounters.find(
      (e) => e.tier === 'boss' && !e.resolved && e.speciesId === 'corrode_abyss',
    )!;
    const entered = stepIntoEncounter(rewardRun, bossNode);
    const boss0 = entered.battle!.enemies[0]!;
    const preHeldRelicId = 'relic_jade_bi';

    // Set Phase 2 finish state with 1 pre-held valid relic, high floorHostility, and injured party to verify trophy heal + hostility relief + unmasked anti-tamper.
    const finishReady: RunState = {
      ...entered,
      floorHostility: 25,
      relics: [
        ...entered.relics,
        { id: preHeldRelicId, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ],
      party: {
        ...entered.party,
        members: entered.party.members.map((m, idx) => ({
          ...m,
          hp: Math.max(1, Math.floor(m.maxHp / 2)),
          atk: idx === 0 ? 120 : m.atk,
        })),
      },
      battle: {
        ...entered.battle!,
        bossState: {
          ...entered.battle!.bossState!,
          phase: 2,
          charge: null,
        },
        enemies: [
          { ...boss0, hp: 5, shield: 0 },
          { ...entered.battle!.enemies[1]!, hp: 0, shield: 0 },
        ],
      },
    };
    const relicsBefore = finishReady.relics.length;
    const won = step(finishReady, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    const wonLegacy = step(
      { ...finishReady, battleRewardMode: false },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(won.phase).toBe('explore');
    // Must NOT directly grant a relic (nor consume relic-draw RNG) when battleRewardMode === true, unlike legacy mode.
    expect(won.relics.length).toBe(relicsBefore);
    expect(wonLegacy.relics.length).toBe(relicsBefore + 1);
    expect(won.rngState).not.toEqual(wonLegacy.rngState);
    // Must attach 3-pick-1 pendingBattleReward for Floor 3 boss instead (excluding preHeldRelicId)!
    expect(won.pendingBattleReward).toBeDefined();
    expect(won.pendingBattleReward?.source).toBe('boss');
    expect(won.pendingBattleReward?.relicIds).not.toContain(preHeldRelicId);
    expect(won.pendingBattleReward?.relicIds.length).toBeGreaterThanOrEqual(1);
    expect(won.pendingBattleReward?.relicIds.length).toBeLessThanOrEqual(3);
    // Must still apply boss trophy hostility relief (-10) and +30% total heal (+10% std + 20% boss bonus).
    expect(won.floorHostility).toBe(15);
    const defeatedEv = won.lastEvents.find((ev) => ev.type === 'boss_defeated');
    expect(defeatedEv).toBeDefined();
    if (defeatedEv?.type === 'boss_defeated') {
      expect(defeatedEv.relicRewardGranted).toBe(false);
      expect(defeatedEv.relicId).toBeUndefined();
      expect(defeatedEv.partyHealAmount).toBeGreaterThan(0);
    }
    expect(
      won.lastEvents.some((ev) => ev.type === 'battle_reward_offered' && ev.source === 'boss'),
    ).toBe(true);

    // Must cleanly round-trip through R30 strict save/load validation!
    const storage = new MemoryStorage();
    expect(saveRunState(won, storage, () => 1796100500000)).toEqual({ ok: true });
    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(stateHash(loaded.data.state)).toBe(stateHash(won));
    }

    // Claiming the 3-pick-1 reward grants exactly 1 relic and also round-trips cleanly.
    const claimed = step(won, { type: 'choose_reward', optionIndex: 0 }, CONTENT_PACK);
    expect(claimed.pendingBattleReward).toBeUndefined();
    expect(claimed.relics.length).toBe(relicsBefore + 1);
    const claimedStorage = new MemoryStorage();
    expect(saveRunState(claimed, claimedStorage, () => 1796100505000)).toEqual({ ok: true });
    const loadedClaimed = loadRunSave(claimedStorage);
    expect(loadedClaimed.status).toBe('ok');
    if (loadedClaimed.status === 'ok') {
      expect(stateHash(loadedClaimed.data.state)).toBe(stateHash(claimed));
    }

    // [P1-1] Unmasked: mutate ONLY boss_defeated on valid `won` (which already legitimately holds preHeldRelicId, outside pendingBattleReward.relicIds).
    const forgedGrantInRewardMode: RunState = {
      ...won,
      lastEvents: won.lastEvents.map((ev) =>
        ev.type === 'boss_defeated'
          ? { ...ev, relicRewardGranted: true, relicId: preHeldRelicId }
          : ev,
      ),
    };
    const forgedGrantStore = new MemoryStorage();
    writeHashValidSave(forgedGrantStore, forgedGrantInRewardMode);
    expect(loadRunSave(forgedGrantStore)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    const dupDefeated: RunState = {
      ...won,
      lastEvents: [
        ...won.lastEvents,
        won.lastEvents.find((ev) => ev.type === 'boss_defeated')!,
      ],
    };
    const dupStore = new MemoryStorage();
    writeHashValidSave(dupStore, dupDefeated);
    expect(loadRunSave(dupStore)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    const forgedPhase1Slain: RunState = {
      ...won,
      lastEvents: won.lastEvents.map((ev) =>
        ev.type === 'boss_defeated' ? { ...ev, finalPhase: 1 as const, outcome: 'slain' as const } : ev,
      ),
    };
    const phase1SlainStore = new MemoryStorage();
    writeHashValidSave(phase1SlainStore, forgedPhase1Slain);
    expect(loadRunSave(phase1SlainStore)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // [P1-2] Reject forged boss intent when charge.remainingTurns === 1 (wrong side/row/0 damage or downgraded to basic_strike)
    // and [P2-3] reject forged estimatedDamage > 0 on remainingTurns === 2 channeling turn!
    const chargingTurn2 = step(abyssSeedBundle.state, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    const chargingTurn2BossUid = chargingTurn2.battle!.enemies[0]!.uid;
    expect(chargingTurn2.battle!.bossState?.charge?.remainingTurns).toBe(2);
    const forgedChannelDmgRun: RunState = {
      ...chargingTurn2,
      battle: {
        ...chargingTurn2.battle!,
        enemyIntents: chargingTurn2.battle!.enemyIntents.map((intent) =>
          intent.actorUid === chargingTurn2BossUid ? { ...intent, estimatedDamage: 25 } : intent,
        ),
      },
    };
    const forgedChannelDmgStore = new MemoryStorage();
    writeHashValidSave(forgedChannelDmgStore, forgedChannelDmgRun);
    expect(loadRunSave(forgedChannelDmgStore)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    const charging = step(chargingTurn2, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, CONTENT_PACK);
    expect(charging.battle!.bossState?.charge?.remainingTurns).toBe(1);
    const chargingBossUid = charging.battle!.enemies[0]!.uid;
    for (const tamperedIntent of [
      { actorUid: chargingBossUid, skillId: 'abyss_deluge', targetSide: 'enemy' as const, targetRow: 'front' as const, estimatedDamage: 0 },
      { actorUid: chargingBossUid, skillId: 'basic_strike', targetSide: 'player' as const, targetRow: 'front' as const, estimatedDamage: 1 },
    ]) {
      const forgedIntentRun: RunState = {
        ...charging,
        battle: {
          ...charging.battle!,
          enemyIntents: charging.battle!.enemyIntents.map((intent) =>
            intent.actorUid === chargingBossUid ? tamperedIntent : intent,
          ),
        },
      };
      const forgedIntentStore = new MemoryStorage();
      writeHashValidSave(forgedIntentStore, forgedIntentRun);
      expect(loadRunSave(forgedIntentStore)).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    }

    // [P1-3] Unmasked: derive from a genuinely valid mid-battle bossPacted: true save, then mutate ONLY 1 field per tamper case.
    const startBoss = abyssSeedBundle.state.battle!.enemies[0]!;
    const startAdd = abyssSeedBundle.state.battle!.enemies[1]!;
    let validPactedMid: RunState | null = null;
    for (let lane = 1; lane <= 32; lane += 1) {
      const candidate = step(
        {
          ...abyssSeedBundle.state,
          rngState: [lane, lane * 3 + 1, lane * 7 + 2, lane * 11 + 3],
          floorHostility: 0,
          battle: {
            ...abyssSeedBundle.state.battle!,
            bossState: { ...abyssSeedBundle.state.battle!.bossState!, phase: 2, summonCount: 1, charge: null },
            enemies: [
              { ...startBoss, hp: Math.floor(startBoss.maxHp / 2), spd: startBoss.spd + 1, def: startBoss.def + 16, weakness: 5, hostility: 0, shield: 0 },
              { ...startAdd, hp: 10, shield: 0 },
              {
                ...startAdd,
                uid: 'enemy_summon_1_cafe0001',
                speciesId: 'corrode_silt',
                element: 'water' as const,
                clan: 'corrode' as const,
                row: 'back' as const,
                hp: 0,
                shield: 0,
                powerScaleBp: Math.max(1000, Math.floor(((startBoss.powerScaleBp ?? 10000) * 7200 + 5000) / 10000)),
              },
            ],
          },
        },
        { type: 'attempt_pact', targetIndex: 0 },
        CONTENT_PACK,
      );
      if (
        candidate.phase === 'battle' &&
        candidate.battle?.bossState?.bossPacted === true &&
        candidate.battle.enemies[1]!.hp > 0
      ) {
        validPactedMid = candidate;
        break;
      }
    }
    expect(validPactedMid).not.toBeNull();
    const baselinePactedStore = new MemoryStorage();
    expect(saveRunState(validPactedMid!, baselinePactedStore, () => 1796100510000)).toEqual({ ok: true });
    expect(loadRunSave(baselinePactedStore).status).toBe('ok');

    const pactedTamperCases: readonly RunState[] = [
      // Mutate ONLY battle.pactAttempts -> 0
      {
        ...validPactedMid!,
        battle: { ...validPactedMid!.battle!, pactAttempts: 0 },
      },
      // Mutate ONLY stats.pactsSucceeded -> 0 (keeping stats internal invariant newlyPactedSpeciesIds: [])
      {
        ...validPactedMid!,
        stats: { ...validPactedMid!.stats, pactsSucceeded: 0, newlyPactedSpeciesIds: [] },
      },
      // Mutate ONLY bossEnemy.shield -> 1
      {
        ...validPactedMid!,
        battle: {
          ...validPactedMid!.battle!,
          enemies: validPactedMid!.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, shield: 1 } : e,
          ),
        },
      },
    ];
    for (const tampered of pactedTamperCases) {
      const tamperedStore = new MemoryStorage();
      writeHashValidSave(tamperedStore, tampered);
      expect(loadRunSave(tamperedStore)).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    }
  });

  it('[SpotCheck Repro F1] pierceShield crossing 50% HP while charging does NOT silently cancel abyss_deluge or skip the boss turn', () => {
    const start = abyssSeedBundle.state;
    const boss0 = start.battle!.enemies[0]!;
    const add0 = start.battle!.enemies[1]!;
    // Put ember_kiln (with pierceShield skill ember_furnace at slot 1) in active slot while f3_abyss is releasing abyss_deluge (remainingTurns: 1, shield: 24, hp: 35 -> threshold 29).
    const pierceChargeSetup: RunState = {
      ...start,
      party: {
        ...start.party,
        members: start.party.members.map((m, idx) =>
          idx === 0
            ? {
                ...m,
                speciesId: 'ember_kiln',
                element: 'earth' as const,
                clan: 'ember' as const,
                skillIds: ['ember_kindle', 'ember_furnace', 'ember_pyre'],
                charge: 4,
                hp: m.maxHp,
                atk: 45,
                spd: 11,
              }
            : { ...m, hp: m.maxHp },
        ),
      },
      battle: {
        ...start.battle!,
        turn: 2,
        bossState: {
          ...start.battle!.bossState!,
          phase: 1,
          charge: {
            ultimateId: 'abyss_deluge',
            element: 'water',
            targetRow: 'all',
            basePower: 44,
            pierceShield: false,
            remainingTurns: 1,
            totalTurns: 2,
            interruptKinds: ['shield_break'],
            backlashDamageBp: 800,
            backlashWeakness: 2,
            backlashVulnerable: 1,
            applyCorrode: 2,
            applyWeakness: 1,
          },
        },
        enemies: [
          { ...boss0, hp: 35, shield: 24, spd: 15 },
          { ...add0, hp: 0, shield: 0 },
        ],
      },
    };
    const afterPierce = step(
      pierceChargeSetup,
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
      CONTENT_PACK,
    );
    // Shield was NOT broken (pierceShield bypassed it) -> Phase 2 triggers, charge is NOT silently skipped, and abyss_deluge STILL unleashes!
    expect(afterPierce.lastEvents.some((ev) => ev.type === 'boss_phase_changed' && ev.toPhase === 2)).toBe(true);
    expect(afterPierce.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
    expect(
      afterPierce.lastEvents.some(
        (ev) => ev.type === 'boss_ultimate_unleashed' && ev.ultimateId === 'abyss_deluge',
      ),
    ).toBe(true);
  });

  it('[SpotCheck Repro F6] f3_abyss 2-turn charge cadence lets a benched shield-breaker swap in reactively on Turn 2 and interrupt on Turn 3', () => {
    let run = createRun(abyssSeedBundle.seed, {
      starterParty: [
        { speciesId: 'corrode_moss' },
        { speciesId: 'corrode_rust' },
        { speciesId: 'echo_eave' },
      ],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    for (let floor = 1; floor < 3; floor += 1) {
      run = step(
        {
          ...run,
          dungeon: {
            ...run.dungeon,
            playerPos: run.dungeon.stairsPos,
            stairsUnlocked: true,
            encounters: run.dungeon.encounters.map((enc) =>
              enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
            ),
          },
        },
        { type: 'interact' },
        CONTENT_PACK,
      );
    }
    const bossNode = run.dungeon.encounters.find(
      (e) => e.tier === 'boss' && !e.resolved && e.speciesId === 'corrode_abyss',
    )!;
    const entered = stepIntoEncounter(run, bossNode);
    // Turn 1: corrode_moss acts -> Turn 1 EOT starts 2-turn charge (remainingTurns: 2).
    const turn2 = step(entered, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(turn2.battle!.bossState?.charge?.remainingTurns).toBe(2);
    expect(turn2.battle!.bossState?.charge?.totalTurns).toBe(2);

    // Turn 2: reactively swap in drafted shield-breaker corrode_rust from bench [1] -> abyss_deluge does NOT unleash yet (remainingTurns ticks 2 -> 1)!
    const turn3 = step(turn2, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(turn3.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(false);
    expect(turn3.battle!.bossState?.charge?.remainingTurns).toBe(1);

    // Turn 3: corrode_rust (now active!) breaks shield with corrode_rend / corrode_dissolve and interrupts abyss_deluge cleanly!
    const afterBreak = step(
      turn3,
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(
      afterBreak.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'shield_break',
      ),
    ).toBe(true);
    expect(afterBreak.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(false);
  });
});
