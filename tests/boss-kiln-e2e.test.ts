import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { formatInterruptInstruction } from '../src/render/bossStage';
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { resolveBossBattleTacticalHint } from '../src/scenes/sceneHelpers';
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
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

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
    readonly starterParty?: ReadonlyArray<{ readonly speciesId: string }>;
  },
): RunState {
  let state = createRun(seed, {
    starterParty: options?.starterParty ?? TEST_PARTY,
    content: CONTENT_PACK,
    maxFloors: options?.maxFloors ?? 5,
    ...(options?.battleRewardMode === true ? { battleRewardMode: true } : {}),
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
  options?: {
    readonly battleRewardMode?: boolean;
    readonly starterParty?: ReadonlyArray<{ readonly speciesId: string }>;
  },
): { readonly seed: number; readonly state: RunState } {
  for (let seed = 1; seed <= 300; seed += 1) {
    const f3 = descendToFloor(seed, 3, options);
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
      savedAt: 1796100600000,
      stateHash: stateHash(tampered),
      state: tampered,
    }),
  );
}

describe('Floor 3 boss f3_kiln (ember_kiln) E2E combat loop & R30 save validation', () => {
  const kilnBundle = findFloor3BossBattle((sp) => sp === 'ember_kiln');
  const abyssBundle = findFloor3BossBattle((sp) => sp === 'corrode_abyss');

  it('1. initializes f3_kiln (phase: 1, element: earth) with zero stat mutation and omits bossState on Floor 5 normal ember_kiln', () => {
    const bossBattle = kilnBundle.state.battle!;
    expect(bossBattle.isBoss).toBe(true);
    expect(bossBattle.bossState).toEqual({
      archetypeId: 'f3_kiln',
      bossUid: bossBattle.enemies[0]!.uid,
      phase: 1,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    });

    const lead = bossBattle.enemies[0]!;
    expect(lead.speciesId).toBe('ember_kiln');
    expect(lead.element).toBe('earth');
    expect(lead.maxHp).toBe(71);
    expect(lead.hp).toBe(71);
    expect(lead.atk).toBe(14);
    expect(lead.def).toBe(7);
    expect(lead.spd).toBe(8);
    expect(lead.shield).toBe(11);
    expect(lead.powerScaleBp).toBe(5900);
    expect(bossBattle.enemies[1]!.speciesId).toBe('seal_vermilion');

    // Floor 5 normal ember_kiln encounter (enc_f5_kiln_thorn) must NOT attach bossState.
    let foundF5Kiln = false;
    for (let seed = 1; seed <= 120; seed += 1) {
      const f5 = descendToFloor(seed, 5);
      const normalKiln = f5.dungeon.encounters.find(
        (e) => e.tier === 'common' && !e.resolved && e.speciesId === 'ember_kiln',
      );
      if (normalKiln !== undefined) {
        const normalBattle = stepIntoEncounter(f5, normalKiln);
        expect(normalBattle.battle!.isBoss).toBe(false);
        expect('bossState' in normalBattle.battle!).toBe(false);
        foundF5Kiln = true;
        break;
      }
    }
    expect(foundF5Kiln).toBe(true);
  });

  it('2. telegraphs 2-turn channeling kiln_inferno (earth, pierceShield: true, remainingTurns: 2) at Turn 1 EOT', () => {
    // Active seal_stele casts seal_bulwark (index 1, self-shield) -> boss untouched -> Turn 1 EOT starts kiln_inferno.
    const turn2 = step(kilnBundle.state, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    expect(turn2.phase).toBe('battle');
    expect(turn2.battle?.turn).toBe(2);

    const boss = turn2.battle!.enemies[0]!;
    expect(boss.element).toBe('earth');
    expect(boss.shield).toBe(46); // refresh-capped 11 -> 46 (shieldGained: 35)
    expect(turn2.battle?.bossState?.charge).toEqual({
      ultimateId: 'kiln_inferno',
      element: 'earth',
      targetRow: 'all',
      basePower: 240,
      pierceShield: true,
      remainingTurns: 2,
      totalTurns: 2,
      interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
      interruptMinWeakness: 2,
      backlashDamageBp: 800,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyVulnerable: 2,
      applySelfEmber: 2,
    });
    expect(turn2.lastEvents).toContainEqual({
      type: 'boss_charge_started',
      bossUid: boss.uid,
      ultimateId: 'kiln_inferno',
      element: 'earth',
      remainingTurns: 2,
      shieldGained: 35,
      interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
    });
    // Channeling turn (remainingTurns: 2) reports kiln_inferno with estimatedDamage: 0.
    const bossIntent = turn2.battle!.enemyIntents.find((i) => i.actorUid === boss.uid);
    expect(bossIntent).toEqual({
      actorUid: boss.uid,
      skillId: 'kiln_inferno',
      targetSide: 'player',
      targetRow: 'all',
      estimatedDamage: 0,
    });
  });

  it('3. interrupts Phase 1 Earth kiln_inferno via wood counter_element, min_weakness >= 2, and charge_lock (while water does NOT counter Earth)', () => {
    const turn2 = step(kilnBundle.state, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    const bossUid = turn2.battle!.enemies[0]!.uid;

    // 3A. Switch to corrode_moss (index 1, Wood) on Turn 2 -> Turn 2 EOT ticks remainingTurns 2 -> 1.
    const mossReady = step(turn2, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(mossReady.battle?.bossState?.charge?.remainingTurns).toBe(1);

    // Branch A1: Wood corrode_spore (index 0) interrupts Phase 1 Earth via counter_element!
    const byWood = step(
      mossReady,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byWood.battle?.bossState?.charge).toBeNull();
    expect(byWood.lastEvents).toContainEqual({
      type: 'boss_charge_interrupted',
      bossUid,
      ultimateId: 'kiln_inferno',
      reason: 'counter_element',
      selfDamage: 5,
      weaknessApplied: 2,
      vulnerableApplied: 2,
      phase: 1,
    });
    expect(byWood.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(false);
    expect(byWood.battle!.enemies[0]!.weakness).toBe(2);
    expect(getStatusStacks(byWood.battle!.enemies[0]!, 'vulnerable')).toBe(2);

    // Branch A2: Zero-damage uni_moss_dew (index 2, +2 weakness) interrupts via min_weakness!
    const byWeakness = step(
      mossReady,
      { type: 'use_skill', skillIndex: 2, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byWeakness.battle?.bossState?.charge).toBeNull();
    expect(byWeakness.lastEvents).toContainEqual({
      type: 'boss_charge_interrupted',
      bossUid,
      ultimateId: 'kiln_inferno',
      reason: 'min_weakness',
      selfDamage: 5,
      weaknessApplied: 2,
      vulnerableApplied: 2,
      phase: 1,
    });
    expect(byWeakness.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(false);
    expect(byWeakness.battle!.enemies[0]!.weakness).toBe(4);

    // 3B. Switch to echo_well (index 2, Water) on Turn 2 -> Turn 2 EOT ticks remainingTurns 2 -> 1.
    const wellReady = step(turn2, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    expect(wellReady.battle?.bossState?.charge?.remainingTurns).toBe(1);

    // Branch B1: Water echo_ripple (index 0) is disadvantage vs Phase 1 Earth -> does NOT interrupt!
    const byWaterInP1 = step(
      wellReady,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byWaterInP1.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
    expect(byWaterInP1.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(true);

    // Branch B2: uni_night_tide (index 2, Water + charge_lock: 2 + weakness: 1) interrupts via charge_lock!
    const byChargeLock = step(
      wellReady,
      { type: 'use_skill', skillIndex: 2, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byChargeLock.battle?.bossState?.charge).toBeNull();
    expect(byChargeLock.lastEvents).toContainEqual({
      type: 'boss_charge_interrupted',
      bossUid,
      ultimateId: 'kiln_inferno',
      reason: 'charge_lock',
      selfDamage: 5,
      weaknessApplied: 2,
      vulnerableApplied: 2,
      phase: 1,
    });
    expect(byChargeLock.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(false);
  });

  it('4. unleashes uninterrupted kiln_inferno piercing 25+ party shields (blockedByShield === 0), granting boss +2 ember and applying +1 vulnerable', () => {
    const turn2 = step(kilnBundle.state, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    // Turn 2: seal_etch on partner (targetIndex: 1) -> remainingTurns ticks 2 -> 1.
    const releaseTurn = step(
      turn2,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    expect(releaseTurn.battle?.bossState?.charge?.remainingTurns).toBe(1);

    // Give every party member >= 28 shield & clean HP, silence partner so only kiln_inferno hits party shields/HP.
    const bossUid = releaseTurn.battle!.enemies[0]!.uid;
    const preEmber = getStatusStacks(releaseTurn.battle!.enemies[0]!, 'ember');
    const shieldedSetup: RunState = {
      ...releaseTurn,
      party: {
        ...releaseTurn.party,
        members: releaseTurn.party.members.map((m) => ({
          ...m,
          maxHp: Math.max(m.maxHp, 200),
          hp: Math.max(m.maxHp, 200),
          shield: 30,
          charge: 4,
          statuses: [],
        })),
      },
      battle: {
        ...releaseTurn.battle!,
        enemies: releaseTurn.battle!.enemies.map((e, idx) =>
          idx === 1 ? { ...e, hp: 0, shield: 0 } : e,
        ),
      },
    };
    const hpBefore = shieldedSetup.party.members.map((m) => m.hp);

    // Turn 3: neutral Earth seal_etch does not interrupt kiln_inferno -> kiln_inferno unleashes through 30+ shields!
    const afterUlt = step(
      shieldedSetup,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterUlt.phase).toBe('battle');
    expect(afterUlt.battle?.bossState?.charge).toBeNull();

    const infernoHits = afterUlt.lastEvents.filter(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === bossUid &&
        ev.skillId === 'kiln_inferno',
    );
    expect(infernoHits).toHaveLength(3);
    for (const hit of infernoHits) {
      if (hit.type === 'attack_resolved') {
        expect(hit.blockedByShield).toBe(0);
        expect(hit.damage).toBeGreaterThan(0);
      }
    }

    // Shields remained completely unblocked (front seal_stele gained shield from seal_bulwark/seal_rebound, bench stayed 30) while HP dropped directly!
    expect(afterUlt.party.members[0]!.shield).toBeGreaterThanOrEqual(30);
    expect(afterUlt.party.members[1]!.shield).toBe(30);
    expect(afterUlt.party.members[2]!.shield).toBe(30);
    for (let i = 0; i < 3; i += 1) {
      expect(afterUlt.party.members[i]!.hp).toBeLessThan(hpBefore[i]!);
      expect(afterUlt.lastEvents).toContainEqual({
        type: 'status_applied',
        targetUid: afterUlt.party.members[i]!.uid,
        statusId: 'vulnerable',
        stacks: 2,
      });
      // Must persist >= 1 stack into next turn after same-turn EOT decay (not evaporate 1 -> 0)!
      expect(getStatusStacks(afterUlt.party.members[i]!, 'vulnerable')).toBeGreaterThanOrEqual(1);
    }

    expect(afterUlt.lastEvents).toContainEqual({
      type: 'status_applied',
      targetUid: bossUid,
      statusId: 'ember',
      stacks: 2,
    });
    expect(afterUlt.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_ultimate_unleashed',
        bossUid,
        ultimateId: 'kiln_inferno',
        element: 'earth',
        targetsHit: 3,
      }),
    );
    expect(getStatusStacks(afterUlt.battle!.enemies[0]!, 'ember')).toBe(preEmber + 2);
  });

  it('5. clamps at 50% HP (35), shifts earth -> fire with +2 self ember & carriedCharge upgrade, and Phase 2 kiln_inferno is countered by water (NOT wood)', () => {
    const turn2 = step(kilnBundle.state, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    const boss0 = turn2.battle!.enemies[0]!;
    const emberBefore = getStatusStacks(boss0, 'ember');
    expect(boss0.element).toBe('earth');
    expect(turn2.battle!.bossState?.charge).toMatchObject({
      ultimateId: 'kiln_inferno',
      element: 'earth',
      basePower: 240,
      remainingTurns: 2,
    });

    // Push Phase 1 charging f3_kiln across 50% HP with neutral Earth seal_etch (does NOT interrupt -> carries charge into Phase 2 Fire!).
    const transitionSetup: RunState = {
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
                hp: 40,
                shield: 4,
                statuses: [
                  ...e.statuses,
                  { id: 'corrode', stacks: 2, duration: 2 },
                ],
              }
            : e,
        ),
      },
    };

    const p2State = step(
      transitionSetup,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(p2State.phase).toBe('battle');
    expect(p2State.battle!.enemies).toHaveLength(2); // NO add summon!
    expect(p2State.battle!.bossState).toMatchObject({
      archetypeId: 'f3_kiln',
      bossUid: boss0.uid,
      phase: 2,
      maxPhases: 2,
      summonCount: 0,
    });

    const p2Boss = p2State.battle!.enemies[0]!;
    expect(p2Boss.hp).toBe(35);
    expect(p2Boss.element).toBe('fire');
    expect(p2Boss.shield).toBe(22);
    expect(p2Boss.spd).toBe(17);
    expect(getStatusStacks(p2Boss, 'corrode')).toBe(0);
    expect(getStatusStacks(p2Boss, 'ember')).toBe(emberBefore + 2);

    expect(p2State.lastEvents).toContainEqual({
      type: 'boss_phase_changed',
      bossUid: boss0.uid,
      archetypeId: 'f3_kiln',
      fromPhase: 1,
      toPhase: 2,
      shieldGained: 22,
      spdDelta: 9,
    });
    expect(p2State.lastEvents).toContainEqual({
      type: 'boss_element_shifted',
      bossUid: boss0.uid,
      fromElement: 'earth',
      toElement: 'fire',
      phase: 2,
    });
    expect(p2State.lastEvents.some((ev) => ev.type === 'boss_summoned')).toBe(false);
    expect(p2State.lastEvents.some((ev) => ev.type === 'unit_fainted' && ev.uid === boss0.uid)).toBe(
      false,
    );

    // Carried charge upgraded seamlessly to Phase 2 Fire kiln_inferno (basePower 360) and ticked remainingTurns 2 -> 1 at Turn 2 EOT!
    expect(p2State.battle!.bossState?.charge).toEqual({
      ultimateId: 'kiln_inferno',
      element: 'fire',
      targetRow: 'all',
      basePower: 360,
      pierceShield: true,
      remainingTurns: 1,
      totalTurns: 2,
      interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
      interruptMinWeakness: 2,
      backlashDamageBp: 800,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyVulnerable: 2,
      applySelfEmber: 2,
    });

    // Now test Phase 2 Fire counter polarity:
    // Put corrode_moss (Wood) active vs Phase 2 Fire charging kiln_inferno -> wood does NOT interrupt!
    const p2WoodActive: RunState = {
      ...p2State,
      party: {
        ...p2State.party,
        activeIndex: 1,
        members: p2State.party.members.map((m, idx) => ({
          ...m,
          row: idx === 1 ? ('front' as const) : ('back' as const),
          hp: m.maxHp,
        })),
      },
    };
    const afterWoodP2 = step(
      p2WoodActive,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterWoodP2.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
    expect(afterWoodP2.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_ultimate_unleashed',
        bossUid: boss0.uid,
        ultimateId: 'kiln_inferno',
        element: 'fire',
      }),
    );

    // Put echo_well (Water) active vs Phase 2 Fire charging kiln_inferno -> water DOES interrupt via counter_element!
    const p2WaterActive: RunState = {
      ...p2State,
      party: {
        ...p2State.party,
        activeIndex: 2,
        members: p2State.party.members.map((m, idx) => ({
          ...m,
          row: idx === 2 ? ('front' as const) : ('back' as const),
          hp: m.maxHp,
        })),
      },
    };
    const afterWaterP2 = step(
      p2WaterActive,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterWaterP2.battle?.bossState?.charge).toBeNull();
    expect(afterWaterP2.lastEvents).toContainEqual({
      type: 'boss_charge_interrupted',
      bossUid: boss0.uid,
      ultimateId: 'kiln_inferno',
      reason: 'counter_element',
      selfDamage: 5,
      weaknessApplied: 2,
      vulnerableApplied: 2,
      phase: 2,
    });
    expect(afterWaterP2.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(false);
  });

  it('6. passes R30 save/load across Phase 1, Phase 2 shifted (+ ember_kindle self-heal & pact recruit), victory (both reward modes), and rejects forged element / event tampering', () => {
    // 6A. Phase 1 charging save/load
    const p1Charging = step(kilnBundle.state, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    expect(p1Charging.battle!.enemies[0]!.element).toBe('earth');
    expect(p1Charging.battle!.bossState?.phase).toBe(1);

    // 6B. Phase 2 shifted save/load (with boss_element_shifted in lastEvents!)
    const p2Setup: RunState = {
      ...p1Charging,
      party: {
        ...p1Charging.party,
        members: p1Charging.party.members.map((m, idx) =>
          idx === 0 ? { ...m, atk: 140, hp: m.maxHp } : { ...m, hp: m.maxHp },
        ),
      },
    };
    const p2Shifted = step(
      p2Setup,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(p2Shifted.battle!.bossState?.phase).toBe(2);
    expect(p2Shifted.battle!.enemies[0]!.element).toBe('fire');
    expect(p2Shifted.lastEvents.some((ev) => ev.type === 'boss_element_shifted')).toBe(true);

    // 6B2. Phase 2 after ember_kindle self-heal (hp > 35 threshold) MUST still pass save/load!
    const p2HealedSetup: RunState = {
      ...p2Shifted,
      battle: {
        ...p2Shifted.battle!,
        bossState: { ...p2Shifted.battle!.bossState!, charge: null, turnsSinceCharge: 0 },
        enemies: p2Shifted.battle!.enemies.map((e, idx) =>
          idx === 0
            ? { ...e, hp: 35, skillIds: ['ember_kindle'], statuses: [] }
            : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const p2AfterKindleHeal = step(
      p2HealedSetup,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(p2AfterKindleHeal.phase).toBe('battle');
    expect(p2AfterKindleHeal.battle!.bossState?.phase).toBe(2);
    expect(p2AfterKindleHeal.battle!.enemies[0]!.hp).toBeGreaterThan(35);

    // 6C. Post-victory save/load in legacy mode (battleRewardMode: false) AND battleRewardMode: true
    const finishReady: RunState = {
      ...p2Shifted,
      floorHostility: 20,
      party: {
        ...p2Shifted.party,
        members: p2Shifted.party.members.map((m, idx) => ({
          ...m,
          hp: Math.max(1, Math.floor(m.maxHp / 2)),
          atk: idx === 0 ? 140 : m.atk,
        })),
      },
      battle: {
        ...p2Shifted.battle!,
        bossState: { ...p2Shifted.battle!.bossState!, charge: null },
        enemies: p2Shifted.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: 5, shield: 0 } : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const wonLegacy = step(
      finishReady,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(wonLegacy.phase).toBe('explore');
    expect(wonLegacy.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_defeated',
        archetypeId: 'f3_kiln',
        floor: 3,
        finalPhase: 2,
        outcome: 'slain',
        relicRewardGranted: true,
      }),
    );

    const rewardKilnBundle = findFloor3BossBattle((sp) => sp === 'ember_kiln', {
      battleRewardMode: true,
    });
    const rewardP2Finish: RunState = {
      ...rewardKilnBundle.state,
      party: {
        ...rewardKilnBundle.state.party,
        members: rewardKilnBundle.state.party.members.map((m, idx) =>
          idx === 0 ? { ...m, atk: 140, hp: Math.floor(m.maxHp / 2) } : m,
        ),
      },
      battle: {
        ...rewardKilnBundle.state.battle!,
        bossState: { ...rewardKilnBundle.state.battle!.bossState!, phase: 2, charge: null },
        enemies: rewardKilnBundle.state.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, element: 'fire' as const, hp: 5, shield: 0 } : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const wonRewardMode = step(
      rewardP2Finish,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(wonRewardMode.phase).toBe('explore');
    expect(wonRewardMode.pendingBattleReward?.source).toBe('boss');
    expect(wonRewardMode.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_defeated',
        archetypeId: 'f3_kiln',
        finalPhase: 2,
        relicRewardGranted: false,
      }),
    );
    const claimedReward = step(wonRewardMode, { type: 'choose_reward', optionIndex: 0 }, CONTENT_PACK);
    expect(claimedReward.pendingBattleReward).toBeUndefined();

    // 6D. Phase 2 pact recruitment into a 2-member party MUST recruit canonical element: 'earth' and pass save/load!
    const twoUnitBundle = findFloor3BossBattle((sp) => sp === 'ember_kiln', {
      starterParty: [{ speciesId: 'seal_stele' }, { speciesId: 'corrode_moss' }],
    });
    let pactedState: RunState | null = null;
    for (let lane = 1; lane <= 32; lane += 1) {
      const pactCandidate = step(
        {
          ...twoUnitBundle.state,
          rngState: [lane, lane * 3 + 1, lane * 7 + 2, lane * 11 + 3],
          floorHostility: 0,
          battle: {
            ...twoUnitBundle.state.battle!,
            bossState: { ...twoUnitBundle.state.battle!.bossState!, phase: 2, charge: null },
            enemies: twoUnitBundle.state.battle!.enemies.map((e, idx) =>
              idx === 0
                ? { ...e, element: 'fire' as const, hp: 20, shield: 0, spd: e.spd + 9, def: e.def + 24, weakness: 5, hostility: 0 }
                : { ...e, hp: 10, shield: 0 },
            ),
          },
        },
        { type: 'attempt_pact', targetIndex: 0 },
        CONTENT_PACK,
      );
      if (
        pactCandidate.phase === 'battle' &&
        pactCandidate.battle?.bossState?.bossPacted === true &&
        pactCandidate.party.members.length === 3
      ) {
        pactedState = pactCandidate;
        break;
      }
    }
    expect(pactedState).not.toBeNull();
    expect(pactedState!.party.members[2]!.speciesId).toBe('ember_kiln');
    expect(pactedState!.party.members[2]!.element).toBe('earth');

    // All legitimate snapshots MUST round-trip through saveRunState + loadRunSave with bit-identical stateHash!
    for (const [label, snapshot] of [
      ['phase1_charging', p1Charging],
      ['phase2_shifted', p2Shifted],
      ['phase2_kindle_healed', p2AfterKindleHeal],
      ['phase2_pacted_recruited', pactedState!],
      ['post_victory_legacy', wonLegacy],
      ['post_victory_reward_mode', wonRewardMode],
      ['post_victory_reward_claimed', claimedReward],
    ] as const) {
      const storage = new MemoryStorage();
      expect(saveRunState(snapshot, storage, () => 1796100600000), label).toEqual({ ok: true });
      const loaded = loadRunSave(storage);
      expect(loaded.status, `${label} load status`).toBe('ok');
      if (loaded.status === 'ok') {
        expect(stateHash(loaded.data.state)).toBe(stateHash(snapshot));
      }
    }

    // 6E. Anti-tamper rejection suite (every payload carries freshly recomputed valid stateHash!).
    const f1Run = createRun(kilnBundle.seed, {
      starterParty: TEST_PARTY,
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const { bossState: _strippedKiln, ...kilnBattleNoBossState } = p1Charging.battle!;
    void _strippedKiln;

    const tamperCases: ReadonlyArray<{ readonly label: string; readonly state: RunState }> = [
      {
        label: 'stripped bossState on Floor 3 f3_kiln',
        state: { ...p1Charging, battle: kilnBattleNoBossState },
      },
      {
        label: 'forged Phase 1 f3_kiln element: fire',
        state: {
          ...p1Charging,
          battle: {
            ...p1Charging.battle!,
            enemies: p1Charging.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, element: 'fire' as const } : e,
            ),
          },
        },
      },
      {
        label: 'forged Phase 2 f3_kiln element: earth',
        state: {
          ...p2Shifted,
          battle: {
            ...p2Shifted.battle!,
            enemies: p2Shifted.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, element: 'earth' as const } : e,
            ),
          },
        },
      },
      {
        label: 'forged Phase 2 f3_kiln element: water',
        state: {
          ...p2Shifted,
          battle: {
            ...p2Shifted.battle!,
            enemies: p2Shifted.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, element: 'water' as const } : e,
            ),
          },
        },
      },
      {
        label: 'forged partner seal_vermilion element: water',
        state: {
          ...p2Shifted,
          battle: {
            ...p2Shifted.battle!,
            enemies: p2Shifted.battle!.enemies.map((e, idx) =>
              idx === 1 ? { ...e, element: 'water' as const } : e,
            ),
          },
        },
      },
      {
        label: 'forged party ember_kiln element: fire',
        state: {
          ...pactedState!,
          party: {
            ...pactedState!.party,
            members: pactedState!.party.members.map((m, idx) =>
              idx === 2 ? { ...m, element: 'fire' as const } : m,
            ),
          },
        },
      },
      {
        label: 'forged summonCount: 1 on f3_kiln',
        state: {
          ...p2Shifted,
          battle: {
            ...p2Shifted.battle!,
            bossState: { ...p2Shifted.battle!.bossState!, summonCount: 1 },
          },
        },
      },
      {
        label: 'forged boss_element_shifted on Floor 1',
        state: {
          ...f1Run,
          lastEvents: [
            {
              type: 'boss_element_shifted',
              bossUid: 'enemy_fake',
              fromElement: 'earth',
              toElement: 'fire',
              phase: 2,
            },
          ],
        },
      },
      {
        label: 'forged boss_element_shifted on f3_abyss battle',
        state: {
          ...abyssBundle.state,
          lastEvents: [
            {
              type: 'boss_element_shifted',
              bossUid: abyssBundle.state.battle!.enemies[0]!.uid,
              fromElement: 'earth',
              toElement: 'fire',
              phase: 2,
            },
          ],
        },
      },
      {
        label: 'forged boss_element_shifted during Phase 1 f3_kiln',
        state: {
          ...p1Charging,
          lastEvents: [
            ...p1Charging.lastEvents,
            {
              type: 'boss_element_shifted',
              bossUid: p1Charging.battle!.enemies[0]!.uid,
              fromElement: 'earth',
              toElement: 'fire',
              phase: 2,
            },
          ],
        },
      },
      {
        label: 'forged wrong-element boss_element_shifted on Phase 2 f3_kiln',
        state: {
          ...p2Shifted,
          lastEvents: p2Shifted.lastEvents.map((ev) =>
            ev.type === 'boss_element_shifted'
              ? { ...ev, fromElement: 'earth' as const, toElement: 'water' as const }
              : ev,
          ),
        },
      },
      {
        label: 'forged f3_kiln boss_defeated slain in Phase 1',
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
        label: 'forged f3_kiln boss_defeated pacted in Phase 1',
        state: {
          ...wonLegacy,
          stats: { ...wonLegacy.stats, pactsAttempted: 1, pactsSucceeded: 1 },
          lastEvents: wonLegacy.lastEvents.map((ev) =>
            ev.type === 'boss_defeated'
              ? { ...ev, finalPhase: 1 as const, outcome: 'pacted' as const }
              : ev,
          ),
        },
      },
      {
        label: 'forged f3_kiln Phase 1 bossPacted=true',
        state: {
          ...pactedState!,
          battle: {
            ...pactedState!.battle!,
            enemies: pactedState!.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, element: 'earth' as const } : e,
            ),
            bossState: { ...pactedState!.battle!.bossState!, phase: 1 },
          },
        },
      },
      {
        label: 'forged f3_kiln charge pierceShield=false',
        state: {
          ...p1Charging,
          battle: {
            ...p1Charging.battle!,
            bossState: {
              ...p1Charging.battle!.bossState!,
              charge: { ...p1Charging.battle!.bossState!.charge!, pierceShield: false },
            },
          },
        },
      },
      {
        label: 'forged f3_kiln charge interruptMinWeakness=1',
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
        label: 'forged f3_kiln charge applySelfEmber=1',
        state: {
          ...p1Charging,
          battle: {
            ...p1Charging.battle!,
            bossState: {
              ...p1Charging.battle!.bossState!,
              charge: { ...p1Charging.battle!.bossState!.charge!, applySelfEmber: 1 },
            },
          },
        },
      },
      {
        label: 'forged f3_kiln charge applyVulnerable=1',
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
        label: 'forged f3_kiln boss_phase_changed toPhase=3 exceeding maxPhases=2',
        state: {
          ...p1Charging,
          lastEvents: [
            ...p1Charging.lastEvents,
            {
              type: 'boss_phase_changed',
              bossUid: p1Charging.battle!.enemies[0]!.uid,
              archetypeId: 'f3_kiln',
              fromPhase: 2,
              toPhase: 3,
              shieldGained: 22,
              spdDelta: 1,
            },
          ],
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

  it('7. replays full Floor 3 f3_kiln fight with bit-identical stateHash across independent runs', () => {
    const driveKilnFight = (): readonly string[] => {
      const start = findFloor3BossBattle((sp) => sp === 'ember_kiln').state;
      let s: RunState = {
        ...start,
        party: {
          ...start.party,
          members: start.party.members.map((m) => ({
            ...m,
            atk: 95,
            hp: m.maxHp,
          })),
        },
      };
      const hashes: string[] = [stateHash(s)];

      // Turn 1: seal_bulwark -> Turn 1 EOT starts Earth kiln_inferno.
      s = step(s, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
      hashes.push(stateHash(s));

      // Turn 2: switch to corrode_moss -> ticks charge 2 -> 1.
      s = step(s, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
      hashes.push(stateHash(s));

      // Turn 3: Wood corrode_spore interrupts Earth kiln_inferno & pushes HP into Phase 2 (earth -> fire)!
      s = step(s, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
      hashes.push(stateHash(s));
      expect(s.battle?.bossState?.phase).toBe(2);
      expect(s.battle?.enemies[0]?.element).toBe('fire');

      // Switch to echo_well (Water) and finish Phase 2 cleanly!
      s = step(s, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
      hashes.push(stateHash(s));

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
        const livingIdx = s.battle!.enemies.findIndex((e) => e.hp > 0);
        const action: Input = { type: 'use_skill', skillIndex: 0, targetIndex: livingIdx };
        s = step(s, action, CONTENT_PACK);
        hashes.push(stateHash(s));
      }
      expect(s.phase).toBe('explore');
      expect(s.lastEvents.some((ev) => ev.type === 'boss_defeated' && ev.archetypeId === 'f3_kiln')).toBe(true);
      return hashes;
    };

    const replayA = driveKilnFight();
    const replayB = driveKilnFight();
    expect(replayA).toEqual(replayB);
    expect(replayA.length).toBeGreaterThanOrEqual(6);
  });

  it('8. requires action-scoped weakness/charge_lock triggers — pre-existing weakness >= 2 does NOT free-interrupt f3_kiln on switch_active or non-weakness hit, while active weakness skill still interrupts at cap 5/5', () => {
    // Turn 1 -> EOT starts Phase 1 Earth kiln_inferno (rem=2).
    const turn2 = step(kilnBundle.state, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    expect(turn2.battle?.bossState?.charge?.remainingTurns).toBe(2);

    // Seed boss with pre-existing weakness = 2 (as happens after Phase 1 shield break / interrupt entering Phase 2).
    const preWeakened: RunState = {
      ...turn2,
      battle: {
        ...turn2.battle!,
        enemies: turn2.battle!.enemies.map((e, idx) =>
          idx === 0
            ? {
                ...e,
                weakness: 2,
                shield: 30,
                statuses: [],
              }
            : e,
        ),
      },
    };

    // 1. Pure bench swap (switch_active) must NOT auto-interrupt kiln_inferno via stale weakness >= 2!
    const afterSwitch = step(preWeakened, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    expect(afterSwitch.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
    expect(afterSwitch.battle?.bossState?.charge?.remainingTurns).toBe(1);

    // 2. Water echo_ripple (disadvantage vs Earth, does not break 30 shield, applies 0 weakness) must NOT free-interrupt!
    const afterResistedHit = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterResistedHit.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
    expect(afterResistedHit.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(true);

    // 3. Actively applying fresh charge_lock (uni_night_tide) or fresh weakness (uni_moss_dew) DOES interrupt!
    const afterFreshLock = step(
      afterSwitch,
      { type: 'use_skill', skillIndex: 2, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterFreshLock.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_charge_interrupted',
        ultimateId: 'kiln_inferno',
        reason: 'min_weakness',
      }),
    );

    // 4. [P0-2] At weakness cap 5/5: switch_active & resisted non-weakness hit STILL must NOT free-interrupt,
    //    but actively casting uni_moss_dew (weakness skill) on boss MUST still interrupt via min_weakness!
    const cappedAtFive: RunState = {
      ...afterSwitch,
      party: {
        ...afterSwitch.party,
        activeIndex: 1, // corrode_moss (has zero-damage weakness skill uni_moss_dew at index 2)
        members: afterSwitch.party.members.map((m, idx) => ({
          ...m,
          row: idx === 1 ? 'front' : 'back',
          charge: 4,
          hp: m.maxHp,
        })),
      },
      battle: {
        ...afterSwitch.battle!,
        enemies: afterSwitch.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, weakness: 5, shield: 30, statuses: [] } : e,
        ),
      },
    };
    const cappedSwitch = step(cappedAtFive, { type: 'switch_active', memberIndex: 0 }, CONTENT_PACK);
    expect(cappedSwitch.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);

    const cappedWeakCast = step(
      cappedAtFive,
      { type: 'use_skill', skillIndex: 2, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(cappedWeakCast.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_charge_interrupted',
        ultimateId: 'kiln_inferno',
        reason: 'min_weakness',
      }),
    );
    expect(cappedWeakCast.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(false);

    // 5. [P1-C] At weakness cap 5/5: corrode_rust (on_break passive uni_iron_break) breaking shield with corrode_rend
    //    AND switch_active pending_echo shield break with relic_shatter_net MUST still interrupt via min_weakness!
    const rustOnBreakCap: RunState = {
      ...cappedAtFive,
      party: {
        ...cappedAtFive.party,
        activeIndex: 0,
        members: cappedAtFive.party.members.map((m, idx) =>
          idx === 0
            ? {
                ...m,
                speciesId: 'corrode_rust',
                clan: 'corrode',
                element: 'metal',
                row: 'front',
                atk: 25,
                spd: 20,
                skillIds: ['corrode_rend', 'corrode_dissolve', 'uni_iron_break'],
              }
            : { ...m, row: 'back' },
        ),
      },
      battle: {
        ...cappedAtFive.battle!,
        enemies: cappedAtFive.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, weakness: 5, shield: 5, statuses: [] } : e,
        ),
      },
    };
    const rustBreakRes = step(
      rustOnBreakCap,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(rustBreakRes.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_charge_interrupted',
        ultimateId: 'kiln_inferno',
        reason: 'min_weakness',
      }),
    );

    const switchBreakRelicCap: RunState = {
      ...cappedAtFive,
      relics: [
        {
          id: 'relic_shatter_net',
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ],
      party: {
        ...cappedAtFive.party,
        activeIndex: 0,
        members: cappedAtFive.party.members.map((m, idx) =>
          idx === 0
            ? {
                ...m,
                speciesId: 'echo_eave',
                element: 'metal',
                row: 'front',
                spd: 20,
                statuses: [{ id: 'pending_echo', stacks: 15, duration: 1 }],
              }
            : { ...m, row: 'back', hp: m.maxHp },
        ),
      },
      battle: {
        ...cappedAtFive.battle!,
        enemies: cappedAtFive.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, weakness: 5, shield: 5, statuses: [] } : e,
        ),
      },
    };
    const switchBreakRes = step(
      switchBreakRelicCap,
      { type: 'switch_active', memberIndex: 2 },
      CONTENT_PACK,
    );
    expect(switchBreakRes.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_charge_interrupted',
        ultimateId: 'kiln_inferno',
        reason: 'min_weakness',
      }),
    );
  });

  it('9. [P1-2] Turn-1 burst into Phase 2 immediately telegraphs Fire kiln_inferno at Turn 1 EOT instead of skipping charging', () => {
    const burstTurn1: RunState = {
      ...kilnBundle.state,
      party: {
        ...kilnBundle.state.party,
        activeIndex: 1, // corrode_moss (Wood)
        members: kilnBundle.state.party.members.map((m, idx) => ({
          ...m,
          row: idx === 1 ? 'front' : 'back',
          atk: 95,
          hp: m.maxHp,
        })),
      },
    };
    const afterT1 = step(burstTurn1, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(afterT1.battle?.bossState?.phase).toBe(2);
    expect(afterT1.battle?.enemies[0]?.element).toBe('fire');
    // Must immediately start Phase 2 Fire kiln_inferno charge at Turn 1 EOT!
    expect(afterT1.battle?.bossState?.charge).not.toBeNull();
    expect(afterT1.battle?.bossState?.charge?.element).toBe('fire');
    expect(afterT1.battle?.bossState?.charge?.remainingTurns).toBe(2);
  });

  it('10. [P1-3 / P1-4 / P1-5] switch forecast rejects phantom break weakness, tactical coach validates weakness gain & hp_pct bp, and charge strip uses action-scoped copy', () => {
    // [P1-5] Charge strip interrupt copy explicitly expresses action-scoped verbs (never passive 虚弱≥2 / 封能)
    const p1Copy = formatInterruptInstruction(['counter_element', 'min_weakness', 'charge_lock'], 'earth', 2);
    const p2Copy = formatInterruptInstruction(['counter_element', 'min_weakness', 'charge_lock'], 'fire', 2);
    expect(p1Copy).toContain('木行命中');
    expect(p1Copy).toContain('施弱至≥2');
    expect(p1Copy).toContain('施加封能');
    expect(p2Copy).toContain('水行命中');
    expect(p2Copy).toContain('施弱至≥2');

    // Prepare f3_kiln release turn (remainingTurns = 1, weakness = 0, shield = 5, 0 relics)
    const turn2 = step(kilnBundle.state, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    const turn3 = step(turn2, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    expect(turn3.battle?.bossState?.charge?.remainingTurns).toBe(1);

    // [P1-3] pending_echo breaking 5 shield without breakWeakness relics does NOT interrupt f3_kiln -> forecast MUST report lethalRisk!
    const lethalSwitchState: RunState = {
      ...turn3,
      relics: [],
      party: {
        ...turn3.party,
        activeIndex: 0,
        members: [
          {
            ...turn3.party.members[0]!,
            speciesId: 'echo_eave',
            element: 'metal',
            clan: 'echo',
            row: 'front',
            hp: 80,
            maxHp: 80,
            spd: 18,
            statuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
          },
          {
            ...turn3.party.members[1]!,
            speciesId: 'ember_candle',
            element: 'fire',
            clan: 'ember',
            row: 'back',
            hp: 15,
            maxHp: 80,
            shield: 30,
            spd: 12,
            statuses: [],
          },
          { ...turn3.party.members[2]!, hp: 0, row: 'back' },
        ],
      },
      battle: {
        ...turn3.battle!,
        enemies: turn3.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, weakness: 0, shield: 5, statuses: [] } : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const lethalVm = projectRunStateToViewModel(lethalSwitchState, { content: CONTENT_PACK });
    expect(lethalVm.party[1]?.switchForecast?.lethalRisk).toBe(true);
    expect(lethalVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBeGreaterThanOrEqual(15);

    // [P1-B] Phase 1 bossHpFloor in switchForecast: pending_echo=40 on 36/71 HP Phase 1 f3_kiln MUST clamp at 35
    // (NOT drop to 0 HP) and accurately forecast Phase 2 Fire kiln_inferno killing a 40 HP Metal bench ally!
    const floorClampSwitchState: RunState = {
      ...lethalSwitchState,
      party: {
        ...lethalSwitchState.party,
        members: [
          {
            ...lethalSwitchState.party.members[0]!,
            statuses: [{ id: 'pending_echo', stacks: 40, duration: 1 }],
          },
          {
            ...lethalSwitchState.party.members[1]!,
            speciesId: 'echo_eave',
            element: 'metal',
            clan: 'echo',
            hp: 40,
            maxHp: 90,
            shield: 30,
          },
          lethalSwitchState.party.members[2]!,
        ],
      },
      battle: {
        ...lethalSwitchState.battle!,
        enemies: lethalSwitchState.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: 36, shield: 0, weakness: 0, statuses: [] } : e,
        ),
      },
    };
    const floorClampVm = projectRunStateToViewModel(floorClampSwitchState, { content: CONTENT_PACK });
    const actualFloorClamp = step(
      floorClampSwitchState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(actualFloorClamp.party.members[1]?.hp).toBe(0);
    expect(floorClampVm.party[1]?.switchForecast?.lethalRisk).toBe(true);
    expect(floorClampVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBeGreaterThanOrEqual(40);

    // [P1-4a] Coach must NOT recommend +1 weakness skill (echo_shatter) as interrupt when boss.weakness === 0 (< 2)
    const plusOneState: RunState = {
      ...turn2,
      party: {
        ...turn2.party,
        activeIndex: 0,
        members: [
          {
            ...turn2.party.members[0]!,
            speciesId: 'echo_eave',
            element: 'metal',
            clan: 'echo',
            row: 'front',
            charge: 2,
            skillIds: ['echo_bell', 'echo_shatter', 'echo_wind'],
            hp: 80,
            maxHp: 80,
          },
          { ...turn2.party.members[1]!, hp: 0, row: 'back' },
          { ...turn2.party.members[2]!, hp: 0, row: 'back' },
        ],
      },
      battle: {
        ...turn2.battle!,
        enemies: turn2.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, weakness: 0, statuses: [] } : e,
        ),
      },
    };
    const plusOneVm = projectRunStateToViewModel(plusOneState, { content: CONTENT_PACK });
    const plusOneHint = resolveBossBattleTacticalHint(plusOneState, plusOneVm, CONTENT_PACK);
    expect(plusOneHint?.highlightAction).not.toBe('skill1');
    expect(plusOneHint?.text ?? '').not.toContain('余音震律');

    // [P1-A / P1-4b] detonate_status(bonusEffect: 'weakness') (corrode_sulfur, powerPerStack=9) adds clamp(stacks,1,3) weakness:
    //   0 corrode @ weak=1 -> must NOT recommend; 1 corrode @ weak=0 (+1 < 2!) -> must NOT recommend; 2 corrode @ weak=0 (+2 >= 2) -> DOES recommend!
    const makeDetonateWeakState = (bossWeak: number, bossCorrode: number): RunState => ({
      ...plusOneState,
      party: {
        ...plusOneState.party,
        members: [
          {
            ...plusOneState.party.members[0]!,
            speciesId: 'corrode_fume',
            element: 'fire',
            clan: 'corrode',
            charge: 3,
            skillIds: ['corrode_haze', 'corrode_sulfur'],
          },
          plusOneState.party.members[1]!,
          plusOneState.party.members[2]!,
        ],
      },
      battle: {
        ...plusOneState.battle!,
        enemies: plusOneState.battle!.enemies.map((e, idx) =>
          idx === 0
            ? {
                ...e,
                weakness: bossWeak,
                statuses: bossCorrode > 0 ? [{ id: 'corrode', stacks: bossCorrode, duration: 99 }] : [],
              }
            : e,
        ),
      },
    });
    const det0State = makeDetonateWeakState(1, 0);
    expect(
      resolveBossBattleTacticalHint(
        det0State,
        projectRunStateToViewModel(det0State, { content: CONTENT_PACK }),
        CONTENT_PACK,
      )?.highlightAction,
    ).not.toBe('skill1');

    const det1State = makeDetonateWeakState(0, 1);
    expect(
      resolveBossBattleTacticalHint(
        det1State,
        projectRunStateToViewModel(det1State, { content: CONTENT_PACK }),
        CONTENT_PACK,
      )?.highlightAction,
    ).not.toBe('skill1');

    const det2State = makeDetonateWeakState(0, 2);
    expect(
      resolveBossBattleTacticalHint(
        det2State,
        projectRunStateToViewModel(det2State, { content: CONTENT_PACK }),
        CONTENT_PACK,
      )?.highlightAction,
    ).toBe('skill1');

    // [P1-4c] Coach MUST recommend full-HP bench ally with hp_pct (1000 bp = 10%) Wood counter skill ember_split_root vs P1 Earth f3_kiln!
    const hpPctBenchState: RunState = {
      ...turn2,
      party: {
        ...turn2.party,
        activeIndex: 0,
        members: [
          {
            ...turn2.party.members[0]!,
            speciesId: 'seal_stele',
            element: 'earth',
            clan: 'seal',
            row: 'front',
            hp: 90,
            maxHp: 90,
            skillIds: ['seal_etch', 'seal_bulwark'],
          },
          {
            ...turn2.party.members[1]!,
            speciesId: 'ember_locust',
            element: 'wood',
            clan: 'ember',
            row: 'back',
            hp: 90,
            maxHp: 90,
            skillIds: ['ember_split_root'],
          },
          { ...turn2.party.members[2]!, hp: 0, row: 'back' },
        ],
      },
      battle: {
        ...turn2.battle!,
        enemies: turn2.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, weakness: 0, statuses: [] } : e,
        ),
      },
    };
    const hpPctVm = projectRunStateToViewModel(hpPctBenchState, { content: CONTENT_PACK });
    const hpPctHint = resolveBossBattleTacticalHint(hpPctBenchState, hpPctVm, CONTENT_PACK);
    expect(hpPctHint?.text ?? '').toContain('[2]');

    // [P1-4d] Active ally_all skill with apply_status(weakness, target: 'enemy_all') (corrode_fen) must NOT demand [Tab] when targeting sidekick!
    const allyAllWeakState: RunState = {
      ...turn2,
      party: {
        ...turn2.party,
        activeIndex: 0,
        members: [
          {
            ...turn2.party.members[0]!,
            speciesId: 'corrode_mire',
            element: 'water',
            clan: 'corrode',
            row: 'front',
            charge: 2,
            hp: 90,
            maxHp: 90,
            skillIds: ['corrode_ooze', 'corrode_fen'],
          },
          { ...turn2.party.members[1]!, hp: 0, row: 'back' },
          { ...turn2.party.members[2]!, hp: 0, row: 'back' },
        ],
      },
      battle: {
        ...turn2.battle!,
        enemies: turn2.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, weakness: 1, statuses: [] } : e,
        ),
      },
    };
    const allyAllVm = projectRunStateToViewModel(allyAllWeakState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    const allyAllHint = resolveBossBattleTacticalHint(allyAllWeakState, allyAllVm, CONTENT_PACK);
    expect(allyAllHint?.highlightAction).toBe('skill1');
    expect(allyAllHint?.text ?? '').not.toContain('[Tab]');
  });

  it('11. [Audit P1-1 / P1-2 / P2-2] prevents cross-unit on_break leakage on switch, handles forced-switch break relic at 5/5 weakness, syncs mid-switch P1->P2 forecast parity, and prefers active control over bench switch', () => {
    const turn2 = step(kilnBundle.state, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    const turn3 = step(turn2, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    expect(turn3.battle?.bossState?.charge?.remainingTurns).toBe(1);

    // [P1-1a] Outgoing echo_eave (pending_echo=10, no on_break passive) switches into corrode_rust (uni_iron_break)
    // vs f3_kiln (shield=5, weakness=5): corrode_rust's on_break NEVER fired -> MUST NOT interrupt!
    const leakOutgoingBreakState: RunState = {
      ...turn2,
      relics: [],
      party: {
        ...turn2.party,
        activeIndex: 0,
        members: [
          {
            ...turn2.party.members[0]!,
            speciesId: 'echo_eave',
            element: 'metal',
            clan: 'echo',
            row: 'front',
            spd: 20,
            hp: 80,
            maxHp: 80,
            skillIds: ['echo_bell', 'echo_shatter', 'echo_wind'],
            statuses: [{ id: 'pending_echo', stacks: 10, duration: 1 }],
          },
          {
            ...turn2.party.members[1]!,
            speciesId: 'corrode_rust',
            element: 'metal',
            clan: 'corrode',
            row: 'back',
            spd: 14,
            hp: 80,
            maxHp: 80,
            skillIds: ['corrode_rend', 'corrode_dissolve', 'uni_iron_break'],
            statuses: [],
          },
          { ...turn2.party.members[2]!, hp: 0, row: 'back' },
        ],
      },
      battle: {
        ...turn2.battle!,
        enemies: turn2.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, weakness: 5, shield: 5, statuses: [] } : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const afterLeakOut = step(
      leakOutgoingBreakState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterLeakOut.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
    expect(afterLeakOut.battle?.bossState?.charge).not.toBeNull();

    // [P1-1b] Reverse: outgoing corrode_rust (pending_echo=0) switches into ember_forge (on_enter strip_shield=10)
    // vs f3_kiln (shield=5, weakness=5): corrode_rust was benched before break -> MUST NOT interrupt!
    const leakReverseBreakState: RunState = {
      ...turn2,
      relics: [],
      party: {
        ...turn2.party,
        activeIndex: 0,
        members: [
          {
            ...turn2.party.members[0]!,
            speciesId: 'corrode_rust',
            element: 'metal',
            clan: 'corrode',
            row: 'front',
            spd: 20,
            hp: 80,
            maxHp: 80,
            skillIds: ['corrode_rend', 'corrode_dissolve', 'uni_iron_break'],
            statuses: [],
          },
          {
            ...turn2.party.members[1]!,
            speciesId: 'ember_forge',
            element: 'metal',
            clan: 'ember',
            row: 'back',
            spd: 14,
            hp: 80,
            maxHp: 80,
            skillIds: ['ember_forge_strike', 'ember_quench'],
            statuses: [],
          },
          { ...turn2.party.members[2]!, hp: 0, row: 'back' },
        ],
      },
      battle: {
        ...turn2.battle!,
        enemies: turn2.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, weakness: 5, shield: 5, statuses: [] } : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const afterLeakRev = step(
      leakReverseBreakState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterLeakRev.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
    expect(afterLeakRev.battle?.bossState?.charge).not.toBeNull();

    // [P1-1c] Forced switch (active fainted hp=0) into ember_forge with relic_shatter_net at weakness=5 MUST interrupt!
    const forcedSwitchRelicState: RunState = {
      ...leakReverseBreakState,
      relics: [
        {
          id: 'relic_shatter_net',
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ],
      party: {
        ...leakReverseBreakState.party,
        members: leakReverseBreakState.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: 0 } : m,
        ),
      },
    };
    const afterForced = step(
      forcedSwitchRelicState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterForced.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_charge_interrupted',
        ultimateId: 'kiln_inferno',
        reason: 'min_weakness',
      }),
    );

    // [P1-2a] Non-ultimate turn: f3_kiln (hp=38/71, ember=3, authentic ember_pyre intent) + outgoing echo_eave
    // (pending_echo=6) crossing 50% HP mid-switch -> P2 adds +2 ember (5 stacks!) and kills 40 HP corrode_moss.
    const nonUltCrossState: RunState = {
      ...kilnBundle.state,
      relics: [],
      party: {
        ...kilnBundle.state.party,
        activeIndex: 0,
        members: [
          {
            ...kilnBundle.state.party.members[0]!,
            speciesId: 'echo_eave',
            element: 'metal',
            clan: 'echo',
            row: 'front',
            spd: 16,
            hp: 80,
            maxHp: 80,
            shield: 0,
            statuses: [{ id: 'pending_echo', stacks: 6, duration: 1 }],
          },
          {
            ...kilnBundle.state.party.members[1]!,
            speciesId: 'corrode_moss',
            element: 'wood',
            clan: 'corrode',
            row: 'back',
            spd: 14,
            hp: 40,
            maxHp: 80,
            def: 10,
            shield: 0,
            statuses: [],
          },
          { ...kilnBundle.state.party.members[2]!, hp: 0, row: 'back' },
        ],
      },
      battle: {
        ...kilnBundle.state.battle!,
        enemies: kilnBundle.state.battle!.enemies.map((e, idx) =>
          idx === 0
            ? {
                ...e,
                hp: 38,
                shield: 0,
                charge: 3,
                weakness: 0,
                statuses: [{ id: 'ember', stacks: 3, duration: 99 }],
              }
            : { ...e, hp: 0, shield: 0 },
        ),
        enemyIntents: kilnBundle.state.battle!.enemyIntents
          .filter((intent) => intent.actorUid === kilnBundle.state.battle!.enemies[0]!.uid)
          .map((intent) => ({
            ...intent,
            skillId: 'ember_pyre',
            targetSide: 'player' as const,
            targetRow: 'all' as const,
            estimatedDamage: 52,
          })),
      },
    };
    const nonUltVm = projectRunStateToViewModel(nonUltCrossState, { content: CONTENT_PACK });
    const actualNonUlt = step(
      nonUltCrossState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(actualNonUlt.party.members[1]?.hp).toBe(0);
    expect(nonUltVm.party[1]?.switchForecast?.lethalRisk).toBe(true);
    expect(nonUltVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBeGreaterThanOrEqual(40);

    // [P1-2b] 5/5 weakness switch interrupt via corrode_rust pending_echo + uni_iron_break:
    // forecast MUST predict interrupt (0 dmg, lethalRisk: false), matching actual step().
    const capSwitchInterruptState: RunState = {
      ...turn3,
      relics: [],
      party: {
        ...turn3.party,
        activeIndex: 0,
        members: [
          {
            ...turn3.party.members[0]!,
            speciesId: 'corrode_rust',
            element: 'metal',
            clan: 'corrode',
            row: 'front',
            spd: 18,
            hp: 80,
            maxHp: 80,
            skillIds: ['corrode_rend', 'corrode_dissolve', 'uni_iron_break'],
            statuses: [{ id: 'pending_echo', stacks: 10, duration: 1 }],
          },
          {
            ...turn3.party.members[1]!,
            speciesId: 'seal_stele',
            element: 'earth',
            clan: 'seal',
            row: 'back',
            spd: 10,
            hp: 20,
            maxHp: 90,
            shield: 0,
            statuses: [],
          },
          { ...turn3.party.members[2]!, hp: 0, row: 'back' },
        ],
      },
      battle: {
        ...turn3.battle!,
        enemies: turn3.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, weakness: 5, shield: 5, statuses: [] } : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const capSwitchVm = projectRunStateToViewModel(capSwitchInterruptState, {
      content: CONTENT_PACK,
    });
    const actualCapSwitch = step(
      capSwitchInterruptState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(actualCapSwitch.party.members[1]?.hp).toBe(20);
    expect(capSwitchVm.party[1]?.switchForecast?.lethalRisk).toBe(false);
    expect(capSwitchVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(0);

    // [P2-2a] Coach prefers immediate castable active control interrupt (uni_moss_dew) over bench switch at rem=2!
    const activeControlOverSwitchState: RunState = {
      ...turn2,
      party: {
        ...turn2.party,
        activeIndex: 0,
        members: [
          {
            ...turn2.party.members[0]!,
            speciesId: 'echo_eave',
            element: 'metal',
            clan: 'echo',
            row: 'front',
            hp: 80,
            maxHp: 80,
            charge: 4,
            skillIds: ['echo_bell', 'echo_shatter', 'uni_moss_dew'],
          },
          {
            ...turn2.party.members[1]!,
            speciesId: 'corrode_moss',
            element: 'wood',
            clan: 'corrode',
            row: 'back',
            hp: 80,
            maxHp: 80,
            charge: 2,
            skillIds: ['corrode_spore', 'corrode_bloom', 'uni_moss_dew'],
          },
          { ...turn2.party.members[2]!, hp: 0, row: 'back' },
        ],
      },
      battle: {
        ...turn2.battle!,
        enemies: turn2.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, weakness: 0, statuses: [] } : e,
        ),
      },
    };
    const activeControlVm = projectRunStateToViewModel(activeControlOverSwitchState, {
      content: CONTENT_PACK,
    });
    const activeControlHint = resolveBossBattleTacticalHint(
      activeControlOverSwitchState,
      activeControlVm,
      CONTENT_PACK,
    );
    expect(activeControlHint?.highlightAction).toBe('skill2');
  });
});
