import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  hasCodexChanged,
  hasNewRelics,
  loadRunSave,
  mergeMetaFromRun,
  type MetaProgress,
  type StorageLike,
} from '../src/save/storage';
import {
  buildEnemyIntents,
  computePactFactors,
  handleBattleSwitch,
} from '../src/sim/battle/combat';
import {
  EMPTY_ATTACKER_RELIC_MODIFIERS,
  applyBattleStartRelicAndAffixHooks,
  applyRelicPickupMaxHpMod,
  computeRelicCombatProfile,
  resolveAttackerRelicModifiers,
} from '../src/sim/battle/relics';
import { isBossPhaseLockedForPact } from '../src/sim/boss/mechanics';
import { BOSS_ARCHETYPE_REGISTRY } from '../src/sim/boss/registry';
import { updateFloorVisibility } from '../src/sim/dungeon/fov';
import {
  createRun,
  stateHash,
  step,
  type CodexSnapshot,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type DungeonFloor,
  type EncounterNode,
  type PartyState,
  type Point,
  type RelicInstance,
  type RunState,
  type SimEvent,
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

function writeHashValidSave(storage: StorageLike, state: RunState): void {
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796800000000,
      stateHash: stateHash(state),
      state,
    }),
  );
}

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function findAdjacentMoveToTarget(
  dungeon: DungeonFloor,
  target: Point,
): { readonly from: Point; readonly dir: Direction } {
  for (const d of DIRS) {
    const x = target.x - d.dx;
    const y = target.y - d.dy;
    if (
      x >= 0 &&
      y >= 0 &&
      x < dungeon.width &&
      y < dungeon.height &&
      dungeon.tiles[y * dungeon.width + x] !== 'wall' &&
      !dungeon.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y)
    ) {
      return { from: { x, y }, dir: d.dir };
    }
  }
  throw new Error(`No walkable neighbor around (${target.x}, ${target.y})`);
}

function enterFirstNormalBattle(
  seed = 75001,
  partySpecies: readonly string[] = ['echo_eave', 'corrode_moss', 'ember_candle'],
): RunState {
  const run = createRun(seed, {
    starterParty: partySpecies.map((speciesId) => ({ speciesId })),
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  const enc = run.dungeon.encounters.find((e) => !e.resolved && e.tier !== 'boss');
  expect(enc).toBeDefined();
  const { from, dir } = findAdjacentMoveToTarget(run.dungeon, enc!.pos);
  const inBattle = step(
    {
      ...run,
      dungeon: updateFloorVisibility({
        ...run.dungeon,
        playerPos: from,
      }),
    },
    { type: 'move', dir },
    CONTENT_PACK,
  );
  expect(inBattle.phase).toBe('battle');
  expect(inBattle.battle).not.toBeNull();
  return inBattle;
}

function enterF5Boss(
  seed: number,
  bossSpeciesId: 'corrode_fume' | 'ember_brazier',
  party: readonly string[],
): RunState {
  let state = createRun(seed, {
    starterParty: party.map((speciesId) => ({ speciesId })),
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  for (let floor = 1; floor < 5; floor += 1) {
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
  const rawBoss = state.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
  if (rawBoss === undefined) {
    throw new Error(`No F5 boss encounter for seed=${String(seed)}`);
  }
  const bossNode: EncounterNode = { ...rawBoss, speciesId: bossSpeciesId };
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
        dungeon: updateFloorVisibility({
          ...state.dungeon,
          playerPos: { x: px, y: py },
          encounters,
          shrines,
        }),
      },
      { type: 'move', dir: d.dir },
      CONTENT_PACK,
    );
    if (entered.phase === 'battle' && entered.battle !== null) {
      return entered;
    }
  }
  throw new Error(`Failed to enter F5 ${bossSpeciesId} for seed=${String(seed)}`);
}

function buildSynthesizedF5AbyssFumeTurn2P3Save(
  start: RunState,
  overrides: {
    readonly damageDealt: number;
    readonly enemyShieldBroken: boolean;
    readonly pactAttempts?: number;
    readonly pactsAttempted?: number;
    readonly pactsSucceeded?: number;
    readonly enemyEnrageStacks?: number;
    readonly escortHp?: number;
    readonly escortShield?: number;
    readonly escortCodexPactedCount?: number;
    readonly bossPacted?: true;
  },
): RunState {
  const battle = start.battle!;
  const boss = battle.enemies[0]!;
  const escortBase = battle.enemies[1]!;
  const spec = BOSS_ARCHETYPE_REGISTRY.f5_abyss_fume!;
  const p2Tr = spec.phaseTransitions[0]!;
  const p3Tr = spec.phaseTransitions[1]!;
  const p3Charge = spec.phaseCharges![3]!;
  const p3ThresholdHp = Math.max(1, Math.floor((boss.maxHp * spec.phaseThresholdsBp[1]!) / 10000));
  const summonBase = CONTENT_PACK.species.find((sp) => sp.id === 'corrode_moss')!;
  const bossScale = boss.powerScaleBp ?? 10000;
  const summonScale = Math.max(
    1000,
    Math.floor((bossScale * p2Tr.summon!.scaleRatioBp + 5000) / 10000),
  );
  const summonUnit: CreatureInstance = {
    uid: 'enemy_summon_1_r75test0',
    speciesId: summonBase.id,
    element: summonBase.element,
    clan: summonBase.clan,
    row: 'back',
    level: 5,
    hp: 20,
    maxHp: 20,
    shield: 0,
    atk: 6,
    def: 4,
    spd: 6,
    charge: 1,
    maxCharge: 3,
    weakness: 0,
    hostility: 20,
    skillIds: [...summonBase.skillIds],
    affixes: [],
    statuses: [],
    powerScaleBp: summonScale,
  };
  const p3Boss: CreatureInstance = {
    ...boss,
    hp: p3ThresholdHp,
    shield: Math.max(p3Tr.shieldGain, p3Charge.chargeShieldGain),
    element: 'wood',
    spd: boss.spd + p2Tr.spdDelta + p3Tr.spdDelta,
    def: boss.def + (p2Tr.defDelta ?? 0) + (p3Tr.defDelta ?? 0),
    skillIds: [...p3Tr.phaseSkillIds!],
  };
  const escortUnit: CreatureInstance = {
    ...escortBase,
    hp: overrides.escortHp ?? escortBase.hp,
    shield: overrides.escortShield ?? escortBase.shield,
  };
  const enemies3 = [p3Boss, escortUnit, summonUnit];
  const bs3 = {
    ...battle.bossState!,
    phase: 3 as const,
    summonCount: 1,
    turnsSinceCharge: 0,
    ...(overrides.bossPacted !== undefined ? { bossPacted: overrides.bossPacted } : {}),
    charge: {
      ultimateId: p3Charge.ultimateId,
      element: p3Charge.element,
      targetRow: p3Charge.targetRow,
      basePower: p3Charge.basePower,
      pierceShield: p3Charge.pierceShield,
      remainingTurns: p3Charge.chargeTurns,
      totalTurns: p3Charge.chargeTurns,
      interruptKinds: [...p3Charge.interruptKinds],
      ...(p3Charge.interruptMinWeakness !== undefined
        ? { interruptMinWeakness: p3Charge.interruptMinWeakness }
        : {}),
      backlashDamageBp: p3Charge.backlashDamageBp,
      backlashWeakness: p3Charge.backlashWeakness,
      backlashVulnerable: p3Charge.backlashVulnerable,
      ...(p3Charge.applyCorrode !== undefined ? { applyCorrode: p3Charge.applyCorrode } : {}),
      ...(p3Charge.applyVulnerable !== undefined
        ? { applyVulnerable: p3Charge.applyVulnerable }
        : {}),
    },
  };
  const intents3 = buildEnemyIntents(
    enemies3,
    start.party.members[start.party.activeIndex],
    2,
    CONTENT_PACK,
    {},
    3,
    start.party.members,
    0,
    bs3,
  );
  const brokenEnemyUids = overrides.enemyShieldBroken ? [boss.uid] : [];
  const livingCount = enemies3.filter((e) => e.hp > 0).length;
  const pf3 = computePactFactors(
    p3Boss,
    start.party,
    start.floorHostility,
    true,
    overrides.enemyShieldBroken,
    livingCount,
    CONTENT_PACK,
    0,
    0,
    brokenEnemyUids,
    {},
    isBossPhaseLockedForPact(bs3, p3Boss),
  );
  const existingEscortEntry = start.codex.entries[escortBase.speciesId];
  const nextEscortPactedCount =
    overrides.escortCodexPactedCount ?? existingEscortEntry?.pactedCount ?? 0;
  const updatedEntries = {
    ...start.codex.entries,
    corrode_moss: {
      speciesId: 'corrode_moss',
      seenCount: Math.max(1, start.codex.entries['corrode_moss']?.seenCount ?? 0),
      pactedCount: start.codex.entries['corrode_moss']?.pactedCount ?? 0,
      discoveredAffixes: start.codex.entries['corrode_moss']?.discoveredAffixes ?? [],
    },
    [escortBase.speciesId]: {
      speciesId: escortBase.speciesId,
      seenCount: Math.max(1, existingEscortEntry?.seenCount ?? 0),
      pactedCount: nextEscortPactedCount,
      discoveredAffixes: existingEscortEntry?.discoveredAffixes ?? [],
    },
  };
  const pactedSpeciesCount = Object.values(updatedEntries).filter((e) => e.pactedCount > 0).length;
  const totalSpeciesCount = start.codex.totalSpeciesCount;
  const globalBonusBp =
    totalSpeciesCount > 0
      ? Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / totalSpeciesCount))
      : 0;
  return {
    ...start,
    codex: {
      ...start.codex,
      entries: updatedEntries,
      pactedSpeciesCount,
      globalBonusBp,
    },
    stats: {
      ...start.stats,
      damageDealt: overrides.damageDealt,
      pactsAttempted: overrides.pactsAttempted ?? start.stats.pactsAttempted,
      pactsSucceeded: overrides.pactsSucceeded ?? start.stats.pactsSucceeded,
    },
    battle: {
      ...battle,
      turn: 2,
      enemies: enemies3,
      enemyIntents: intents3,
      enemyShieldBroken: overrides.enemyShieldBroken,
      ...(overrides.enemyShieldBroken ? { brokenEnemyUids } : {}),
      pactAttempts: overrides.pactAttempts ?? battle.pactAttempts,
      enemyEnrageStacks: overrides.enemyEnrageStacks ?? battle.enemyEnrageStacks,
      bossState: bs3,
      pactFactors: pf3,
    },
    lastEvents: [{ type: 'fled', succeeded: false, hostilityDelta: 0 }],
  };
}

function runPactStepWithOutcome(
  baseBattle: RunState,
  targetIndex: number,
  wantSuccess: boolean,
  replaceSlotIndex?: number,
): RunState {
  const prepared: RunState = {
    ...baseBattle,
    floorHostility: 0,
    battle: {
      ...baseBattle.battle!,
      enemies: baseBattle.battle!.enemies.map((e, idx) =>
        idx === targetIndex
          ? {
              ...e,
              hp: Math.max(1, Math.floor(e.maxHp * 0.2)),
              shield: 0,
              weakness: 5,
              hostility: 0,
            }
          : e,
      ),
    },
  };
  for (let lane = 1; lane <= 80; lane += 1) {
    const candidate = step(
      {
        ...prepared,
        rngState: [lane, lane * 3 + 1, lane * 7 + 2, lane * 11 + 3],
      },
      {
        type: 'attempt_pact',
        targetIndex,
        ...(replaceSlotIndex !== undefined ? { replaceSlotIndex } : {}),
      },
      CONTENT_PACK,
    );
    const resolved = candidate.lastEvents.find((ev) => ev.type === 'pact_resolved');
    if (resolved !== undefined && resolved.type === 'pact_resolved' && resolved.succeeded === wantSuccess) {
      return candidate;
    }
  }
  throw new Error(`Failed to find deterministic pact seed for wantSuccess=${String(wantSuccess)}`);
}

// =============================================================================
// [R75-2][P1] hadPossiblePartyReplacement requires genuine pacted non-boss add
// =============================================================================

describe('[R75-2][P1] tightens hadPossiblePartyReplacement against unbroken P2 shield bypass', () => {
  it('rejects Turn-2 Phase-3 5F boss save with unbroken P2 shield when all enemies are alive despite forged pact stats', () => {
    const start3 = enterF5Boss(75201, 'corrode_fume', ['echo_well', 'seal_stele', 'corrode_rust']);

    // Exact bypass: 3-member party, pactAttempts=1, pactsSucceeded=1, enemyEnrageStacks=0,
    // enemyShieldBroken=false, bossPacted omitted (not pacted), ALL enemies still alive (hp > 0)!
    const allAliveBypass = buildSynthesizedF5AbyssFumeTurn2P3Save(start3, {
      damageDealt: 120,
      enemyShieldBroken: false,
      pactAttempts: 1,
      pactsAttempted: 1,
      pactsSucceeded: 1,
      enemyEnrageStacks: 0,
    });
    expect(allAliveBypass.battle!.enemies.every((e) => e.hp > 0)).toBe(true);
    const store1 = new MemoryStorage();
    writeHashValidSave(store1, allAliveBypass);
    expect(loadRunSave(store1).status).toBe('corrupted');
  });

  it('rejects Turn-2 Phase-3 unbroken P2 shield bypass when dead add lacks codex pactedCount>=1 or shield===0, while accepting genuine pacted-add replacement', () => {
    const start3 = enterF5Boss(75201, 'corrode_fume', ['echo_well', 'seal_stele', 'corrode_rust']);

    // 1. Dead escort add (hp=0, shield=0), BUT codex.entries[add.speciesId].pactedCount === 0
    const deadNoCodexPact = buildSynthesizedF5AbyssFumeTurn2P3Save(start3, {
      damageDealt: 120,
      enemyShieldBroken: false,
      pactAttempts: 1,
      pactsAttempted: 1,
      pactsSucceeded: 1,
      enemyEnrageStacks: 0,
      escortHp: 0,
      escortShield: 0,
      escortCodexPactedCount: 0,
    });
    const store2 = new MemoryStorage();
    writeHashValidSave(store2, deadNoCodexPact);
    expect(loadRunSave(store2).status).toBe('corrupted');

    // 2. Dead escort add with codex pactedCount=1, BUT escort still has shield > 0 (engine zeroes shield on pact)
    const deadWithShield = buildSynthesizedF5AbyssFumeTurn2P3Save(start3, {
      damageDealt: 120,
      enemyShieldBroken: false,
      pactAttempts: 1,
      pactsAttempted: 1,
      pactsSucceeded: 1,
      enemyEnrageStacks: 0,
      escortHp: 0,
      escortShield: 5,
      escortCodexPactedCount: 1,
    });
    const store3 = new MemoryStorage();
    writeHashValidSave(store3, deadWithShield);
    expect(loadRunSave(store3).status).toBe('corrupted');

    // 3. Positive control: legitimate pacted non-boss escort replacement (dead escort hp=0/shield=0,
    //    codex pactedCount>=1, replaced beast_* party member at floor level & hostility=0,
    //    damageTaken>0, creaturesLost>=1, and pacted echo_torch passive pierce-shield species in codex) MUST load 'ok'
    const baseLegit = buildSynthesizedF5AbyssFumeTurn2P3Save(start3, {
      damageDealt: 120,
      enemyShieldBroken: false,
      pactAttempts: 1,
      pactsAttempted: 1,
      pactsSucceeded: 1,
      enemyEnrageStacks: 0,
      escortHp: 0,
      escortShield: 0,
      escortCodexPactedCount: 1,
    });
    const deadEscort = baseLegit.battle!.enemies[1]!;
    const replacedMembers = baseLegit.party.members.map((m, idx) =>
      idx === 2
        ? {
            ...deadEscort,
            uid: 'beast_0000cafe',
            row: 'back' as const,
            level: baseLegit.floor,
            hp: Math.max(1, deadEscort.maxHp),
            shield: 0,
            hostility: 0,
            weakness: 0,
            statuses: [],
          }
        : m,
    );
    const nextParty = { ...baseLegit.party, members: replacedMembers };
    const nextEntries = {
      ...baseLegit.codex.entries,
      echo_torch: {
        speciesId: 'echo_torch',
        seenCount: Math.max(1, baseLegit.codex.entries['echo_torch']?.seenCount ?? 0),
        pactedCount: Math.max(1, baseLegit.codex.entries['echo_torch']?.pactedCount ?? 0),
        discoveredAffixes: baseLegit.codex.entries['echo_torch']?.discoveredAffixes ?? [],
      },
    };
    const nextPactedCount = Object.values(nextEntries).filter((e) => e.pactedCount > 0).length;
    const nextGlobalBonusBp =
      baseLegit.codex.totalSpeciesCount > 0
        ? Math.min(1000, Math.floor((nextPactedCount * 1000) / baseLegit.codex.totalSpeciesCount))
        : 0;
    const legitimateAddPactReplace: RunState = {
      ...baseLegit,
      party: nextParty,
      codex: {
        ...baseLegit.codex,
        entries: nextEntries,
        pactedSpeciesCount: nextPactedCount,
        globalBonusBp: nextGlobalBonusBp,
      },
      stats: {
        ...baseLegit.stats,
        damageTaken: Math.max(10, baseLegit.stats.damageTaken),
        creaturesLost: Math.max(1, baseLegit.stats.creaturesLost),
      },
      battle: {
        ...baseLegit.battle!,
        enemyIntents: buildEnemyIntents(
          baseLegit.battle!.enemies,
          nextParty.members[nextParty.activeIndex],
          2,
          CONTENT_PACK,
          {},
          3,
          nextParty.members,
          0,
          baseLegit.battle!.bossState,
        ),
        pactFactors: computePactFactors(
          baseLegit.battle!.enemies[0]!,
          nextParty,
          baseLegit.floorHostility,
          true,
          false,
          baseLegit.battle!.enemies.filter((e) => e.hp > 0).length,
          CONTENT_PACK,
          0,
          0,
          [],
          {},
          isBossPhaseLockedForPact(baseLegit.battle!.bossState, baseLegit.battle!.enemies[0]!),
        ),
      },
    };
    const okStore = new MemoryStorage();
    writeHashValidSave(okStore, legitimateAddPactReplace);
    expect(loadRunSave(okStore).status).toBe('ok');
  });
});

// =============================================================================
// [R74-9][P2] hasNewRelics, hasCodexChanged & global pact_resolved validation
// =============================================================================

describe('[R74-9][P2] hardens hasNewRelics / hasCodexChanged and globally cross-validates pact_resolved', () => {
  it('guards null, undefined, non-arrays, sparse holes, and [null] entries in hasNewRelics', () => {
    const baseRun = createRun(74901, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const meta0 = mergeMetaFromRun(null, baseRun);
    const validRelic: RelicInstance = {
      id: CONTENT_PACK.relics[0]!.id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    };
    const runWithRelic: RunState = { ...baseRun, relics: [validRelic] };
    const metaWithRelic = mergeMetaFromRun(meta0, runWithRelic);

    // Malformed hasNewRelics inputs never throw TypeError
    expect(() =>
      hasNewRelics([null] as unknown as MetaProgress, [null] as unknown as RunState),
    ).not.toThrow();
    expect(
      hasNewRelics([null] as unknown as MetaProgress, [null] as unknown as RunState),
    ).toBe(false);
    expect(hasNewRelics(null, null as unknown as RunState)).toBe(false);
    expect(
      hasNewRelics(meta0, {
        ...baseRun,
        relics: [null, undefined] as unknown as readonly RelicInstance[],
      }),
    ).toBe(false);

    const sparseWithNew = new Array<RelicInstance>(3);
    sparseWithNew[2] = validRelic;
    expect(hasNewRelics(meta0, { ...baseRun, relics: sparseWithNew })).toBe(true);
    expect(hasNewRelics(metaWithRelic, { ...baseRun, relics: sparseWithNew })).toBe(false);
    expect(
      hasNewRelics(
        { ...meta0, unlockedRelicIds: [null, validRelic.id] as unknown as readonly string[] },
        { ...baseRun, relics: [null, validRelic] as unknown as readonly RelicInstance[] },
      ),
    ).toBe(false);

    // Positive controls on valid relics
    expect(hasNewRelics(meta0, runWithRelic)).toBe(true);
    expect(hasNewRelics(metaWithRelic, runWithRelic)).toBe(false);
  });

  it('guards null, undefined, non-records, and malformed entries/discoveredAffixes in hasCodexChanged', () => {
    const baseRun = createRun(74901, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });

    // Malformed hasCodexChanged inputs never throw TypeError
    expect(() =>
      hasCodexChanged(null as unknown as CodexSnapshot, baseRun.codex),
    ).not.toThrow();
    expect(hasCodexChanged(null as unknown as CodexSnapshot, baseRun.codex)).toBe(true);
    expect(() =>
      hasCodexChanged(baseRun.codex, null as unknown as CodexSnapshot),
    ).not.toThrow();
    expect(hasCodexChanged(baseRun.codex, null as unknown as CodexSnapshot)).toBe(true);
    expect(
      hasCodexChanged(null as unknown as CodexSnapshot, null as unknown as CodexSnapshot),
    ).toBe(false);
    expect(
      hasCodexChanged(
        { ...baseRun.codex, entries: null } as unknown as CodexSnapshot,
        baseRun.codex,
      ),
    ).toBe(true);
    expect(
      hasCodexChanged(
        {
          ...baseRun.codex,
          entries: { ...baseRun.codex.entries, echo_eave: null },
        } as unknown as CodexSnapshot,
        baseRun.codex,
      ),
    ).toBe(true);
    expect(() =>
      hasCodexChanged(
        {
          ...baseRun.codex,
          entries: {
            ...baseRun.codex.entries,
            echo_eave: {
              speciesId: 'echo_eave',
              seenCount: 1,
              pactedCount: 1,
              discoveredAffixes: null,
            },
          },
        } as unknown as CodexSnapshot,
        baseRun.codex,
      ),
    ).not.toThrow();

    // Positive control on valid codex
    expect(hasCodexChanged(baseRun.codex, baseRun.codex)).toBe(false);
  });

  it('rejects forged pact_resolved saves globally across battle and explore phases while accepting all genuine pact outcomes', () => {
    const battleStart = enterFirstNormalBattle(74902);
    const enemy = battleStart.battle!.enemies[0]!;
    const exploreRun = createRun(74903, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });

    // 1. Battle save with forged pact_resolved and zero stats/attempt
    const forgedBattleZeroStats: RunState = {
      ...battleStart,
      lastEvents: [
        {
          type: 'pact_resolved',
          speciesId: enemy.speciesId,
          succeeded: true,
          chanceBp: 5000,
          enraged: false,
        },
      ],
    };
    const s1 = new MemoryStorage();
    writeHashValidSave(s1, forgedBattleZeroStats);
    expect(loadRunSave(s1).status).toBe('corrupted');

    // 2. Explore save with forged pact_resolved and zero stats/attempt
    const forgedExploreZeroStats: RunState = {
      ...exploreRun,
      lastEvents: [
        {
          type: 'pact_resolved',
          speciesId: 'echo_eave',
          succeeded: true,
          chanceBp: 6000,
          enraged: false,
        },
      ],
    };
    const s2 = new MemoryStorage();
    writeHashValidSave(s2, forgedExploreZeroStats);
    expect(loadRunSave(s2).status).toBe('corrupted');

    // 3. Battle save with stats >= 1 and codex pactedCount >= 1, BUT missing preceding pact_attempted
    const existingEntry = battleStart.codex.entries[enemy.speciesId];
    const entriesWithPact = {
      ...battleStart.codex.entries,
      [enemy.speciesId]: {
        speciesId: enemy.speciesId,
        seenCount: Math.max(1, existingEntry?.seenCount ?? 1),
        pactedCount: 1,
        discoveredAffixes: existingEntry?.discoveredAffixes ?? [],
      },
    };
    const pactedCount = Object.values(entriesWithPact).filter((e) => e.pactedCount > 0).length;
    const codexWithPact: CodexSnapshot = {
      ...battleStart.codex,
      entries: entriesWithPact,
      pactedSpeciesCount: pactedCount,
      globalBonusBp: Math.min(
        1000,
        Math.floor((pactedCount * 1000) / battleStart.codex.totalSpeciesCount),
      ),
    };
    const missingPrecedingAttempt: RunState = {
      ...battleStart,
      codex: codexWithPact,
      stats: { ...battleStart.stats, pactsAttempted: 1, pactsSucceeded: 1 },
      battle: { ...battleStart.battle!, pactAttempts: 1 },
      lastEvents: [
        {
          type: 'pact_resolved',
          speciesId: enemy.speciesId,
          succeeded: true,
          chanceBp: 5000,
          enraged: false,
        },
      ],
    };
    const s3 = new MemoryStorage();
    writeHashValidSave(s3, missingPrecedingAttempt);
    expect(loadRunSave(s3).status).toBe('corrupted');

    // 4. Preceding pact_attempted present, stats >= 1, succeeded: true, BUT codex pactedCount === 0
    const entriesZeroPact = {
      ...battleStart.codex.entries,
      [enemy.speciesId]: {
        speciesId: enemy.speciesId,
        seenCount: Math.max(1, existingEntry?.seenCount ?? 1),
        pactedCount: 0,
        discoveredAffixes: existingEntry?.discoveredAffixes ?? [],
      },
    };
    const zeroPactSpeciesCount = Object.values(entriesZeroPact).filter(
      (e) => e.pactedCount > 0,
    ).length;
    const forgedZeroCodexPact: RunState = {
      ...battleStart,
      codex: {
        ...battleStart.codex,
        entries: entriesZeroPact,
        pactedSpeciesCount: zeroPactSpeciesCount,
        globalBonusBp: Math.min(
          1000,
          Math.floor((zeroPactSpeciesCount * 1000) / battleStart.codex.totalSpeciesCount),
        ),
      },
      stats: { ...battleStart.stats, pactsAttempted: 1, pactsSucceeded: 1 },
      battle: { ...battleStart.battle!, pactAttempts: 1 },
      lastEvents: [
        {
          type: 'pact_attempted',
          speciesId: enemy.speciesId,
          targetUid: enemy.uid,
          chanceBp: 5000,
        },
        {
          type: 'pact_resolved',
          speciesId: enemy.speciesId,
          succeeded: true,
          chanceBp: 5000,
          enraged: false,
        },
      ],
    };
    const s4 = new MemoryStorage();
    writeHashValidSave(s4, forgedZeroCodexPact);
    expect(loadRunSave(s4).status).toBe('corrupted');

    // 5. Preceding pact_attempted + valid codex + pactsAttempted=1, BUT stats.pactsSucceeded === 0
    const forgedZeroSucceededStat: RunState = {
      ...battleStart,
      codex: codexWithPact,
      stats: { ...battleStart.stats, pactsAttempted: 1, pactsSucceeded: 0 },
      battle: { ...battleStart.battle!, pactAttempts: 1 },
      lastEvents: [
        {
          type: 'pact_attempted',
          speciesId: enemy.speciesId,
          targetUid: enemy.uid,
          chanceBp: 5000,
        },
        {
          type: 'pact_resolved',
          speciesId: enemy.speciesId,
          succeeded: true,
          chanceBp: 5000,
          enraged: false,
        },
      ],
    };
    const s5 = new MemoryStorage();
    writeHashValidSave(s5, forgedZeroSucceededStat);
    expect(loadRunSave(s5).status).toBe('corrupted');

    // 6. Failed pact_resolved with zero stats.pactsAttempted
    const forgedFailedZeroStats: RunState = {
      ...battleStart,
      lastEvents: [
        {
          type: 'pact_attempted',
          speciesId: enemy.speciesId,
          targetUid: enemy.uid,
          chanceBp: 2500,
        },
        {
          type: 'pact_resolved',
          speciesId: enemy.speciesId,
          succeeded: false,
          chanceBp: 2500,
          enraged: true,
        },
      ],
    };
    const s6 = new MemoryStorage();
    writeHashValidSave(s6, forgedFailedZeroStats);
    expect(loadRunSave(s6).status).toBe('corrupted');

    // Positive controls: EVERY genuine pact path produced by step() MUST load 'ok'!
    // P1. Genuine failed pact in battle (phase === 'battle', enraged === true)
    const genuineFailed = runPactStepWithOutcome(battleStart, 0, false);
    expect(genuineFailed.phase).toBe('battle');
    const p1Store = new MemoryStorage();
    writeHashValidSave(p1Store, genuineFailed);
    expect(loadRunSave(p1Store).status).toBe('ok');

    // P2. Genuine full-party (3/3) replacement pact (replaceSlotIndex: 1)
    const genuineReplace = runPactStepWithOutcome(battleStart, 0, true, 1);
    const p2Store = new MemoryStorage();
    writeHashValidSave(p2Store, genuineReplace);
    expect(loadRunSave(p2Store).status).toBe('ok');

    // P3. Genuine codex-only Shift+P pact (replaceSlotIndex: -1)
    const genuineCodexOnly = runPactStepWithOutcome(battleStart, 0, true, -1);
    const p3Store = new MemoryStorage();
    writeHashValidSave(p3Store, genuineCodexOnly);
    expect(loadRunSave(p3Store).status).toBe('ok');

    // P4. Genuine 1-member party recruitment pact ending battle (phase === 'explore', battle === null)
    const smallPartyBattle = enterFirstNormalBattle(74904, ['echo_eave']);
    const singleEnemyBattle: RunState = {
      ...smallPartyBattle,
      battle: {
        ...smallPartyBattle.battle!,
        enemies: smallPartyBattle.battle!.enemies.map((e, idx) =>
          idx === 0 ? e : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const genuineExploreVictoryPact = runPactStepWithOutcome(singleEnemyBattle, 0, true);
    expect(genuineExploreVictoryPact.phase).toBe('explore');
    expect(genuineExploreVictoryPact.battle).toBeNull();
    const p4Store = new MemoryStorage();
    writeHashValidSave(p4Store, genuineExploreVictoryPact);
    expect(loadRunSave(p4Store).status).toBe('ok');

    // P5. Genuine multi-enemy ongoing battle pact (phase === 'battle', one enemy pacted & another alive)
    if (battleStart.battle!.enemies.length >= 2) {
      const ongoingPact = runPactStepWithOutcome(battleStart, 0, true, 1);
      expect(ongoingPact.phase).toBe('battle');
      expect(ongoingPact.battle).not.toBeNull();
      const p5Store = new MemoryStorage();
      writeHashValidSave(p5Store, ongoingPact);
      expect(loadRunSave(p5Store).status).toBe('ok');
    }
  });
});

// =============================================================================
// [R75-5][P1] Null / empty-party crashes in handleBattleSwitch & relics.ts
// =============================================================================

describe('[R75-5][P1] guards null/empty party and malformed inputs in handleBattleSwitch and relics.ts exports', () => {
  it('handleBattleSwitch safely returns action_ignored (no_active_creature) when battle is absent and party is null/empty/malformed or toIndex is OOB', () => {
    const base = createRun(75501, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
    });
    const nextTick = base.tick + 1;

    // 1. party === null with battle === null
    const nullPartyState = { ...base, battle: null, party: null as unknown as PartyState };
    const resNullParty = handleBattleSwitch(nullPartyState, 0, nextTick, CONTENT_PACK);
    expect(resNullParty.tick).toBe(nextTick);
    expect(resNullParty.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'switch_active', reason: 'no_active_creature' },
    ]);

    // 2. party.members === [] with battle === null
    const emptyPartyState: RunState = {
      ...base,
      battle: null,
      party: { ...base.party, members: [] },
    };
    const resEmptyParty = handleBattleSwitch(emptyPartyState, 0, nextTick, CONTENT_PACK);
    expect(resEmptyParty.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'switch_active', reason: 'no_active_creature' },
    ]);

    // 3. party.members === null with battle === undefined
    const nullMembersState = {
      ...base,
      battle: undefined as unknown as RunState['battle'],
      party: { ...base.party, members: null as unknown as readonly CreatureInstance[] },
    };
    const resNullMembers = handleBattleSwitch(nullMembersState, 0, nextTick, CONTENT_PACK);
    expect(resNullMembers.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'switch_active', reason: 'no_active_creature' },
    ]);

    // 4. Out-of-bounds toIndex (-1, 9, NaN) with valid party and battle === null
    for (const badIdx of [-1, 9, Number.NaN]) {
      const resOob = handleBattleSwitch(base, badIdx, nextTick, CONTENT_PACK);
      expect(resOob.lastEvents).toEqual([
        { type: 'action_ignored', inputType: 'switch_active', reason: 'no_active_creature' },
      ]);
    }

    // 5. Positive control: valid switch with battle === null still switches cleanly
    const resValid = handleBattleSwitch(base, 1, nextTick, CONTENT_PACK);
    expect(resValid.party.activeIndex).toBe(1);
    expect(resValid.lastEvents).toEqual([{ type: 'active_switched', fromIndex: 0, toIndex: 1 }]);
  });

  it('guards null/malformed inputs in computeRelicCombatProfile', () => {
    const battleRun = enterFirstNormalBattle(75502);
    const validRelics: readonly RelicInstance[] = [
      {
        id: CONTENT_PACK.relics[0]!.id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      },
    ];
    const malformedContent = {
      ...CONTENT_PACK,
      relics: null,
      affixes: null,
    } as unknown as ContentPack;

    expect(() =>
      computeRelicCombatProfile(validRelics, null as unknown as PartyState, CONTENT_PACK),
    ).not.toThrow();
    expect(() =>
      computeRelicCombatProfile(
        [null] as unknown as readonly RelicInstance[],
        null as unknown as PartyState,
        malformedContent,
      ),
    ).not.toThrow();
    expect(
      computeRelicCombatProfile(
        validRelics,
        battleRun.party,
        null as unknown as ContentPack,
      ).hasActiveEffects,
    ).toBe(false);
  });

  it('guards null/malformed inputs in resolveAttackerRelicModifiers', () => {
    const battleRun = enterFirstNormalBattle(75502);
    const validAttacker = battleRun.party.members[0]!;
    const validRelics: readonly RelicInstance[] = [
      {
        id: CONTENT_PACK.relics[0]!.id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      },
    ];
    const malformedContent = {
      ...CONTENT_PACK,
      relics: null,
      affixes: null,
    } as unknown as ContentPack;

    expect(() =>
      resolveAttackerRelicModifiers(
        validRelics,
        null as unknown as CreatureInstance,
        'fire',
        CONTENT_PACK,
      ),
    ).not.toThrow();
    expect(
      resolveAttackerRelicModifiers(
        validRelics,
        null as unknown as CreatureInstance,
        'fire',
        CONTENT_PACK,
      ),
    ).toEqual(EMPTY_ATTACKER_RELIC_MODIFIERS);
    expect(() =>
      resolveAttackerRelicModifiers(
        [null] as unknown as readonly RelicInstance[],
        { ...validAttacker, affixes: null as unknown as readonly string[] },
        'fire',
        malformedContent,
      ),
    ).not.toThrow();
    expect(
      resolveAttackerRelicModifiers(
        validRelics,
        validAttacker,
        'fire',
        null as unknown as ContentPack,
      ),
    ).toEqual(EMPTY_ATTACKER_RELIC_MODIFIERS);
  });

  it('guards null/malformed inputs in applyRelicPickupMaxHpMod', () => {
    const battleRun = enterFirstNormalBattle(75502);
    const malformedContent = {
      ...CONTENT_PACK,
      relics: null,
      affixes: null,
    } as unknown as ContentPack;

    const resNullParty = applyRelicPickupMaxHpMod(
      null as unknown as PartyState,
      'relic_scorched_tallies',
      CONTENT_PACK,
    );
    expect(Array.isArray(resNullParty.members)).toBe(true);
    expect(resNullParty.members).toEqual([]);

    const resNullMembers = applyRelicPickupMaxHpMod(
      { activeIndex: 0, maxSize: 3, members: null as unknown as readonly CreatureInstance[] },
      'relic_scorched_tallies',
      CONTENT_PACK,
    );
    expect(Array.isArray(resNullMembers.members)).toBe(true);

    expect(
      applyRelicPickupMaxHpMod(
        battleRun.party,
        'relic_scorched_tallies',
        null as unknown as ContentPack,
      ),
    ).toBe(battleRun.party);
    expect(
      applyRelicPickupMaxHpMod(
        battleRun.party,
        'relic_scorched_tallies',
        malformedContent,
      ),
    ).toBe(battleRun.party);

    // Positive control: real modify_max_hp_bp relic still scales valid party
    const scaledParty = applyRelicPickupMaxHpMod(
      battleRun.party,
      'relic_scorched_tallies',
      CONTENT_PACK,
    );
    expect(scaledParty.members[0]!.maxHp).not.toBe(battleRun.party.members[0]!.maxHp);
  });

  it('guards null/malformed inputs in applyBattleStartRelicAndAffixHooks', () => {
    const battleRun = enterFirstNormalBattle(75502);
    const validRelics: readonly RelicInstance[] = [
      {
        id: CONTENT_PACK.relics[0]!.id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      },
    ];

    const resNullParams = applyBattleStartRelicAndAffixHooks(
      null as unknown as Parameters<typeof applyBattleStartRelicAndAffixHooks>[0],
    );
    expect(resNullParams).toEqual({
      party: { activeIndex: 0, maxSize: 3, members: [] },
      enemies: [],
    });

    const resNullFields = applyBattleStartRelicAndAffixHooks({
      party: null as unknown as PartyState,
      enemies: null as unknown as readonly CreatureInstance[],
      relics: [null] as unknown as readonly RelicInstance[],
      events: null as unknown as SimEvent[],
      content: CONTENT_PACK,
    });
    expect(resNullFields.party.members).toEqual([]);
    expect(resNullFields.enemies).toEqual([]);

    const resNullContent = applyBattleStartRelicAndAffixHooks({
      party: battleRun.party,
      enemies: battleRun.battle!.enemies,
      relics: validRelics,
      events: [],
      content: null as unknown as ContentPack,
    });
    expect(resNullContent.party).toBe(battleRun.party);
    expect(resNullContent.enemies).toBe(battleRun.battle!.enemies);
  });
});

// =============================================================================
// R2 Audit (a05fe436) Closures: [P1-1], [P1-2], [P2-1]
// =============================================================================

describe('[R75-R2][P1-1] strict pact_attempted / pact_resolved cardinality, species, phase exit & battle target binding', () => {
  it('rejects orphan pact_attempted, duplicate pairs per tick, and unknown speciesId', () => {
    const battleStart = enterFirstNormalBattle(75901);
    const enemy = battleStart.battle!.enemies[0]!;
    const genuineFailed = runPactStepWithOutcome(battleStart, 0, false);
    expect(genuineFailed.phase).toBe('battle');

    // Verify genuine baseline passes before mutating
    const baseStore = new MemoryStorage();
    writeHashValidSave(baseStore, genuineFailed);
    expect(loadRunSave(baseStore).status).toBe('ok');

    // 1. Orphan pact_attempted without pact_resolved (even with stats.pactsAttempted>=1 & battle.pactAttempts>=1)
    const orphanAttempt: RunState = {
      ...genuineFailed,
      lastEvents: genuineFailed.lastEvents.filter((ev) => ev.type !== 'pact_resolved'),
    };
    const s1 = new MemoryStorage();
    writeHashValidSave(s1, orphanAttempt);
    expect(loadRunSave(s1).status).toBe('corrupted');

    // 2. Duplicate pact_attempted / pact_resolved pairs in a single tick
    const attEv = genuineFailed.lastEvents.find((ev) => ev.type === 'pact_attempted')!;
    const resEv = genuineFailed.lastEvents.find((ev) => ev.type === 'pact_resolved')!;
    const duplicatePairs: RunState = {
      ...genuineFailed,
      stats: { ...genuineFailed.stats, pactsAttempted: 2 },
      battle: { ...genuineFailed.battle!, pactAttempts: 2, enemyEnrageStacks: 2 },
      lastEvents: [attEv, resEv, attEv, resEv],
    };
    const s2 = new MemoryStorage();
    writeHashValidSave(s2, duplicatePairs);
    expect(loadRunSave(s2).status).toBe('corrupted');

    // 3. Unknown / bogus speciesId ('fake_dragon_xyz') even with matching stats & codex entry
    const exploreRun = createRun(75902, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const bogusEntries = {
      ...exploreRun.codex.entries,
      fake_dragon_xyz: {
        speciesId: 'fake_dragon_xyz',
        seenCount: 1,
        pactedCount: 1,
        discoveredAffixes: [],
      },
    };
    const bogusPactedCount = Object.values(bogusEntries).filter((e) => e.pactedCount > 0).length;
    const bogusSpeciesSave: RunState = {
      ...exploreRun,
      stats: { ...exploreRun.stats, battlesWon: 1, pactsAttempted: 1, pactsSucceeded: 1 },
      codex: {
        ...exploreRun.codex,
        entries: bogusEntries,
        pactedSpeciesCount: bogusPactedCount,
        globalBonusBp: Math.min(
          1000,
          Math.floor((bogusPactedCount * 1000) / exploreRun.codex.totalSpeciesCount),
        ),
      },
      lastEvents: [
        {
          type: 'pact_attempted',
          speciesId: 'fake_dragon_xyz',
          targetUid: enemy.uid,
          chanceBp: 5000,
        },
        {
          type: 'pact_resolved',
          speciesId: 'fake_dragon_xyz',
          succeeded: true,
          chanceBp: 5000,
          enraged: false,
        },
        { type: 'phase_changed', from: 'battle', to: 'explore' },
      ],
    };
    const s3 = new MemoryStorage();
    writeHashValidSave(s3, bogusSpeciesSave);
    expect(loadRunSave(s3).status).toBe('corrupted');
  });

  it('rejects non-battle pact_resolved without subsequent phase_changed(battle->phase) or explore/victory with battlesWon===0', () => {
    const smallBattle = enterFirstNormalBattle(75903, ['echo_eave']);
    const singleEnemyBattle: RunState = {
      ...smallBattle,
      battle: {
        ...smallBattle.battle!,
        enemies: smallBattle.battle!.enemies.map((e, idx) =>
          idx === 0 ? e : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const genuineExplorePact = runPactStepWithOutcome(singleEnemyBattle, 0, true);
    expect(genuineExplorePact.phase).toBe('explore');
    const okStore = new MemoryStorage();
    writeHashValidSave(okStore, genuineExplorePact);
    expect(loadRunSave(okStore).status).toBe('ok');

    // 4a. Non-battle (explore) pact_resolved missing subsequent phase_changed(battle -> explore)
    const missingPhaseExit: RunState = {
      ...genuineExplorePact,
      lastEvents: genuineExplorePact.lastEvents.filter((ev) => ev.type !== 'phase_changed'),
    };
    const s4a = new MemoryStorage();
    writeHashValidSave(s4a, missingPhaseExit);
    expect(loadRunSave(s4a).status).toBe('corrupted');

    // 4b. Non-battle (explore) pact_resolved WITH phase_changed(battle -> explore) BEFORE pact_resolved
    const phaseEv = genuineExplorePact.lastEvents.find((ev) => ev.type === 'phase_changed')!;
    const reorderedPhaseExit: RunState = {
      ...genuineExplorePact,
      lastEvents: [
        phaseEv,
        ...genuineExplorePact.lastEvents.filter((ev) => ev.type !== 'phase_changed'),
      ],
    };
    const s4b = new MemoryStorage();
    writeHashValidSave(s4b, reorderedPhaseExit);
    expect(loadRunSave(s4b).status).toBe('corrupted');

    // 4c. Non-battle (explore) pact_resolved with phase_changed(battle -> explore) BUT stats.battlesWon === 0
    const zeroBattlesWon: RunState = {
      ...genuineExplorePact,
      stats: { ...genuineExplorePact.stats, battlesWon: 0 },
    };
    const s4c = new MemoryStorage();
    writeHashValidSave(s4c, zeroBattlesWon);
    expect(loadRunSave(s4c).status).toBe('corrupted');
  });

  it('rejects battle-phase pact_resolved with mismatched targetUid/speciesId, living or shielded pacted target, or enemyEnrageStacks>=pactAttempts', () => {
    const battleStart = enterFirstNormalBattle(75904);
    expect(battleStart.battle!.enemies.length).toBeGreaterThanOrEqual(2);
    const ongoingSuccess = runPactStepWithOutcome(battleStart, 0, true, 1);
    expect(ongoingSuccess.phase).toBe('battle');
    const pactedEnemy = ongoingSuccess.battle!.enemies[0]!;
    const survivingEnemy = ongoingSuccess.battle!.enemies[1]!;
    expect(pactedEnemy.hp).toBe(0);
    expect(pactedEnemy.shield).toBe(0);
    expect(survivingEnemy.hp).toBeGreaterThan(0);

    // Baseline genuine ongoing pact passes
    const okStore = new MemoryStorage();
    writeHashValidSave(okStore, ongoingSuccess);
    expect(loadRunSave(okStore).status).toBe('ok');

    // 5a. pact_attempted.targetUid does not exist in battle.enemies
    const bogusTargetUid: RunState = {
      ...ongoingSuccess,
      lastEvents: ongoingSuccess.lastEvents.map((ev) =>
        ev.type === 'pact_attempted' ? { ...ev, targetUid: 'enemy_ghost_uid' } : ev,
      ),
    };
    const s5a = new MemoryStorage();
    writeHashValidSave(s5a, bogusTargetUid);
    expect(loadRunSave(s5a).status).toBe('corrupted');

    // 5b. pact_attempted.targetUid points to a different enemy whose speciesId mismatches (or is alive)
    const wrongEnemyUid: RunState = {
      ...ongoingSuccess,
      lastEvents: ongoingSuccess.lastEvents.map((ev) =>
        ev.type === 'pact_attempted' ? { ...ev, targetUid: survivingEnemy.uid } : ev,
      ),
    };
    const s5b = new MemoryStorage();
    writeHashValidSave(s5b, wrongEnemyUid);
    expect(loadRunSave(s5b).status).toBe('corrupted');

    // 6a. Battle-phase succeeded pact where matched target still has hp > 0
    const stillAliveTarget: RunState = {
      ...ongoingSuccess,
      battle: {
        ...ongoingSuccess.battle!,
        enemies: ongoingSuccess.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: 5 } : e,
        ),
      },
    };
    const s6a = new MemoryStorage();
    writeHashValidSave(s6a, stillAliveTarget);
    expect(loadRunSave(s6a).status).toBe('corrupted');

    // 6b. Battle-phase succeeded pact where matched target has hp===0 but shield > 0
    const stillShieldedTarget: RunState = {
      ...ongoingSuccess,
      battle: {
        ...ongoingSuccess.battle!,
        enemies: ongoingSuccess.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: 0, shield: 3 } : e,
        ),
      },
    };
    const s6b = new MemoryStorage();
    writeHashValidSave(s6b, stillShieldedTarget);
    expect(loadRunSave(s6b).status).toBe('corrupted');

    // 6c. Battle-phase succeeded pact where battle.enemyEnrageStacks >= battle.pactAttempts
    const enrageEqualsAttempts: RunState = {
      ...ongoingSuccess,
      battle: {
        ...ongoingSuccess.battle!,
        enemyEnrageStacks: ongoingSuccess.battle!.pactAttempts,
      },
    };
    const s6c = new MemoryStorage();
    writeHashValidSave(s6c, enrageEqualsAttempts);
    expect(loadRunSave(s6c).status).toBe('corrupted');
  });

  it('accepts genuine fail-pact->DoT-kill (explore), fail-pact->gameover (battlesWon===0), and F5 boss pact saves', () => {
    // Positive 1: Failed pact -> same-turn corrode DoT kills sole living enemy -> phase: 'explore', succeeded: false, battlesWon >= 1
    const dotBase = enterFirstNormalBattle(75905, ['echo_eave']);
    const dotPrepared: RunState = {
      ...dotBase,
      floorHostility: 0,
      party: {
        ...dotBase.party,
        members: dotBase.party.members.map((m) => ({ ...m, hp: 300, maxHp: 300 })),
      },
      battle: {
        ...dotBase.battle!,
        enemies: dotBase.battle!.enemies.map((e, idx) =>
          idx === 0
            ? {
                ...e,
                hp: 1,
                shield: 0,
                weakness: 5,
                hostility: 0,
                statuses: [{ id: 'corrode', stacks: 3, duration: 2 }],
              }
            : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const failThenDotKill = runPactStepWithOutcome(dotPrepared, 0, false);
    expect(failThenDotKill.phase).toBe('explore');
    expect(failThenDotKill.stats.battlesWon).toBeGreaterThanOrEqual(1);
    expect(
      failThenDotKill.lastEvents.some(
        (ev) => ev.type === 'pact_resolved' && ev.succeeded === false && ev.enraged === true,
      ),
    ).toBe(true);
    const dotStore = new MemoryStorage();
    writeHashValidSave(dotStore, failThenDotKill);
    expect(loadRunSave(dotStore).status).toBe('ok');

    // Positive 2: Failed pact -> enemy counterattack kills sole player creature -> phase: 'gameover', battlesWon === 0
    // Valid terminal-phase saves pass isValidRunStateShape and return { status: 'empty', reason: 'terminal_phase' } (NOT 'corrupted')
    const lethalBase = enterFirstNormalBattle(75906, ['echo_eave']);
    const lethalPrepared: RunState = {
      ...lethalBase,
      floorHostility: 0,
      party: {
        ...lethalBase.party,
        members: lethalBase.party.members.map((m) => ({ ...m, hp: 1, shield: 0 })),
      },
      battle: {
        ...lethalBase.battle!,
        enemies: lethalBase.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, atk: 500, hp: 20, shield: 0, weakness: 5, hostility: 0 } : e,
        ),
      },
    };
    const failThenGameover = runPactStepWithOutcome(lethalPrepared, 0, false);
    expect(failThenGameover.phase).toBe('gameover');
    expect(failThenGameover.stats.battlesWon).toBe(0);
    const goStore = new MemoryStorage();
    writeHashValidSave(goStore, failThenGameover);
    expect(loadRunSave(goStore)).toEqual({ status: 'empty', reason: 'terminal_phase' });

    // And stripping phase_changed(battle -> gameover) from failThenGameover MUST become 'corrupted'
    const forgedGameoverNoExit: RunState = {
      ...failThenGameover,
      lastEvents: failThenGameover.lastEvents.filter((ev) => ev.type !== 'phase_changed'),
    };
    const goForgedStore = new MemoryStorage();
    writeHashValidSave(goForgedStore, forgedGameoverNoExit);
    expect(loadRunSave(goForgedStore).status).toBe('corrupted');

    // Positive 3: Genuine F5 boss pact in Phase 3 -> explore with boss_defeated + phase_changed
    const f5Start = enterF5Boss(75907, 'corrode_fume', ['echo_well', 'seal_stele', 'corrode_rust']);
    const f5Boosted: RunState = {
      ...f5Start,
      party: {
        ...f5Start.party,
        members: f5Start.party.members.map((m, i) =>
          i === 0 ? { ...m, atk: 500, maxHp: 500, hp: 500 } : { ...m, maxHp: 500, hp: 500 },
        ),
      },
    };
    const f5P3 = step(f5Boosted, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(f5P3.phase).toBe('battle');
    expect(f5P3.battle?.bossState?.phase).toBe(3);
    const f5PactReady: RunState = {
      ...f5P3,
      floorHostility: 0,
      battle: {
        ...f5P3.battle!,
        enemies: f5P3.battle!.enemies.map((e, idx) =>
          idx === 0
            ? { ...e, hp: 5, shield: 0, weakness: 5, hostility: 0 }
            : { ...e, hp: 0, shield: 0 },
        ),
      },
    };
    const f5BossPacted = runPactStepWithOutcome(f5PactReady, 0, true, 1);
    expect(f5BossPacted.phase).toBe('explore');
    expect(
      f5BossPacted.lastEvents.some((ev) => ev.type === 'boss_defeated' && ev.outcome === 'pacted'),
    ).toBe(true);
    const f5Store = new MemoryStorage();
    writeHashValidSave(f5Store, f5BossPacted);
    expect(loadRunSave(f5Store).status).toBe('ok');
  });
});

describe('[R75-R2][P1-2] guards JSON-null and sparse RelicDef / AffixDef subfields across all 4 relics.ts exports', () => {
  it('never throws TypeError on downside:null, dungeonMod:null, sparse/null effects, null op, or null statusId in RelicDef & AffixDef', () => {
    const battleRun = enterFirstNormalBattle(75908);
    const sparseRelicEffects = new Array<unknown>(3);
    sparseRelicEffects[1] = { hook: 'on_hit', op: null };
    sparseRelicEffects[2] = {
      hook: 'on_hit',
      triggerStatusId: null,
      op: { op: 'apply_status', statusId: null, stacks: 1, duration: 1, target: 'enemy' },
    };

    const sparseAffixEffects = new Array<unknown>(3);
    sparseAffixEffects[1] = { hook: 'on_hit', op: null };
    sparseAffixEffects[2] = { hook: 'on_battle_start', op: null };

    const hostilePack: ContentPack = {
      ...CONTENT_PACK,
      relics: [
        {
          id: 'relic_null_subfields',
          name: 'Null Relic',
          description: 'Malformed JSON null fields',
          category: 'combat',
          rarity: 'common',
          synergyTags: [],
          upsideSummary: 'none',
          downsideSummary: 'none',
          dungeonMod: null as unknown as undefined,
          downside: null as unknown as undefined,
          effects: [
            null,
            { hook: 'on_battle_start', op: null },
            { hook: 'on_hit', op: { op: 'apply_status', statusId: null, stacks: 2, duration: 2, target: 'enemy' } },
          ] as unknown as ContentPack['relics'][number]['effects'],
        },
        {
          id: 'relic_sparse_effects',
          name: 'Sparse Relic',
          description: 'Sparse effects',
          category: 'combat',
          rarity: 'common',
          synergyTags: [],
          upsideSummary: 'none',
          downsideSummary: 'none',
          downside: { hook: 'on_hit', op: null } as unknown as undefined,
          effects: sparseRelicEffects as unknown as ContentPack['relics'][number]['effects'],
        },
      ],
      affixes: [
        {
          id: 'affix_null_effects',
          name: 'Null Effects Affix',
          description: 'Malformed affix with null effects',
          rarity: 'common',
          statMod: null as unknown as undefined,
          effects: null as unknown as undefined,
        },
        {
          id: 'affix_sparse_null_ops',
          name: 'Sparse Null Ops Affix',
          description: 'Malformed affix with sparse effects',
          rarity: 'common',
          statMod: { pactBonusBp: 100 },
          effects: sparseAffixEffects as unknown as ContentPack['affixes'][number]['effects'],
        },
      ],
    };

    const hostileRelics: readonly RelicInstance[] = [
      { id: 'relic_null_subfields', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      { id: 'relic_sparse_effects', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
    ];
    const affixMember: CreatureInstance = {
      ...battleRun.party.members[0]!,
      affixes: ['affix_null_effects', 'affix_sparse_null_ops'],
    };
    const affixParty: PartyState = {
      ...battleRun.party,
      members: [affixMember, ...battleRun.party.members.slice(1)],
    };

    // 1. computeRelicCombatProfile
    expect(() =>
      computeRelicCombatProfile(hostileRelics, affixParty, hostilePack),
    ).not.toThrow();

    // 2. resolveAttackerRelicModifiers
    expect(() =>
      resolveAttackerRelicModifiers(hostileRelics, affixMember, 'fire', hostilePack),
    ).not.toThrow();

    // 3. applyRelicPickupMaxHpMod
    expect(() =>
      applyRelicPickupMaxHpMod(affixParty, 'relic_null_subfields', hostilePack),
    ).not.toThrow();
    expect(() =>
      applyRelicPickupMaxHpMod(affixParty, 'relic_sparse_effects', hostilePack),
    ).not.toThrow();

    // 4. applyBattleStartRelicAndAffixHooks
    expect(() =>
      applyBattleStartRelicAndAffixHooks({
        party: affixParty,
        enemies: battleRun.battle!.enemies,
        relics: hostileRelics,
        events: [],
        content: hostilePack,
      }),
    ).not.toThrow();
  });
});

describe('[R75-R2][P2-1] hasCodexChanged detects undefined-value key mismatches', () => {
  it('returns true when prev and next have distinct own keys mapped to undefined, and false when own keys match', () => {
    const baseRun = createRun(75909, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const prevA = {
      ...baseRun.codex,
      entries: { a: undefined },
    } as unknown as CodexSnapshot;
    const nextB = {
      ...baseRun.codex,
      entries: { b: undefined },
    } as unknown as CodexSnapshot;
    const nextA = {
      ...baseRun.codex,
      entries: { a: undefined },
    } as unknown as CodexSnapshot;

    expect(hasCodexChanged(prevA, nextB)).toBe(true);
    expect(hasCodexChanged(prevA, nextA)).toBe(false);
  });
});
