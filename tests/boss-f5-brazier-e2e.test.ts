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

const TEST_PARTY = [
  { speciesId: 'seal_vermilion' },
  { speciesId: 'echo_well' },
  { speciesId: 'corrode_moss' },
] as const;

const SKILL_BY_ID: ReadonlyMap<string, SkillDef> = new Map(
  CONTENT_PACK.skills.map((s) => [s.id, s]),
);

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
    readonly relicSynergyMode?: boolean;
    readonly altarMode?: boolean;
    readonly eliteTrialMode?: boolean;
    readonly floorThemeMode?: boolean;
    readonly starterParty?: ReadonlyArray<{ readonly speciesId: string }>;
    readonly startingRelicIds?: readonly string[];
  },
): RunState {
  let state = createRun(seed, {
    starterParty: options?.starterParty ?? TEST_PARTY,
    content: CONTENT_PACK,
    maxFloors: options?.maxFloors ?? 5,
    ...(options?.startingRelicIds !== undefined
      ? { startingRelicIds: options.startingRelicIds }
      : {}),
    ...(options?.battleRewardMode === true ? { battleRewardMode: true } : {}),
    ...(options?.relicSynergyMode === true ? { relicSynergyMode: true } : {}),
    ...(options?.altarMode === true ? { altarMode: true } : {}),
    ...(options?.eliteTrialMode === true ? { eliteTrialMode: true } : {}),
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
  const { width, height, tiles, encounters, shrines, sanctuaries, vaults, altars, eliteTrials } =
    state.dungeon;
  const blocked = new Set<string>([
    ...encounters
      .filter((e) => !e.resolved && e.id !== encounter.id)
      .map((e) => `${e.pos.x},${e.pos.y}`),
    ...shrines.filter((s) => !s.claimed).map((s) => `${s.pos.x},${s.pos.y}`),
    ...(sanctuaries ?? []).filter((s) => !s.used).map((s) => `${s.pos.x},${s.pos.y}`),
    ...(vaults ?? []).filter((v) => !v.opened).map((v) => `${v.pos.x},${v.pos.y}`),
    ...(altars ?? []).filter((a) => !a.used).map((a) => `${a.pos.x},${a.pos.y}`),
    ...(eliteTrials ?? []).filter((t) => !t.resolved).map((t) => `${t.pos.x},${t.pos.y}`),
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

function findFloor5WardenBrazierBattle(options?: {
  readonly maxFloors?: number;
  readonly battleRewardMode?: boolean;
  readonly relicSynergyMode?: boolean;
  readonly altarMode?: boolean;
  readonly eliteTrialMode?: boolean;
  readonly floorThemeMode?: boolean;
  readonly starterParty?: ReadonlyArray<{ readonly speciesId: string }>;
  readonly startingRelicIds?: readonly string[];
}): {
  readonly seed: number;
  readonly explore: RunState;
  readonly bossNode: EncounterNode;
  readonly state: RunState;
} {
  for (let seed = 1; seed <= 400; seed += 1) {
    const f5 = descendToFloor(seed, 5, options);
    const bossNode = f5.dungeon.encounters.find(
      (e) => e.tier === 'boss' && !e.resolved && e.speciesId === 'ember_brazier',
    );
    if (bossNode !== undefined) {
      return { seed, explore: f5, bossNode, state: stepIntoEncounter(f5, bossNode) };
    }
  }
  throw new Error('Could not find Floor 5 ember_brazier Guardian Boss seed within scan bound');
}

function enterF5BrazierDirect(
  seed: number,
  party: readonly [string, string, string],
  relics: readonly string[] = [],
  relicSynergyMode = false,
): RunState {
  const f5 = descendToFloor(seed, 5, {
    starterParty: party.map((speciesId) => ({ speciesId })),
    startingRelicIds: relics,
    relicSynergyMode,
  });
  const rawBoss = f5.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
  if (rawBoss === undefined) {
    throw new Error(`No Floor 5 boss encounter for seed=${String(seed)}`);
  }
  const bossNode: EncounterNode = { ...rawBoss, speciesId: 'ember_brazier' };
  const patchedExplore: RunState = {
    ...f5,
    dungeon: {
      ...f5.dungeon,
      encounters: f5.dungeon.encounters.map((e) =>
        e.id === bossNode.id ? bossNode : { ...e, resolved: true },
      ),
      shrines: f5.dungeon.shrines.map((s) => ({ ...s, claimed: true })),
    },
  };
  return stepIntoEncounter(patchedExplore, bossNode);
}

function runF5BrazierBlindSpam(
  party: readonly [string, string, string],
  mode: 'J' | 'LKJ',
  relics: readonly string[] = [],
  runs = 5,
  relicSynergyMode = false,
): number {
  let wins = 0;
  for (let i = 0; i < runs; i += 1) {
    let s = enterF5BrazierDirect(20001 + i, party, relics, relicSynergyMode);
    for (let t = 0; t < 40 && s.phase === 'battle'; t += 1) {
      const active = s.party.members[s.party.activeIndex];
      if (active === undefined || active.hp <= 0) {
        const idx = s.party.members.findIndex((m) => m.hp > 0);
        if (idx < 0) break;
        s = step(s, { type: 'switch_active', memberIndex: idx }, CONTENT_PACK);
        continue;
      }
      const actives = active.skillIds.flatMap((id, idx) =>
        (SKILL_BY_ID.get(id)?.trigger ?? 'active') === 'active' ? [idx] : [],
      );
      let next: RunState | null = null;
      if (mode === 'LKJ') {
        for (const k of [...actives].reverse()) {
          const cand = step(s, { type: 'use_skill', skillIndex: k }, CONTENT_PACK);
          if (!cand.lastEvents.some((ev) => ev.type === 'action_ignored')) {
            next = cand;
            break;
          }
        }
      }
      s = next ?? step(s, { type: 'use_skill', skillIndex: actives[0] ?? 0 }, CONTENT_PACK);
    }
    if (s.phase === 'explore') wins += 1;
  }
  return wins;
}

function writeHashValidSave(storage: StorageLike, tampered: RunState): void {
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796101200000,
      stateHash: stateHash(tampered),
      state: tampered,
    }),
  );
}

describe('Floor 5 climax 3-phase boss f5_warden_brazier (ember_brazier) E2E combat loop, Class-1 anti-sponge & Class-5 save validation', () => {
  const brazierBundle = findFloor5WardenBrazierBattle();

  it('1. initializes f5_warden_brazier on Floor 5 (phase: 1, maxPhases: 3, [6500, 3000], metal) with zero stat mutation and omits bossState on Floor 5/4 normal ember_brazier encounters', () => {
    const bossBattle = brazierBundle.state.battle!;
    expect(bossBattle.isBoss).toBe(true);
    expect(bossBattle.bossState).toEqual({
      archetypeId: 'f5_warden_brazier',
      bossUid: bossBattle.enemies[0]!.uid,
      phase: 1,
      maxPhases: 3,
      phaseThresholdsBp: [6500, 3000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    });

    const lead = bossBattle.enemies[0]!;
    expect(lead.speciesId).toBe('ember_brazier');
    expect(lead.element).toBe('metal');
    expect(lead.maxHp).toBe(76);
    expect(lead.hp).toBe(76);
    expect(lead.atk).toBe(12);
    expect(lead.def).toBe(7);
    expect(lead.spd).toBe(8);
    expect(lead.shield).toBe(13);
    expect(lead.powerScaleBp).toBe(6100);

    const escort = bossBattle.enemies[1]!;
    expect(escort.speciesId).toBe('seal_edict');
    expect(escort.element).toBe('earth');
    expect(escort.row).toBe('back');
    expect(escort.maxHp).toBe(60);
    expect(escort.shield).toBe(21);
    expect(escort.powerScaleBp).toBe(5200);

    // Floor 5 normal ember_brazier encounter (enc_f5_brazier_jade) must NOT attach bossState.
    let foundF5Normal = false;
    for (let seed = 1; seed <= 150; seed += 1) {
      const f5 = descendToFloor(seed, 5);
      const normalNode = f5.dungeon.encounters.find(
        (e) => e.tier === 'common' && !e.resolved && e.speciesId === 'ember_brazier',
      );
      if (normalNode !== undefined) {
        const normalBattle = stepIntoEncounter(f5, normalNode);
        expect(normalBattle.battle!.isBoss).toBe(false);
        expect('bossState' in normalBattle.battle!).toBe(false);
        foundF5Normal = true;
        break;
      }
    }
    expect(foundF5Normal).toBe(true);

    // Floor 4 normal ember_brazier encounter (enc_f4_brazier_shrine) must NOT attach bossState.
    let foundF4Normal = false;
    for (let seed = 1; seed <= 150; seed += 1) {
      const f4 = descendToFloor(seed, 4);
      const normalNode = f4.dungeon.encounters.find(
        (e) => e.tier === 'common' && !e.resolved && e.speciesId === 'ember_brazier',
      );
      if (normalNode !== undefined) {
        const normalBattle = stepIntoEncounter(f4, normalNode);
        expect(normalBattle.battle!.isBoss).toBe(false);
        expect('bossState' in normalBattle.battle!).toBe(false);
        foundF4Normal = true;
        break;
      }
    }
    expect(foundF4Normal).toBe(true);
  });

  it('2. telegraphs Phase 1 Metal brazier_cataclysm (pierceShield: false, +56 refresh shield), interrupts via shield_break / Fire counter_element / charge_lock, rejects Water/Wood/min_weakness, and respects shields on unleash', () => {
    // Turn 1: hit escort seal_edict (targetIndex: 1) with neutral Earth seal_etch -> boss untouched -> Turn 1 EOT starts P1 Metal brazier_cataclysm!
    const turn2 = step(
      brazierBundle.state,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    expect(turn2.phase).toBe('battle');
    expect(turn2.battle?.turn).toBe(2);

    const boss = turn2.battle!.enemies[0]!;
    const bossUid = boss.uid;
    expect(boss.element).toBe('metal');
    expect(boss.shield).toBe(56);
    expect(turn2.battle?.bossState?.charge).toEqual({
      ultimateId: 'brazier_cataclysm',
      element: 'metal',
      targetRow: 'all',
      basePower: 220,
      pierceShield: false,
      remainingTurns: 2,
      totalTurns: 2,
      interruptKinds: ['shield_break', 'counter_element', 'charge_lock'],
      backlashDamageBp: 800,
      backlashWeakness: 2,
      backlashVulnerable: 1,
      applyVulnerable: 2,
      applySelfEmber: 1,
    });
    expect(turn2.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_charge_started',
        bossUid,
        ultimateId: 'brazier_cataclysm',
        element: 'metal',
        remainingTurns: 2,
        interruptKinds: ['shield_break', 'counter_element', 'charge_lock'],
      }),
    );
    expect(turn2.battle!.enemyIntents.find((i) => i.actorUid === bossUid)).toEqual({
      actorUid: bossUid,
      skillId: 'brazier_cataclysm',
      targetSide: 'player',
      targetRow: 'all',
      estimatedDamage: 0,
    });

    // 2A. Fire counter_element via uni_cinder_thrust (pierceShield: true -> does NOT break shield, pure counter_element!)
    const byFireCounter = step(
      {
        ...turn2,
        battle: {
          ...turn2.battle!,
          enemies: turn2.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, def: 200 } : e,
          ),
        },
      },
      { type: 'use_skill', skillIndex: 2, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byFireCounter.battle?.bossState?.charge).toBeNull();
    expect(byFireCounter.battle?.bossState?.phase).toBe(1);
    expect(byFireCounter.lastEvents).toContainEqual({
      type: 'boss_charge_interrupted',
      bossUid,
      ultimateId: 'brazier_cataclysm',
      reason: 'counter_element',
      selfDamage: 6, // floor(76 * 800 / 10000)
      weaknessApplied: 2,
      vulnerableApplied: 1,
      phase: 1,
    });

    // 2B. shield_break via neutral Earth seal_etch breaking boss's 20 shield without crossing 65% HP clamp or triggering counter_element!
    const lowShieldP1: RunState = {
      ...turn2,
      battle: {
        ...turn2.battle!,
        enemies: turn2.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, shield: 20, hp: 76 } : e,
        ),
      },
    };
    const byShieldBreak = step(
      lowShieldP1,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byShieldBreak.battle?.bossState?.charge).toBeNull();
    expect(byShieldBreak.lastEvents).toContainEqual({
      type: 'boss_charge_interrupted',
      bossUid,
      ultimateId: 'brazier_cataclysm',
      reason: 'shield_break',
      selfDamage: 6,
      weaknessApplied: 2,
      vulnerableApplied: 1,
      phase: 1,
    });

    // 2C. Switch to echo_well (Water, slot 1) on Turn 2 -> Turn 2 EOT ticks remainingTurns 2 -> 1!
    const wellRelease = step(turn2, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(wellRelease.battle?.bossState?.charge?.remainingTurns).toBe(1);
    expect(
      wellRelease.battle!.enemyIntents.find((i) => i.actorUid === bossUid)?.estimatedDamage,
    ).toBeGreaterThan(0);

    // Water echo_ripple (index 0) does NOT counter Metal in P1 -> P1 brazier_cataclysm unleashes and respects party shields!
    const shieldedWellRelease: RunState = {
      ...wellRelease,
      party: {
        ...wellRelease.party,
        members: wellRelease.party.members.map((m) => ({
          ...m,
          maxHp: 300,
          hp: 300,
          shield: 20,
          statuses: [],
        })),
      },
      battle: {
        ...wellRelease.battle!,
        enemies: wellRelease.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, shield: 60, statuses: [] } : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const byWaterP1 = step(
      shieldedWellRelease,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byWaterP1.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
    expect(byWaterP1.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_ultimate_unleashed',
        bossUid,
        ultimateId: 'brazier_cataclysm',
        element: 'metal',
        phase: 1,
        targetRow: 'all',
        targetsHit: 3,
      }),
    );
    const p1Hits = byWaterP1.lastEvents.filter(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === bossUid &&
        ev.skillId === 'brazier_cataclysm',
    );
    expect(p1Hits).toHaveLength(3);
    for (const hit of p1Hits) {
      if (hit.type === 'attack_resolved') {
        expect(hit.blockedByShield).toBeGreaterThan(0);
      }
    }
    expect(byWaterP1.lastEvents).toContainEqual({
      type: 'status_applied',
      targetUid: bossUid,
      statusId: 'ember',
      stacks: 1,
    });
    for (const member of byWaterP1.party.members) {
      expect(getStatusStacks(member, 'vulnerable')).toBeGreaterThanOrEqual(1);
    }

    // Water uni_night_tide (index 2, charge_lock: 2) interrupts P1 via charge_lock!
    const byChargeLockP1 = step(
      shieldedWellRelease,
      { type: 'use_skill', skillIndex: 2, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byChargeLockP1.battle?.bossState?.charge).toBeNull();
    expect(byChargeLockP1.lastEvents).toContainEqual({
      type: 'boss_charge_interrupted',
      bossUid,
      ultimateId: 'brazier_cataclysm',
      reason: 'charge_lock',
      selfDamage: 6,
      weaknessApplied: 2,
      vulnerableApplied: 1,
      phase: 1,
    });

    // 2D. Wood corrode_spore & zero-damage uni_moss_dew (+2 weakness) do NOT interrupt P1!
    const mossRelease = step(turn2, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    const mossSafeRelease: RunState = {
      ...mossRelease,
      battle: {
        ...mossRelease.battle!,
        enemies: mossRelease.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, shield: 60 } : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const byWoodP1 = step(
      mossSafeRelease,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byWoodP1.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
    expect(byWoodP1.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(true);

    const byWeaknessP1 = step(
      mossSafeRelease,
      { type: 'use_skill', skillIndex: 2, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byWeaknessP1.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
    expect(byWeaknessP1.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(true);
  });

  it('3. clamps massive P1 hit strictly at 65% HP (49, NEVER skips Phase 2), cleanses corrode & echo, hardens DEF +10 & SPD +7, shifts metal -> fire, summons ember_candle @ 5400bp, and upgrades carriedCharge to P2 Fire pierceShield', () => {
    const turn2 = step(
      brazierBundle.state,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    const boss0 = turn2.battle!.enemies[0]!;
    const emberBefore = getStatusStacks(boss0, 'ember');
    expect(boss0.element).toBe('metal');

    // Huge single hit (atk: 500, neutral Earth seal_etch with escort dead so summon room exists & boss doesn't get shield-broken) -> MUST clamp at 49 (Phase 2), NEVER skip to Phase 3 or die!
    const massiveHitSetup: RunState = {
      ...turn2,
      party: {
        ...turn2.party,
        members: turn2.party.members.map((m, idx) =>
          idx === 0 ? { ...m, atk: 500, hp: m.maxHp } : { ...m, hp: m.maxHp },
        ),
      },
      battle: {
        ...turn2.battle!,
        enemies: turn2.battle!.enemies.map((e, idx) =>
          idx === 0
            ? {
                ...e,
                hp: 60,
                shield: 0,
                statuses: [
                  ...e.statuses,
                  { id: 'corrode', stacks: 2, duration: 2 },
                  { id: 'echo', stacks: 3, duration: 2 },
                ],
              }
            : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const p2State = step(
      massiveHitSetup,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(p2State.phase).toBe('battle');
    expect(p2State.battle!.bossState).toMatchObject({
      archetypeId: 'f5_warden_brazier',
      bossUid: boss0.uid,
      phase: 2,
      maxPhases: 3,
      phaseThresholdsBp: [6500, 3000],
      summonCount: 1,
    });

    const p2Boss = p2State.battle!.enemies[0]!;
    expect(p2Boss.hp).toBe(49); // strictly clamped at floor(76 * 6500 / 10000) = 49!
    expect(p2Boss.element).toBe('fire');
    expect(p2Boss.shield).toBe(44); // 40 transition refresh + 4 ember_stoke EOT passive!
    expect(p2Boss.spd).toBe(15); // 8 + 7
    expect(p2Boss.def).toBe(17); // 7 + 10
    expect(getStatusStacks(p2Boss, 'corrode')).toBe(0);
    expect(getStatusStacks(p2Boss, 'echo')).toBe(0);
    expect(getStatusStacks(p2Boss, 'ember')).toBeGreaterThanOrEqual(emberBefore + 1);

    const candle = p2State.battle!.enemies[2]!;
    expect(candle).toMatchObject({
      speciesId: 'ember_candle',
      element: 'fire',
      row: 'back',
      powerScaleBp: 3294,
      maxHp: 28,
    });
    expect(p2State.codex.entries['ember_candle']?.seenCount).toBeGreaterThanOrEqual(1);

    expect(p2State.lastEvents).toContainEqual({
      type: 'boss_phase_changed',
      bossUid: boss0.uid,
      archetypeId: 'f5_warden_brazier',
      fromPhase: 1,
      toPhase: 2,
      shieldGained: 40,
      spdDelta: 7,
    });
    expect(p2State.lastEvents).toContainEqual({
      type: 'boss_element_shifted',
      bossUid: boss0.uid,
      fromElement: 'metal',
      toElement: 'fire',
      phase: 2,
    });
    expect(p2State.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_summoned',
        bossUid: boss0.uid,
        summonedUid: candle.uid,
        speciesId: 'ember_candle',
        row: 'back',
        scaleBp: 3294,
      }),
    );
    expect(
      p2State.lastEvents.some((ev) => ev.type === 'boss_phase_changed' && ev.toPhase === 3),
    ).toBe(false);

    // Carried charge upgraded from P1 Metal -> P2 Fire pierceShield & ticked remainingTurns 2 -> 1 at Turn 2 EOT!
    expect(p2State.battle!.bossState?.charge).toEqual({
      ultimateId: 'brazier_cataclysm',
      element: 'fire',
      targetRow: 'all',
      basePower: 280,
      pierceShield: true,
      remainingTurns: 1,
      totalTurns: 2,
      interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
      interruptMinWeakness: 2,
      backlashDamageBp: 1200,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyVulnerable: 2,
      applySelfEmber: 2,
    });
  });

  it('4. unleashes P2 Fire brazier_cataclysm piercing 35+ shields (blockedByShield === 0) and interrupts P2 via Water counter_element / min_weakness >= 2 / charge_lock while rejecting Fire/Wood/shield_break', () => {
    const turn2 = step(
      brazierBundle.state,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    const p2Release = step(
      {
        ...turn2,
        party: {
          ...turn2.party,
          members: turn2.party.members.map((m, idx) =>
            idx === 0 ? { ...m, atk: 500, hp: m.maxHp } : { ...m, hp: m.maxHp },
          ),
        },
        battle: {
          ...turn2.battle!,
          enemies: turn2.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: 60, shield: 0 } : { ...e, hp: 0, shield: 0 },
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    const bossUid = p2Release.battle!.enemies[0]!.uid;
    expect(p2Release.battle!.bossState?.phase).toBe(2);
    expect(p2Release.battle!.bossState?.charge?.remainingTurns).toBe(1);

    // Clean P2 test harness (high party maxHp=400 so all 3 survive piercing P2 basePower=280 AoE to verify shield intact + vulnerable applied)
    const baseP2Harness: RunState = {
      ...p2Release,
      party: {
        ...p2Release.party,
        members: p2Release.party.members.map((m) => ({
          ...m,
          maxHp: 400,
          hp: 400,
          atk: 6,
          shield: 35,
          charge: 4,
          statuses: [],
        })),
      },
      battle: {
        ...p2Release.battle!,
        enemies: p2Release.battle!.enemies.map((e, idx) =>
          idx === 0
            ? {
                ...e,
                hp: 49,
                def: 40,
                shield: 4,
                weakness: 0,
                statuses: [{ id: 'seal', stacks: 2, duration: 2 }],
              }
            : { ...e, hp: 0, shield: 0 },
        ),
      },
    };

    // 4A. Fire seal_cinnabar (index 1) breaks boss's 4 shield in P2 -> neither Fire nor shield_break interrupts P2 -> Fire brazier_cataclysm unleashes piercing 35+ party shields!
    const hpBefore = baseP2Harness.party.members.map((m) => m.hp);
    const byFireBreakP2 = step(
      baseP2Harness,
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(
      byFireBreakP2.lastEvents.some((ev) => ev.type === 'shield_broken' && ev.targetUid === bossUid),
    ).toBe(true);
    expect(byFireBreakP2.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
    expect(byFireBreakP2.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_ultimate_unleashed',
        bossUid,
        ultimateId: 'brazier_cataclysm',
        element: 'fire',
        phase: 2,
        targetRow: 'all',
        targetsHit: 3,
      }),
    );
    const fireHits = byFireBreakP2.lastEvents.filter(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === bossUid &&
        ev.skillId === 'brazier_cataclysm',
    );
    expect(fireHits).toHaveLength(3);
    for (const hit of fireHits) {
      if (hit.type === 'attack_resolved') {
        expect(hit.blockedByShield).toBe(0);
        expect(hit.damage).toBeGreaterThan(0);
      }
    }
    for (let i = 0; i < 3; i += 1) {
      expect(byFireBreakP2.party.members[i]!.shield).toBeGreaterThanOrEqual(35);
      expect(byFireBreakP2.party.members[i]!.hp).toBeLessThan(hpBefore[i]!);
      expect(getStatusStacks(byFireBreakP2.party.members[i]!, 'vulnerable')).toBeGreaterThanOrEqual(1);
    }
    expect(byFireBreakP2.lastEvents).toContainEqual({
      type: 'status_applied',
      targetUid: bossUid,
      statusId: 'ember',
      stacks: 2,
    });

    // 4B. Wood corrode_spore does NOT interrupt P2 Fire!
    const woodActiveP2: RunState = {
      ...baseP2Harness,
      party: {
        ...baseP2Harness.party,
        activeIndex: 2,
        members: baseP2Harness.party.members.map((m, idx) => ({
          ...m,
          row: idx === 2 ? ('front' as const) : ('back' as const),
        })),
      },
    };
    const byWoodP2 = step(
      woodActiveP2,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byWoodP2.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
    expect(byWoodP2.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(true);

    // 4C. Wood uni_moss_dew (index 2, +2 weakness) interrupts P2 via min_weakness (including 5/5 cap)!
    const byWeakP2 = step(
      woodActiveP2,
      { type: 'use_skill', skillIndex: 2, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byWeakP2.battle?.bossState?.charge).toBeNull();
    expect(byWeakP2.lastEvents).toContainEqual({
      type: 'boss_charge_interrupted',
      bossUid,
      ultimateId: 'brazier_cataclysm',
      reason: 'min_weakness',
      selfDamage: 9, // floor(76 * 1200 / 10000)
      weaknessApplied: 2,
      vulnerableApplied: 2,
      phase: 2,
    });

    const byCappedWeakP2 = step(
      {
        ...woodActiveP2,
        battle: {
          ...woodActiveP2.battle!,
          enemies: woodActiveP2.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, weakness: 5 } : e,
          ),
        },
      },
      { type: 'use_skill', skillIndex: 2, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byCappedWeakP2.battle?.bossState?.charge).toBeNull();
    expect(byCappedWeakP2.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_charge_interrupted',
        bossUid,
        reason: 'min_weakness',
        phase: 2,
      }),
    );

    // 4D. Water echo_ripple (slot 1) interrupts P2 Fire via counter_element!
    const waterActiveP2: RunState = {
      ...baseP2Harness,
      party: {
        ...baseP2Harness.party,
        activeIndex: 1,
        members: baseP2Harness.party.members.map((m, idx) => ({
          ...m,
          row: idx === 1 ? ('front' as const) : ('back' as const),
        })),
      },
    };
    const byWaterP2 = step(
      waterActiveP2,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byWaterP2.battle?.bossState?.charge).toBeNull();
    expect(byWaterP2.lastEvents).toContainEqual({
      type: 'boss_charge_interrupted',
      bossUid,
      ultimateId: 'brazier_cataclysm',
      reason: 'counter_element',
      selfDamage: 9,
      weaknessApplied: 2,
      vulnerableApplied: 2,
      phase: 2,
    });

    // 4E. Pure charge_lock interrupt in P2 via Fire ember_beacon's ember_smoke (non-Water, applies charge_lock: 2)!
    const beaconBundle = findFloor5WardenBrazierBattle({
      starterParty: [{ speciesId: 'ember_beacon' }, { speciesId: 'echo_well' }, { speciesId: 'corrode_moss' }],
    });
    const beaconT2 = step(beaconBundle.state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const beaconP2Lock = step(
      {
        ...beaconT2,
        party: {
          ...beaconT2.party,
          activeIndex: 0,
          members: beaconT2.party.members.map((m, idx) => ({
            ...m,
            row: idx === 0 ? ('front' as const) : ('back' as const),
            charge: 4,
          })),
        },
        battle: {
          ...beaconT2.battle!,
          bossState: {
            ...beaconT2.battle!.bossState!,
            phase: 2,
            charge: {
              ultimateId: 'brazier_cataclysm',
              element: 'fire',
              targetRow: 'all',
              basePower: 280,
              pierceShield: true,
              remainingTurns: 1,
              totalTurns: 2,
              interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
              interruptMinWeakness: 2,
              backlashDamageBp: 1200,
              backlashWeakness: 2,
              backlashVulnerable: 2,
              applyVulnerable: 2,
              applySelfEmber: 2,
            },
          },
          enemies: beaconT2.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, element: 'fire' as const, hp: 49, shield: 40 } : { ...e, hp: 0, shield: 0 },
          ),
        },
      },
      { type: 'use_skill', skillIndex: 1 },
      CONTENT_PACK,
    );
    expect(beaconP2Lock.battle?.bossState?.charge).toBeNull();
    expect(beaconP2Lock.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_charge_interrupted',
        ultimateId: 'brazier_cataclysm',
        reason: 'charge_lock',
        selfDamage: 9,
        phase: 2,
      }),
    );
  });

  it('5. clamps massive P2 hit at 30% HP (22), cleanses echo, shifts fire -> earth (NO P3 summon!), interrupts P3 via Wood/shield_break/charge_lock, completes P3 slay & locks pact until Phase 3', () => {
    const turn2 = step(
      brazierBundle.state,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    const bossUid = turn2.battle!.enemies[0]!.uid;

    // Step 1: P1 -> P2
    const p2State = step(
      {
        ...turn2,
        party: {
          ...turn2.party,
          members: turn2.party.members.map((m, idx) =>
            idx === 0 ? { ...m, atk: 500, hp: m.maxHp } : { ...m, hp: m.maxHp },
          ),
        },
        battle: {
          ...turn2.battle!,
          enemies: turn2.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: 60, shield: 0 } : { ...e, hp: 0, shield: 0 },
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(p2State.battle!.bossState?.phase).toBe(2);
    expect(p2State.battle!.enemies).toHaveLength(3);
    const p2EmberBefore = getStatusStacks(p2State.battle!.enemies[0]!, 'ember');

    // Step 2: Huge hit in P2 -> clamps at 22 (30% HP), cleanses echo, shifts fire -> earth, NO P3 summon!
    const p3State = step(
      {
        ...p2State,
        battle: {
          ...p2State.battle!,
          bossState: {
            ...p2State.battle!.bossState!,
            charge: { ...p2State.battle!.bossState!.charge!, remainingTurns: 2 },
          },
          enemies: p2State.battle!.enemies.map((e, idx) =>
            idx === 0
              ? {
                  ...e,
                  hp: 35,
                  shield: 0,
                  statuses: [...e.statuses, { id: 'echo', stacks: 2, duration: 2 }],
                }
              : { ...e, hp: 0, shield: 0 },
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(p3State.phase).toBe('battle');
    expect(p3State.battle!.enemies).toHaveLength(3); // NO P3 summon!
    expect(p3State.battle!.bossState).toMatchObject({
      archetypeId: 'f5_warden_brazier',
      bossUid,
      phase: 3,
      maxPhases: 3,
      summonCount: 1,
    });
    const p3Boss = p3State.battle!.enemies[0]!;
    expect(p3Boss.hp).toBe(22); // strictly clamped at floor(76 * 3000 / 10000) = 22!
    expect(p3Boss.element).toBe('earth');
    expect(p3Boss.shield).toBe(40); // 36 transition refresh + 4 ember_stoke EOT passive!
    expect(p3Boss.spd).toBe(17); // 15 + 2
    expect(p3Boss.def).toBe(41); // 17 + 24
    expect(p3Boss.skillIds).toEqual(['ember_mound_pack', 'ember_smoke', 'ember_stoke']);
    expect(getStatusStacks(p3Boss, 'echo')).toBe(0);
    // P3 adds +2 ember and caps runaway ember stacking via maxSelfEmber: 5!
    expect(getStatusStacks(p3Boss, 'ember')).toBeGreaterThanOrEqual(Math.min(5, p2EmberBefore + 2));
    expect(getStatusStacks(p3Boss, 'ember')).toBeLessThanOrEqual(5);

    expect(p3State.lastEvents).toContainEqual({
      type: 'boss_phase_changed',
      bossUid,
      archetypeId: 'f5_warden_brazier',
      fromPhase: 2,
      toPhase: 3,
      shieldGained: 36,
      spdDelta: 2,
    });
    expect(p3State.lastEvents).toContainEqual({
      type: 'boss_element_shifted',
      bossUid,
      fromElement: 'fire',
      toElement: 'earth',
      phase: 3,
    });
    expect(p3State.lastEvents.some((ev) => ev.type === 'boss_summoned')).toBe(false);
    expect(p3State.battle!.bossState?.charge).toEqual({
      ultimateId: 'brazier_cataclysm',
      element: 'earth',
      targetRow: 'all',
      basePower: 360,
      pierceShield: true,
      remainingTurns: 1,
      totalTurns: 2,
      interruptKinds: ['counter_element', 'shield_break', 'charge_lock'],
      backlashDamageBp: 300,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyVulnerable: 2,
      applySelfEmber: 2,
    });
    expect('interruptMinWeakness' in p3State.battle!.bossState!.charge!).toBe(false);

    // Step 3: P3 Earth interrupts: Wood corrode_spore interrupts via counter_element!
    const woodActiveP3: RunState = {
      ...p3State,
      party: {
        ...p3State.party,
        activeIndex: 2,
        members: p3State.party.members.map((m, idx) => ({
          ...m,
          row: idx === 2 ? ('front' as const) : ('back' as const),
          atk: 16,
          maxHp: 400,
          hp: 400,
        })),
      },
      battle: {
        ...p3State.battle!,
        enemies: p3State.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: 22, shield: 40 } : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const byWoodP3 = step(
      woodActiveP3,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byWoodP3.battle?.bossState?.charge).toBeNull();
    expect(byWoodP3.lastEvents).toContainEqual({
      type: 'boss_charge_interrupted',
      bossUid,
      ultimateId: 'brazier_cataclysm',
      reason: 'counter_element',
      selfDamage: 2, // floor(76 * 300 / 10000)
      weaknessApplied: 2,
      vulnerableApplied: 2,
      phase: 3,
    });

    // Water echo_ripple does NOT interrupt P3 Earth -> P3 Earth brazier_cataclysm unleashes!
    const waterActiveP3: RunState = {
      ...woodActiveP3,
      party: {
        ...woodActiveP3.party,
        activeIndex: 1,
        members: woodActiveP3.party.members.map((m, idx) => ({
          ...m,
          row: idx === 1 ? ('front' as const) : ('back' as const),
        })),
      },
    };
    const byWaterP3 = step(
      waterActiveP3,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byWaterP3.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
    expect(byWaterP3.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_ultimate_unleashed',
        bossUid,
        ultimateId: 'brazier_cataclysm',
        element: 'earth',
        phase: 3,
        targetRow: 'all',
        targetsHit: 3,
      }),
    );

    // Step 4: Full P3 defeat -> explores Floor 5 with stairsUnlocked: true, finalPhase: 3, outcome: 'slain', relicRewardGranted: false!
    const slainP3 = step(
      {
        ...p3State,
        battle: {
          ...p3State.battle!,
          bossState: { ...p3State.battle!.bossState!, charge: null },
          enemies: p3State.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: 5, shield: 0 } : { ...e, hp: 0, shield: 0 },
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(slainP3.phase).toBe('explore');
    expect(slainP3.dungeon.stairsUnlocked).toBe(true);
    expect(slainP3.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_defeated',
        bossUid,
        archetypeId: 'f5_warden_brazier',
        floor: 5,
        finalPhase: 3,
        outcome: 'slain',
        relicRewardGranted: false,
      }),
    );

    // Step 5: Pact unlocked ONLY in Phase 3! Denied in Phase 1 AND denied in Phase 2 even when hp < 50% (30/76)!
    const pactP1Denied = step(
      {
        ...brazierBundle.state,
        battle: {
          ...brazierBundle.state.battle!,
          enemies: brazierBundle.state.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: 50, shield: 0, weakness: 5, hostility: 0 } : e,
          ),
        },
      },
      { type: 'attempt_pact', targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(pactP1Denied.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'action_ignored',
        inputType: 'attempt_pact',
        reason: 'pact_condition_not_met',
      }),
    );

    const pactP2Denied = step(
      {
        ...p2State,
        battle: {
          ...p2State.battle!,
          bossState: { ...p2State.battle!.bossState!, phase: 2, charge: null },
          enemies: p2State.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: 30, shield: 0, weakness: 5, hostility: 0 } : { ...e, hp: 0, shield: 0 },
          ),
        },
      },
      { type: 'attempt_pact', targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(pactP2Denied.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'action_ignored',
        inputType: 'attempt_pact',
        reason: 'pact_condition_not_met',
      }),
    );

    // P3 pact into 2-unit party recruits canonical metal ember_brazier & emits finalPhase: 3, outcome: 'pacted'!
    const twoUnitBundle = findFloor5WardenBrazierBattle({
      starterParty: [{ speciesId: 'seal_vermilion' }, { speciesId: 'echo_well' }],
    });
    let p3PactedMid: RunState | null = null;
    for (let lane = 1; lane <= 40; lane += 1) {
      const candidate = step(
        {
          ...twoUnitBundle.state,
          rngState: [lane, lane * 3 + 1, lane * 7 + 2, lane * 11 + 3],
          floorHostility: 0,
          battle: {
            ...twoUnitBundle.state.battle!,
            turn: 4,
            bossState: { ...twoUnitBundle.state.battle!.bossState!, phase: 3, charge: null },
            enemies: twoUnitBundle.state.battle!.enemies.map((e, idx) =>
              idx === 0
                ? { ...e, element: 'earth' as const, hp: 20, shield: 0, weakness: 5, hostility: 0 }
                : { ...e, hp: 10, shield: 0 },
            ),
          },
        },
        { type: 'attempt_pact', targetIndex: 0 },
        CONTENT_PACK,
      );
      if (
        candidate.phase === 'battle' &&
        candidate.battle?.bossState?.bossPacted === true &&
        candidate.party.members.length === 3
      ) {
        p3PactedMid = candidate;
        break;
      }
    }
    expect(p3PactedMid).not.toBeNull();
    expect(p3PactedMid!.party.members[2]!.speciesId).toBe('ember_brazier');
    expect(p3PactedMid!.party.members[2]!.element).toBe('metal'); // canonical species element!

    // Finishing remaining escort concludes battle with boss_defeated finalPhase: 3, outcome: 'pacted'!
    const p3PactedWin = step(
      {
        ...p3PactedMid!,
        party: {
          ...p3PactedMid!.party,
          members: p3PactedMid!.party.members.map((m, idx) =>
            idx === 0 ? { ...m, atk: 200 } : m,
          ),
        },
        battle: {
          ...p3PactedMid!.battle!,
          enemies: p3PactedMid!.battle!.enemies.map((e, idx) =>
            idx === 1 ? { ...e, hp: 5, shield: 0 } : e,
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    expect(p3PactedWin.phase).toBe('explore');
    expect(p3PactedWin.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_defeated',
        archetypeId: 'f5_warden_brazier',
        floor: 5,
        finalPhase: 3,
        outcome: 'pacted',
      }),
    );

    // Solo P3 pact concludes immediately with finalPhase: 3, outcome: 'pacted'!
    let p3SoloPactedWin: RunState | null = null;
    for (let lane = 1; lane <= 40; lane += 1) {
      const candidate = step(
        {
          ...p3State,
          rngState: [lane, lane * 5 + 1, lane * 9 + 2, lane * 13 + 3],
          floorHostility: 0,
          battle: {
            ...p3State.battle!,
            bossState: { ...p3State.battle!.bossState!, charge: null },
            enemies: p3State.battle!.enemies.map((e, idx) =>
              idx === 0
                ? { ...e, hp: 20, shield: 0, weakness: 5, hostility: 0 }
                : { ...e, hp: 0, shield: 0 },
            ),
          },
        },
        { type: 'attempt_pact', targetIndex: 0 },
        CONTENT_PACK,
      );
      if (candidate.phase === 'explore') {
        p3SoloPactedWin = candidate;
        break;
      }
    }
    expect(p3SoloPactedWin).not.toBeNull();
    expect(p3SoloPactedWin!.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_defeated',
        archetypeId: 'f5_warden_brazier',
        floor: 5,
        finalPhase: 3,
        outcome: 'pacted',
      }),
    );
  });

  it('6. passes R30/R32/R5 save/load across P1, P2 (+ summon & heal > 49), P3 (+ heal > 22 & pact), victory (+ multi-mode flags), and rejects 35+ hash-valid Class-5 tamper cases', () => {
    const p1Charging = step(
      brazierBundle.state,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    const bossUid = p1Charging.battle!.enemies[0]!.uid;

    // P2 shifted + summoned (Turn 3)
    const p2Shifted = step(
      {
        ...p1Charging,
        party: {
          ...p1Charging.party,
          members: p1Charging.party.members.map((m, idx) =>
            idx === 0 ? { ...m, atk: 500, hp: m.maxHp } : { ...m, hp: m.maxHp },
          ),
        },
        battle: {
          ...p1Charging.battle!,
          enemies: p1Charging.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: 60, shield: 0 } : { ...e, hp: 0, shield: 0 },
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );

    // P2 after ember_kindle self-heal (hp > 49 threshold) MUST still pass save/load!
    const p2KindleHealed = step(
      {
        ...p2Shifted,
        battle: {
          ...p2Shifted.battle!,
          bossState: { ...p2Shifted.battle!.bossState!, charge: null, turnsSinceCharge: 0 },
          enemies: p2Shifted.battle!.enemies.map((e, idx) =>
            idx === 0
              ? { ...e, hp: 49, skillIds: ['ember_kindle'], statuses: [] }
              : { ...e, hp: 0, shield: 0 },
          ),
        },
      },
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(p2KindleHealed.battle!.enemies[0]!.hp).toBeGreaterThan(49);

    // P3 shifted + charging (Turn 4)
    const p3Shifted = step(
      {
        ...p2Shifted,
        battle: {
          ...p2Shifted.battle!,
          bossState: {
            ...p2Shifted.battle!.bossState!,
            charge: { ...p2Shifted.battle!.bossState!.charge!, remainingTurns: 2 },
          },
          enemies: p2Shifted.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: 35, shield: 0 } : { ...e, hp: 0, shield: 0 },
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );

    // P3 uses Earth/Fire phaseSkillIds (ember_mound_pack / ember_smoke / ember_stoke — no self-heal!), so HP stays <= 22 & ember <= 5 and MUST pass save/load!
    const p3PostAction = step(
      {
        ...p3Shifted,
        battle: {
          ...p3Shifted.battle!,
          bossState: { ...p3Shifted.battle!.bossState!, charge: null, turnsSinceCharge: 0 },
          enemies: p3Shifted.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: 22, statuses: [] } : { ...e, hp: 0, shield: 0 },
          ),
        },
      },
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(p3PostAction.battle!.enemies[0]!.hp).toBeLessThanOrEqual(22);
    expect(p3PostAction.battle!.enemies[0]!.skillIds).toEqual([
      'ember_mound_pack',
      'ember_smoke',
      'ember_stoke',
    ]);

    // P3 slain victory (5-floor run)
    const p3SlainVictory = step(
      {
        ...p3Shifted,
        battle: {
          ...p3Shifted.battle!,
          bossState: { ...p3Shifted.battle!.bossState!, charge: null },
          enemies: p3Shifted.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: 5, shield: 0 } : { ...e, hp: 0, shield: 0 },
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );

    // Multi-mode flags (eliteTrialMode + relicSynergyMode + battleRewardMode + altarMode) on terminal 5-floor run!
    const multiModeBundle = findFloor5WardenBrazierBattle({
      maxFloors: 5,
      battleRewardMode: true,
      relicSynergyMode: true,
      altarMode: true,
      eliteTrialMode: true,
    });
    const multiModeWin = step(
      {
        ...multiModeBundle.state,
        party: {
          ...multiModeBundle.state.party,
          members: multiModeBundle.state.party.members.map((m, idx) =>
            idx === 0 ? { ...m, atk: 200 } : m,
          ),
        },
        battle: {
          ...multiModeBundle.state.battle!,
          bossState: { ...multiModeBundle.state.battle!.bossState!, phase: 3, charge: null },
          enemies: multiModeBundle.state.battle!.enemies.map((e, idx) =>
            idx === 0
              ? { ...e, element: 'earth' as const, hp: 5, shield: 0 }
              : { ...e, hp: 0, shield: 0 },
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(multiModeWin.phase).toBe('explore');
    expect(multiModeWin.pendingBattleReward).toBeUndefined();
    expect(multiModeWin.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_defeated',
        archetypeId: 'f5_warden_brazier',
        floor: 5,
        finalPhase: 3,
        outcome: 'slain',
        relicRewardGranted: false,
      }),
    );

    // Legitimate P1 / P2 / P3 boss_ultimate_unleashed snapshots (carrying exact phase 1|2|3 & targetRow: 'all') MUST round-trip cleanly!
    const p1Unleashed = step(
      {
        ...p1Charging,
        party: {
          ...p1Charging.party,
          members: p1Charging.party.members.map((m) => ({ ...m, maxHp: 400, hp: 400, shield: 20 })),
        },
        battle: {
          ...p1Charging.battle!,
          turn: 3,
          bossState: {
            ...p1Charging.battle!.bossState!,
            charge: { ...p1Charging.battle!.bossState!.charge!, remainingTurns: 1 },
          },
          enemies: p1Charging.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, shield: 60 } : { ...e, hp: 0, shield: 0 },
          ),
        },
      },
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(p1Unleashed.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_ultimate_unleashed',
        bossUid,
        ultimateId: 'brazier_cataclysm',
        element: 'metal',
        phase: 1,
        targetRow: 'all',
      }),
    );

    const p2Unleashed = step(
      {
        ...p2Shifted,
        party: {
          ...p2Shifted.party,
          members: p2Shifted.party.members.map((m) => ({ ...m, maxHp: 400, hp: 400, shield: 20 })),
        },
        battle: {
          ...p2Shifted.battle!,
          bossState: {
            ...p2Shifted.battle!.bossState!,
            charge: { ...p2Shifted.battle!.bossState!.charge!, remainingTurns: 1 },
          },
          enemies: p2Shifted.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, shield: 60 } : { ...e, hp: 0, shield: 0 },
          ),
        },
      },
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(p2Unleashed.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_ultimate_unleashed',
        bossUid,
        ultimateId: 'brazier_cataclysm',
        element: 'fire',
        phase: 2,
        targetRow: 'all',
      }),
    );

    const p3Unleashed = step(
      {
        ...p3Shifted,
        party: {
          ...p3Shifted.party,
          members: p3Shifted.party.members.map((m) => ({ ...m, maxHp: 400, hp: 400, shield: 20 })),
        },
        battle: {
          ...p3Shifted.battle!,
          bossState: {
            ...p3Shifted.battle!.bossState!,
            charge: { ...p3Shifted.battle!.bossState!.charge!, remainingTurns: 1 },
          },
          enemies: p3Shifted.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, shield: 60 } : { ...e, hp: 0, shield: 0 },
          ),
        },
      },
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(p3Unleashed.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_ultimate_unleashed',
        bossUid,
        ultimateId: 'brazier_cataclysm',
        element: 'earth',
        phase: 3,
        targetRow: 'all',
      }),
    );

    // All legitimate snapshots MUST round-trip through saveRunState + loadRunSave bit-identically!
    for (const [label, snapshot] of [
      ['p1_turn1', brazierBundle.state],
      ['p1_charging', p1Charging],
      ['p1_unleashed', p1Unleashed],
      ['p2_shifted_summoned', p2Shifted],
      ['p2_unleashed', p2Unleashed],
      ['p2_kindle_healed', p2KindleHealed],
      ['p3_shifted_charging', p3Shifted],
      ['p3_unleashed', p3Unleashed],
      ['p3_post_action', p3PostAction],
      ['p3_slain_victory', p3SlainVictory],
      ['multi_mode_f5_terminal_victory', multiModeWin],
    ] as const) {
      const storage = new MemoryStorage();
      expect(saveRunState(snapshot, storage, () => 1796101200000), label).toEqual({ ok: true });
      const loaded = loadRunSave(storage);
      expect(loaded.status, `${label} load status`).toBe('ok');
      if (loaded.status === 'ok') {
        expect(stateHash(loaded.data.state)).toBe(stateHash(snapshot));
      }
    }

    // Grab a legitimate Floor 5 normal battle & Floor 4 explore state for cross-floor/non-boss tamper checks.
    let f5NormalBattle: RunState | null = null;
    for (let seed = 1; seed <= 150; seed += 1) {
      const f5 = descendToFloor(seed, 5);
      const normalNode = f5.dungeon.encounters.find(
        (e) => e.tier === 'common' && !e.resolved && e.speciesId === 'ember_brazier',
      );
      if (normalNode !== undefined) {
        f5NormalBattle = stepIntoEncounter(f5, normalNode);
        break;
      }
    }
    expect(f5NormalBattle).not.toBeNull();
    const f4Explore = descendToFloor(brazierBundle.seed, 4);

    const { bossState: _stripped, ...p1BattleNoBossState } = p1Charging.battle!;
    void _stripped;

    const tamperCases: ReadonlyArray<{ readonly label: string; readonly state: RunState }> = [
      {
        label: '1. stripped bossState on Floor 5 f5_warden_brazier',
        state: { ...p1Charging, battle: p1BattleNoBossState },
      },
      {
        label: '2. forged bossState on Floor 5 normal enc_f5_brazier_jade',
        state: {
          ...f5NormalBattle!,
          battle: {
            ...f5NormalBattle!.battle!,
            bossState: {
              archetypeId: 'f5_warden_brazier',
              bossUid: f5NormalBattle!.battle!.enemies[0]!.uid,
              phase: 1,
              maxPhases: 3,
              phaseThresholdsBp: [6500, 3000],
              turnsSinceCharge: 0,
              summonCount: 0,
              charge: null,
            },
          },
        },
      },
      {
        label: '3. forged Phase 1 element: fire (must be metal)',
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
        label: '4. forged Phase 1 element: earth (must be metal)',
        state: {
          ...p1Charging,
          battle: {
            ...p1Charging.battle!,
            enemies: p1Charging.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, element: 'earth' as const } : e,
            ),
          },
        },
      },
      {
        label: '5. forged Phase 2 element: metal (must be fire)',
        state: {
          ...p2Shifted,
          battle: {
            ...p2Shifted.battle!,
            enemies: p2Shifted.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, element: 'metal' as const } : e,
            ),
          },
        },
      },
      {
        label: '6. forged Phase 2 element: earth (must be fire)',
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
        label: '7. forged Phase 3 element: fire (must be earth)',
        state: {
          ...p3Shifted,
          battle: {
            ...p3Shifted.battle!,
            enemies: p3Shifted.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, element: 'fire' as const } : e,
            ),
          },
        },
      },
      {
        label: '8. forged Phase 3 element: water (invalid)',
        state: {
          ...p3Shifted,
          battle: {
            ...p3Shifted.battle!,
            enemies: p3Shifted.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, element: 'water' as const } : e,
            ),
          },
        },
      },
      {
        label: '9. forged Phase 1 bossPacted: true (locked until Phase 3)',
        state: {
          ...p1Charging,
          stats: { ...p1Charging.stats, pactsAttempted: 1, pactsSucceeded: 1 },
          codex: {
            ...p1Charging.codex,
            entries: {
              ...p1Charging.codex.entries,
              ember_brazier: {
                speciesId: 'ember_brazier',
                seenCount: 1,
                pactedCount: 1,
                discoveredAffixes: [],
              },
            },
          },
          battle: {
            ...p1Charging.battle!,
            pactAttempts: 1,
            bossState: { ...p1Charging.battle!.bossState!, bossPacted: true, charge: null },
            enemies: p1Charging.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, hp: 0, shield: 0 } : { ...e, row: 'front' as const },
            ),
            enemyIntents: p1Charging.battle!.enemyIntents.filter((i) => i.actorUid !== bossUid),
            pactTargetUid: p1Charging.battle!.enemies[1]!.uid,
          },
        },
      },
      {
        label: '10. forged Phase 2 bossPacted: true (locked until Phase 3)',
        state: {
          ...p2Shifted,
          stats: { ...p2Shifted.stats, pactsAttempted: 1, pactsSucceeded: 1 },
          codex: {
            ...p2Shifted.codex,
            entries: {
              ...p2Shifted.codex.entries,
              ember_brazier: {
                speciesId: 'ember_brazier',
                seenCount: 1,
                pactedCount: 1,
                discoveredAffixes: [],
              },
            },
          },
          battle: {
            ...p2Shifted.battle!,
            pactAttempts: 1,
            bossState: { ...p2Shifted.battle!.bossState!, bossPacted: true, charge: null },
            enemies: p2Shifted.battle!.enemies.map((e, idx) =>
              idx === 0
                ? { ...e, hp: 0, shield: 0 }
                : idx === 2
                  ? { ...e, row: 'front' as const }
                  : e,
            ),
            enemyIntents: p2Shifted.battle!.enemyIntents.filter((i) => i.actorUid !== bossUid),
            pactTargetUid: p2Shifted.battle!.enemies[2]!.uid,
          },
        },
      },
      {
        label: '11. forged Phase 2 boss hp: 0 without bossPacted (cannot be slain in P2)',
        state: {
          ...p2Shifted,
          battle: {
            ...p2Shifted.battle!,
            bossState: { ...p2Shifted.battle!.bossState!, charge: null },
            enemies: p2Shifted.battle!.enemies.map((e, idx) =>
              idx === 0
                ? { ...e, hp: 0, shield: 0 }
                : idx === 2
                  ? { ...e, row: 'front' as const }
                  : e,
            ),
            enemyIntents: p2Shifted.battle!.enemyIntents.filter((i) => i.actorUid !== bossUid),
            pactTargetUid: p2Shifted.battle!.enemies[2]!.uid,
          },
        },
      },
      {
        label: '12. forged Phase 2 boss hp <= 22 (<= 30% clamp while still Phase 2)',
        state: {
          ...p2Shifted,
          battle: {
            ...p2Shifted.battle!,
            enemies: p2Shifted.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, hp: 22 } : e,
            ),
          },
        },
      },
      {
        label: '13. forged Phase 1->3 skip: boss_phase_changed fromPhase: 1 -> toPhase: 3',
        state: {
          ...p3Shifted,
          lastEvents: [
            ...p3Shifted.lastEvents,
            {
              type: 'boss_phase_changed',
              bossUid,
              archetypeId: 'f5_warden_brazier',
              fromPhase: 1,
              toPhase: 3,
              shieldGained: 36,
              spdDelta: 2,
            },
          ],
        },
      },
      {
        label: '14. forged Turn-1 Phase-2 skip (battleTurn === 1 && phase === 2)',
        state: {
          ...brazierBundle.state,
          battle: {
            ...brazierBundle.state.battle!,
            bossState: { ...brazierBundle.state.battle!.bossState!, phase: 2 },
            enemies: brazierBundle.state.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, element: 'fire' as const, hp: 49 } : e,
            ),
          },
        },
      },
      {
        label: '15. forged Turn-1 Phase-3 skip (battleTurn === 1 && phase === 3)',
        state: {
          ...brazierBundle.state,
          battle: {
            ...brazierBundle.state.battle!,
            bossState: { ...brazierBundle.state.battle!.bossState!, phase: 3 },
            enemies: brazierBundle.state.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, element: 'earth' as const, hp: 22 } : e,
            ),
          },
        },
      },
      {
        label: '16. forged Turn-2 Phase-3 skip with Phase-2 HP (hp: 49 > 22 + 8*1)',
        state: {
          ...p1Charging,
          battle: {
            ...p1Charging.battle!,
            bossState: {
              ...p1Charging.battle!.bossState!,
              phase: 3,
              charge: {
                ...p3Shifted.battle!.bossState!.charge!,
                remainingTurns: 2,
              },
            },
            enemies: p1Charging.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, element: 'earth' as const, hp: 49 } : e,
            ),
          },
        },
      },
      {
        label: '17. forged Turn-2 charge deletion on f5_warden_brazier (firstChargeTurn === 1)',
        state: {
          ...p1Charging,
          battle: {
            ...p1Charging.battle!,
            bossState: {
              ...p1Charging.battle!.bossState!,
              charge: null,
              turnsSinceCharge: 1,
            },
          },
        },
      },
      {
        label: '18. forged Phase 2 HP above ember_kindle self-heal upper bound (hp: 76 on Turn 3 > 49 + 16)',
        state: {
          ...p2Shifted,
          battle: {
            ...p2Shifted.battle!,
            enemies: p2Shifted.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, hp: 76 } : e,
            ),
          },
        },
      },
      {
        label: '19. forged boss_defeated finalPhase: 1 outcome: pacted',
        state: {
          ...p3SlainVictory,
          stats: { ...p3SlainVictory.stats, pactsAttempted: 1, pactsSucceeded: 1 },
          lastEvents: p3SlainVictory.lastEvents.map((ev) =>
            ev.type === 'boss_defeated'
              ? { ...ev, finalPhase: 1 as const, outcome: 'pacted' as const }
              : ev,
          ),
        },
      },
      {
        label: '20. forged boss_defeated finalPhase: 2 outcome: pacted (locked until Phase 3)',
        state: {
          ...p3SlainVictory,
          stats: { ...p3SlainVictory.stats, pactsAttempted: 1, pactsSucceeded: 1 },
          lastEvents: p3SlainVictory.lastEvents.map((ev) =>
            ev.type === 'boss_defeated'
              ? { ...ev, finalPhase: 2 as const, outcome: 'pacted' as const }
              : ev,
          ),
        },
      },
      {
        label: '21. forged boss_defeated finalPhase: 1 outcome: slain',
        state: {
          ...p3SlainVictory,
          lastEvents: p3SlainVictory.lastEvents.map((ev) =>
            ev.type === 'boss_defeated' ? { ...ev, finalPhase: 1 as const } : ev,
          ),
        },
      },
      {
        label: '22. forged boss_defeated finalPhase: 2 outcome: slain',
        state: {
          ...p3SlainVictory,
          lastEvents: p3SlainVictory.lastEvents.map((ev) =>
            ev.type === 'boss_defeated' ? { ...ev, finalPhase: 2 as const } : ev,
          ),
        },
      },
      {
        label: '23. forged boss_phase_changed toPhase: 4',
        state: {
          ...p3Shifted,
          lastEvents: [
            ...p3Shifted.lastEvents,
            {
              type: 'boss_phase_changed',
              bossUid,
              archetypeId: 'f5_warden_brazier',
              fromPhase: 3 as unknown as 2,
              toPhase: 4 as unknown as 3,
              shieldGained: 36,
              spdDelta: 2,
            },
          ],
        },
      },
      {
        label: '24. forged boss_phase_changed P2 huge shieldGained (999) / wrong spdDelta',
        state: {
          ...p2Shifted,
          lastEvents: p2Shifted.lastEvents.map((ev) =>
            ev.type === 'boss_phase_changed' ? { ...ev, shieldGained: 999, spdDelta: 9 } : ev,
          ),
        },
      },
      {
        label: '25. forged boss_phase_changed P3 shieldGained above 36 (no fallbackAllShield)',
        state: {
          ...p3Shifted,
          lastEvents: p3Shifted.lastEvents.map((ev) =>
            ev.type === 'boss_phase_changed' ? { ...ev, shieldGained: 46 } : ev,
          ),
        },
      },
      {
        label: '26. forged boss_element_shifted metal -> earth at phase 2',
        state: {
          ...p2Shifted,
          lastEvents: p2Shifted.lastEvents.map((ev) =>
            ev.type === 'boss_element_shifted' ? { ...ev, toElement: 'earth' as const } : ev,
          ),
        },
      },
      {
        label: '27. forged boss_element_shifted phase: 3 while still in Phase 2',
        state: {
          ...p2Shifted,
          lastEvents: [
            ...p2Shifted.lastEvents,
            {
              type: 'boss_element_shifted',
              bossUid,
              fromElement: 'fire',
              toElement: 'earth',
              phase: 3,
            },
          ],
        },
      },
      {
        label: '28. forged summon species corrode_silt in Phase 2',
        state: {
          ...p2Shifted,
          battle: {
            ...p2Shifted.battle!,
            enemies: p2Shifted.battle!.enemies.map((e, idx) =>
              idx === 2 ? { ...e, speciesId: 'corrode_silt', element: 'water' as const, clan: 'corrode' as const } : e,
            ),
          },
          lastEvents: p2Shifted.lastEvents.map((ev) =>
            ev.type === 'boss_summoned' ? { ...ev, speciesId: 'corrode_silt' } : ev,
          ),
        },
      },
      {
        label: '29. forged summon scaleBp 5000 (must match 6800bp -> 4148)',
        state: {
          ...p2Shifted,
          battle: {
            ...p2Shifted.battle!,
            enemies: p2Shifted.battle!.enemies.map((e, idx) =>
              idx === 2 ? { ...e, powerScaleBp: 5000 } : e,
            ),
          },
          lastEvents: p2Shifted.lastEvents.map((ev) =>
            ev.type === 'boss_summoned' ? { ...ev, scaleBp: 5000 } : ev,
          ),
        },
      },
      {
        label: '30. forged phaseThresholdsBp [5000, 2500]',
        state: {
          ...p1Charging,
          battle: {
            ...p1Charging.battle!,
            bossState: {
              ...p1Charging.battle!.bossState!,
              phaseThresholdsBp: [5000, 2500],
            },
          },
        },
      },
      {
        label: '31. forged P3 charge carrying interruptMinWeakness: 2',
        state: {
          ...p3Shifted,
          battle: {
            ...p3Shifted.battle!,
            bossState: {
              ...p3Shifted.battle!.bossState!,
              charge: {
                ...p3Shifted.battle!.bossState!.charge!,
                interruptMinWeakness: 2,
              },
            },
          },
        },
      },
      {
        label: '32. forged P1 boss_charge_interrupted reason: min_weakness (only valid in P2)',
        state: {
          ...p1Charging,
          lastEvents: [
            ...p1Charging.lastEvents,
            {
              type: 'boss_charge_interrupted',
              bossUid,
              ultimateId: 'brazier_cataclysm',
              reason: 'min_weakness',
              selfDamage: 6,
              weaknessApplied: 2,
              vulnerableApplied: 1,
            },
          ],
        },
      },
      {
        label: '33. forged f5_warden_brazier boss_phase_changed on Floor 4 (< minFloor: 5)',
        state: {
          ...f4Explore,
          lastEvents: [
            ...f4Explore.lastEvents,
            {
              type: 'boss_phase_changed',
              bossUid: 'enemy_fake_f4',
              archetypeId: 'f5_warden_brazier',
              fromPhase: 1,
              toPhase: 2,
              shieldGained: 40,
              spdDelta: 2,
            },
          ],
        },
      },
      {
        label: '34. forged boss_ultimate_unleashed phase: 2 while still in Phase 1',
        state: {
          ...p1Unleashed,
          lastEvents: p1Unleashed.lastEvents.map((ev) =>
            ev.type === 'boss_ultimate_unleashed'
              ? { ...ev, phase: 2 as const, element: 'fire' as const }
              : ev,
          ),
        },
      },
      {
        label: '35. forged boss_ultimate_unleashed phase: 2 with mismatched P1 element: metal',
        state: {
          ...p2Unleashed,
          lastEvents: p2Unleashed.lastEvents.map((ev) =>
            ev.type === 'boss_ultimate_unleashed'
              ? { ...ev, phase: 2 as const, element: 'metal' as const }
              : ev,
          ),
        },
      },
      {
        label: '36. forged boss_ultimate_unleashed phase: 3 with mismatched targetRow: back',
        state: {
          ...p3Unleashed,
          lastEvents: p3Unleashed.lastEvents.map((ev) =>
            ev.type === 'boss_ultimate_unleashed'
              ? { ...ev, phase: 3 as const, targetRow: 'back' as const }
              : ev,
          ),
        },
      },
      {
        label: '37. forged boss_ultimate_unleashed phase: 3 while still in Phase 2',
        state: {
          ...p2Unleashed,
          lastEvents: p2Unleashed.lastEvents.map((ev) =>
            ev.type === 'boss_ultimate_unleashed'
              ? { ...ev, phase: 3 as const, element: 'earth' as const }
              : ev,
          ),
        },
      },
      {
        label: '38. forged P1 boss_charge_started carrying P2 interruptKinds (min_weakness invalid for P1 metal)',
        state: {
          ...p1Charging,
          lastEvents: p1Charging.lastEvents.map((ev) =>
            ev.type === 'boss_charge_started'
              ? { ...ev, interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'] as const }
              : ev,
          ),
        },
      },
      {
        label: '39. forged Turn-1 boss_charge_started (cannot fire before Turn 2)',
        state: {
          ...brazierBundle.state,
          lastEvents: [
            {
              type: 'boss_charge_started',
              bossUid,
              ultimateId: 'brazier_cataclysm',
              element: 'metal',
              remainingTurns: 2,
              shieldGained: 43,
              interruptKinds: ['shield_break', 'counter_element', 'charge_lock'],
            },
          ],
        },
      },
      {
        label: '40. forged boss_charge_interrupted selfDamage above P1 backlash cap (999)',
        state: {
          ...p1Charging,
          lastEvents: [
            ...p1Charging.lastEvents,
            {
              type: 'boss_charge_interrupted',
              bossUid,
              ultimateId: 'brazier_cataclysm',
              reason: 'counter_element',
              selfDamage: 999,
              weaknessApplied: 2,
              vulnerableApplied: 1,
              phase: 1,
            },
          ],
        },
      },
      {
        label: '41. forged Phase 2 DEF reverted to Phase 1 value (7 < minSpawnDef + 10)',
        state: {
          ...p2Shifted,
          battle: {
            ...p2Shifted.battle!,
            enemies: p2Shifted.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, def: 7 } : e,
            ),
          },
        },
      },
      {
        label: '42. forged Phase 3 DEF reverted to Phase 2 value (17 < minSpawnDef + 28)',
        state: {
          ...p3Shifted,
          battle: {
            ...p3Shifted.battle!,
            enemies: p3Shifted.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, def: 17 } : e,
            ),
          },
        },
      },
    ];

    for (const tc of tamperCases) {
      const storage = new MemoryStorage();
      writeHashValidSave(storage, tc.state);
      const res = loadRunSave(storage);
      expect(res.status, `Tamper case MUST be rejected: ${tc.label}`).toBe('corrupted');
    }
  });

  it('7. [Class-1 Anti-HP-Sponge Proof] defeats all 0-relic starter reorderings and non-counter [J]/LKJ brute-force teams under default & relicSynergyMode', () => {
    const starterPermutations: ReadonlyArray<readonly [string, string, string]> = [
      ['echo_eave', 'corrode_moss', 'ember_candle'],
      ['echo_eave', 'ember_candle', 'corrode_moss'],
      ['corrode_moss', 'echo_eave', 'ember_candle'],
      ['corrode_moss', 'ember_candle', 'echo_eave'],
      ['ember_candle', 'echo_eave', 'corrode_moss'],
      ['ember_candle', 'corrode_moss', 'echo_eave'],
    ];
    for (const perm of starterPermutations) {
      expect(
        runF5BrazierBlindSpam(perm, 'J', [], 5),
        `0-relic starter ${perm.join('/')} pure J spam must fail`,
      ).toBe(0);
      expect(
        runF5BrazierBlindSpam(perm, 'LKJ', [], 5),
        `0-relic starter ${perm.join('/')} LKJ spam must fail`,
      ).toBe(0);
    }

    // Non-counter mono-element & mixed pure [J] / [L->K->J] spam MUST NOT brute-force f5_warden_brazier!
    expect(runF5BrazierBlindSpam(['echo_knell', 'echo_cymbal', 'echo_eave'], 'J', [], 5)).toBe(0);
    expect(runF5BrazierBlindSpam(['echo_knell', 'echo_cymbal', 'echo_eave'], 'LKJ', [], 5)).toBe(0);
    expect(runF5BrazierBlindSpam(['echo_well', 'corrode_silt', 'echo_tide'], 'J', [], 5)).toBe(0);
    expect(runF5BrazierBlindSpam(['echo_well', 'corrode_silt', 'echo_tide'], 'LKJ', [], 5)).toBe(0);
    expect(runF5BrazierBlindSpam(['seal_stele', 'seal_jade', 'seal_edict'], 'J', [], 5)).toBe(0);
    expect(runF5BrazierBlindSpam(['seal_stele', 'seal_jade', 'seal_edict'], 'LKJ', [], 5)).toBe(0);
    expect(runF5BrazierBlindSpam(['corrode_moss', 'corrode_thorn', 'ember_shrine'], 'J', [], 5)).toBe(0);
    expect(runF5BrazierBlindSpam(['corrode_moss', 'corrode_thorn', 'ember_shrine'], 'LKJ', [], 5)).toBe(0);
    expect(runF5BrazierBlindSpam(['echo_string', 'corrode_soot', 'ember_lamp'], 'J', [], 5)).toBe(0);
    expect(runF5BrazierBlindSpam(['echo_string', 'ember_phosphor', 'echo_knell'], 'J', [], 5)).toBe(0);

    // Typical Floor 5 3-relic party blind [J] & [L->K->J] spam fails under both synergy off & on!
    const typicalRelics = ['relic_watch_buckler', 'relic_jade_pendant', 'relic_night_oil_lamp'] as const;
    expect(runF5BrazierBlindSpam(['seal_edict', 'corrode_rust', 'ember_phosphor'], 'J', typicalRelics, 5, false)).toBe(0);
    expect(runF5BrazierBlindSpam(['seal_edict', 'corrode_rust', 'ember_phosphor'], 'LKJ', typicalRelics, 5, false)).toBe(0);
    expect(runF5BrazierBlindSpam(['seal_edict', 'corrode_rust', 'ember_phosphor'], 'LKJ', typicalRelics, 5, true)).toBe(0);

    // R7 #1 high-DPS / pierceShield blind [L->K->J] spam bypasses also lose 0% under P2/P3 DEF hardening!
    const twoRelics = ['relic_watch_buckler', 'relic_jade_pendant'] as const;
    expect(runF5BrazierBlindSpam(['ember_phosphor', 'corrode_abyss', 'echo_well'], 'LKJ', [], 5, false)).toBe(0);
    expect(runF5BrazierBlindSpam(['ember_phosphor', 'corrode_abyss', 'echo_well'], 'LKJ', [], 5, true)).toBe(0);
    expect(runF5BrazierBlindSpam(['ember_kiln', 'ember_phosphor', 'echo_eave'], 'LKJ', twoRelics, 5, false)).toBe(0);
    expect(runF5BrazierBlindSpam(['corrode_fume', 'ember_candle', 'seal_vermilion'], 'LKJ', twoRelics, 5, false)).toBe(0);
  });

  it('8. replays a complete 3-phase f5_warden_brazier encounter (P1 -> P2 -> P3 -> victory) with bit-identical stateHash at every step', () => {
    const playFullFight = (): {
      readonly hashes: readonly string[];
      readonly phasesSeen: readonly number[];
      readonly finalPhase: RunState['phase'];
      readonly lastEvents: RunState['lastEvents'];
    } => {
      const init = findFloor5WardenBrazierBattle({
        starterParty: [
          { speciesId: 'seal_vermilion' },
          { speciesId: 'echo_well' },
          { speciesId: 'corrode_thorn' },
        ],
        startingRelicIds: ['relic_cinder_flint', 'relic_watch_buckler', 'relic_night_oil_lamp'],
      });
      let state = init.state;
      const hashes: string[] = [stateHash(state)];
      const phasesSeen = new Set<number>([state.battle!.bossState!.phase]);

      let lastSwitched = false;
      for (let i = 0; i < 40 && state.phase === 'battle'; i += 1) {
        const battle = state.battle!;
        const active = state.party.members[state.party.activeIndex];
        let input: Input;
        if (active === undefined || active.hp <= 0) {
          const nextAlive = state.party.members.findIndex((m) => m.hp > 0);
          input = { type: 'switch_active', memberIndex: nextAlive };
        } else {
          const livingEnemies = battle.enemies.flatMap((e, idx) => (e.hp > 0 ? [idx] : []));
          const candidates: Input[] = [];
          active.skillIds.forEach((skId, skillIndex) => {
            const def = SKILL_BY_ID.get(skId);
            if ((def?.trigger ?? 'active') !== 'active') return;
            if (def === undefined || def.target === 'enemy_active') {
              for (const targetIndex of livingEnemies) {
                candidates.push({ type: 'use_skill', skillIndex, targetIndex });
              }
            } else {
              candidates.push({ type: 'use_skill', skillIndex });
            }
          });
          if (!lastSwitched) {
            state.party.members.forEach((m, memberIndex) => {
              if (memberIndex !== state.party.activeIndex && m.hp > 0) {
                candidates.push({ type: 'switch_active', memberIndex });
              }
            });
          }

          let bestInput: Input = candidates[0] ?? { type: 'use_skill', skillIndex: 0, targetIndex: 0 };
          let bestScore = -Infinity;
          const charging = battle.bossState?.charge ?? null;
          for (const cand of candidates) {
            const prev = step(state, cand, CONTENT_PACK);
            if (prev.lastEvents.some((ev) => ev.type === 'action_ignored')) continue;
            let score = prev.phase === 'gameover' ? -10000 : prev.phase !== 'battle' ? 5000 : 0;
            for (const ev of prev.lastEvents) {
              if (ev.type === 'boss_charge_interrupted') score += 2500;
              else if (ev.type === 'boss_phase_changed') score += 800;
              else if (ev.type === 'boss_ultimate_unleashed') score -= 1500;
            }
            if (cand.type === 'switch_active' && charging !== null && charging.remainingTurns >= 2 && prev.phase === 'battle') {
              const nextUnit = prev.party.members[prev.party.activeIndex];
              if (nextUnit !== undefined && nextUnit.hp > 0) {
                const nextLiving = (prev.battle?.enemies ?? []).flatMap((e, idx) => (e.hp > 0 ? [idx] : []));
                const canInt = nextUnit.skillIds.some((skId, skillIndex) => {
                  const def = SKILL_BY_ID.get(skId);
                  if ((def?.trigger ?? 'active') !== 'active') return false;
                  const nextInputs: Input[] =
                    def === undefined || def.target === 'enemy_active'
                      ? nextLiving.map((targetIndex) => ({ type: 'use_skill', skillIndex, targetIndex }))
                      : [{ type: 'use_skill', skillIndex }];
                  return nextInputs.some((ni) =>
                    step(prev, ni, CONTENT_PACK).lastEvents.some((ev) => ev.type === 'boss_charge_interrupted'),
                  );
                });
                if (canInt) score += 1500;
              }
            }
            const afterEnemies = prev.battle?.enemies ?? [];
            for (const e of battle.enemies) {
              if (e.hp <= 0) continue;
              const ne = afterEnemies.find((x) => x.uid === e.uid);
              score += Math.max(0, e.hp - (ne?.hp ?? 0)) * 10 + Math.max(0, e.shield - (ne?.shield ?? 0)) * 8;
              if ((ne?.hp ?? 0) <= 0) score += 250;
            }
            state.party.members.forEach((m, idx) => {
              const nhp = prev.party.members[idx]?.hp ?? 0;
              score -= Math.max(0, m.hp - nhp) * 2;
              score += Math.max(0, nhp - m.hp) * 3;
              if (m.hp > 0 && nhp <= 0) score -= 600;
            });
            if (cand.type === 'switch_active') score -= 15;
            if (score > bestScore) {
              bestScore = score;
              bestInput = cand;
            }
          }
          input = bestInput;
        }
        lastSwitched = input.type === 'switch_active';
        state = step(state, input, CONTENT_PACK);
        hashes.push(stateHash(state));
        if (state.battle?.bossState !== undefined) {
          phasesSeen.add(state.battle.bossState.phase);
        }
        for (const ev of state.lastEvents) {
          if (ev.type === 'boss_phase_changed') {
            phasesSeen.add(ev.toPhase);
          } else if (ev.type === 'boss_defeated') {
            phasesSeen.add(ev.finalPhase);
          }
        }
      }

      return {
        hashes,
        phasesSeen: [...phasesSeen].sort((a, b) => a - b),
        finalPhase: state.phase,
        lastEvents: state.lastEvents,
      };
    };

    const runA = playFullFight();
    const runB = playFullFight();

    expect(runA.finalPhase).toBe('explore');
    expect(runA.phasesSeen).toEqual([1, 2, 3]);
    expect(runA.hashes).toEqual(runB.hashes);
    expect(runA.lastEvents).toEqual(runB.lastEvents);
    expect(runA.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_defeated',
        archetypeId: 'f5_warden_brazier',
        floor: 5,
        finalPhase: 3,
        outcome: 'slain',
      }),
    );
  });
});
