import { describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import {
  KNOWN_AFFIX_IDS,
  KNOWN_RELIC_IDS,
  mergeMetaProgressMonotonic,
  normalizeValidatedMetaProgress,
  resolveEffectiveKnownSets,
} from '../src/save/chronicle';
import {
  buildHubRunLoadout,
  createDefaultMetaProgress,
  evaluateMetaProgress,
  resolveDefaultStarterSpeciesIds,
  resolvePackDifficulties,
  resolvePackUnlockRules,
  settleRunToMeta,
  updateHubSelection,
} from '../src/save/progression';
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  exportMetaBackupCode,
  importMetaBackupCode,
  isValidMetaProgress,
  loadRunSave,
  summarizeMetaChronicle,
  type StorageLike,
} from '../src/save/storage';
import { buildEnemyIntents, computePactFactors } from '../src/sim/battle/combat';
import {
  applyBattleStartRelicAndAffixHooks,
  collectCreatureAffixOnHitOps,
  computeRelicCombatProfile,
  resolveAttackerRelicModifiers,
} from '../src/sim/battle/relics';
import { isBossPhaseLockedForPact } from '../src/sim/boss/mechanics';
import { BOSS_ARCHETYPE_REGISTRY } from '../src/sim/boss/registry';
import {
  createRun,
  stateHash,
  step,
  type AffixDef,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type DungeonFloor,
  type EncounterNode,
  type PartyState,
  type Point,
  type RelicDef,
  type RelicInstance,
  type RunState,
  type SimEvent,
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

function writeHashValidSave(storage: StorageLike, state: RunState): void {
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796101200000,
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

function enterFirstNormalBattle(seed = 77101): RunState {
  const run = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  const enc = run.dungeon.encounters.find((e) => !e.resolved && e.tier !== 'boss');
  expect(enc).toBeDefined();
  const { from, dir } = findAdjacentMoveToTarget(run.dungeon, enc!.pos);
  const inBattle = step(
    {
      ...run,
      dungeon: {
        ...run.dungeon,
        playerPos: from,
      },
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
        dungeon: { ...state.dungeon, playerPos: { x: px, y: py }, encounters, shrines },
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

function buildF5AbyssFumeTurn2P3Save(start: RunState): RunState {
  const battle = start.battle!;
  const boss = battle.enemies[0]!;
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
    uid: 'enemy_summon_1_hardening0',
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
  const enemies3 = [p3Boss, battle.enemies[1]!, summonUnit];
  const bs3 = {
    ...battle.bossState!,
    phase: 3 as const,
    summonCount: 1,
    turnsSinceCharge: 0,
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
  const pf3 = computePactFactors(
    p3Boss,
    start.party,
    start.floorHostility,
    true,
    true,
    3,
    CONTENT_PACK,
    0,
    0,
    [boss.uid],
    {},
    isBossPhaseLockedForPact(bs3, p3Boss),
  );
  return {
    ...start,
    codex: {
      ...start.codex,
      entries: {
        ...start.codex.entries,
        corrode_moss: {
          speciesId: 'corrode_moss',
          seenCount: Math.max(1, start.codex.entries['corrode_moss']?.seenCount ?? 0),
          pactedCount: start.codex.entries['corrode_moss']?.pactedCount ?? 0,
          discoveredAffixes: start.codex.entries['corrode_moss']?.discoveredAffixes ?? [],
        },
      },
    },
    stats: { ...start.stats, damageDealt: 80 },
    battle: {
      ...battle,
      turn: 2,
      enemies: enemies3,
      enemyIntents: intents3,
      enemyShieldBroken: true,
      brokenEnemyUids: [boss.uid],
      bossState: bs3,
      pactFactors: pf3,
    },
    lastEvents: [{ type: 'fled', succeeded: false, hostilityDelta: 0 }],
  };
}

function makeSparseMalformedList<T>(validItem: T): readonly T[] {
  const arr = new Array<unknown>(6);
  arr[0] = null;
  // index 1 intentionally left as sparse array hole
  arr[2] = { id: 123 };
  arr[3] = { id: '   ' };
  arr[4] = ['array_item'];
  arr[5] = validItem;
  return arr as unknown as readonly T[];
}

function buildSparseMalformedPack(): ContentPack {
  const validSpecies = CONTENT_PACK.species[0]!;
  const validAffix = CONTENT_PACK.affixes[0]!;
  const validRelic = CONTENT_PACK.relics[0]!;
  const validDifficulty = {
    id: 'standard',
    order: 1,
    name: 'Standard',
    description: 'Standard',
    enemyScaleBp: 10000,
    enemyExtraShield: 0,
    floorHostilityStart: 0,
  };
  const validRule = CONTENT_PACK.unlockRules![0]!;

  const malformedRules = new Array<unknown>(7);
  malformedRules[0] = null;
  // index 1 hole
  malformedRules[2] = { id: 123 };
  malformedRules[3] = { id: '  ' };
  malformedRules[4] = { id: 'broken_rule_no_cond', condition: null, reward: null };
  malformedRules[5] = validRule;
  malformedRules[6] = ['not_an_object'];

  const malformedStarters = new Array<unknown>(5);
  malformedStarters[0] = null;
  // index 1 hole
  malformedStarters[2] = 456;
  malformedStarters[3] = '   ';
  malformedStarters[4] = validSpecies.id;

  return {
    ...CONTENT_PACK,
    species: makeSparseMalformedList(validSpecies),
    affixes: makeSparseMalformedList(validAffix),
    relics: makeSparseMalformedList(validRelic),
    difficulties: makeSparseMalformedList(validDifficulty),
    unlockRules: malformedRules as unknown as ContentPack['unlockRules'],
    defaultStarterSpeciesIds: malformedStarters as unknown as ContentPack['defaultStarterSpeciesIds'],
  };
}

function buildNonArrayPack(): ContentPack {
  return {
    ...CONTENT_PACK,
    species: null as unknown as ContentPack['species'],
    affixes: { bad: true } as unknown as ContentPack['affixes'],
    relics: 'not_an_array' as unknown as ContentPack['relics'],
    difficulties: { length: 1 } as unknown as ContentPack['difficulties'],
    unlockRules: 42 as unknown as ContentPack['unlockRules'],
    defaultStarterSpeciesIds: { length: 1 } as unknown as ContentPack['defaultStarterSpeciesIds'],
  };
}

function makeTestCreature(overrides?: Partial<CreatureInstance>): CreatureInstance {
  const sp = CONTENT_PACK.species[0]!;
  return {
    uid: 'party_0',
    speciesId: sp.id,
    element: sp.element,
    clan: sp.clan,
    row: 'front',
    level: 1,
    hp: 40,
    maxHp: 50,
    shield: 0,
    atk: 12,
    def: 6,
    spd: 8,
    charge: 0,
    maxCharge: 3,
    weakness: 0,
    hostility: 10,
    skillIds: [...sp.skillIds],
    affixes: [],
    statuses: [],
    ...overrides,
  };
}

// =============================================================================
// [P1-2] chronicle.ts / progression.ts / storage.ts malformed ContentPack & defs
// =============================================================================

describe('[P1-2] chronicle.ts malformed ContentPack hardening', () => {
  it('preserves zero-allocation fast path for default CONTENT_PACK in resolveEffectiveKnownSets', () => {
    const defRes = resolveEffectiveKnownSets();
    expect(defRes.pack).toBe(CONTENT_PACK);
    expect(defRes.knownSpeciesIds).toBeUndefined();
    expect(defRes.knownAffixIds).toBe(KNOWN_AFFIX_IDS);
    expect(defRes.knownRelicIds).toBe(KNOWN_RELIC_IDS);

    const samePackRes = resolveEffectiveKnownSets({ content: CONTENT_PACK });
    expect(samePackRes.knownSpeciesIds).toBeUndefined();
    expect(samePackRes.knownAffixIds).toBe(KNOWN_AFFIX_IDS);
    expect(samePackRes.knownRelicIds).toBe(KNOWN_RELIC_IDS);
  });

  it('safely filters sparse/null/non-string/whitespace ids and non-array fields in resolveEffectiveKnownSets', () => {
    const sparsePack = buildSparseMalformedPack();
    const res = resolveEffectiveKnownSets({ content: sparsePack });
    expect(res.knownSpeciesIds).toBeDefined();
    expect(Array.from(res.knownSpeciesIds!)).toEqual([CONTENT_PACK.species[0]!.id]);
    expect(Array.from(res.knownAffixIds)).toEqual([CONTENT_PACK.affixes[0]!.id]);
    expect(Array.from(res.knownRelicIds)).toEqual([CONTENT_PACK.relics[0]!.id]);

    const nonArrayPack = buildNonArrayPack();
    const resNonArray = resolveEffectiveKnownSets({ content: nonArrayPack });
    expect(resNonArray.knownSpeciesIds?.size).toBe(0);
    expect(resNonArray.knownAffixIds.size).toBe(0);
    expect(resNonArray.knownRelicIds.size).toBe(0);
  });

  it('does not throw in storage-reexported meta APIs with malformed custom ContentPack', () => {
    const sparsePack = buildSparseMalformedPack();
    const nonArrayPack = buildNonArrayPack();
    const validExport = exportMetaBackupCode(createDefaultMetaProgress(CONTENT_PACK), {
      content: CONTENT_PACK,
    });
    expect(validExport.ok).toBe(true);
    if (!validExport.ok) {
      return;
    }

    for (const pack of [sparsePack, nonArrayPack]) {
      const meta = createDefaultMetaProgress(pack);
      expect(() => isValidMetaProgress(meta, { content: pack })).not.toThrow();
      expect(isValidMetaProgress(meta, { content: pack })).toBe(false);

      expect(() => normalizeValidatedMetaProgress(meta, pack)).not.toThrow();
      expect(() => mergeMetaProgressMonotonic(meta, meta, pack)).not.toThrow();

      expect(() => summarizeMetaChronicle(meta, pack)).not.toThrow();

      const exported = exportMetaBackupCode(meta, { content: pack });
      expect(exported.ok).toBe(false);

      let importedReplace: ReturnType<typeof importMetaBackupCode> | undefined;
      expect(() => {
        importedReplace = importMetaBackupCode(validExport.code, undefined, {
          mode: 'replace',
          content: pack,
        });
      }).not.toThrow();
      expect(importedReplace?.ok).toBe(false);
      if (importedReplace && !importedReplace.ok) {
        expect(importedReplace.reason).not.toBe('invalid_format');
        expect(importedReplace.reason).not.toBe('checksum_mismatch');
      }

      let importedMerge: ReturnType<typeof importMetaBackupCode> | undefined;
      expect(() => {
        importedMerge = importMetaBackupCode(validExport.code, meta, {
          mode: 'merge',
          content: pack,
        });
      }).not.toThrow();
      expect(importedMerge?.ok).toBe(false);
      if (importedMerge && !importedMerge.ok) {
        expect(importedMerge.reason).not.toBe('invalid_format');
        expect(importedMerge.reason).not.toBe('checksum_mismatch');
      }
    }
  });
});

describe('[P1-2] progression.ts malformed ContentPack hardening', () => {
  it('safely handles sparse/null/invalid items and non-array fields across all progression resolvers', () => {
    const sparsePack = buildSparseMalformedPack();
    const sparseNoDefaultStarters: ContentPack = {
      ...sparsePack,
      defaultStarterSpeciesIds: [],
    };
    const nonArrayPack = buildNonArrayPack();

    expect(() => resolveDefaultStarterSpeciesIds(sparsePack)).not.toThrow();
    expect(resolveDefaultStarterSpeciesIds(sparsePack)).toEqual([CONTENT_PACK.species[0]!.id]);

    expect(() => resolveDefaultStarterSpeciesIds(sparseNoDefaultStarters)).not.toThrow();
    expect(resolveDefaultStarterSpeciesIds(sparseNoDefaultStarters)).toEqual([
      CONTENT_PACK.species[0]!.id,
    ]);

    expect(() => resolveDefaultStarterSpeciesIds(nonArrayPack)).not.toThrow();
    expect(resolveDefaultStarterSpeciesIds(nonArrayPack).length).toBeGreaterThan(0);

    expect(() => resolvePackDifficulties(sparsePack)).not.toThrow();
    expect(resolvePackDifficulties(sparsePack).some((d) => d.id === 'standard')).toBe(true);
    expect(() => resolvePackDifficulties(nonArrayPack)).not.toThrow();
    expect(resolvePackDifficulties(nonArrayPack).some((d) => d.id === 'standard')).toBe(true);

    expect(() => resolvePackUnlockRules(sparsePack)).not.toThrow();
    expect(() => resolvePackUnlockRules(nonArrayPack)).not.toThrow();

    expect(() => evaluateMetaProgress(null, sparsePack)).not.toThrow();
    expect(() => evaluateMetaProgress(null, nonArrayPack)).not.toThrow();

    const sparseMeta = createDefaultMetaProgress(sparsePack);
    expect(sparseMeta.codex.totalSpeciesCount).toBe(1);
    const nonArrayMeta = createDefaultMetaProgress(nonArrayPack);
    expect(nonArrayMeta.codex.totalSpeciesCount).toBe(1);

    expect(() => updateHubSelection(sparseMeta, {}, sparsePack)).not.toThrow();
    expect(() => updateHubSelection(nonArrayMeta, {}, nonArrayPack)).not.toThrow();
    expect(() => buildHubRunLoadout(sparseMeta, sparsePack)).not.toThrow();
    expect(() => buildHubRunLoadout(nonArrayMeta, nonArrayPack)).not.toThrow();

    const baseRun = createRun(77201, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const victoryRun: RunState = { ...baseRun, phase: 'victory' };
    expect(() => settleRunToMeta(sparseMeta, victoryRun, sparsePack)).not.toThrow();
    expect(() => settleRunToMeta(nonArrayMeta, victoryRun, nonArrayPack)).not.toThrow();
    expect(() => settleRunToMeta(nonArrayMeta, baseRun, nonArrayPack)).not.toThrow();
  });
});

describe('[P1-2] storage.ts malformed RelicDef / AffixDef / bossSpeciesDef.baseStats hardening', () => {
  it('does not throw in isValidCanonicalOnceKeyEntry when relicDef.effects or affixDef.effects is null/malformed', () => {
    const battleRun = enterFirstNormalBattle(77301);
    const baseRelic = CONTENT_PACK.relics[0]!;
    const baseAffix = CONTENT_PACK.affixes[0]!;

    const malformedRelicNullEffects: RelicDef = {
      ...baseRelic,
      id: 'audit_null_effects_relic',
      effects: null as unknown as RelicDef['effects'],
      downside: { op: null, oncePerBattle: true } as unknown as RelicDef['downside'],
    };
    const malformedRelicBadEntry: RelicDef = {
      ...baseRelic,
      id: 'audit_bad_entry_relic',
      effects: [
        null,
        { hook: 'on_hit', op: null, oncePerBattle: true },
      ] as unknown as RelicDef['effects'],
    };
    const malformedAffixNonArray: AffixDef = {
      ...baseAffix,
      id: 'audit_bad_affix',
      effects: 'not_array' as unknown as AffixDef['effects'],
    };
    const malformedAffixNullOp: AffixDef = {
      ...baseAffix,
      id: 'audit_null_op_affix',
      effects: [
        null,
        { hook: 'on_hit', op: null, oncePerBattle: true },
      ] as unknown as AffixDef['effects'],
    };

    const customPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, malformedRelicNullEffects, malformedRelicBadEntry],
      affixes: [...CONTENT_PACK.affixes, malformedAffixNonArray, malformedAffixNullOp],
    };

    const makeRelicInstance = (id: string): RelicInstance => ({
      id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    });

    const withNullEffectsRelic: RunState = {
      ...battleRun,
      relics: [makeRelicInstance(malformedRelicNullEffects.id)],
      battle: {
        ...battleRun.battle!,
        triggeredOnceKeys: [`relic:${malformedRelicNullEffects.id}:0`],
      },
    };
    const store1 = new MemoryStorage();
    writeHashValidSave(store1, withNullEffectsRelic);
    let res1: ReturnType<typeof loadRunSave> | undefined;
    expect(() => {
      res1 = loadRunSave(store1, { content: customPack });
    }).not.toThrow();
    expect(res1?.status).toBe('corrupted');

    const withBadEntryRelic: RunState = {
      ...battleRun,
      relics: [makeRelicInstance(malformedRelicBadEntry.id)],
      battle: {
        ...battleRun.battle!,
        triggeredOnceKeys: [`relic:${malformedRelicBadEntry.id}:1`],
      },
    };
    const store2 = new MemoryStorage();
    writeHashValidSave(store2, withBadEntryRelic);
    let res2: ReturnType<typeof loadRunSave> | undefined;
    expect(() => {
      res2 = loadRunSave(store2, { content: customPack });
    }).not.toThrow();
    expect(res2?.status).toBe('corrupted');

    const leaderUid = battleRun.party.members[0]!.uid;
    const withBadAffix: RunState = {
      ...battleRun,
      party: {
        ...battleRun.party,
        members: battleRun.party.members.map((m, idx) =>
          idx === 0 ? { ...m, affixes: [malformedAffixNonArray.id, malformedAffixNullOp.id] } : m,
        ),
      },
      battle: {
        ...battleRun.battle!,
        triggeredOnceKeys: [`${leaderUid}:affix:${malformedAffixNonArray.id}:0`],
      },
    };
    const store3 = new MemoryStorage();
    writeHashValidSave(store3, withBadAffix);
    let res3: ReturnType<typeof loadRunSave> | undefined;
    expect(() => {
      res3 = loadRunSave(store3, { content: customPack });
    }).not.toThrow();
    expect(res3?.status).toBe('corrupted');

    const withNullOpAffix: RunState = {
      ...withBadAffix,
      battle: {
        ...battleRun.battle!,
        triggeredOnceKeys: [`${leaderUid}:affix:${malformedAffixNullOp.id}:1`],
      },
    };
    const store4 = new MemoryStorage();
    writeHashValidSave(store4, withNullOpAffix);
    let res4: ReturnType<typeof loadRunSave> | undefined;
    expect(() => {
      res4 = loadRunSave(store4, { content: customPack });
    }).not.toThrow();
    expect(res4?.status).toBe('corrupted');
  });

  it('does not throw in partyCanTriggerMultiBossPhaseOnTurn1 when relicDef.effects is null or contains malformed ops', () => {
    const start = enterF5Boss(77401, 'corrode_fume', ['seal_stele']);
    const baseSave = buildF5AbyssFumeTurn2P3Save(start);
    const baseRelic = CONTENT_PACK.relics[0]!;
    const baseAffix = CONTENT_PACK.affixes[0]!;

    const makeRelicInstance = (id: string): RelicInstance => ({
      id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    });

    const malformedRelic: RelicDef = {
      ...baseRelic,
      id: 'audit_turn1_null_effects_relic',
      synergyTags: null as unknown as RelicDef['synergyTags'],
      effects: null as unknown as RelicDef['effects'],
      downside: { hook: 'on_hit', op: null } as unknown as RelicDef['downside'],
    };
    const malformedOpRelic: RelicDef = {
      ...baseRelic,
      id: 'audit_turn1_bad_op_relic',
      effects: [
        null,
        { hook: 'on_hit', op: null },
        {
          hook: 'on_hit',
          op: { op: 'apply_status', statusId: null, stacks: 1, duration: 2, target: 'enemy' },
        },
        {
          hook: 'on_hit',
          triggerStatusId: null,
          op: { op: 'apply_status', statusId: 'corrode', stacks: 1, duration: 2, target: 'enemy' },
        },
      ] as unknown as RelicDef['effects'],
    };
    const malformedAffix: AffixDef = {
      ...baseAffix,
      id: 'audit_turn1_bad_affix',
      effects: 'not_an_array' as unknown as AffixDef['effects'],
    };

    const malformedRelicValidTags: RelicDef = {
      ...baseRelic,
      id: 'audit_turn1_null_effects_valid_tags_relic',
      synergyTags: [],
      effects: null as unknown as RelicDef['effects'],
      downside: undefined,
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, malformedRelic, malformedRelicValidTags, malformedOpRelic],
      affixes: [...CONTENT_PACK.affixes, malformedAffix],
    };

    const saveNullEffects: RunState = {
      ...baseSave,
      party: {
        ...baseSave.party,
        members: baseSave.party.members.map((m, idx) =>
          idx === 0 ? { ...m, affixes: [malformedAffix.id] } : m,
        ),
      },
      relics: [makeRelicInstance(malformedRelic.id)],
    };
    const store1 = new MemoryStorage();
    writeHashValidSave(store1, saveNullEffects);
    let res1: ReturnType<typeof loadRunSave> | undefined;
    expect(() => {
      res1 = loadRunSave(store1, { content: customPack });
    }).not.toThrow();
    expect(res1?.status).toBe('corrupted');

    const saveNullEffectsValidTags: RunState = {
      ...baseSave,
      relics: [makeRelicInstance(malformedRelicValidTags.id)],
    };
    const store1b = new MemoryStorage();
    writeHashValidSave(store1b, saveNullEffectsValidTags);
    let res1b: ReturnType<typeof loadRunSave> | undefined;
    expect(() => {
      res1b = loadRunSave(store1b, { content: customPack });
    }).not.toThrow();
    expect(res1b?.status).toBe('corrupted');

    const saveBadOps: RunState = {
      ...baseSave,
      relics: [makeRelicInstance(malformedOpRelic.id)],
    };
    const store2 = new MemoryStorage();
    writeHashValidSave(store2, saveBadOps);
    let res2: ReturnType<typeof loadRunSave> | undefined;
    expect(() => {
      res2 = loadRunSave(store2, { content: customPack });
    }).not.toThrow();
    expect(res2?.status).toBe('corrupted');
  });

  it('does not throw in isValidBossBattleStateForSave when bossSpeciesDef.baseStats is null', () => {
    const start = enterF5Boss(77501, 'corrode_fume', ['echo_well', 'seal_stele']);
    const save = buildF5AbyssFumeTurn2P3Save(start);
    const nullBaseStatsPack: ContentPack = {
      ...CONTENT_PACK,
      species: CONTENT_PACK.species.map((sp) =>
        sp.id === 'corrode_fume'
          ? ({ ...sp, baseStats: null } as unknown as SpeciesDef)
          : sp,
      ),
    };
    const store = new MemoryStorage();
    writeHashValidSave(store, save);
    let loaded: ReturnType<typeof loadRunSave> | undefined;
    expect(() => {
      loaded = loadRunSave(store, { content: nullBaseStatsPack });
    }).not.toThrow();
    expect(loaded?.status).toBe('corrupted');
  });
});

// =============================================================================
// [P1-3] src/sim/battle/relics.ts malformed relic/affix/party/enemy hardening
// =============================================================================

describe('[P1-3] relics.ts malformed relic, affix, and battle-start hook hardening', () => {
  it('handles dungeonMod: null / non-object and malformed op / statusId in computeRelicCombatProfile', () => {
    const baseRelic = CONTENT_PACK.relics[0]!;
    const badRelic: RelicDef = {
      ...baseRelic,
      id: 'audit_malformed_profile_relic',
      dungeonMod: null as unknown as RelicDef['dungeonMod'],
      effects: [
        { hook: 'on_hit', op: 'not_an_object' },
        { hook: 'on_hit', op: [] },
        {
          hook: 'on_hit',
          op: { op: 'apply_status', statusId: null, stacks: 2, duration: 2, target: 'enemy' },
        },
        {
          hook: 'on_battle_start',
          op: { op: 'apply_status', statusId: 123, stacks: 2, duration: 2, target: 'self' },
        },
      ] as unknown as RelicDef['effects'],
      downside: { hook: 'on_hit', op: ['bad_downside_op'] } as unknown as RelicDef['downside'],
    };

    const customPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [badRelic],
    };
    const activeRelics: readonly RelicInstance[] = [
      { id: badRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
    ];

    expect(() => computeRelicCombatProfile(activeRelics, undefined, customPack)).not.toThrow();
    const profile = computeRelicCombatProfile(activeRelics, undefined, customPack);
    expect(profile.visionRadiusDelta).toBe(0);
    expect(profile.onHitStatusOps).toEqual([]);
    expect(profile.battleStartStatusesSelf).toEqual([]);
  });

  it('handles null/non-string statusId and triggerStatusId in recordTriggeredStatusOp via resolveAttackerRelicModifiers', () => {
    const baseRelic = CONTENT_PACK.relics[0]!;
    const badStatusRelic: RelicDef = {
      ...baseRelic,
      id: 'audit_bad_status_ops_relic',
      effects: [
        {
          hook: 'on_hit',
          op: { op: 'apply_status', statusId: null, stacks: 2, duration: 2, target: 'enemy' },
        },
        {
          hook: 'on_hit',
          triggerStatusId: null,
          op: { op: 'apply_status', statusId: 'corrode', stacks: 1, duration: 2, target: 'enemy' },
        },
        {
          hook: 'on_hit',
          triggerStatusId: null,
          op: { op: 'apply_weakness', stacks: 1, target: 'enemy' },
        },
        {
          hook: 'on_hit',
          triggerStatusId: 99,
          op: { op: 'apply_weakness', stacks: 1, target: 'enemy' },
        },
      ] as unknown as RelicDef['effects'],
    };

    const customPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [badStatusRelic],
    };
    const attacker = makeTestCreature();
    const relics: readonly RelicInstance[] = [
      { id: badStatusRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
    ];

    expect(() =>
      resolveAttackerRelicModifiers(relics, attacker, 'wood', customPack),
    ).not.toThrow();
    const mod = resolveAttackerRelicModifiers(relics, attacker, 'wood', customPack);
    expect(mod.onHitStatusOps.length).toBe(3);
  });

  it('handles null/non-string statusId, triggerStatusId, and non-object op in collectCreatureAffixOnHitOps', () => {
    const baseAffix = CONTENT_PACK.affixes[0]!;
    const badAffix: AffixDef = {
      ...baseAffix,
      id: 'audit_bad_on_hit_affix',
      effects: [
        { hook: 'on_hit', op: 'bad_op_string' },
        { hook: 'on_hit', op: ['bad_op_array'] },
        {
          hook: 'on_hit',
          triggerStatusId: null,
          op: { op: 'apply_status', statusId: 'corrode', stacks: 1, duration: 2, target: 'enemy' },
        },
        {
          hook: 'on_hit',
          op: { op: 'apply_status', statusId: null, stacks: 2, duration: 2, target: 'enemy' },
        },
        {
          hook: 'on_hit',
          triggerStatusId: 777,
          op: { op: 'apply_weakness', stacks: 1, target: 'enemy' },
        },
      ] as unknown as AffixDef['effects'],
    };

    const customPack: ContentPack = {
      ...CONTENT_PACK,
      affixes: [badAffix],
    };
    const attacker = makeTestCreature({ affixes: [badAffix.id] });

    expect(() => collectCreatureAffixOnHitOps(attacker, customPack)).not.toThrow();
    const ops = collectCreatureAffixOnHitOps(attacker, customPack);
    expect(ops.length).toBe(2);
  });

  it('guards null/non-array party.members and enemies and skips null/undefined entries in applyBattleStartRelicAndAffixHooks', () => {
    const baseRelic = CONTENT_PACK.relics[0]!;
    const battleStartRelic: RelicDef = {
      ...baseRelic,
      id: 'audit_battle_start_relic',
      effects: [
        { hook: 'on_battle_start', op: { op: 'add_shield', amount: 5, target: 'ally_active' } },
        { hook: 'on_battle_start', op: { op: 'modify_hostility', delta: 4 } },
        {
          hook: 'on_battle_start',
          op: { op: 'apply_status', statusId: 'corrode', stacks: 1, duration: 2, target: 'enemy' },
        },
      ],
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [battleStartRelic],
    };
    const relics: readonly RelicInstance[] = [
      { id: battleStartRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
    ];
    const validUnit = makeTestCreature({ uid: 'party_1', shield: 0, hp: 30, maxHp: 50 });
    const validEnemy = makeTestCreature({ uid: 'enemy_1', hostility: 10, hp: 40, maxHp: 40 });
    const events: SimEvent[] = [];

    expect(() =>
      applyBattleStartRelicAndAffixHooks({
        party: null as unknown as PartyState,
        enemies: [validEnemy],
        relics,
        events,
        content: customPack,
      }),
    ).not.toThrow();

    expect(() =>
      applyBattleStartRelicAndAffixHooks({
        party: {
          activeIndex: 0,
          maxSize: 3,
          members: null as unknown as readonly CreatureInstance[],
        },
        enemies: [validEnemy],
        relics,
        events,
        content: customPack,
      }),
    ).not.toThrow();

    expect(() =>
      applyBattleStartRelicAndAffixHooks({
        party: { activeIndex: 0, maxSize: 3, members: [validUnit] },
        enemies: null as unknown as readonly CreatureInstance[],
        relics,
        events,
        content: customPack,
      }),
    ).not.toThrow();

    const mixedParty: PartyState = {
      activeIndex: 2,
      maxSize: 3,
      members: [null, undefined, validUnit] as unknown as readonly CreatureInstance[],
    };
    const mixedEnemies = [null, undefined, validEnemy] as unknown as readonly CreatureInstance[];
    const mixedEvents: SimEvent[] = [];

    const res = applyBattleStartRelicAndAffixHooks({
      party: mixedParty,
      enemies: mixedEnemies,
      relics,
      events: mixedEvents,
      content: customPack,
    });
    expect(res.party.members[0]).toBeNull();
    expect(res.party.members[1]).toBeUndefined();
    expect(res.party.members[2]?.shield).toBe(5);
    expect(res.enemies[0]).toBeNull();
    expect(res.enemies[1]).toBeUndefined();
    expect(res.enemies[2]?.hostility).toBe(14);
  });
});
