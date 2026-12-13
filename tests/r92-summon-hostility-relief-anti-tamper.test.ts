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
import { updateFloorVisibility } from '../src/sim/dungeon/fov';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type Direction,
  type EncounterNode,
  type RelicDef,
  type RelicInstance,
  type RunState,
  type SkillDef,
  type SpeciesDef,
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
      savedAt: 1796900000000,
      stateHash: stateHash(state),
      state,
    }),
  );
}

function makeRelic(id: string): RelicInstance {
  return {
    id,
    active: true,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  };
}

function descendToFloor(
  seed: number,
  targetFloor: number,
  starterParty: readonly { readonly speciesId: string }[],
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
    const pre: RunState = {
      ...state,
      dungeon: updateFloorVisibility({
        ...state.dungeon,
        playerPos: { x: px, y: py },
      }),
    };
    const next = step(pre, { type: 'move', dir: d.dir }, content);
    if (next.phase === 'battle' && next.battle?.encounterId === encounter.id) {
      return next;
    }
  }
  throw new Error(`Could not enter encounter ${encounter.id} (${encounter.speciesId})`);
}

function findFloor3AbyssBossSeed(
  starterParty: readonly { readonly speciesId: string }[],
  content: ContentPack = CONTENT_PACK,
): { readonly seed: number; readonly exploreState: RunState; readonly bossNode: EncounterNode } {
  for (let seed = 1; seed <= 300; seed += 1) {
    const f3 = descendToFloor(seed, 3, starterParty, content);
    const bossNode = f3.dungeon.encounters.find(
      (e) => e.tier === 'boss' && !e.resolved && e.speciesId === 'corrode_abyss',
    );
    if (bossNode !== undefined) {
      return { seed, exploreState: f3, bossNode };
    }
  }
  throw new Error('Could not find Floor 3 corrode_abyss boss seed');
}

function withConsistentBattleMeta(
  state: RunState,
  content: ContentPack = CONTENT_PACK,
): RunState {
  const battle = state.battle!;
  const enemies = battle.enemies;
  const target =
    enemies.find((e) => e.uid === battle.pactTargetUid && e.hp > 0) ??
    enemies.find((e) => e.hp > 0) ??
    enemies[0]!;
  const livingCount = enemies.filter((e) => e.hp > 0).length;
  const livingPartyCount = state.party.members.filter((m) => m.hp > 0).length;
  return {
    ...state,
    battle: {
      ...battle,
      pactTargetUid: target.uid,
      enemyIntents: buildEnemyIntents(
        enemies,
        state.party.members[state.party.activeIndex],
        battle.turn,
        content,
        battle.skillCooldowns,
        livingPartyCount,
        state.party.members,
        10000,
        battle.bossState,
      ),
      pactFactors: computePactFactors(
        target,
        state.party,
        state.floorHostility,
        battle.isBoss,
        battle.enemyShieldBroken,
        livingCount,
        content,
        battle.enemyAdvantageHits,
        0,
        battle.brokenEnemyUids,
        battle.enemyAdvantageHitsByUid,
      ),
    },
  };
}

describe('[R92-2][P1] boss-summon hostilityReliefByUid anti-tamper & custom high-baseHostility clamp parity', () => {
  it('rejects forged boss-battle save crediting enemy_summon_1_00000001 with negative battleStartHostilityDelta (-30) under a zero-calm party', () => {
    // Custom pack: corrode_silt summon has baseHostility = 20, relic has battleStartHostilityDelta = -30,
    // party has ZERO calm skills (`ember_candle` only).
    const baseRelic = CONTENT_PACK.relics[0]!;
    const minus30Relic: RelicDef = {
      ...baseRelic,
      id: 'r92_minus30_hostility',
      name: '静默铃',
      description: '开战时敌意 -30。',
      rarity: 'rare',
      synergyTags: ['bond'],
      effects: [{ hook: 'on_battle_start', op: { op: 'modify_hostility', delta: -30 } }],
      downside: undefined,
    };
    const pack: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, minus30Relic],
      species: CONTENT_PACK.species.map((sp) =>
        sp.id === 'corrode_silt' ? { ...sp, baseHostility: 20 } : sp,
      ),
    };

    const { exploreState, bossNode } = findFloor3AbyssBossSeed(
      [{ speciesId: 'ember_candle' }],
      pack,
    );
    const bossT1 = stepIntoEncounter(
      { ...exploreState, relics: [makeRelic('r92_minus30_hostility')] },
      bossNode,
      pack,
    );
    expect(bossT1.phase).toBe('battle');
    expect(bossT1.battle?.bossState?.archetypeId).toBe('f3_abyss');
    expect(bossT1.battle?.bossState?.phase).toBe(1);

    // Push boss to Phase 2 in live sim so a genuine `enemy_summon_1_*` (`corrode_silt`, baseHostility = 20) spawns.
    const boss0 = bossT1.battle!.enemies[0]!;
    const p2ThresholdHp = Math.max(1, Math.floor((boss0.maxHp * 5000) / 10000));
    const prePhase2: RunState = {
      ...bossT1,
      party: {
        ...bossT1.party,
        members: bossT1.party.members.map((m) => ({
          ...m,
          hp: 400,
          maxHp: 400,
          shield: 80,
          atk: 90,
          spd: 99,
        })),
      },
      battle: {
        ...bossT1.battle!,
        enemies: bossT1.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: p2ThresholdHp + 1, shield: 0 } : e,
        ),
      },
    };
    const phase2Live = step(
      prePhase2,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      pack,
    );
    expect(phase2Live.phase).toBe('battle');
    expect(phase2Live.battle?.bossState?.phase).toBe(2);
    expect(phase2Live.battle?.bossState?.summonCount).toBe(1);
    const liveSummon = phase2Live.battle!.enemies.find((e) => e.uid.startsWith('enemy_summon_'));
    expect(liveSummon).toBeDefined();
    expect(liveSummon!.speciesId).toBe('corrode_silt');
    // Live sim: summoned reinforcement NEVER receives battleStartHostilityDelta (-30)!
    expect(liveSummon!.hostility).toBe(20);
    expect(phase2Live.battle!.hostilityReliefByUid?.[liveSummon!.uid]).toBeUndefined();

    // Legitimate Phase-2 save MUST pass cleanly.
    const okStore = new MemoryStorage();
    expect(saveRunState(phase2Live, okStore, undefined, { content: pack })).toEqual({ ok: true });
    expect(loadRunSave(okStore, { content: pack }).status).toBe('ok');

    // Forge save: rename summon to exact UID `enemy_summon_1_00000001`, zero its hostility, and claim
    // `hostilityReliefByUid: { enemy_summon_1_00000001: 10 }` (matching `-(20 - 30) = 10`).
    const forgedUid = 'enemy_summon_1_00000001';
    const replaceSummonUid = <T>(val: T): T =>
      JSON.parse(JSON.stringify(val).split(liveSummon!.uid).join(forgedUid)) as T;
    const forgedBase = withConsistentBattleMeta(
      replaceSummonUid({
        ...phase2Live,
        battle: {
          ...phase2Live.battle!,
          enemies: phase2Live.battle!.enemies.map((e) =>
            e.uid === liveSummon!.uid ? { ...e, hostility: 0 } : e,
          ),
        },
      }),
      pack,
    );
    // Sanity check: the structurally valid base state (without forged summon relief) loads 'ok',
    // proving the ONLY discriminator below is `hostilityReliefByUid` anti-tamper on `enemy_summon_*`.
    const baseCheckStore = new MemoryStorage();
    writeHashValidSave(baseCheckStore, forgedBase);
    expect(loadRunSave(baseCheckStore, { content: pack }).status).toBe('ok');

    for (const forgedCredit of [1, 10]) {
      const forgedCase: RunState = {
        ...forgedBase,
        battle: {
          ...forgedBase.battle!,
          hostilityReliefByUid: { [forgedUid]: forgedCredit },
        },
      };
      const badStore = new MemoryStorage();
      writeHashValidSave(badStore, forgedCase);
      expect(
        loadRunSave(badStore, { content: pack }),
        `forged summon relief=${String(forgedCredit)} with zero-calm party & battleStartHostilityDelta=-30`,
      ).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    }
  });

  it('rejects Turn-2+ boss-battle save over-claiming calm relief on enemy_summon_* via negative battleStartHostilityDelta while accepting legitimate Turn-2 calm relief', () => {
    // Party has an `on_enter` damage skill (triggers Phase-2 summon `corrode_silt`, baseHostility = 22, on Turn 1)
    // plus an active `-25` calm skill (zero `on_enter`/`on_hit`/`on_break`/`on_turn_end` calm), AND `relic_soothe_chime` (-48).
    // Turn 1 entry: boss (baseHostility=44) receives -48 -> hostility=0, relief=4; Phase 2 spawns summon with hostility=22, relief=0.
    // Turn 1 -> Turn 2: casting active -25 calm on summon -> summon hostility=0, legitimate relief = 25 - 22 = 3!
    // Over-claiming relief=4..51 (borrowing -48 battleStartHostilityDelta on summon) MUST be rejected!
    const baseEmber = CONTENT_PACK.species.find((s) => s.id === 'ember_candle')!;
    const enterPhase2Nuke: SkillDef = {
      id: 'r92_enter_boss_nuke',
      name: '破阵初击',
      description: '入场时对首领造成高额伤害以触发二阶段召唤。',
      element: 'earth',
      clan: 'ember',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 450,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 450 }],
    };
    const activeCalm25: SkillDef = {
      id: 'r92_active_calm_25',
      name: '沉心安抚',
      description: '降低目标敌意 25。',
      element: 'water',
      clan: 'seal',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'calm_hostility', delta: -25 }],
    };
    const calmBossStarter: SpeciesDef = {
      ...baseEmber,
      id: 'r92_boss_calm_starter',
      baseStats: { maxHp: 500, atk: 80, def: 30, spd: 99 },
      skillIds: ['r92_active_calm_25', 'r92_enter_boss_nuke'],
    };
    const pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, enterPhase2Nuke, activeCalm25],
      species: [...CONTENT_PACK.species, calmBossStarter],
    };

    const { exploreState, bossNode } = findFloor3AbyssBossSeed(
      [{ speciesId: 'r92_boss_calm_starter' }],
      pack,
    );
    const bossT1 = stepIntoEncounter(
      { ...exploreState, relics: [makeRelic('relic_soothe_chime')] },
      bossNode,
      pack,
    );
    expect(bossT1.phase).toBe('battle');
    expect(bossT1.battle?.turn).toBe(1);
    expect(bossT1.battle?.bossState?.phase).toBe(2);
    expect(bossT1.battle?.bossState?.summonCount).toBe(1);
    const boss0 = bossT1.battle!.enemies[0]!;
    const summonIdx = bossT1.battle!.enemies.findIndex((e) => e.uid.startsWith('enemy_summon_'));
    expect(summonIdx).toBeGreaterThan(0);
    const summonT1 = bossT1.battle!.enemies[summonIdx]!;
    expect(summonT1.speciesId).toBe('corrode_silt');
    expect(summonT1.hostility).toBe(22);
    // Boss received -48 on battle start (44 -> 0, relief = 4); summon received 0!
    expect(boss0.hostility).toBe(0);
    expect(bossT1.battle!.hostilityReliefByUid?.[boss0.uid]).toBe(4);
    expect(bossT1.battle!.hostilityReliefByUid?.[summonT1.uid]).toBeUndefined();

    // Cast active -25 calm on summon -> Turn 2: legitimate summon relief is 25 - 22 = 3 (no battle-start credit!)
    const bossT2 = step(
      bossT1,
      { type: 'use_skill', skillIndex: 0, targetIndex: summonIdx },
      pack,
    );
    expect(bossT2.phase).toBe('battle');
    expect(bossT2.battle?.turn).toBe(2);
    expect(bossT2.battle!.enemies[summonIdx]!.hostility).toBe(0);
    expect(bossT2.battle!.hostilityReliefByUid?.[boss0.uid]).toBe(4);
    expect(bossT2.battle!.hostilityReliefByUid?.[summonT1.uid]).toBe(3);

    // Genuine Turn-2 save (summon relief = 3, boss relief = 4) MUST be accepted!
    const okStore = new MemoryStorage();
    expect(saveRunState(bossT2, okStore, undefined, { content: pack })).toEqual({ ok: true });
    expect(loadRunSave(okStore, { content: pack }).status).toBe('ok');

    // Forged Turn-2 saves over-claiming summon relief (4, 15, 51) via negative battleStartHostilityDelta (-48) MUST be rejected!
    for (const forgedSummonRelief of [4, 15, 51]) {
      const forgedT2: RunState = {
        ...bossT2,
        battle: {
          ...bossT2.battle!,
          hostilityReliefByUid: {
            ...bossT2.battle!.hostilityReliefByUid!,
            [summonT1.uid]: forgedSummonRelief,
          },
        },
      };
      const badStore = new MemoryStorage();
      writeHashValidSave(badStore, forgedT2);
      expect(
        loadRunSave(badStore, { content: pack }),
        `forged Turn-2 summon relief=${String(forgedSummonRelief)} (max legitimate=3)`,
      ).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    }
  });

  it('matches live-sim clamp order for custom ContentPack enemy with baseHostility > 1000 when battleStartHostilityDelta === 0 (Turn-1 and Turn-2+ calm skills)', () => {
    // Live sim (`relics.ts:1631`): when `battleStartHostilityDelta === 0`, `applyEnemyHostilityDelta(..., 1000)` is SKIPPED,
    // so a custom enemy with `baseHostility = 1200` remains at 1200 (NOT pre-clamped to 1000!).
    const baseEmber = CONTENT_PACK.species.find((s) => s.id === 'ember_candle')!;
    const enterCalm1050: SkillDef = {
      id: 'r92_enter_calm_1050',
      name: '重潮静心',
      description: '入场时降低敌意 1050。',
      element: 'water',
      clan: 'seal',
      trigger: 'on_enter',
      target: 'enemy_all',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'calm_hostility', delta: -600 },
        { kind: 'calm_hostility', delta: -450 },
      ],
    };
    const enterCalm1250: SkillDef = {
      id: 'r92_enter_calm_1250',
      name: '深潮静心',
      description: '入场时降低敌意 1250。',
      element: 'water',
      clan: 'seal',
      trigger: 'on_enter',
      target: 'enemy_all',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'calm_hostility', delta: -700 },
        { kind: 'calm_hostility', delta: -550 },
      ],
    };
    const activeCalm1000: SkillDef = {
      id: 'r92_active_calm_1000',
      name: '千涛抚怒',
      description: '降低目标敌意 1000。',
      element: 'water',
      clan: 'seal',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'calm_hostility', delta: -1000 }],
    };
    const enterCalm50: SkillDef = {
      id: 'r92_enter_calm_50',
      name: '微澜初抚',
      description: '入场时降低敌意 50。',
      element: 'water',
      clan: 'seal',
      trigger: 'on_enter',
      target: 'enemy_all',
      effect: 'apply_status',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'calm_hostility', delta: -50 }],
    };

    const starterT1NoRelief: SpeciesDef = {
      ...baseEmber,
      id: 'r92_starter_t1_1050',
      baseStats: { maxHp: 500, atk: 12, def: 20, spd: 99 },
      skillIds: ['basic_strike', 'r92_enter_calm_1050'],
    };
    const starterT1Exact50: SpeciesDef = {
      ...baseEmber,
      id: 'r92_starter_t1_1250',
      baseStats: { maxHp: 500, atk: 12, def: 20, spd: 99 },
      skillIds: ['basic_strike', 'r92_enter_calm_1250'],
    };
    const starterT2MultiTurn: SpeciesDef = {
      ...baseEmber,
      id: 'r92_starter_t2_1000',
      baseStats: { maxHp: 800, atk: 12, def: 40, spd: 99 },
      skillIds: ['r92_active_calm_1000', 'r92_enter_calm_50'],
    };

    const highHostilitySpecies = CONTENT_PACK.species.map((sp) => ({
      ...sp,
      baseHostility: 1200,
      baseStats: { ...sp.baseStats, maxHp: Math.max(sp.baseStats.maxHp, 300) },
    }));
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [
        ...CONTENT_PACK.skills,
        enterCalm1050,
        enterCalm1250,
        activeCalm1000,
        enterCalm50,
      ],
      species: [
        ...highHostilitySpecies,
        starterT1NoRelief,
        starterT1Exact50,
        starterT2MultiTurn,
      ],
    };

    const enterNormal = (seed: number, starterId: string): RunState => {
      const run = createRun(seed, {
        starterParty: [{ speciesId: starterId }],
        content: customPack,
        maxFloors: 5,
      });
      const enc = run.dungeon.encounters.find((e) => !e.resolved && e.tier !== 'boss')!;
      return stepIntoEncounter(run, enc, customPack);
    };

    // (A) Turn-1: baseHostility=1200, delta=0, on_enter calm=-1050 -> live sim leaves hostility=150, relief=undefined!
    // Forged Turn-1 save zeroing enemy hostility and claiming relief=1 or 50 (exploiting pre-clamp 1200->1000) MUST be rejected!
    const t1NoRelief = enterNormal(92001, 'r92_starter_t1_1050');
    const enemyA = t1NoRelief.battle!.enemies[0]!;
    expect(enemyA.hostility).toBe(150);
    expect(t1NoRelief.battle!.hostilityReliefByUid).toBeUndefined();

    for (const forgedCredit of [1, 50]) {
      const forgedT1 = withConsistentBattleMeta(
        {
          ...t1NoRelief,
          battle: {
            ...t1NoRelief.battle!,
            enemies: t1NoRelief.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, hostility: 0 } : e,
            ),
            hostilityReliefByUid: { [enemyA.uid]: forgedCredit },
          },
        },
        customPack,
      );
      const badStore = new MemoryStorage();
      writeHashValidSave(badStore, forgedT1);
      expect(
        loadRunSave(badStore, { content: customPack }),
        `Turn-1 forged relief=${String(forgedCredit)} with baseHostility=1200, delta=0, on_enter=-1050`,
      ).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    }

    // (B) Turn-1: baseHostility=1200, delta=0, on_enter calm=-1250 -> live sim produces hostility=0, relief=50!
    // Legitimate 50 MUST be accepted, while forged 51 and 250 (1250 - 1000) MUST be rejected!
    const t1Exact50 = enterNormal(92002, 'r92_starter_t1_1250');
    const enemyB = t1Exact50.battle!.enemies[0]!;
    expect(enemyB.hostility).toBe(0);
    expect(t1Exact50.battle!.hostilityReliefByUid?.[enemyB.uid]).toBe(50);

    const okT1Store = new MemoryStorage();
    expect(saveRunState(t1Exact50, okT1Store, undefined, { content: customPack })).toEqual({
      ok: true,
    });
    expect(loadRunSave(okT1Store, { content: customPack }).status).toBe('ok');

    for (const forgedCredit of [51, 250]) {
      const forgedOverT1: RunState = {
        ...t1Exact50,
        battle: {
          ...t1Exact50.battle!,
          hostilityReliefByUid: {
            ...t1Exact50.battle!.hostilityReliefByUid!,
            [enemyB.uid]: forgedCredit,
          },
        },
      };
      const badStore = new MemoryStorage();
      writeHashValidSave(badStore, forgedOverT1);
      expect(
        loadRunSave(badStore, { content: customPack }),
        `Turn-1 forged over-claim relief=${String(forgedCredit)} (max=50)`,
      ).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    }

    // (C) Turn-2 / Turn-3 / Turn-4: baseHostility=1200, delta=0, on_enter=-50 + active=-1000/turn:
    //   - Turn 2 (total calm 1050): live hostility=150, relief=0 -> forged relief=1..50 MUST reject!
    //   - Turn 3 (total calm 2050): live hostility=0, relief=850 -> genuine 850 MUST accept, forged 851 MUST reject!
    //   - Turn 4 (total calm 3050): live hostility=0, relief=1000 -> genuine 1000 MUST accept!
    const t1Multi = enterNormal(92003, 'r92_starter_t2_1000');
    const enemyC = t1Multi.battle!.enemies[0]!;
    expect(enemyC.hostility).toBe(1150);

    const t2Multi = step(t1Multi, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, customPack);
    expect(t2Multi.phase).toBe('battle');
    expect(t2Multi.battle?.turn).toBe(2);
    expect(t2Multi.battle!.enemies[0]!.hostility).toBe(150);
    expect(t2Multi.battle!.hostilityReliefByUid).toBeUndefined();

    for (const forgedCredit of [1, 50]) {
      const forgedT2 = withConsistentBattleMeta(
        {
          ...t2Multi,
          battle: {
            ...t2Multi.battle!,
            enemies: t2Multi.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, hostility: 0 } : e,
            ),
            hostilityReliefByUid: { [enemyC.uid]: forgedCredit },
          },
        },
        customPack,
      );
      const badT2Store = new MemoryStorage();
      writeHashValidSave(badT2Store, forgedT2);
      expect(
        loadRunSave(badT2Store, { content: customPack }),
        `Turn-2 forged relief=${String(forgedCredit)} with baseHostility=1200, delta=0, totalCalm=1050`,
      ).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    }

    const t3Multi = step(t2Multi, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, customPack);
    expect(t3Multi.phase).toBe('battle');
    expect(t3Multi.battle?.turn).toBe(3);
    expect(t3Multi.battle!.enemies[0]!.hostility).toBe(0);
    expect(t3Multi.battle!.hostilityReliefByUid?.[enemyC.uid]).toBe(850);

    const okT3Store = new MemoryStorage();
    expect(saveRunState(t3Multi, okT3Store, undefined, { content: customPack })).toEqual({
      ok: true,
    });
    expect(loadRunSave(okT3Store, { content: customPack }).status).toBe('ok');

    const forgedT3Over: RunState = {
      ...t3Multi,
      battle: {
        ...t3Multi.battle!,
        hostilityReliefByUid: { [enemyC.uid]: 851 },
      },
    };
    const badT3Store = new MemoryStorage();
    writeHashValidSave(badT3Store, forgedT3Over);
    expect(loadRunSave(badT3Store, { content: customPack })).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    const t4Multi = step(t3Multi, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, customPack);
    expect(t4Multi.phase).toBe('battle');
    expect(t4Multi.battle?.turn).toBe(4);
    expect(t4Multi.battle!.enemies[0]!.hostility).toBe(0);
    expect(t4Multi.battle!.hostilityReliefByUid?.[enemyC.uid]).toBe(1000);

    const okT4Store = new MemoryStorage();
    expect(saveRunState(t4Multi, okT4Store, undefined, { content: customPack })).toEqual({
      ok: true,
    });
    expect(loadRunSave(okT4Store, { content: customPack }).status).toBe('ok');
  });

  it('preserves normal battleStartHostilityDelta credit on non-summoned initial boss enemy', () => {
    // Regression check: real CONTENT_PACK `f3_abyss` boss (`corrode_abyss`, baseHostility = 44) with
    // `relic_soothe_chime` (-48) legitimately receives 4 relief at battle start, while forged 5 rejects.
    const { exploreState, bossNode } = findFloor3AbyssBossSeed([
      { speciesId: 'ember_candle' },
    ]);
    const bossT1 = stepIntoEncounter(
      { ...exploreState, relics: [makeRelic('relic_soothe_chime')] },
      bossNode,
    );
    expect(bossT1.phase).toBe('battle');
    expect(bossT1.battle?.bossState?.archetypeId).toBe('f3_abyss');
    const boss0 = bossT1.battle!.enemies[0]!;
    expect(boss0.uid.startsWith('enemy_summon_')).toBe(false);
    expect(boss0.hostility).toBe(0);
    expect(bossT1.battle!.hostilityReliefByUid?.[boss0.uid]).toBe(4);

    // Genuine Turn-1 boss save passes.
    const okT1Store = new MemoryStorage();
    expect(saveRunState(bossT1, okT1Store)).toEqual({ ok: true });
    expect(loadRunSave(okT1Store).status).toBe('ok');

    // Forged Turn-1 boss relief (5 > 4) still rejects.
    const forgedBossT1: RunState = {
      ...bossT1,
      battle: {
        ...bossT1.battle!,
        hostilityReliefByUid: {
          ...bossT1.battle!.hostilityReliefByUid!,
          [boss0.uid]: 5,
        },
      },
    };
    const badT1Store = new MemoryStorage();
    writeHashValidSave(badT1Store, forgedBossT1);
    expect(loadRunSave(badT1Store)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // Push boss to Phase 2: boss keeps its 4 battle-start relief, summoned `corrode_silt` (baseHostility=22) gets 0.
    const p2ThresholdHp = Math.max(1, Math.floor((boss0.maxHp * 5000) / 10000));
    const prePhase2: RunState = {
      ...bossT1,
      party: {
        ...bossT1.party,
        members: bossT1.party.members.map((m) => ({
          ...m,
          hp: 400,
          maxHp: 400,
          shield: 80,
          atk: 90,
          spd: 99,
        })),
      },
      battle: {
        ...bossT1.battle!,
        enemies: bossT1.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: p2ThresholdHp + 1, shield: 0 } : e,
        ),
      },
    };
    const bossP2 = step(
      prePhase2,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(bossP2.phase).toBe('battle');
    expect(bossP2.battle?.bossState?.phase).toBe(2);
    expect(bossP2.battle?.bossState?.summonCount).toBe(1);
    const summon = bossP2.battle!.enemies.find((e) => e.uid.startsWith('enemy_summon_'))!;
    expect(summon.hostility).toBe(22);
    expect(bossP2.battle!.hostilityReliefByUid?.[boss0.uid]).toBe(4);
    expect(bossP2.battle!.hostilityReliefByUid?.[summon.uid]).toBeUndefined();

    const okP2Store = new MemoryStorage();
    expect(saveRunState(bossP2, okP2Store)).toEqual({ ok: true });
    expect(loadRunSave(okP2Store).status).toBe('ok');
  });
});
