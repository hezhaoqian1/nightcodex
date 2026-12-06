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
import { runBossBenchmark } from '../tools/balance/boss-bench';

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
  { speciesId: 'echo_well' },
  { speciesId: 'seal_stele' },
  { speciesId: 'corrode_rust' },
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

function findFloor5AbyssFumeBattle(options?: {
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
      (e) => e.tier === 'boss' && !e.resolved && e.speciesId === 'corrode_fume',
    );
    if (bossNode !== undefined) {
      return { seed, explore: f5, bossNode, state: stepIntoEncounter(f5, bossNode) };
    }
  }
  throw new Error('Could not find Floor 5 corrode_fume Guardian Boss seed within scan bound');
}

function enterF5AbyssFumeDirect(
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
  const bossNode: EncounterNode = { ...rawBoss, speciesId: 'corrode_fume' };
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

function runF5AbyssFumeBlindSpam(
  party: readonly [string, string, string],
  mode: 'J' | 'LKJ',
  relics: readonly string[] = [],
  runs = 5,
  relicSynergyMode = false,
): number {
  let wins = 0;
  for (let i = 0; i < runs; i += 1) {
    let s = enterF5AbyssFumeDirect(20001 + i, party, relics, relicSynergyMode);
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

describe('Floor 5 climax 3-phase boss f5_abyss_fume (corrode_fume) E2E combat loop, Class-1 anti-sponge & Class-5 save validation', () => {
  const fumeBundle = findFloor5AbyssFumeBattle();

  it('1. initializes f5_abyss_fume on Floor 5 (phase: 1, maxPhases: 3, [6500, 3000], fire) with zero stat mutation and omits bossState on F5 normal/elite & F4 corrode_fume encounters (while F3 keeps f3_fume)', () => {
    const bossBattle = fumeBundle.state.battle!;
    expect(bossBattle.isBoss).toBe(true);
    expect(bossBattle.bossState).toEqual({
      archetypeId: 'f5_abyss_fume',
      bossUid: bossBattle.enemies[0]!.uid,
      phase: 1,
      maxPhases: 3,
      phaseThresholdsBp: [6500, 3000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: null,
    });

    const lead = bossBattle.enemies[0]!;
    expect(lead.speciesId).toBe('corrode_fume');
    expect(lead.element).toBe('fire');
    expect(lead.maxHp).toBe(59);
    expect(lead.hp).toBe(59);
    expect(lead.atk).toBe(13);
    expect(lead.def).toBe(6);
    expect(lead.spd).toBe(16);
    expect(lead.shield).toBe(6);
    expect(lead.powerScaleBp).toBe(6100);
    expect(lead.skillIds).toEqual(['corrode_haze', 'corrode_sulfur', 'corrode_seep']);

    const escort = bossBattle.enemies[1]!;
    expect(escort.speciesId).toBe('corrode_abyss');
    expect(escort.element).toBe('water');
    expect(escort.row).toBe('back');
    expect(escort.maxHp).toBe(52);
    expect(escort.atk).toBe(9);
    expect(escort.def).toBe(6);
    expect(escort.spd).toBe(15);
    expect(escort.shield).toBe(7);
    expect(escort.powerScaleBp).toBe(5200);

    // Floor 5 normal & non-boss elite corrode_fume encounters must NOT attach bossState!
    let foundF5Normal = false;
    let foundF5Elite = false;
    for (let seed = 1; seed <= 150 && (!foundF5Normal || !foundF5Elite); seed += 1) {
      const f5 = descendToFloor(seed, 5);
      if (!foundF5Normal) {
        const normalNode = f5.dungeon.encounters.find(
          (e) => e.tier === 'common' && !e.resolved && e.speciesId === 'corrode_fume',
        );
        if (normalNode !== undefined) {
          const normalBattle = stepIntoEncounter(f5, normalNode);
          expect(normalBattle.battle!.isBoss).toBe(false);
          expect('bossState' in normalBattle.battle!).toBe(false);
          foundF5Normal = true;
        }
      }
      if (!foundF5Elite) {
        const eliteNode = f5.dungeon.encounters.find(
          (e) => e.tier === 'elite' && !e.resolved && e.speciesId === 'corrode_fume',
        );
        if (eliteNode !== undefined) {
          const eliteBattle = stepIntoEncounter(f5, eliteNode);
          expect(eliteBattle.battle!.isBoss).toBe(false);
          expect('bossState' in eliteBattle.battle!).toBe(false);
          foundF5Elite = true;
        }
      }
    }
    expect(foundF5Normal).toBe(true);
    expect(foundF5Elite).toBe(true);

    // Floor 3 boss corrode_fume MUST still attach f3_fume (NEVER f5_abyss_fume)!
    let foundF3Fume = false;
    for (let seed = 1; seed <= 150; seed += 1) {
      const f3 = descendToFloor(seed, 3);
      const f3Boss = f3.dungeon.encounters.find(
        (e) => e.tier === 'boss' && !e.resolved && e.speciesId === 'corrode_fume',
      );
      if (f3Boss !== undefined) {
        const f3Battle = stepIntoEncounter(f3, f3Boss);
        expect(f3Battle.battle!.bossState?.archetypeId).toBe('f3_fume');
        foundF3Fume = true;
        break;
      }
    }
    expect(foundF3Fume).toBe(true);
  });

  it('2. telegraphs Phase 1 Fire back-row abyss_fume_cataclysm (pierceShield: false, refresh shield 42), interrupts via clear_adds / Water counter_element / charge_lock, rejects Earth/shield_break/min_weakness, and snipes back row respecting shields on unleash', () => {
    // Turn 1: echo_well casts echo_lullaby (index 1, zero dmg) -> boss untouched -> Turn 1 EOT starts P1 Fire back-row abyss_fume_cataclysm!
    const turn2 = step(fumeBundle.state, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    expect(turn2.phase).toBe('battle');
    expect(turn2.battle?.turn).toBe(2);

    const boss = turn2.battle!.enemies[0]!;
    const bossUid = boss.uid;
    expect(boss.element).toBe('fire');
    expect(boss.shield).toBe(48);
    expect(turn2.battle?.bossState?.charge).toEqual({
      ultimateId: 'abyss_fume_cataclysm',
      element: 'fire',
      targetRow: 'back',
      basePower: 260,
      pierceShield: false,
      remainingTurns: 2,
      totalTurns: 2,
      interruptKinds: ['clear_adds', 'counter_element', 'charge_lock'],
      backlashDamageBp: 1000,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyCorrode: 2,
      applyVulnerable: 2,
    });
    expect(turn2.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_charge_started',
        bossUid,
        ultimateId: 'abyss_fume_cataclysm',
        element: 'fire',
        remainingTurns: 2,
        interruptKinds: ['clear_adds', 'counter_element', 'charge_lock'],
      }),
    );
    expect(turn2.battle!.enemyIntents.find((i) => i.actorUid === bossUid)).toEqual({
      actorUid: bossUid,
      skillId: 'abyss_fume_cataclysm',
      targetSide: 'player',
      targetRow: 'back',
      estimatedDamage: 0,
    });

    // 2A. Water counter_element via echo_ripple (index 0, boss stays above 38 HP & keeps shield!)
    const byWaterCounter = step(
      {
        ...turn2,
        battle: {
          ...turn2.battle!,
          enemies: turn2.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, shield: 60 } : e,
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byWaterCounter.battle?.bossState?.charge).toBeNull();
    expect(byWaterCounter.battle?.bossState?.phase).toBe(1);
    expect(byWaterCounter.lastEvents).toContainEqual({
      type: 'boss_charge_interrupted',
      bossUid,
      ultimateId: 'abyss_fume_cataclysm',
      reason: 'counter_element',
      selfDamage: 5, // floor(59 * 1000 / 10000)
      weaknessApplied: 2,
      vulnerableApplied: 2,
      phase: 1,
    });

    // 2B. clear_adds via killing back-row corrode_abyss with neutral Earth seal_etch (index 0 on seal_stele, slot 1)
    const steleRelease = step(turn2, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(steleRelease.battle?.bossState?.charge?.remainingTurns).toBe(1);
    expect(
      steleRelease.battle!.enemyIntents.find((i) => i.actorUid === bossUid)?.estimatedDamage,
    ).toBeGreaterThan(0);

    const byClearAdds = step(
      {
        ...steleRelease,
        battle: {
          ...steleRelease.battle!,
          enemies: steleRelease.battle!.enemies.map((e, idx) =>
            idx === 1 ? { ...e, hp: 5, shield: 0 } : e,
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    expect(byClearAdds.battle?.bossState?.charge).toBeNull();
    expect(byClearAdds.lastEvents).toContainEqual({
      type: 'boss_charge_interrupted',
      bossUid,
      ultimateId: 'abyss_fume_cataclysm',
      reason: 'clear_adds',
      selfDamage: 5,
      weaknessApplied: 2,
      vulnerableApplied: 2,
      phase: 1,
    });

    // 2C. Pure charge_lock via Metal seal_script's seal_shackle (non-Water, does NOT kill escort)
    const scriptBundle = findFloor5AbyssFumeBattle({
      starterParty: [{ speciesId: 'seal_script' }, { speciesId: 'echo_well' }, { speciesId: 'corrode_moss' }],
    });
    const scriptT2 = step(scriptBundle.state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const byChargeLockP1 = step(
      {
        ...scriptT2,
        party: {
          ...scriptT2.party,
          activeIndex: 0,
          members: scriptT2.party.members.map((m, idx) => ({
            ...m,
            row: idx === 0 ? ('front' as const) : ('back' as const),
            charge: 2,
          })),
        },
        battle: {
          ...scriptT2.battle!,
          bossState: {
            ...scriptT2.battle!.bossState!,
            charge: { ...scriptT2.battle!.bossState!.charge!, remainingTurns: 1 },
          },
        },
      },
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byChargeLockP1.battle?.bossState?.charge).toBeNull();
    expect(byChargeLockP1.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_charge_interrupted',
        ultimateId: 'abyss_fume_cataclysm',
        reason: 'charge_lock',
        selfDamage: 5,
        phase: 1,
      }),
    );

    // 2D. Earth seal_etch breaking boss shield does NOT interrupt P1 -> Fire abyss_fume_cataclysm snipes back row respecting shields!
    const shieldedSteleRelease: RunState = {
      ...steleRelease,
      party: {
        ...steleRelease.party,
        members: steleRelease.party.members.map((m) => ({
          ...m,
          maxHp: 300,
          hp: 300,
          shield: 20,
          statuses: [],
        })),
      },
      battle: {
        ...steleRelease.battle!,
        enemies: steleRelease.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, shield: 4, hp: 59, statuses: [] } : { ...e, hp: 52, shield: 7 },
        ),
      },
    };
    const byEarthBreakP1 = step(
      shieldedSteleRelease,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(
      byEarthBreakP1.lastEvents.some((ev) => ev.type === 'shield_broken' && ev.targetUid === bossUid),
    ).toBe(true);
    expect(byEarthBreakP1.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
    expect(byEarthBreakP1.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_ultimate_unleashed',
        bossUid,
        ultimateId: 'abyss_fume_cataclysm',
        element: 'fire',
        phase: 1,
        targetRow: 'back',
        targetsHit: 1,
      }),
    );
    const p1Hits = byEarthBreakP1.lastEvents.filter(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === bossUid &&
        ev.skillId === 'abyss_fume_cataclysm',
    );
    expect(p1Hits).toHaveLength(1);
    if (p1Hits[0]?.type === 'attack_resolved') {
      expect(p1Hits[0].targetUid).toBe(shieldedSteleRelease.party.members[0]!.uid);
      expect(p1Hits[0].blockedByShield).toBeGreaterThan(0);
    }
    expect(getStatusStacks(byEarthBreakP1.party.members[0]!, 'corrode')).toBeGreaterThanOrEqual(2);
    expect(getStatusStacks(byEarthBreakP1.party.members[0]!, 'vulnerable')).toBeGreaterThanOrEqual(1);
  });

  it('3. clamps massive P1 hit strictly at 65% HP (38, NEVER skips Phase 2), cleanses corrode & echo, hardens DEF +8 & SPD +2, shifts fire -> water, swaps to zero-CD Water Corrode phaseSkillIds, summons corrode_moss @ 3600bp, and upgrades carriedCharge to P2 Water all-row', () => {
    const turn2 = step(fumeBundle.state, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    const boss0 = turn2.battle!.enemies[0]!;
    expect(boss0.element).toBe('fire');

    // Huge neutral Earth seal_etch hit (switch to seal_stele activeIndex 1 with atk: 500) -> clamps at 38 (Phase 2), NEVER skips to Phase 3 or dies!
    const massiveHitSetup: RunState = {
      ...turn2,
      party: {
        ...turn2.party,
        activeIndex: 1,
        members: turn2.party.members.map((m, idx) => ({
          ...m,
          row: idx === 1 ? ('front' as const) : ('back' as const),
          atk: idx === 1 ? 500 : m.atk,
          hp: m.maxHp,
        })),
      },
      battle: {
        ...turn2.battle!,
        enemies: turn2.battle!.enemies.map((e, idx) =>
          idx === 0
            ? {
                ...e,
                hp: 50,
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
      archetypeId: 'f5_abyss_fume',
      bossUid: boss0.uid,
      phase: 2,
      maxPhases: 3,
      phaseThresholdsBp: [6500, 3000],
      summonCount: 1,
    });

    const p2Boss = p2State.battle!.enemies[0]!;
    expect(p2Boss.hp).toBe(38); // strictly clamped at floor(59 * 6500 / 10000) = 38
    expect(p2Boss.element).toBe('water');
    expect(p2Boss.shield).toBe(28);
    expect(p2Boss.spd).toBe(18); // 16 + 2
    expect(p2Boss.def).toBe(18); // 6 + 12
    expect(p2Boss.skillIds).toEqual(['corrode_spout', 'seal_frost_mark', 'corrode_miasma']);
    for (const skId of p2Boss.skillIds) {
      const def = SKILL_BY_ID.get(skId)!;
      expect(def.element).toBe('water');
      expect((def.effects ?? []).some((eff) => eff.kind === 'heal')).toBe(false);
    }
    expect(getStatusStacks(p2Boss, 'corrode')).toBe(0);
    expect(getStatusStacks(p2Boss, 'echo')).toBe(0);

    const moss = p2State.battle!.enemies[2]!;
    expect(moss).toMatchObject({
      speciesId: 'corrode_moss',
      element: 'wood',
      row: 'back',
      powerScaleBp: 2928,
      maxHp: 25,
    });
    expect(p2State.codex.entries['corrode_moss']?.seenCount).toBeGreaterThanOrEqual(1);

    expect(p2State.lastEvents).toContainEqual({
      type: 'boss_phase_changed',
      bossUid: boss0.uid,
      archetypeId: 'f5_abyss_fume',
      fromPhase: 1,
      toPhase: 2,
      shieldGained: 28,
      spdDelta: 2,
    });
    expect(p2State.lastEvents).toContainEqual({
      type: 'boss_element_shifted',
      bossUid: boss0.uid,
      fromElement: 'fire',
      toElement: 'water',
      phase: 2,
    });
    expect(p2State.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_summoned',
        bossUid: boss0.uid,
        summonedUid: moss.uid,
        speciesId: 'corrode_moss',
        row: 'back',
        scaleBp: 2928,
      }),
    );
    expect(
      p2State.lastEvents.some((ev) => ev.type === 'boss_phase_changed' && ev.toPhase === 3),
    ).toBe(false);

    // Carried charge upgraded from P1 Fire (back) -> P2 Water (all) & ticked remainingTurns 2 -> 1 at Turn 2 EOT!
    expect(p2State.battle!.bossState?.charge).toEqual({
      ultimateId: 'abyss_fume_cataclysm',
      element: 'water',
      targetRow: 'all',
      basePower: 480,
      pierceShield: false,
      remainingTurns: 1,
      totalTurns: 2,
      interruptKinds: ['counter_element', 'shield_break', 'charge_lock'],
      backlashDamageBp: 1200,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyCorrode: 2,
      applyWeakness: 1,
    });
  });

  it('4. unleashes P2 Water all-row abyss_fume_cataclysm respecting shields and interrupts P2 via Earth counter_element / shield_break / charge_lock while rejecting Water/clear_adds/min_weakness', () => {
    const turn2 = step(fumeBundle.state, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    const p2Release = step(
      {
        ...turn2,
        party: {
          ...turn2.party,
          activeIndex: 1,
          members: turn2.party.members.map((m, idx) => ({
            ...m,
            row: idx === 1 ? ('front' as const) : ('back' as const),
            atk: idx === 1 ? 500 : m.atk,
            hp: m.maxHp,
          })),
        },
        battle: {
          ...turn2.battle!,
          enemies: turn2.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: 50, shield: 0 } : { ...e, hp: 0, shield: 0 },
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    const bossUid = p2Release.battle!.enemies[0]!.uid;
    expect(p2Release.battle!.bossState?.phase).toBe(2);
    expect(p2Release.battle!.bossState?.charge?.remainingTurns).toBe(1);

    const baseP2Harness: RunState = {
      ...p2Release,
      party: {
        ...p2Release.party,
        members: p2Release.party.members.map((m) => ({
          ...m,
          maxHp: 400,
          hp: 400,
          atk: 12,
          shield: 20,
          charge: 4,
          statuses: [],
        })),
      },
      battle: {
        ...p2Release.battle!,
        enemies: p2Release.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: 38, def: 24, shield: 42, weakness: 0, statuses: [] } : { ...e, hp: 0, shield: 0 },
        ),
      },
    };

    // 4A. Water echo_ripple (slot 0) does NOT break 42 shield or counter Water -> P2 Water all-row unleashes respecting shields!
    const waterActiveP2: RunState = {
      ...baseP2Harness,
      party: {
        ...baseP2Harness.party,
        activeIndex: 0,
        members: baseP2Harness.party.members.map((m, idx) => ({
          ...m,
          row: idx === 0 ? ('front' as const) : ('back' as const),
        })),
      },
    };
    const byWaterP2 = step(
      waterActiveP2,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byWaterP2.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
    expect(byWaterP2.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_ultimate_unleashed',
        bossUid,
        ultimateId: 'abyss_fume_cataclysm',
        element: 'water',
        phase: 2,
        targetRow: 'all',
        targetsHit: 3,
      }),
    );
    const p2Hits = byWaterP2.lastEvents.filter(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === bossUid &&
        ev.skillId === 'abyss_fume_cataclysm',
    );
    expect(p2Hits).toHaveLength(3);
    for (const hit of p2Hits) {
      if (hit.type === 'attack_resolved') {
        expect(hit.blockedByShield).toBeGreaterThan(0);
      }
    }

    // 4B. Earth seal_etch (slot 1, seal_stele) interrupts P2 Water via counter_element despite intact shield!
    const byEarthP2 = step(
      baseP2Harness,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byEarthP2.battle?.bossState?.charge).toBeNull();
    expect(byEarthP2.battle!.enemies[0]!.shield).toBeGreaterThan(0);
    expect(byEarthP2.lastEvents).toContainEqual({
      type: 'boss_charge_interrupted',
      bossUid,
      ultimateId: 'abyss_fume_cataclysm',
      reason: 'counter_element',
      selfDamage: 7,
      weaknessApplied: 2,
      vulnerableApplied: 2,
      phase: 2,
    });

    // 4C. Metal corrode_rend (slot 2, corrode_rust index 0) breaks 14 shield without crossing 30% clamp -> interrupts P2 via shield_break!
    const rustActiveP2: RunState = {
      ...baseP2Harness,
      party: {
        ...baseP2Harness.party,
        activeIndex: 2,
        members: baseP2Harness.party.members.map((m, idx) => ({
          ...m,
          row: idx === 2 ? ('front' as const) : ('back' as const),
        })),
      },
      battle: {
        ...baseP2Harness.battle!,
        enemies: baseP2Harness.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, shield: 14, hp: 38 } : e,
        ),
      },
    };
    const byShieldBreakP2 = step(
      rustActiveP2,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byShieldBreakP2.battle?.bossState?.charge).toBeNull();
    expect(byShieldBreakP2.lastEvents).toContainEqual({
      type: 'boss_charge_interrupted',
      bossUid,
      ultimateId: 'abyss_fume_cataclysm',
      reason: 'shield_break',
      selfDamage: 7,
      weaknessApplied: 2,
      vulnerableApplied: 2,
      phase: 2,
    });

    // 4D. Water uni_night_tide (slot 0, echo_well index 2) interrupts P2 via charge_lock!
    const byChargeLockP2 = step(
      waterActiveP2,
      { type: 'use_skill', skillIndex: 2, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byChargeLockP2.battle?.bossState?.charge).toBeNull();
    expect(byChargeLockP2.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_charge_interrupted',
        bossUid,
        ultimateId: 'abyss_fume_cataclysm',
        reason: 'charge_lock',
        selfDamage: 7,
        phase: 2,
      }),
    );
  });

  it('5. clamps massive P2 hit at 30% HP (17), cleanses echo, shifts water -> wood, swaps to Wood Corrode skills (NO P3 summon!), unleashes pierceShield P3 Wood, interrupts P3 via Metal/shield_break/charge_lock, completes P3 slay & locks pact until Phase 3', () => {
    const turn2 = step(fumeBundle.state, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    const bossUid = turn2.battle!.enemies[0]!.uid;

    // P1 -> P2
    const p2State = step(
      {
        ...turn2,
        party: {
          ...turn2.party,
          activeIndex: 1,
          members: turn2.party.members.map((m, idx) => ({
            ...m,
            row: idx === 1 ? ('front' as const) : ('back' as const),
            atk: idx === 1 ? 500 : m.atk,
            hp: m.maxHp,
          })),
        },
        battle: {
          ...turn2.battle!,
          enemies: turn2.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: 50, shield: 0 } : { ...e, hp: 0, shield: 0 },
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(p2State.battle!.bossState?.phase).toBe(2);
    expect(p2State.battle!.enemies).toHaveLength(3);

    // P2 -> P3: massive non-echo Metal corrode_rend hit (slot 2) clamps at 17 (30% HP), cleanses echo, shifts water -> wood, NO P3 summon!
    const p3State = step(
      {
        ...p2State,
        party: {
          ...p2State.party,
          activeIndex: 2,
          members: p2State.party.members.map((m, idx) => ({
            ...m,
            row: idx === 2 ? ('front' as const) : ('back' as const),
            atk: idx === 2 ? 500 : m.atk,
            hp: m.maxHp,
          })),
        },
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
                  hp: 25,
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
      archetypeId: 'f5_abyss_fume',
      bossUid,
      phase: 3,
      maxPhases: 3,
      summonCount: 1,
    });
    const p3Boss = p3State.battle!.enemies[0]!;
    expect(p3Boss.hp).toBe(17); // strictly clamped at floor(59 * 3000 / 10000) = 17
    expect(p3Boss.element).toBe('wood');
    expect(p3Boss.shield).toBe(28);
    expect(p3Boss.spd).toBe(20); // 18 + 2
    expect(p3Boss.def).toBe(26); // 18 + 8
    expect(p3Boss.skillIds).toEqual(['corrode_briar', 'corrode_gall', 'corrode_bloom']);
    for (const skId of p3Boss.skillIds) {
      const def = SKILL_BY_ID.get(skId)!;
      expect(def.element).toBe('wood');
      expect((def.effects ?? []).some((eff) => eff.kind === 'heal')).toBe(false);
    }
    expect(getStatusStacks(p3Boss, 'echo')).toBe(0);

    expect(p3State.lastEvents).toContainEqual({
      type: 'boss_phase_changed',
      bossUid,
      archetypeId: 'f5_abyss_fume',
      fromPhase: 2,
      toPhase: 3,
      shieldGained: 28,
      spdDelta: 2,
    });
    expect(p3State.lastEvents).toContainEqual({
      type: 'boss_element_shifted',
      bossUid,
      fromElement: 'water',
      toElement: 'wood',
      phase: 3,
    });
    expect(p3State.lastEvents.some((ev) => ev.type === 'boss_summoned')).toBe(false);
    expect(p3State.battle!.bossState?.charge).toEqual({
      ultimateId: 'abyss_fume_cataclysm',
      element: 'wood',
      targetRow: 'all',
      basePower: 440,
      pierceShield: true,
      remainingTurns: 1,
      totalTurns: 2,
      interruptKinds: ['counter_element', 'shield_break'],
      backlashDamageBp: 1400,
      backlashWeakness: 2,
      backlashVulnerable: 2,
      applyCorrode: 3,
      applyVulnerable: 2,
    });

    // P3 Harness for interrupts & pierceShield unleash
    const p3Harness: RunState = {
      ...p3State,
      party: {
        ...p3State.party,
        members: p3State.party.members.map((m) => ({
          ...m,
          maxHp: 400,
          hp: 400,
          atk: 16,
          shield: 35,
          charge: 4,
          statuses: [],
        })),
      },
      battle: {
        ...p3State.battle!,
        enemies: p3State.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: 17, shield: 80, weakness: 0, statuses: [] } : { ...e, hp: 0, shield: 0 },
        ),
      },
    };

    // 5A. Metal corrode_rend (slot 2, corrode_rust) interrupts P3 Wood via counter_element!
    const metalActiveP3: RunState = {
      ...p3Harness,
      party: {
        ...p3Harness.party,
        activeIndex: 2,
        members: p3Harness.party.members.map((m, idx) => ({
          ...m,
          row: idx === 2 ? ('front' as const) : ('back' as const),
        })),
      },
    };
    const byMetalP3 = step(
      metalActiveP3,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byMetalP3.battle?.bossState?.charge).toBeNull();
    expect(byMetalP3.lastEvents).toContainEqual({
      type: 'boss_charge_interrupted',
      bossUid,
      ultimateId: 'abyss_fume_cataclysm',
      reason: 'counter_element',
      selfDamage: 8, // floor(59 * 1400 / 10000)
      weaknessApplied: 2,
      vulnerableApplied: 2,
      phase: 3,
    });

    // 5B. Non-counter Earth seal_etch (slot 1) NOT breaking 68 shield does NOT interrupt P3 -> P3 Wood pierces 35+ party shields (blockedByShield === 0)!
    const earthNoBreakP3: RunState = {
      ...p3Harness,
      party: {
        ...p3Harness.party,
        activeIndex: 1,
        members: p3Harness.party.members.map((m, idx) => ({
          ...m,
          row: idx === 1 ? ('front' as const) : ('back' as const),
        })),
      },
    };
    const byEarthNoBreakP3 = step(
      earthNoBreakP3,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byEarthNoBreakP3.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
    expect(byEarthNoBreakP3.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_ultimate_unleashed',
        bossUid,
        ultimateId: 'abyss_fume_cataclysm',
        element: 'wood',
        phase: 3,
        targetRow: 'all',
        targetsHit: 3,
      }),
    );
    const p3Hits = byEarthNoBreakP3.lastEvents.filter(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === bossUid &&
        ev.skillId === 'abyss_fume_cataclysm',
    );
    expect(p3Hits).toHaveLength(3);
    for (const hit of p3Hits) {
      if (hit.type === 'attack_resolved') {
        expect(hit.blockedByShield).toBe(0);
        expect(hit.damage).toBeGreaterThan(0);
      }
    }
    for (const member of byEarthNoBreakP3.party.members) {
      // P3 pierceShield bypassed all 35 shield (blockedByShield === 0); only EOT corrode tick reduces shield slightly.
      expect(member.shield).toBeGreaterThanOrEqual(25);
      expect(getStatusStacks(member, 'corrode')).toBeGreaterThanOrEqual(2);
    }

    // 5C. Breaking P3 shield interrupts via shield_break (7 dmg backlash), while min_weakness alone does NOT interrupt P3!
    const earthBreakP3: RunState = {
      ...earthNoBreakP3,
      battle: {
        ...earthNoBreakP3.battle!,
        enemies: earthNoBreakP3.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: 17, shield: 8 } : e,
        ),
      },
    };
    const byShieldBreakP3 = step(
      earthBreakP3,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byShieldBreakP3.battle?.bossState?.charge ?? null).toBeNull();
    expect(byShieldBreakP3.lastEvents).toContainEqual(
      expect.objectContaining({
        type: 'boss_charge_interrupted',
        ultimateId: 'abyss_fume_cataclysm',
        reason: 'shield_break',
        selfDamage: 8,
        phase: 3,
      }),
    );

    // Reject min_weakness AND charge_lock on P3 (corrode_moss uni_moss_dew +2 weakness & Water uni_night_tide charge_lock without breaking 80 shield do NOT interrupt P3!)
    const waterChargeLockP3: RunState = {
      ...p3Harness,
      party: {
        ...p3Harness.party,
        activeIndex: 0,
        members: p3Harness.party.members.map((m, idx) => ({
          ...m,
          row: idx === 0 ? ('front' as const) : ('back' as const),
        })),
      },
    };
    const byChargeLockP3 = step(
      waterChargeLockP3,
      { type: 'use_skill', skillIndex: 2, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(byChargeLockP3.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
    const mossBundle = findFloor5AbyssFumeBattle({
      starterParty: [{ speciesId: 'corrode_moss' }, { speciesId: 'echo_well' }, { speciesId: 'corrode_rust' }],
    });
    const mossT2 = step(mossBundle.state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const mossP3Base: RunState = {
      ...mossT2,
      party: {
        ...mossT2.party,
        activeIndex: 0,
        members: mossT2.party.members.map((m, idx) => ({
          ...m,
          row: idx === 0 ? ('front' as const) : ('back' as const),
          maxHp: 300,
          hp: 300,
        })),
      },
      battle: {
        ...mossT2.battle!,
        bossState: {
          ...mossT2.battle!.bossState!,
          phase: 3,
          summonCount: 1,
          charge: p3State.battle!.bossState!.charge,
        },
        enemies: mossT2.battle!.enemies.map((e, idx) =>
          idx === 0
            ? {
                ...e,
                element: 'wood' as const,
                hp: 17,
                shield: 80,
                def: 26,
                spd: 20,
                skillIds: ['corrode_briar', 'corrode_gall', 'corrode_bloom'],
                weakness: 0,
              }
            : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const byWeakP3 = step(mossP3Base, { type: 'use_skill', skillIndex: 2, targetIndex: 0 }, CONTENT_PACK);
    expect(byWeakP3.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);

    // 5D. Full P3 defeat -> explores Floor 5 with stairsUnlocked: true, finalPhase: 3, outcome: 'slain', relicRewardGranted: false!
    const slainP3 = step(
      {
        ...p3State,
        battle: {
          ...p3State.battle!,
          bossState: { ...p3State.battle!.bossState!, charge: null },
          enemies: p3State.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: 3, shield: 0 } : { ...e, hp: 0, shield: 0 },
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
        archetypeId: 'f5_abyss_fume',
        floor: 5,
        finalPhase: 3,
        outcome: 'slain',
        relicRewardGranted: false,
      }),
    );

    // 5E. Boss Pact locked in Phase 1 & Phase 2 even with weakness >= 2, unlocked in Phase 3 restoring canonical Fire corrode_fume!
    const pactP1Denied = step(
      {
        ...fumeBundle.state,
        battle: {
          ...fumeBundle.state.battle!,
          enemies: fumeBundle.state.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: 40, shield: 0, weakness: 5, hostility: 0 } : e,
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
            idx === 0 ? { ...e, hp: 20, shield: 0, weakness: 5, hostility: 0 } : { ...e, hp: 0, shield: 0 },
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

    // P3 pact into 2-unit party recruits canonical Fire corrode_fume & concludes with finalPhase: 3, outcome: 'pacted'!
    const twoUnitBundle = findFloor5AbyssFumeBattle({
      starterParty: [{ speciesId: 'echo_well' }, { speciesId: 'corrode_rust' }],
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
                ? {
                    ...e,
                    element: 'wood' as const,
                    skillIds: ['corrode_briar', 'corrode_gall', 'corrode_bloom'],
                    hp: 15,
                    shield: 0,
                    weakness: 5,
                    hostility: 0,
                  }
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
    expect(p3PactedMid!.party.members[2]!.speciesId).toBe('corrode_fume');
    expect(p3PactedMid!.party.members[2]!.element).toBe('fire'); // canonical species Fire element!
    expect(p3PactedMid!.party.members[2]!.skillIds).toEqual([
      'corrode_haze',
      'corrode_sulfur',
      'corrode_seep',
    ]);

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
        archetypeId: 'f5_abyss_fume',
        floor: 5,
        finalPhase: 3,
        outcome: 'pacted',
      }),
    );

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
                ? { ...e, hp: 15, shield: 0, weakness: 5, hostility: 0 }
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
        archetypeId: 'f5_abyss_fume',
        floor: 5,
        finalPhase: 3,
        outcome: 'pacted',
      }),
    );
  });

  it('6. passes R30/R32/R5/R9 save/load bit-identically across P1, P2, P3, victory & multi-mode flags, and rejects 42+ hash-valid Class-5 tamper cases', () => {
    const p1Charging = step(fumeBundle.state, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    const bossUid = p1Charging.battle!.enemies[0]!.uid;

    const p2Shifted = step(
      {
        ...p1Charging,
        party: {
          ...p1Charging.party,
          activeIndex: 1,
          members: p1Charging.party.members.map((m, idx) => ({
            ...m,
            row: idx === 1 ? ('front' as const) : ('back' as const),
            atk: idx === 1 ? 500 : m.atk,
            hp: m.maxHp,
          })),
        },
        battle: {
          ...p1Charging.battle!,
          enemies: p1Charging.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: 50, shield: 0 } : { ...e, hp: 0, shield: 0 },
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );

    const p3Shifted = step(
      {
        ...p2Shifted,
        party: {
          ...p2Shifted.party,
          activeIndex: 2,
          members: p2Shifted.party.members.map((m, idx) => ({
            ...m,
            row: idx === 2 ? ('front' as const) : ('back' as const),
            atk: idx === 2 ? 500 : m.atk,
            hp: m.maxHp,
          })),
        },
        battle: {
          ...p2Shifted.battle!,
          bossState: {
            ...p2Shifted.battle!.bossState!,
            charge: { ...p2Shifted.battle!.bossState!.charge!, remainingTurns: 2 },
          },
          enemies: p2Shifted.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: 25, shield: 0 } : { ...e, hp: 0, shield: 0 },
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );

    const p3PostAction = step(
      {
        ...p3Shifted,
        battle: {
          ...p3Shifted.battle!,
          bossState: { ...p3Shifted.battle!.bossState!, charge: null, turnsSinceCharge: 0 },
          enemies: p3Shifted.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: 17, statuses: [] } : { ...e, hp: 0, shield: 0 },
          ),
        },
      },
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(p3PostAction.battle!.enemies[0]!.hp).toBeLessThanOrEqual(17);

    // P3 fresh charge (rem=2, shield >= 88)
    let p3FreshCharge = p3PostAction;
    for (let i = 0; i < 4 && p3FreshCharge.battle?.bossState?.charge === null; i += 1) {
      p3FreshCharge = step(
        p3FreshCharge,
        { type: 'switch_active', memberIndex: p3FreshCharge.party.activeIndex === 0 ? 1 : 0 },
        CONTENT_PACK,
      );
    }
    expect(p3FreshCharge.battle!.bossState!.charge?.remainingTurns).toBe(2);
    expect(p3FreshCharge.battle!.enemies[0]!.shield).toBeGreaterThanOrEqual(80);

    const p3SlainVictory = step(
      {
        ...p3Shifted,
        battle: {
          ...p3Shifted.battle!,
          bossState: { ...p3Shifted.battle!.bossState!, charge: null },
          enemies: p3Shifted.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: 3, shield: 0 } : { ...e, hp: 0, shield: 0 },
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );

    const multiModeBundle = findFloor5AbyssFumeBattle({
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
              ? { ...e, element: 'wood' as const, hp: 3, shield: 0 }
              : { ...e, hp: 0, shield: 0 },
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(multiModeWin.phase).toBe('explore');
    expect(multiModeWin.pendingBattleReward).toBeUndefined();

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
      { type: 'switch_active', memberIndex: 0 },
      CONTENT_PACK,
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

    for (const [label, snapshot] of [
      ['p1_turn1', fumeBundle.state],
      ['p1_charging', p1Charging],
      ['p1_unleashed', p1Unleashed],
      ['p2_shifted_summoned', p2Shifted],
      ['p2_unleashed', p2Unleashed],
      ['p3_shifted_charging', p3Shifted],
      ['p3_unleashed', p3Unleashed],
      ['p3_post_action', p3PostAction],
      ['p3_fresh_charge', p3FreshCharge],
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

    let f5NormalBattle: RunState | null = null;
    let f5EliteBattle: RunState | null = null;
    for (let seed = 1; seed <= 150 && (f5NormalBattle === null || f5EliteBattle === null); seed += 1) {
      const f5 = descendToFloor(seed, 5);
      if (f5NormalBattle === null) {
        const normalNode = f5.dungeon.encounters.find(
          (e) => e.tier === 'common' && !e.resolved && e.speciesId === 'corrode_fume',
        );
        if (normalNode !== undefined) f5NormalBattle = stepIntoEncounter(f5, normalNode);
      }
      if (f5EliteBattle === null) {
        const eliteNode = f5.dungeon.encounters.find(
          (e) => e.tier === 'elite' && !e.resolved && e.speciesId === 'corrode_fume',
        );
        if (eliteNode !== undefined) f5EliteBattle = stepIntoEncounter(f5, eliteNode);
      }
    }
    expect(f5NormalBattle).not.toBeNull();
    expect(f5EliteBattle).not.toBeNull();
    const f4Explore = descendToFloor(fumeBundle.seed, 4);

    const { bossState: _stripped, ...p1BattleNoBossState } = p1Charging.battle!;
    void _stripped;

    const tamperCases: ReadonlyArray<{ readonly label: string; readonly state: RunState }> = [
      {
        label: '1. stripped bossState on Floor 5 f5_abyss_fume',
        state: { ...p1Charging, battle: p1BattleNoBossState },
      },
      {
        label: '2. forged bossState on Floor 5 normal corrode_fume',
        state: {
          ...f5NormalBattle!,
          battle: {
            ...f5NormalBattle!.battle!,
            bossState: {
              archetypeId: 'f5_abyss_fume',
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
        label: '3. forged bossState on Floor 5 non-boss elite corrode_fume',
        state: {
          ...f5EliteBattle!,
          battle: {
            ...f5EliteBattle!.battle!,
            bossState: {
              archetypeId: 'f5_abyss_fume',
              bossUid: f5EliteBattle!.battle!.enemies[0]!.uid,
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
        label: '4. forged Phase 1 element: water (must be fire)',
        state: {
          ...p1Charging,
          battle: {
            ...p1Charging.battle!,
            enemies: p1Charging.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, element: 'water' as const } : e,
            ),
          },
        },
      },
      {
        label: '5. forged Phase 1 element: wood (must be fire)',
        state: {
          ...p1Charging,
          battle: {
            ...p1Charging.battle!,
            enemies: p1Charging.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, element: 'wood' as const } : e,
            ),
          },
        },
      },
      {
        label: '6. forged Phase 2 element: fire (must be water)',
        state: {
          ...p2Shifted,
          battle: {
            ...p2Shifted.battle!,
            enemies: p2Shifted.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, element: 'fire' as const } : e,
            ),
          },
        },
      },
      {
        label: '7. forged Phase 2 element: wood (must be water)',
        state: {
          ...p2Shifted,
          battle: {
            ...p2Shifted.battle!,
            enemies: p2Shifted.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, element: 'wood' as const } : e,
            ),
          },
        },
      },
      {
        label: '8. forged Phase 3 element: water (must be wood)',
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
        label: '9. forged Phase 3 element: metal (invalid)',
        state: {
          ...p3Shifted,
          battle: {
            ...p3Shifted.battle!,
            enemies: p3Shifted.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, element: 'metal' as const } : e,
            ),
          },
        },
      },
      {
        label: '10. forged Phase 2 skillIds reverted to P1 Fire skills',
        state: {
          ...p2Shifted,
          battle: {
            ...p2Shifted.battle!,
            enemies: p2Shifted.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, skillIds: ['corrode_haze', 'corrode_sulfur', 'corrode_seep'] } : e,
            ),
          },
        },
      },
      {
        label: '11. forged Phase 3 skillIds reverted to P2 Water skills',
        state: {
          ...p3Shifted,
          battle: {
            ...p3Shifted.battle!,
            enemies: p3Shifted.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, skillIds: ['corrode_spout', 'seal_frost_mark', 'corrode_miasma'] } : e,
            ),
          },
        },
      },
      {
        label: '12. forged Phase 1 bossPacted: true (locked until Phase 3)',
        state: {
          ...p1Charging,
          stats: { ...p1Charging.stats, pactsAttempted: 1, pactsSucceeded: 1 },
          codex: {
            ...p1Charging.codex,
            entries: {
              ...p1Charging.codex.entries,
              corrode_fume: {
                speciesId: 'corrode_fume',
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
        label: '13. forged Phase 2 bossPacted: true (locked until Phase 3)',
        state: {
          ...p2Shifted,
          stats: { ...p2Shifted.stats, pactsAttempted: 1, pactsSucceeded: 1 },
          codex: {
            ...p2Shifted.codex,
            entries: {
              ...p2Shifted.codex.entries,
              corrode_fume: {
                speciesId: 'corrode_fume',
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
        label: '14. forged Phase 2 boss hp: 0 without bossPacted',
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
        label: '15. forged Phase 2 boss hp <= 17 (<= 30% clamp while still Phase 2)',
        state: {
          ...p2Shifted,
          battle: {
            ...p2Shifted.battle!,
            enemies: p2Shifted.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, hp: 17 } : e,
            ),
          },
        },
      },
      {
        label: '16. forged Phase 2 boss hp > 38 (no self-heal in f5_abyss_fume!)',
        state: {
          ...p2Shifted,
          battle: {
            ...p2Shifted.battle!,
            enemies: p2Shifted.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, hp: 39 } : e,
            ),
          },
        },
      },
      {
        label: '17. forged Phase 3 boss hp > 17 (no self-heal in f5_abyss_fume!)',
        state: {
          ...p3Shifted,
          battle: {
            ...p3Shifted.battle!,
            enemies: p3Shifted.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, hp: 18 } : e,
            ),
          },
        },
      },
      {
        label: '18. forged Phase 1->3 skip event',
        state: {
          ...p3Shifted,
          lastEvents: [
            ...p3Shifted.lastEvents,
            {
              type: 'boss_phase_changed',
              bossUid,
              archetypeId: 'f5_abyss_fume',
              fromPhase: 1,
              toPhase: 3,
              shieldGained: 44,
              spdDelta: 2,
            },
          ],
        },
      },
      {
        label: '19. forged Turn-1 Phase-2 skip (battleTurn === 1 && phase === 2)',
        state: {
          ...fumeBundle.state,
          battle: {
            ...fumeBundle.state.battle!,
            bossState: { ...fumeBundle.state.battle!.bossState!, phase: 2 },
            enemies: fumeBundle.state.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, element: 'water' as const, hp: 38 } : e,
            ),
          },
        },
      },
      {
        label: '20. forged Turn-1 Phase-3 skip (battleTurn === 1 && phase === 3)',
        state: {
          ...fumeBundle.state,
          battle: {
            ...fumeBundle.state.battle!,
            bossState: { ...fumeBundle.state.battle!.bossState!, phase: 3 },
            enemies: fumeBundle.state.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, element: 'wood' as const, hp: 17 } : e,
            ),
          },
        },
      },
      {
        label: '21. forged Turn-2 Phase-3 skip with Phase-2 HP',
        state: {
          ...p1Charging,
          battle: {
            ...p1Charging.battle!,
            bossState: {
              ...p1Charging.battle!.bossState!,
              phase: 3,
              charge: { ...p3Shifted.battle!.bossState!.charge!, remainingTurns: 2 },
            },
            enemies: p1Charging.battle!.enemies.map((e, idx) =>
              idx === 0
                ? {
                    ...e,
                    element: 'wood' as const,
                    skillIds: ['corrode_briar', 'corrode_gall', 'corrode_bloom'],
                    hp: 38,
                  }
                : e,
            ),
          },
        },
      },
      {
        label: '22. forged Turn-2 charge deletion (firstChargeTurn === 1)',
        state: {
          ...p1Charging,
          battle: {
            ...p1Charging.battle!,
            bossState: { ...p1Charging.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
          },
        },
      },
      {
        label: '23. forged P2 shield_break-interruptible charge with boss shield === 0 (R9 Vector A)',
        state: {
          ...p2Shifted,
          battle: {
            ...p2Shifted.battle!,
            enemies: p2Shifted.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, shield: 0 } : e,
            ),
          },
        },
      },
      {
        label: '24. forged P3 fresh boss_charge_started carrying P1 Fire event (R9 Vector B)',
        state: {
          ...p3FreshCharge,
          lastEvents: p3FreshCharge.lastEvents.map((ev) =>
            ev.type === 'boss_charge_started'
              ? {
                  ...ev,
                  element: 'fire' as const,
                  interruptKinds: ['clear_adds', 'counter_element', 'charge_lock'] as const,
                }
              : ev,
          ),
        },
      },
      {
        label: '25. forged P3 fresh boss_charge_started carrying P2 Water event (R9 Vector B)',
        state: {
          ...p3FreshCharge,
          lastEvents: p3FreshCharge.lastEvents.map((ev) =>
            ev.type === 'boss_charge_started'
              ? {
                  ...ev,
                  element: 'water' as const,
                  interruptKinds: ['counter_element', 'shield_break', 'charge_lock'] as const,
                }
              : ev,
          ),
        },
      },
      {
        label: '26. forged boss_defeated finalPhase: 1 outcome: pacted',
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
        label: '27. forged boss_defeated finalPhase: 2 outcome: pacted',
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
        label: '28. forged boss_defeated finalPhase: 1 outcome: slain',
        state: {
          ...p3SlainVictory,
          lastEvents: p3SlainVictory.lastEvents.map((ev) =>
            ev.type === 'boss_defeated' ? { ...ev, finalPhase: 1 as const } : ev,
          ),
        },
      },
      {
        label: '29. forged boss_defeated finalPhase: 2 outcome: slain',
        state: {
          ...p3SlainVictory,
          lastEvents: p3SlainVictory.lastEvents.map((ev) =>
            ev.type === 'boss_defeated' ? { ...ev, finalPhase: 2 as const } : ev,
          ),
        },
      },
      {
        label: '30. forged boss_phase_changed toPhase: 4',
        state: {
          ...p3Shifted,
          lastEvents: [
            ...p3Shifted.lastEvents,
            {
              type: 'boss_phase_changed',
              bossUid,
              archetypeId: 'f5_abyss_fume',
              fromPhase: 3 as unknown as 2,
              toPhase: 4 as unknown as 3,
              shieldGained: 44,
              spdDelta: 2,
            },
          ],
        },
      },
      {
        label: '31. forged boss_phase_changed P2 huge shieldGained (999) / wrong spdDelta',
        state: {
          ...p2Shifted,
          lastEvents: p2Shifted.lastEvents.map((ev) =>
            ev.type === 'boss_phase_changed' ? { ...ev, shieldGained: 999, spdDelta: 9 } : ev,
          ),
        },
      },
      {
        label: '32. forged boss_phase_changed P3 shieldGained above 44 (no fallbackAllShield)',
        state: {
          ...p3Shifted,
          lastEvents: p3Shifted.lastEvents.map((ev) =>
            ev.type === 'boss_phase_changed' ? { ...ev, shieldGained: 54 } : ev,
          ),
        },
      },
      {
        label: '33. forged boss_element_shifted fire -> wood at phase 2',
        state: {
          ...p2Shifted,
          lastEvents: p2Shifted.lastEvents.map((ev) =>
            ev.type === 'boss_element_shifted' ? { ...ev, toElement: 'wood' as const } : ev,
          ),
        },
      },
      {
        label: '34. forged boss_element_shifted phase: 3 while still in Phase 2',
        state: {
          ...p2Shifted,
          lastEvents: [
            ...p2Shifted.lastEvents,
            {
              type: 'boss_element_shifted',
              bossUid,
              fromElement: 'water',
              toElement: 'wood',
              phase: 3,
            },
          ],
        },
      },
      {
        label: '35. forged summon species corrode_silt in Phase 2 (must be corrode_moss)',
        state: {
          ...p2Shifted,
          battle: {
            ...p2Shifted.battle!,
            enemies: p2Shifted.battle!.enemies.map((e, idx) =>
              idx === 2 ? { ...e, speciesId: 'corrode_silt', element: 'water' as const } : e,
            ),
          },
          lastEvents: p2Shifted.lastEvents.map((ev) =>
            ev.type === 'boss_summoned' ? { ...ev, speciesId: 'corrode_silt' } : ev,
          ),
        },
      },
      {
        label: '36. forged summon scaleBp 5000 (must match 3600bp -> 2196)',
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
        label: '37. forged phaseThresholdsBp [5000, 2500]',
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
        label: '38. forged P2 charge carrying interruptMinWeakness: 2',
        state: {
          ...p2Shifted,
          battle: {
            ...p2Shifted.battle!,
            bossState: {
              ...p2Shifted.battle!.bossState!,
              charge: {
                ...p2Shifted.battle!.bossState!.charge!,
                interruptMinWeakness: 2,
              },
            },
          },
        },
      },
      {
        label: '39. forged P1 boss_charge_interrupted reason: shield_break (only valid in P2)',
        state: {
          ...p1Charging,
          lastEvents: [
            ...p1Charging.lastEvents,
            {
              type: 'boss_charge_interrupted',
              bossUid,
              ultimateId: 'abyss_fume_cataclysm',
              reason: 'shield_break',
              selfDamage: 4,
              weaknessApplied: 2,
              vulnerableApplied: 2,
              phase: 1,
            },
          ],
        },
      },
      {
        label: '40. forged f5_abyss_fume boss_phase_changed on Floor 4 (< minFloor: 5)',
        state: {
          ...f4Explore,
          lastEvents: [
            ...f4Explore.lastEvents,
            {
              type: 'boss_phase_changed',
              bossUid: 'enemy_fake_f4',
              archetypeId: 'f5_abyss_fume',
              fromPhase: 1,
              toPhase: 2,
              shieldGained: 42,
              spdDelta: 2,
            },
          ],
        },
      },
      {
        label: '41. forged boss_ultimate_unleashed P1 with mismatched targetRow: all (must be back)',
        state: {
          ...p1Unleashed,
          lastEvents: p1Unleashed.lastEvents.map((ev) =>
            ev.type === 'boss_ultimate_unleashed'
              ? { ...ev, phase: 1 as const, targetRow: 'all' as const }
              : ev,
          ),
        },
      },
      {
        label: '42. forged boss_ultimate_unleashed P2 with mismatched element: fire',
        state: {
          ...p2Unleashed,
          lastEvents: p2Unleashed.lastEvents.map((ev) =>
            ev.type === 'boss_ultimate_unleashed'
              ? { ...ev, phase: 2 as const, element: 'fire' as const }
              : ev,
          ),
        },
      },
      {
        label: '43. forged boss_ultimate_unleashed P3 while still in Phase 2',
        state: {
          ...p2Unleashed,
          lastEvents: p2Unleashed.lastEvents.map((ev) =>
            ev.type === 'boss_ultimate_unleashed'
              ? { ...ev, phase: 3 as const, element: 'wood' as const }
              : ev,
          ),
        },
      },
      {
        label: '44. forged Turn-1 boss_charge_started (cannot fire before Turn 2)',
        state: {
          ...fumeBundle.state,
          lastEvents: [
            {
              type: 'boss_charge_started',
              bossUid,
              ultimateId: 'abyss_fume_cataclysm',
              element: 'fire',
              remainingTurns: 2,
              shieldGained: 42,
              interruptKinds: ['clear_adds', 'counter_element', 'charge_lock'],
            },
          ],
        },
      },
      {
        label: '45. forged boss_charge_interrupted selfDamage above P1 backlash cap (999)',
        state: {
          ...p1Charging,
          lastEvents: [
            ...p1Charging.lastEvents,
            {
              type: 'boss_charge_interrupted',
              bossUid,
              ultimateId: 'abyss_fume_cataclysm',
              reason: 'counter_element',
              selfDamage: 999,
              weaknessApplied: 2,
              vulnerableApplied: 2,
              phase: 1,
            },
          ],
        },
      },
      {
        label: '46. forged Phase 2 DEF reverted to Phase 1 value (6 < minSpawnDef + 18)',
        state: {
          ...p2Shifted,
          battle: {
            ...p2Shifted.battle!,
            enemies: p2Shifted.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, def: 6 } : e,
            ),
          },
        },
      },
      {
        label: '47. forged Phase 3 DEF reverted to Phase 2 value (18 < minSpawnDef + 22)',
        state: {
          ...p3Shifted,
          battle: {
            ...p3Shifted.battle!,
            enemies: p3Shifted.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, def: 18 } : e,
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

  it('7. [Class-1 Anti-HP-Sponge Proof] defeats all 6 0-relic starter reorderings, mono-element & non-counter 2-relic teams, and typical 3-relic blind spam under default & relicSynergyMode', () => {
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
        runF5AbyssFumeBlindSpam(perm, 'J', [], 5, false),
        `0-relic starter ${perm.join('/')} pure J spam (synergy=false) must fail`,
      ).toBe(0);
      expect(
        runF5AbyssFumeBlindSpam(perm, 'LKJ', [], 5, false),
        `0-relic starter ${perm.join('/')} LKJ spam (synergy=false) must fail`,
      ).toBe(0);
      expect(
        runF5AbyssFumeBlindSpam(perm, 'LKJ', [], 5, true),
        `0-relic starter ${perm.join('/')} LKJ spam (synergy=true) must fail`,
      ).toBe(0);
    }

    const twoRelics = ['relic_watch_buckler', 'relic_jade_pendant'] as const;
    const nonCounterTeams: ReadonlyArray<readonly [string, string, string]> = [
      ['seal_vermilion', 'ember_candle', 'corrode_fume'],
      ['corrode_moss', 'corrode_thorn', 'ember_shrine'],
      ['seal_vermilion', 'corrode_thorn', 'ember_shrine'],
      ['corrode_rust', 'corrode_mercury', 'seal_script'],
      ['echo_well', 'corrode_abyss', 'ember_phosphor'],
      ['seal_stele', 'seal_edict', 'ember_kiln'],
    ];
    for (const team of nonCounterTeams) {
      expect(runF5AbyssFumeBlindSpam(team, 'J', twoRelics, 5, false)).toBe(0);
      expect(runF5AbyssFumeBlindSpam(team, 'LKJ', twoRelics, 5, false)).toBe(0);
      expect(runF5AbyssFumeBlindSpam(team, 'LKJ', twoRelics, 5, true)).toBe(0);
    }

    const typicalRelics = ['relic_watch_buckler', 'relic_jade_pendant', 'relic_night_oil_lamp'] as const;
    expect(runF5AbyssFumeBlindSpam(['seal_edict', 'corrode_rust', 'ember_phosphor'], 'J', typicalRelics, 5, false)).toBe(0);
    expect(runF5AbyssFumeBlindSpam(['seal_edict', 'corrode_rust', 'ember_phosphor'], 'LKJ', typicalRelics, 5, false)).toBe(0);
    expect(runF5AbyssFumeBlindSpam(['seal_edict', 'corrode_rust', 'ember_phosphor'], 'LKJ', typicalRelics, 5, true)).toBe(0);
  });

  it('8. replays a complete 3-phase f5_abyss_fume encounter (P1 -> P2 -> P3 -> victory) deterministically and verifies boss-bench counter parity under default & --synergy', () => {
    const playFullFight = (): {
      readonly hashes: readonly string[];
      readonly phasesSeen: readonly number[];
      readonly finalPhase: RunState['phase'];
      readonly lastEvents: RunState['lastEvents'];
    } => {
      const init = findFloor5AbyssFumeBattle({
        starterParty: [
          { speciesId: 'echo_tide' },
          { speciesId: 'corrode_salt' },
          { speciesId: 'corrode_rust' },
        ],
        startingRelicIds: ['relic_abyss_inkstone', 'relic_watch_buckler', 'relic_night_oil_lamp'],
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
          const charging = battle.bossState?.charge ?? null;
          const activeMax = Math.max(1, active.maxHp);
          const partyHp = state.party.members.reduce((sum, m) => sum + Math.max(0, m.hp), 0);
          const partyMaxHp = Math.max(
            1,
            state.party.members.reduce((sum, m) => sum + Math.max(0, m.maxHp), 0),
          );
          const lowActive = active.hp * 20 <= activeMax * 7;
          if (!lastSwitched && (lowActive || charging !== null || partyHp * 20 <= partyMaxHp * 13)) {
            state.party.members.forEach((m, memberIndex) => {
              if (memberIndex !== state.party.activeIndex && m.hp > 0) {
                candidates.push({ type: 'switch_active', memberIndex });
              }
            });
          }

          let bestInput: Input = candidates[0] ?? { type: 'use_skill', skillIndex: 0, targetIndex: 0 };
          let bestScore = -Infinity;
          for (const cand of candidates) {
            const prev = step(state, cand, CONTENT_PACK);
            if (prev.lastEvents.some((ev) => ev.type === 'action_ignored')) continue;
            let score = prev.phase === 'gameover' ? -10000 : prev.phase !== 'battle' ? 1500 : 0;
            for (const ev of prev.lastEvents) {
              if (ev.type === 'boss_charge_interrupted') score += 2000;
              else if (ev.type === 'boss_phase_changed') score += 600;
              else if (ev.type === 'shield_broken' && battle.enemies.some((e) => e.uid === ev.targetUid)) score += 220;
              else if (ev.type === 'boss_ultimate_unleashed') score -= 1200;
            }
            if (cand.type === 'switch_active') {
              score -= 20;
              const targetMember = state.party.members[cand.memberIndex];
              if (lowActive && targetMember !== undefined && targetMember.hp * 2 >= Math.max(1, targetMember.maxHp)) {
                score += 160;
              }
              if (charging !== null && charging.remainingTurns >= 2 && prev.phase === 'battle') {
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
            }
            const afterEnemies = prev.battle?.enemies ?? [];
            const bossUid = battle.bossState?.bossUid ?? battle.enemies[0]?.uid ?? '';
            const wantsClearAdds = charging !== null && charging.interruptKinds.includes('clear_adds');
            for (const e of battle.enemies) {
              if (e.hp <= 0) continue;
              const ne = afterEnemies.find((x) => x.uid === e.uid);
              const hpLost = Math.max(0, e.hp - (ne?.hp ?? 0));
              const shLost = Math.max(0, e.shield - (ne?.shield ?? 0));
              if (e.uid === bossUid) {
                score += shLost * (charging !== null && !wantsClearAdds ? 28 : 8) + hpLost * 10;
              } else {
                score += (wantsClearAdds ? shLost * 14 + hpLost * 14 : hpLost * 7) + ((ne?.hp ?? 0) <= 0 ? 260 : 0);
              }
            }
            state.party.members.forEach((m, idx) => {
              const nhp = prev.party.members[idx]?.hp ?? 0;
              score -= Math.max(0, m.hp - nhp) * 2;
              score += Math.max(0, nhp - m.hp) * 3;
              if (m.hp > 0 && nhp <= 0) score -= 500;
            });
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
        archetypeId: 'f5_abyss_fume',
        floor: 5,
        finalPhase: 3,
        outcome: 'slain',
      }),
    );

    // Boss benchmark parity for f5_abyss_fume under both default & --synergy!
    const repOffA = runBossBenchmark({ runs: 2, seed: 20001, bossIds: ['f5_abyss_fume'] });
    const repOffB = runBossBenchmark({ runs: 2, seed: 20001, bossIds: ['f5_abyss_fume'] });
    const repSynA = runBossBenchmark({ runs: 2, seed: 20001, bossIds: ['f5_abyss_fume'], relicSynergyMode: true });
    const repSynB = runBossBenchmark({ runs: 2, seed: 20001, bossIds: ['f5_abyss_fume'], relicSynergyMode: true });
    expect(repOffA.reportHash).toBe(repOffB.reportHash);
    expect(repSynA.reportHash).toBe(repSynB.reportHash);
    expect(repOffA.reportHash).not.toBe(repSynA.reportHash);
    for (const rep of [repOffA, repSynA]) {
      const blind = rep.rows.find((r) => r.profile === 'blind')!;
      const typical = rep.rows.find((r) => r.profile === 'typical')!;
      const counter = rep.rows.find((r) => r.profile === 'counter')!;
      expect(blind.winRate).toBe(0);
      expect(typical.winRate).toBe(0);
      expect(counter.winRate).toBe(1);
      expect(counter.phase2Rate).toBe(1);
      expect(counter.phase3Rate).toBe(1);
      expect(counter.interruptRate).toBe(1);
      expect(counter.ultimatesUnleashed).toBe(0);
      expect(counter.avgPartyDamage).toBeLessThan(blind.avgPartyDamage);
      expect(counter.avgPartyDamage).toBeLessThan(typical.avgPartyDamage);
      expect(counter.avgPartyFainted).toBeLessThan(blind.avgPartyFainted);
      expect(counter.avgPartyFainted).toBeLessThan(typical.avgPartyFainted);
    }
  });
});
