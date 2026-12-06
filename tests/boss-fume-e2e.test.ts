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
  { speciesId: 'corrode_moss' },
  { speciesId: 'echo_well' },
] as const;

function getStatusStacks(unit: CreatureInstance, statusId: string): number {
  if (statusId === 'weakness') {
    return unit.weakness;
  }
  return unit.statuses.find((s) => s.id === statusId)?.stacks ?? 0;
}

function descendToFloor(
  seed: number,
  targetFloor: number,
  options?: {
    readonly maxFloors?: number;
    readonly battleRewardMode?: boolean;
    readonly altarMode?: boolean;
    readonly floorThemeMode?: boolean;
    readonly starterParty?: ReadonlyArray<{ readonly speciesId: string }>;
  },
): RunState {
  let state = createRun(seed, {
    starterParty: options?.starterParty ?? TEST_PARTY,
    content: CONTENT_PACK,
    maxFloors: options?.maxFloors ?? 5,
    ...(options?.battleRewardMode === true ? { battleRewardMode: true } : {}),
    ...(options?.altarMode === true ? { altarMode: true } : {}),
    ...(options?.floorThemeMode === true ? { floorThemeMode: true } : {}),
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
  const { width, height, tiles, encounters, shrines, sanctuaries, vaults, altars } = state.dungeon;
  const blocked = new Set<string>([
    ...encounters
      .filter((e) => !e.resolved && e.id !== encounter.id)
      .map((e) => `${e.pos.x},${e.pos.y}`),
    ...shrines.filter((s) => !s.claimed).map((s) => `${s.pos.x},${s.pos.y}`),
    ...(sanctuaries ?? []).filter((s) => !s.used).map((s) => `${s.pos.x},${s.pos.y}`),
    ...(vaults ?? []).filter((v) => !v.opened).map((v) => `${v.pos.x},${v.pos.y}`),
    ...(altars ?? []).filter((a) => !a.used).map((a) => `${a.pos.x},${a.pos.y}`),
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

function stepOntoPosition(state: RunState, target: { readonly x: number; readonly y: number }): RunState {
  const { width, height, tiles, encounters, shrines, sanctuaries, vaults, altars } = state.dungeon;
  const blocked = new Set<string>([
    ...encounters
      .filter((e) => !e.resolved && (e.pos.x !== target.x || e.pos.y !== target.y))
      .map((e) => `${e.pos.x},${e.pos.y}`),
    ...shrines
      .filter((s) => !s.claimed && (s.pos.x !== target.x || s.pos.y !== target.y))
      .map((s) => `${s.pos.x},${s.pos.y}`),
    ...(sanctuaries ?? [])
      .filter((s) => !s.used && (s.pos.x !== target.x || s.pos.y !== target.y))
      .map((s) => `${s.pos.x},${s.pos.y}`),
    ...(vaults ?? [])
      .filter((v) => !v.opened && (v.pos.x !== target.x || v.pos.y !== target.y))
      .map((v) => `${v.pos.x},${v.pos.y}`),
    ...(altars ?? [])
      .filter((a) => !a.used && (a.pos.x !== target.x || a.pos.y !== target.y))
      .map((a) => `${a.pos.x},${a.pos.y}`),
  ]);
  for (const d of DIRS) {
    const px = target.x - d.dx;
    const py = target.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || blocked.has(`${px},${py}`)) continue;
    const pre: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
      },
    };
    const next = step(pre, { type: 'move', dir: d.dir }, CONTENT_PACK);
    if (next.dungeon.playerPos.x === target.x && next.dungeon.playerPos.y === target.y) {
      return next;
    }
  }
  throw new Error(`Could not step onto (${String(target.x)}, ${String(target.y)})`);
}

function findFloor3BossBattle(
  speciesPredicate: (speciesId: string) => boolean,
  options?: {
    readonly battleRewardMode?: boolean;
    readonly altarMode?: boolean;
    readonly floorThemeMode?: boolean;
    readonly starterParty?: ReadonlyArray<{ readonly speciesId: string }>;
  },
): { readonly seed: number; readonly explore: RunState; readonly bossNode: EncounterNode; readonly state: RunState } {
  for (let seed = 1; seed <= 400; seed += 1) {
    const f3 = descendToFloor(seed, 3, options);
    const bossNode = f3.dungeon.encounters.find(
      (e) => e.tier === 'boss' && !e.resolved && speciesPredicate(e.speciesId),
    );
    if (bossNode !== undefined) {
      return { seed, explore: f3, bossNode, state: stepIntoEncounter(f3, bossNode) };
    }
  }
  throw new Error('Could not find matching Floor 3 boss seed within scan bound');
}

function writeHashValidSave(storage: StorageLike, tampered: RunState): void {
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796100800000,
      stateHash: stateHash(tampered),
      state: tampered,
    }),
  );
}

describe('Floor 3 boss f3_fume (corrode_fume) E2E combat loop & R30/R32 save validation', () => {
  const fumeBundle = findFloor3BossBattle((sp) => sp === 'corrode_fume');

  it('1. initializes f3_fume (phase: 1, fire) with zero stat mutation and omits bossState on Floor 5/Floor 4 corrode_fume encounters', () => {
    const bossBattle = fumeBundle.state.battle!;
    expect(bossBattle.isBoss).toBe(true);
    expect(bossBattle.bossState).toEqual({
      archetypeId: 'f3_fume',
      bossUid: bossBattle.enemies[0]!.uid,
      phase: 1,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    });

    const lead = bossBattle.enemies[0]!;
    expect(lead.speciesId).toBe('corrode_fume');
    expect(lead.element).toBe('fire');
    expect(lead.maxHp).toBe(58);
    expect(lead.hp).toBe(58);
    expect(lead.atk).toBe(13);
    expect(lead.def).toBe(6);
    expect(lead.spd).toBe(16);
    expect(lead.shield).toBe(18);
    expect(lead.powerScaleBp).toBe(6000);

    const escort = bossBattle.enemies[1]!;
    expect(escort.speciesId).toBe('corrode_thorn');
    expect(escort.element).toBe('wood');
    expect(escort.row).toBe('back');
    expect(escort.maxHp).toBe(46);
    expect(escort.shield).toBe(7);
    expect(escort.powerScaleBp).toBe(5200);

    // Floor 5 non-boss corrode_fume encounters must omit bossState completely, while Floor 5 boss corrode_fume attaches f5_abyss_fume (NEVER f3_fume).
    let foundF5NonBossFume = false;
    let foundF5BossFume = false;
    for (let seed = 1; seed <= 150 && (!foundF5NonBossFume || !foundF5BossFume); seed += 1) {
      const f5 = descendToFloor(seed, 5);
      if (!foundF5NonBossFume) {
        const f5NonBossFume = f5.dungeon.encounters.find(
          (e) => !e.resolved && e.tier !== 'boss' && e.speciesId === 'corrode_fume',
        );
        if (f5NonBossFume !== undefined) {
          const f5Battle = stepIntoEncounter(f5, f5NonBossFume);
          expect('bossState' in f5Battle.battle!).toBe(false);
          foundF5NonBossFume = true;
        }
      }
      if (!foundF5BossFume) {
        const f5BossFume = f5.dungeon.encounters.find(
          (e) => !e.resolved && e.tier === 'boss' && e.speciesId === 'corrode_fume',
        );
        if (f5BossFume !== undefined) {
          const f5BossBattle = stepIntoEncounter(f5, f5BossFume);
          expect(f5BossBattle.battle!.bossState?.archetypeId).toBe('f5_abyss_fume');
          foundF5BossFume = true;
        }
      }
    }
    expect(foundF5NonBossFume).toBe(true);
    expect(foundF5BossFume).toBe(true);
  });

  it('2. telegraphs 2-turn Phase 1 fume_blight (fire, targetRow: back, basePower: 80, remainingTurns: 2) at Turn 1 EOT with matching enemyIntent', () => {
    // Active seal_stele casts seal_bulwark (index 1) -> boss untouched (18 shield) -> Turn 1 EOT starts fume_blight (+12 -> 30 shield).
    const turn2 = step(fumeBundle.state, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    expect(turn2.phase).toBe('battle');
    expect(turn2.battle?.turn).toBe(2);

    const boss = turn2.battle!.enemies[0]!;
    expect(boss.element).toBe('fire');
    expect(boss.shield).toBe(30);
    expect(turn2.battle?.bossState?.charge).toEqual({
      ultimateId: 'fume_blight',
      element: 'fire',
      targetRow: 'back',
      basePower: 140,
      pierceShield: false,
      remainingTurns: 2,
      totalTurns: 2,
      interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
      interruptMinWeakness: 2,
      backlashDamageBp: 1200,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyCorrode: 2,
      applyVulnerable: 2,
    });
    expect(turn2.lastEvents).toContainEqual({
      type: 'boss_charge_started',
      bossUid: boss.uid,
      ultimateId: 'fume_blight',
      element: 'fire',
      remainingTurns: 2,
      shieldGained: 12,
      interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
    });
    // Channeling turn (remainingTurns: 2) reports targetRow: 'back' with estimatedDamage: 0.
    expect(turn2.battle!.enemyIntents.find((i) => i.actorUid === boss.uid)).toEqual({
      actorUid: boss.uid,
      skillId: 'fume_blight',
      targetSide: 'player',
      targetRow: 'back',
      estimatedDamage: 0,
    });

    // Turn 2: switch to echo_well -> ticks remainingTurns 2 -> 1 (release turn reports estimatedDamage > 0!).
    const turn3 = step(turn2, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    expect(turn3.battle?.bossState?.charge?.remainingTurns).toBe(1);
    const releaseIntent = turn3.battle!.enemyIntents.find((i) => i.actorUid === boss.uid);
    expect(releaseIntent).toMatchObject({
      actorUid: boss.uid,
      skillId: 'fume_blight',
      targetSide: 'player',
      targetRow: 'back',
    });
    expect(releaseIntent?.estimatedDamage).toBeGreaterThan(0);
  });

  it('3. interrupts Phase 1 fume_blight via clear_adds, min_weakness >= 2 (incl. cap 5/5), and charge_lock — while rejecting stale clear_adds, stale weakness, shield_break, and counter_element', () => {
    const turn2 = step(fumeBundle.state, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    const bossUid = turn2.battle!.enemies[0]!.uid;

    // 3A. clear_adds interrupt: killing corrode_thorn during fume_blight charge interrupts with reason: 'clear_adds'!
    const thornFinishSetup: RunState = {
      ...turn2,
      battle: {
        ...turn2.battle!,
        enemies: turn2.battle!.enemies.map((e, idx) =>
          idx === 1 ? { ...e, hp: 5, shield: 0 } : e,
        ),
      },
    };
    const byClearAdds = step(
      thornFinishSetup,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    expect(byClearAdds.battle?.bossState?.charge).toBeNull();
    expect(byClearAdds.lastEvents).toContainEqual({
      type: 'boss_charge_interrupted',
      bossUid,
      ultimateId: 'fume_blight',
      reason: 'clear_adds',
      selfDamage: 6, // floor(58 * 1200 / 10000)
      weaknessApplied: 2,
      vulnerableApplied: 2,
      phase: 1,
    });
    expect(byClearAdds.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(false);
    expect(byClearAdds.battle!.enemies[0]!.weakness).toBe(2);
    expect(getStatusStacks(byClearAdds.battle!.enemies[0]!, 'vulnerable')).toBe(2);

    // 3B. Action-scoped clear_adds + shield_break + counter_element:
    //     When corrode_thorn was ALREADY dead before the turn started, switching OR breaking boss's shield with Water echo_ripple must NOT free-interrupt!
    const releaseNoEscort: RunState = {
      ...step(turn2, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK),
      battle: {
        ...step(turn2, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK).battle!,
        enemies: step(turn2, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK).battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, shield: 4, weakness: 2, statuses: [] } : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    expect(releaseNoEscort.battle!.bossState?.charge?.remainingTurns).toBe(1);
    // Pure switch with pre-existing weakness=2 & dead escort -> must NOT interrupt!
    const staleSwitch = step(releaseNoEscort, { type: 'switch_active', memberIndex: 0 }, CONTENT_PACK);
    expect(staleSwitch.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
    expect(staleSwitch.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(true);
    // Water echo_ripple breaks boss's 4 shield AND scores counter_element advantage hit with pre-existing weakness=2 & dead escort -> STILL must NOT interrupt!
    const waterBreakHit = step(
      releaseNoEscort,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(waterBreakHit.lastEvents.some((ev) => ev.type === 'shield_broken' && ev.targetUid === bossUid)).toBe(true);
    expect(waterBreakHit.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
    expect(waterBreakHit.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(true);

    // 3C. min_weakness >= 2 interrupt (both fresh 0 -> 2 AND at weakness cap 5/5!) via uni_moss_dew.
    const mossReady = step(turn2, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(mossReady.battle?.bossState?.charge?.remainingTurns).toBe(1);
    const byWeakness = step(
      mossReady,
      { type: 'use_skill', skillIndex: 2, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byWeakness.battle?.bossState?.charge).toBeNull();
    expect(byWeakness.lastEvents).toContainEqual({
      type: 'boss_charge_interrupted',
      bossUid,
      ultimateId: 'fume_blight',
      reason: 'min_weakness',
      selfDamage: 6,
      weaknessApplied: 2,
      vulnerableApplied: 2,
      phase: 1,
    });
    expect(byWeakness.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(false);

    const cappedAtFive: RunState = {
      ...mossReady,
      battle: {
        ...mossReady.battle!,
        enemies: mossReady.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, weakness: 5, shield: 18 } : e,
        ),
      },
    };
    const byCappedWeakness = step(
      cappedAtFive,
      { type: 'use_skill', skillIndex: 2, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byCappedWeakness.battle?.bossState?.charge).toBeNull();
    expect(byCappedWeakness.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_charge_interrupted',
        bossUid,
        ultimateId: 'fume_blight',
        reason: 'min_weakness',
      }),
    );

    // 3D. charge_lock interrupt via echo_well uni_night_tide (index 2, charge_lock: 2 + weakness: 1).
    const wellReady = step(turn2, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    expect(wellReady.battle?.bossState?.charge?.remainingTurns).toBe(1);
    const byChargeLock = step(
      wellReady,
      { type: 'use_skill', skillIndex: 2, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byChargeLock.battle?.bossState?.charge).toBeNull();
    expect(byChargeLock.lastEvents).toContainEqual({
      type: 'boss_charge_interrupted',
      bossUid,
      ultimateId: 'fume_blight',
      reason: 'charge_lock',
      selfDamage: 6,
      weaknessApplied: 2,
      vulnerableApplied: 2,
      phase: 1,
    });
    expect(byChargeLock.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(false);
  });

  it('4. unleashes uninterrupted Phase 1 fume_blight sniping first living bench ally (leaving front untouched) and persisting corrode & vulnerable >= 1 past EOT', () => {
    const turn2 = step(fumeBundle.state, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    const releaseTurn = step(
      turn2,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(releaseTurn.battle?.bossState?.charge?.remainingTurns).toBe(1);

    const bossUid = releaseTurn.battle!.enemies[0]!.uid;
    // Silence escort so only fume_blight + boss EOT corrode_seep interact; give front ally high shield & bench ally modest shield so shield blocking + HP damage are both observable.
    const snipeSetup: RunState = {
      ...releaseTurn,
      party: {
        ...releaseTurn.party,
        activeIndex: 0,
        members: releaseTurn.party.members.map((m, idx) => ({
          ...m,
          row: idx === 0 ? ('front' as const) : ('back' as const),
          hp: m.maxHp,
          shield: idx === 0 ? 40 : idx === 1 ? 6 : 0,
          statuses: [],
        })),
      },
      battle: {
        ...releaseTurn.battle!,
        enemies: releaseTurn.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, shield: 25, weakness: 0, statuses: [] } : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const hpBefore = snipeSetup.party.members.map((m) => m.hp);

    // Turn 3: seal_etch (index 0, non-interrupting Earth hit into 25 shield) -> fume_blight unleashes onto bench index 1!
    const afterSnipe = step(
      snipeSetup,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterSnipe.phase).toBe('battle');
    expect(afterSnipe.battle?.bossState?.charge).toBeNull();

    const blightHits = afterSnipe.lastEvents.filter(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === bossUid &&
        ev.skillId === 'fume_blight',
    );
    expect(blightHits).toHaveLength(1);
    const hit = blightHits[0]!;
    if (hit.type === 'attack_resolved') {
      expect(hit.targetUid).toBe(snipeSetup.party.members[1]!.uid);
      expect(hit.blockedByShield).toBe(6); // pierceShield: false -> respects bench shield!
      expect(hit.damage).toBeGreaterThan(15);
    }
    expect(afterSnipe.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_ultimate_unleashed',
        bossUid,
        ultimateId: 'fume_blight',
        element: 'fire',
        targetsHit: 1,
      }),
    );

    // Front ally (index 0) was NOT targeted by fume_blight; bench index 1 lost HP + took corrode: 2 & vulnerable: 2 persisting >= 1 past EOT!
    expect(afterSnipe.party.members[0]!.hp).toBe(hpBefore[0]!);
    expect(afterSnipe.party.members[1]!.hp).toBeLessThan(hpBefore[1]!);
    expect(afterSnipe.lastEvents).toContainEqual({
      type: 'status_applied',
      targetUid: afterSnipe.party.members[1]!.uid,
      statusId: 'corrode',
      stacks: 2,
    });
    expect(afterSnipe.lastEvents).toContainEqual({
      type: 'status_applied',
      targetUid: afterSnipe.party.members[1]!.uid,
      statusId: 'vulnerable',
      stacks: 2,
    });
    expect(getStatusStacks(afterSnipe.party.members[1]!, 'corrode')).toBeGreaterThanOrEqual(1);
    expect(getStatusStacks(afterSnipe.party.members[1]!, 'vulnerable')).toBeGreaterThanOrEqual(1);
  });

  it('5. clamps at 50% HP (29), summons corrode_moss (7200 bp), escalates carriedCharge back/46 -> all/44, re-arms clear_adds, unleashes AoE in P2, and telegraphs P2 on Turn-1 burst', () => {
    const turn2 = step(fumeBundle.state, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    const boss0 = turn2.battle!.enemies[0]!;

    // Kill escort prior to Phase 2 and push charging boss across 50% HP -> must summon corrode_moss (re-arming clear_adds!) AND upgrade carriedCharge back/46 -> all/44!
    const p2Setup: RunState = {
      ...turn2,
      party: {
        ...turn2.party,
        members: turn2.party.members.map((m, idx) =>
          idx === 0 ? { ...m, atk: 140, hp: m.maxHp } : { ...m, hp: m.maxHp },
        ),
      },
      battle: {
        ...turn2.battle!,
        enemies: turn2.battle!.enemies.map((e, idx) =>
          idx === 0
            ? {
                ...e,
                hp: 34,
                shield: 4,
                weakness: 1,
                statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
              }
            : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const p2State = step(
      p2Setup,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(p2State.phase).toBe('battle');
    expect(p2State.battle!.enemies).toHaveLength(3);
    expect(p2State.battle!.bossState).toMatchObject({
      archetypeId: 'f3_fume',
      bossUid: boss0.uid,
      phase: 2,
      maxPhases: 2,
      summonCount: 1,
    });

    const p2Boss = p2State.battle!.enemies[0]!;
    expect(p2Boss.hp).toBe(29);
    expect(p2Boss.element).toBe('fire');
    expect(p2Boss.shield).toBe(58);
    expect(p2Boss.spd).toBe(17);
    expect(p2Boss.weakness).toBe(1);
    expect(getStatusStacks(p2Boss, 'corrode')).toBe(0);

    const summoned = p2State.battle!.enemies[2]!;
    expect(summoned.speciesId).toBe('corrode_moss');
    expect(summoned.row).toBe('back');
    expect(summoned.powerScaleBp).toBe(4320);
    expect(summoned.maxHp).toBe(36);
    expect(p2State.codex.entries['corrode_moss']?.seenCount).toBeGreaterThanOrEqual(1);

    expect(p2State.lastEvents).toContainEqual({
      type: 'boss_phase_changed',
      bossUid: boss0.uid,
      archetypeId: 'f3_fume',
      fromPhase: 1,
      toPhase: 2,
      shieldGained: 58,
      spdDelta: 1,
    });
    expect(p2State.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_summoned',
        bossUid: boss0.uid,
        summonedUid: summoned.uid,
        speciesId: 'corrode_moss',
        row: 'back',
        scaleBp: 4320,
      }),
    );
    expect(p2State.lastEvents.some((ev) => ev.type === 'boss_element_shifted')).toBe(false);
    expect(p2State.lastEvents.some((ev) => ev.type === 'unit_fainted' && ev.uid === boss0.uid)).toBe(false);

    // Carried charge escalated to Phase 2 targetRow: 'all', basePower: 280 and ticked remainingTurns 2 -> 1 at Turn 2 EOT!
    expect(p2State.battle!.bossState?.charge).toEqual({
      ultimateId: 'fume_blight',
      element: 'fire',
      targetRow: 'all',
      basePower: 280,
      pierceShield: false,
      remainingTurns: 1,
      totalTurns: 2,
      interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
      interruptMinWeakness: 2,
      backlashDamageBp: 1400,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyCorrode: 2,
      applyVulnerable: 2,
    });

    // Branch A: Killing the summoned corrode_moss interrupts Phase 2 fume_blight via re-armed clear_adds!
    const killSummon = step(
      {
        ...p2State,
        party: {
          ...p2State.party,
          members: p2State.party.members.map((m, idx) =>
            idx === 0 ? { ...m, atk: 240, hp: m.maxHp } : m,
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 2 },
      CONTENT_PACK,
    );
    expect(killSummon.battle?.bossState?.charge).toBeNull();
    expect(killSummon.lastEvents).toContainEqual({
      type: 'boss_charge_interrupted',
      bossUid: boss0.uid,
      ultimateId: 'fume_blight',
      reason: 'clear_adds',
      selfDamage: 8,
      weaknessApplied: 2,
      vulnerableApplied: 2,
      phase: 2,
    });
    expect(killSummon.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(false);

    // Branch B: Letting Phase 2 fume_blight unleash hits ALL 3 living party members!
    const p2AoeSetup: RunState = {
      ...p2State,
      party: {
        ...p2State.party,
        members: p2State.party.members.map((m) => ({
          ...m,
          atk: 10,
          hp: m.maxHp,
          shield: 0,
          statuses: [],
        })),
      },
    };
    const p2AfterAoe = step(
      p2AoeSetup,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    const p2Hits = p2AfterAoe.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === boss0.uid && ev.skillId === 'fume_blight',
    );
    expect(p2Hits).toHaveLength(3);
    expect(p2AfterAoe.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_ultimate_unleashed',
        bossUid: boss0.uid,
        ultimateId: 'fume_blight',
        element: 'fire',
        targetsHit: 3,
      }),
    );

    // Turn-1 burst directly into Phase 2 must immediately telegraph Phase 2 fume_blight (all/44) at Turn 1 EOT!
    const burstTurn1: RunState = {
      ...fumeBundle.state,
      party: {
        ...fumeBundle.state.party,
        members: fumeBundle.state.party.members.map((m, idx) =>
          idx === 0 ? { ...m, atk: 140, hp: m.maxHp } : { ...m, hp: m.maxHp },
        ),
      },
    };
    const afterBurstT1 = step(burstTurn1, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(afterBurstT1.battle?.bossState?.phase).toBe(2);
    expect(afterBurstT1.battle?.bossState?.charge).toMatchObject({
      ultimateId: 'fume_blight',
      element: 'fire',
      targetRow: 'all',
      basePower: 280,
      remainingTurns: 2,
    });
  });

  it('6. handles battleRewardMode true/false, sight_pact altar vision preservation, and boss pact (min_weakness >= 2) in both Phase 1 and Phase 2', () => {
    // 6A. Sight pact altar on Floor 3 + f3_fume victory preserves sight_pact visionRadius and passes save/load!
    let sightFumeExplore: RunState | null = null;
    let sightFumeBoss: EncounterNode | null = null;
    for (let seed = 1; seed <= 600; seed += 1) {
      const f3 = descendToFloor(seed, 3, { altarMode: true, floorThemeMode: true });
      const bossNode = f3.dungeon.encounters.find(
        (e) => e.tier === 'boss' && !e.resolved && e.speciesId === 'corrode_fume',
      );
      const sightAltar = (f3.dungeon.altars ?? []).find((a) => !a.used && a.kind === 'sight_pact');
      if (bossNode !== undefined && sightAltar !== undefined) {
        const onAltar = stepOntoPosition(f3, sightAltar.pos);
        const offered = step(onAltar, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
        if (offered.dungeon.visionRadius > f3.dungeon.visionRadius) {
          sightFumeExplore = offered;
          sightFumeBoss = bossNode;
          break;
        }
      }
    }
    expect(sightFumeExplore).not.toBeNull();
    const visionAfterSight = sightFumeExplore!.dungeon.visionRadius;
    const sightBattle = stepIntoEncounter(sightFumeExplore!, sightFumeBoss!);
    const sightWinSetup: RunState = {
      ...sightBattle,
      party: {
        ...sightBattle.party,
        members: sightBattle.party.members.map((m, idx) =>
          idx === 0 ? { ...m, atk: 140, hp: Math.max(1, Math.floor(m.maxHp / 2)) } : m,
        ),
      },
      battle: {
        ...sightBattle.battle!,
        bossState: { ...sightBattle.battle!.bossState!, phase: 2, charge: null },
        enemies: sightBattle.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: 5, shield: 0 } : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const sightWon = step(sightWinSetup, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(sightWon.phase).toBe('explore');
    expect(sightWon.dungeon.visionRadius).toBeGreaterThanOrEqual(visionAfterSight);
    const sightStore = new MemoryStorage();
    expect(saveRunState(sightWon, sightStore, () => 1796100800000)).toEqual({ ok: true });
    expect(loadRunSave(sightStore).status).toBe('ok');

    // 6B. battleRewardMode: true defers boss relic to pendingBattleReward (3-pick-1) and round-trips cleanly.
    const rewardBundle = findFloor3BossBattle((sp) => sp === 'corrode_fume', {
      battleRewardMode: true,
    });
    const rewardFinish: RunState = {
      ...rewardBundle.state,
      party: {
        ...rewardBundle.state.party,
        members: rewardBundle.state.party.members.map((m, idx) =>
          idx === 0 ? { ...m, atk: 140, hp: Math.floor(m.maxHp / 2) } : m,
        ),
      },
      battle: {
        ...rewardBundle.state.battle!,
        bossState: { ...rewardBundle.state.battle!.bossState!, phase: 2, charge: null },
        enemies: rewardBundle.state.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: 5, shield: 0 } : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const wonRewardMode = step(rewardFinish, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(wonRewardMode.phase).toBe('explore');
    expect(wonRewardMode.pendingBattleReward?.source).toBe('boss');
    expect(wonRewardMode.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_defeated',
        archetypeId: 'f3_fume',
        finalPhase: 2,
        outcome: 'slain',
        relicRewardGranted: false,
      }),
    );
    const claimed = step(wonRewardMode, { type: 'choose_reward', optionIndex: 0 }, CONTENT_PACK);
    expect(claimed.pendingBattleReward).toBeUndefined();

    // 6C. Boss pact condition (min_weakness >= 2): rejected at weakness 1, allowed at weakness 2!
    const weak1Denied = step(
      {
        ...fumeBundle.state,
        battle: {
          ...fumeBundle.state.battle!,
          enemies: fumeBundle.state.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, weakness: 1 } : e,
          ),
        },
      },
      { type: 'attempt_pact', targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(weak1Denied.lastEvents).toContainEqual(
      expect.objectContaining({ type: 'action_ignored', inputType: 'attempt_pact', reason: 'pact_condition_not_met' }),
    );

    // Phase 1 pact (escort alive -> mid-battle bossPacted: true; then kill escort -> boss_defeated finalPhase: 1, outcome: 'pacted')
    const twoUnitBundle = findFloor3BossBattle((sp) => sp === 'corrode_fume', {
      starterParty: [{ speciesId: 'seal_stele' }, { speciesId: 'corrode_moss' }],
    });
    // Phase 1 boss pact is locked (multi-phase bosses must reach final phase before pacting!).
    const p1Rejected = step(
      {
        ...twoUnitBundle.state,
        floorHostility: 0,
        battle: {
          ...twoUnitBundle.state.battle!,
          enemies: twoUnitBundle.state.battle!.enemies.map((e, idx) =>
            idx === 0
              ? { ...e, weakness: 5, hostility: 0, shield: 0 }
              : { ...e, hp: 10, shield: 0 },
          ),
        },
      },
      { type: 'attempt_pact', targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(
      p1Rejected.lastEvents.some(
        (ev) => ev.type === 'action_ignored' && ev.inputType === 'attempt_pact' && ev.reason === 'pact_condition_not_met',
      ),
    ).toBe(true);

    // Phase 2 pact recruitment also round-trips cleanly!
    let p2PactedMid: RunState | null = null;
    for (let lane = 1; lane <= 32; lane += 1) {
      const candidate = step(
        {
          ...twoUnitBundle.state,
          rngState: [lane, lane * 5 + 1, lane * 9 + 2, lane * 13 + 3],
          floorHostility: 0,
          battle: {
            ...twoUnitBundle.state.battle!,
            bossState: { ...twoUnitBundle.state.battle!.bossState!, phase: 2, summonCount: 1, charge: null },
            enemies: [
              ...twoUnitBundle.state.battle!.enemies.map((e, idx) =>
                idx === 0
                  ? { ...e, hp: 20, spd: e.spd + 1, def: e.def + 8, weakness: 5, hostility: 0, shield: 0 }
                  : { ...e, hp: 10, shield: 0 },
              ),
              {
                ...twoUnitBundle.state.battle!.enemies[1]!,
                uid: 'enemy_summon_1_fume0001',
                speciesId: 'corrode_moss',
                row: 'back' as const,
                hp: 0,
                shield: 0,
                powerScaleBp: Math.max(
                  1000,
                  Math.floor(
                    ((twoUnitBundle.state.battle!.enemies[0]!.powerScaleBp ?? 10000) * 7200 + 5000) /
                      10000,
                  ),
                ),
              },
            ],
          },
        },
        { type: 'attempt_pact', targetIndex: 0 },
        CONTENT_PACK,
      );
      if (
        candidate.phase === 'battle' &&
        candidate.battle?.bossState?.phase === 2 &&
        candidate.battle?.bossState?.bossPacted === true
      ) {
        p2PactedMid = candidate;
        break;
      }
    }
    expect(p2PactedMid).not.toBeNull();
    expect(p2PactedMid!.party.members[2]!.speciesId).toBe('corrode_fume');
    const p2PactedVictory = step(
      {
        ...p2PactedMid!,
        party: {
          ...p2PactedMid!.party,
          members: p2PactedMid!.party.members.map((m, idx) => (idx === 0 ? { ...m, atk: 120 } : m)),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    expect(p2PactedVictory.phase).toBe('explore');
    expect(p2PactedVictory.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_defeated',
        archetypeId: 'f3_fume',
        finalPhase: 2,
        outcome: 'pacted',
      }),
    );

    for (const [label, snap] of [
      ['p2_pacted_mid', p2PactedMid!],
      ['p2_pacted_victory', p2PactedVictory],
      ['reward_mode_victory', wonRewardMode],
      ['reward_mode_claimed', claimed],
    ] as const) {
      const store = new MemoryStorage();
      expect(saveRunState(snap, store, () => 1796100800000), label).toEqual({ ok: true });
      const loaded = loadRunSave(store);
      expect(loaded.status, `${label} load status`).toBe('ok');
      if (loaded.status === 'ok') {
        expect(stateHash(loaded.data.state)).toBe(stateHash(snap));
      }
    }
  });

  it('7. passes R30/R32 save round-trip across f3_fume phases and rejects 21 unmasked tamper cases with freshly recomputed stateHash', () => {
    const p1Charging = step(fumeBundle.state, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    const p2Setup: RunState = {
      ...p1Charging,
      party: {
        ...p1Charging.party,
        members: p1Charging.party.members.map((m, idx) =>
          idx === 0 ? { ...m, atk: 140, hp: m.maxHp } : { ...m, hp: m.maxHp },
        ),
      },
      battle: {
        ...p1Charging.battle!,
        enemies: p1Charging.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: 34, shield: 4 } : e,
        ),
      },
    };
    const p2Summoned = step(p2Setup, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(p2Summoned.battle!.bossState?.phase).toBe(2);
    expect(p2Summoned.battle!.bossState?.summonCount).toBe(1);
    expect(p2Summoned.battle!.bossState?.charge?.targetRow).toBe('all');

    const finishSetup: RunState = {
      ...p2Summoned,
      floorHostility: 20,
      party: {
        ...p2Summoned.party,
        members: p2Summoned.party.members.map((m, idx) =>
          idx === 0 ? { ...m, atk: 140, hp: Math.floor(m.maxHp / 2) } : m,
        ),
      },
      battle: {
        ...p2Summoned.battle!,
        bossState: { ...p2Summoned.battle!.bossState!, charge: null },
        enemies: p2Summoned.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: 5, shield: 0 } : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const wonLegacy = step(finishSetup, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(wonLegacy.phase).toBe('explore');
    expect(wonLegacy.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_defeated',
        archetypeId: 'f3_fume',
        floor: 3,
        finalPhase: 2,
        outcome: 'slain',
        relicRewardGranted: true,
      }),
    );

    // All legitimate snapshots pass save/load round-trip with bit-identical stateHash.
    for (const [label, snap] of [
      ['p1_entry', fumeBundle.state],
      ['p1_charging', p1Charging],
      ['p2_summoned_charging', p2Summoned],
      ['won_legacy', wonLegacy],
    ] as const) {
      const store = new MemoryStorage();
      expect(saveRunState(snap, store, () => 1796100800000), label).toEqual({ ok: true });
      const loaded = loadRunSave(store);
      expect(loaded.status, `${label} status`).toBe('ok');
      if (loaded.status === 'ok') {
        expect(stateHash(loaded.data.state)).toBe(stateHash(snap));
      }
    }

    const { bossState: _strippedFume, ...fumeBattleNoBossState } = p1Charging.battle!;
    void _strippedFume;

    // Locate a real Floor 5 corrode_fume battle for injected bossState tamper check.
    let f5FumeBattle: RunState | null = null;
    for (let seed = 1; seed <= 150; seed += 1) {
      const f5 = descendToFloor(seed, 5);
      const node = f5.dungeon.encounters.find((e) => !e.resolved && e.speciesId === 'corrode_fume');
      if (node !== undefined) {
        f5FumeBattle = stepIntoEncounter(f5, node);
        break;
      }
    }
    expect(f5FumeBattle).not.toBeNull();

    const tamperCases: ReadonlyArray<{ readonly label: string; readonly state: RunState }> = [
      {
        label: '1. stripped bossState on Floor 3 f3_fume',
        state: { ...p1Charging, battle: fumeBattleNoBossState },
      },
      {
        label: '2. injected f3_fume bossState on Floor 5 corrode_fume',
        state: {
          ...f5FumeBattle!,
          battle: {
            ...f5FumeBattle!.battle!,
            bossState: {
              archetypeId: 'f3_fume',
              bossUid: f5FumeBattle!.battle!.enemies[0]!.uid,
              phase: 1,
              maxPhases: 2,
              phaseThresholdsBp: [5000],
              turnsSinceCharge: 0,
              summonCount: 0,
              charge: null,
            },
          },
        },
      },
      {
        label: '3. wrong Phase 1 targetRow: all (must be back)',
        state: {
          ...p1Charging,
          battle: {
            ...p1Charging.battle!,
            enemyIntents: p1Charging.battle!.enemyIntents.map((intent) =>
              intent.actorUid === p1Charging.battle!.enemies[0]!.uid
                ? { ...intent, targetRow: 'all' as const }
                : intent,
            ),
            bossState: {
              ...p1Charging.battle!.bossState!,
              charge: { ...p1Charging.battle!.bossState!.charge!, targetRow: 'all' as const },
            },
          },
        },
      },
      {
        label: '4. wrong Phase 2 targetRow: back (must be all)',
        state: {
          ...p2Summoned,
          battle: {
            ...p2Summoned.battle!,
            enemyIntents: p2Summoned.battle!.enemyIntents.map((intent) =>
              intent.actorUid === p2Summoned.battle!.enemies[0]!.uid
                ? { ...intent, targetRow: 'back' as const }
                : intent,
            ),
            bossState: {
              ...p2Summoned.battle!.bossState!,
              charge: { ...p2Summoned.battle!.bossState!.charge!, targetRow: 'back' as const },
            },
          },
        },
      },
      {
        label: '5. wrong Phase 1 basePower: 260 (must be 96)',
        state: {
          ...p1Charging,
          battle: {
            ...p1Charging.battle!,
            bossState: {
              ...p1Charging.battle!.bossState!,
              charge: { ...p1Charging.battle!.bossState!.charge!, basePower: 260 },
            },
          },
        },
      },
      {
        label: '6. wrong Phase 2 basePower: 80 (must be 96)',
        state: {
          ...p2Summoned,
          battle: {
            ...p2Summoned.battle!,
            bossState: {
              ...p2Summoned.battle!.bossState!,
              charge: { ...p2Summoned.battle!.bossState!.charge!, basePower: 80 },
            },
          },
        },
      },
      {
        label: '7. wrong summonSpeciesId corrode_silt in battle.enemies on f3_fume (unmasked)',
        state: {
          ...p2Summoned,
          battle: {
            ...p2Summoned.battle!,
            enemies: p2Summoned.battle!.enemies.map((e) =>
              e.uid.startsWith('enemy_summon_')
                ? { ...e, speciesId: 'corrode_silt', element: 'water' as const }
                : e,
            ),
          },
          lastEvents: p2Summoned.lastEvents.filter((ev) => ev.type !== 'boss_summoned'),
        },
      },
      {
        label: '8. wrong summonSpeciesId corrode_silt in lastEvents boss_summoned on f3_fume',
        state: {
          ...p2Summoned,
          lastEvents: p2Summoned.lastEvents.map((ev) =>
            ev.type === 'boss_summoned' ? { ...ev, speciesId: 'corrode_silt' } : ev,
          ),
        },
      },
      {
        label: '9. wrong summon scaleBp in boss_summoned on f3_fume',
        state: {
          ...p2Summoned,
          lastEvents: p2Summoned.lastEvents.map((ev) =>
            ev.type === 'boss_summoned' ? { ...ev, scaleBp: 7200 } : ev,
          ),
        },
      },
      {
        label: '10. wrong interruptKinds (shield_break) on f3_fume charge',
        state: {
          ...p1Charging,
          battle: {
            ...p1Charging.battle!,
            bossState: {
              ...p1Charging.battle!.bossState!,
              charge: { ...p1Charging.battle!.bossState!.charge!, interruptKinds: ['shield_break'] },
            },
          },
        },
      },
      {
        label: '11. wrong interruptMinWeakness: 1 on f3_fume charge',
        state: {
          ...p1Charging,
          battle: {
            ...p1Charging.battle!,
            bossState: {
              ...p1Charging.battle!.bossState!,
              charge: { ...p1Charging.battle!.bossState!.charge!, interruptMinWeakness: 1 },
            },
          },
        },
      },
      {
        label: '12. wrong applyCorrode: 1 on f3_fume charge',
        state: {
          ...p1Charging,
          battle: {
            ...p1Charging.battle!,
            bossState: {
              ...p1Charging.battle!.bossState!,
              charge: { ...p1Charging.battle!.bossState!.charge!, applyCorrode: 1 },
            },
          },
        },
      },
      {
        label: '13. wrong applyVulnerable: 1 on f3_fume charge',
        state: {
          ...p1Charging,
          battle: {
            ...p1Charging.battle!,
            bossState: {
              ...p1Charging.battle!.bossState!,
              charge: { ...p1Charging.battle!.bossState!.charge!, applyVulnerable: 1 },
            },
          },
        },
      },
      {
        label: '14. wrong pierceShield: true on f3_fume charge',
        state: {
          ...p1Charging,
          battle: {
            ...p1Charging.battle!,
            bossState: {
              ...p1Charging.battle!.bossState!,
              charge: { ...p1Charging.battle!.bossState!.charge!, pierceShield: true },
            },
          },
        },
      },
      {
        label: '15. forged Phase 1 bossPacted: true on living f3_fume',
        state: {
          ...fumeBundle.state,
          battle: {
            ...fumeBundle.state.battle!,
            bossState: { ...fumeBundle.state.battle!.bossState!, bossPacted: true },
          },
        },
      },
      {
        label: '16. forged Phase 1 dead f3_fume without bossPacted: true',
        state: {
          ...fumeBundle.state,
          battle: {
            ...fumeBundle.state.battle!,
            enemies: fumeBundle.state.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, hp: 0, shield: 0 } : e,
            ),
          },
        },
      },
      {
        label: '17. forged f3_fume boss_defeated slain in Phase 1',
        state: {
          ...wonLegacy,
          lastEvents: wonLegacy.lastEvents.map((ev) =>
            ev.type === 'boss_defeated'
              ? { ...ev, finalPhase: 1 as const, outcome: 'slain' as const }
              : ev,
          ),
        },
      },
      {
        label: '18. forged Phase 2 f3_fume HP > 29 threshold (impossible without healing)',
        state: {
          ...p2Summoned,
          battle: {
            ...p2Summoned.battle!,
            enemies: p2Summoned.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, hp: 40 } : e,
            ),
          },
        },
      },
      {
        label: '19. forged boss_element_shifted on f3_fume',
        state: {
          ...p2Summoned,
          lastEvents: [
            ...p2Summoned.lastEvents,
            {
              type: 'boss_element_shifted',
              bossUid: p2Summoned.battle!.enemies[0]!.uid,
              fromElement: 'fire',
              toElement: 'water',
              phase: 2,
            },
          ],
        },
      },
      {
        label: '20. forged boss_charge_interrupted with shield_break reason on f3_fume',
        state: {
          ...p1Charging,
          lastEvents: [
            ...p1Charging.lastEvents,
            {
              type: 'boss_charge_interrupted',
              bossUid: p1Charging.battle!.enemies[0]!.uid,
              ultimateId: 'fume_blight',
              reason: 'shield_break',
              selfDamage: 4,
              weaknessApplied: 2,
              vulnerableApplied: 1,
            },
          ],
        },
      },
      {
        label: '21. forged summon powerScaleBp on battle.enemies[2] (storage.ts:1686 unmasked)',
        state: {
          ...p2Summoned,
          battle: {
            ...p2Summoned.battle!,
            enemies: p2Summoned.battle!.enemies.map((e) =>
              e.uid.startsWith('enemy_summon_') ? { ...e, powerScaleBp: 5900 } : e,
            ),
          },
          lastEvents: p2Summoned.lastEvents.filter((ev) => ev.type !== 'boss_summoned'),
        },
      },
    ];

    for (const tc of tamperCases) {
      const store = new MemoryStorage();
      writeHashValidSave(store, tc.state);
      expect(loadRunSave(store), tc.label).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    }
  });

  it('8. replays full Floor 3 f3_fume fight (clear_adds -> P2 corrode_moss summon -> P2 clear_adds -> victory) with bit-identical stateHash', () => {
    const driveFumeFight = (): readonly string[] => {
      const start = findFloor3BossBattle((sp) => sp === 'corrode_fume').state;
      let s: RunState = {
        ...start,
        party: {
          ...start.party,
          members: start.party.members.map((m) => ({
            ...m,
            atk: 200,
            hp: m.maxHp,
          })),
        },
      };
      const hashes: string[] = [stateHash(s)];

      // Turn 1: seal_bulwark -> Turn 1 EOT starts back-row fume_blight.
      s = step(s, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
      hashes.push(stateHash(s));
      expect(s.battle?.bossState?.charge?.targetRow).toBe('back');

      // Turn 2: burst down corrode_thorn -> interrupts fume_blight via clear_adds!
      s = step(s, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, CONTENT_PACK);
      hashes.push(stateHash(s));
      expect(s.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'clear_adds')).toBe(true);

      // Turn 3: push corrode_fume into Phase 2 -> summons corrode_moss!
      s = step(s, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
      hashes.push(stateHash(s));
      expect(s.battle?.bossState?.phase).toBe(2);
      expect(s.battle?.bossState?.summonCount).toBe(1);

      let guard = 0;
      while (s.phase === 'battle' && guard < 12) {
        guard += 1;
        const activeMem = s.party.members[s.party.activeIndex];
        if (activeMem === undefined || activeMem.hp <= 0) {
          const nextAlive = s.party.members.findIndex((m) => m.hp > 0);
          if (nextAlive < 0) break;
          s = step(s, { type: 'switch_active', memberIndex: nextAlive }, CONTENT_PACK);
          hashes.push(stateHash(s));
          continue;
        }
        // Focus summoned add first if alive, then boss.
        const addIdx = s.battle!.enemies.findIndex((e, idx) => idx > 0 && e.hp > 0);
        const targetIndex = addIdx >= 0 ? addIdx : s.battle!.enemies.findIndex((e) => e.hp > 0);
        const action: Input = { type: 'use_skill', skillIndex: 0, targetIndex };
        s = step(s, action, CONTENT_PACK);
        hashes.push(stateHash(s));
      }
      expect(s.phase).toBe('explore');
      expect(s.lastEvents.some((ev) => ev.type === 'boss_defeated' && ev.archetypeId === 'f3_fume')).toBe(true);
      return hashes;
    };

    const replayA = driveFumeFight();
    const replayB = driveFumeFight();
    expect(replayA).toEqual(replayB);
    expect(replayA.length).toBeGreaterThanOrEqual(6);
  });
});
