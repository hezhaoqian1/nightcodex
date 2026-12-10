import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  DEFAULT_STARTER_SPECIES_IDS,
  META_SCHEMA_VERSION,
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  commitSettledRunToStorage,
  computeMetaHash,
  computePreRunBaselineHash,
  evaluateMetaProgress,
  exportMetaBackupCode,
  importMetaBackupCode,
  importMetaBackupToStorage,
  isValidMetaProgress,
  loadMetaSave,
  loadRunSave,
  parseBootQuery,
  resolveBootPlan,
  saveMetaProgress,
  saveRunState,
  type MetaHashInput,
  type MetaProgress,
  type RunPreRunBaseline,
  type StorageLike,
} from '../src/save/storage';
import { updateFloorVisibility } from '../src/sim/dungeon/fov';
import { buildEnemyIntents, computePactFactors } from '../src/sim/battle/combat';
import { serializeHostilityReliefByUid } from '../src/sim/battle/hostilityRelief';
import { isBossPhaseLockedForPact } from '../src/sim/boss/mechanics';
import { BOSS_ARCHETYPE_REGISTRY } from '../src/sim/boss/registry';
import {
  createRun,
  stateHash,
  step,
  type AffixDef,
  type CodexEntry,
  type CodexSnapshot,
  type ContentPack,
  type Direction,
  type EncounterNode,
  type FloorEncounterEntry,
  type Point,
  type RelicDef,
  type RunState,
  type SkillDef,
  type SpeciesDef,
} from '../src/sim/index';

class MemoryStorage implements StorageLike {
  public readonly store = new Map<string, string>();
  public setCalls = 0;
  public removeCalls = 0;

  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.setCalls += 1;
    this.store.set(key, value);
  }

  public removeItem(key: string): void {
    this.removeCalls += 1;
    this.store.delete(key);
  }
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function flipFirstHexChar(hex: string): string {
  const first = hex[0] ?? '0';
  const replacement = first === 'a' ? 'b' : 'a';
  return `${replacement}${hex.slice(1)}`;
}

function findAdjacentMoveToTarget(
  dungeon: RunState['dungeon'],
  target: Point,
): { readonly from: Point; readonly dir: Direction } {
  const candidates: ReadonlyArray<{ readonly dx: number; readonly dy: number; readonly dir: Direction }> = [
    { dx: -1, dy: 0, dir: 'right' },
    { dx: 1, dy: 0, dir: 'left' },
    { dx: 0, dy: -1, dir: 'down' },
    { dx: 0, dy: 1, dir: 'up' },
  ];
  for (const c of candidates) {
    const x = target.x + c.dx;
    const y = target.y + c.dy;
    if (
      x >= 0 &&
      y >= 0 &&
      x < dungeon.width &&
      y < dungeon.height &&
      dungeon.tiles[y * dungeon.width + x] !== 'wall' &&
      !dungeon.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y)
    ) {
      return { from: { x, y }, dir: c.dir };
    }
  }
  throw new Error(`No walkable neighbor around (${target.x}, ${target.y})`);
}

function enterFirstBattleWithPack(
  seed: number,
  pack: ContentPack,
  runOptions?: {
    readonly starterParty?: readonly { readonly speciesId: string; readonly affixes?: readonly string[] }[];
    readonly startingRelicIds?: readonly string[];
    readonly maxFloors?: number;
  },
): RunState {
  const run = createRun(seed, {
    starterParty: runOptions?.starterParty ?? [{ speciesId: 'echo_eave' }],
    startingRelicIds: runOptions?.startingRelicIds,
    maxFloors: runOptions?.maxFloors ?? 5,
    content: pack,
  });
  const enc = run.dungeon.encounters.find((e) => !e.resolved);
  if (enc === undefined) {
    throw new Error('Expected at least one unresolved encounter on Floor 1');
  }
  const { from, dir } = findAdjacentMoveToTarget(run.dungeon, enc.pos);
  const positionedDungeon = updateFloorVisibility({
    ...run.dungeon,
    playerPos: from,
    encounters: run.dungeon.encounters.map((e) =>
      e.id === enc.id ? { ...e, resolved: false, aiState: 'idle' as const } : { ...e, resolved: true },
    ),
  });
  const battle = step({ ...run, dungeon: positionedDungeon }, { type: 'move', dir }, pack);
  if (battle.phase !== 'battle' || battle.battle === null) {
    throw new Error(`Expected battle phase after stepping into ${enc.id}, got ${battle.phase}`);
  }
  return battle;
}

function writeRawRunPayload(
  storage: StorageLike,
  state: RunState,
  options?: {
    readonly savedAt?: number;
    readonly stateHashOverride?: string;
    readonly preRunBaseline?: RunPreRunBaseline;
    readonly baselineHashOverride?: string;
  },
): { readonly stateHash: string; readonly baselineHash?: string } {
  const computedStateHash = options?.stateHashOverride ?? stateHash(state);
  const computedBaselineHash =
    options?.preRunBaseline !== undefined
      ? (options.baselineHashOverride ?? computePreRunBaselineHash(computedStateHash, options.preRunBaseline))
      : options?.baselineHashOverride;
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: options?.savedAt ?? 1798000000000,
      stateHash: computedStateHash,
      state,
      ...(options?.preRunBaseline !== undefined ? { preRunBaseline: options.preRunBaseline } : {}),
      ...(computedBaselineHash !== undefined ? { baselineHash: computedBaselineHash } : {}),
    }),
  );
  return {
    stateHash: computedStateHash,
    ...(computedBaselineHash !== undefined ? { baselineHash: computedBaselineHash } : {}),
  };
}

function buildUnsortedLegacyCodex(
  totalSpeciesCount: number,
  pactedCount: number,
  unsortedAffixes: readonly string[],
): CodexSnapshot {
  const chosenSpecies = CONTENT_PACK.species.slice(0, pactedCount).map((s) => s.id);
  // Deliberately insert keys in reverse code-unit order to verify canonical key sorting
  const reversedKeys = [...chosenSpecies].sort((a, b) => compareCodeUnits(b, a));
  const entries: Record<string, CodexEntry> = {};
  for (let i = 0; i < reversedKeys.length; i += 1) {
    const id = reversedKeys[i]!;
    entries[id] = {
      speciesId: id,
      seenCount: i === 0 ? 5 : 2,
      pactedCount: i === 0 ? 2 : 1,
      discoveredAffixes: i < 2 ? [...unsortedAffixes] : [],
    };
  }
  const globalBonusBp = Math.min(1000, Math.floor((pactedCount * 1000) / totalSpeciesCount));
  return {
    entries,
    pactedSpeciesCount: pactedCount,
    totalSpeciesCount,
    globalBonusBp,
  };
}

function buildCustomExpansionPack(): {
  readonly pack: ContentPack;
  readonly customSpeciesId: string;
  readonly customAffixId: string;
  readonly customRelicId: string;
} {
  const baseEcho = CONTENT_PACK.species.find((s) => s.id === 'echo_eave')!;
  const customSpeciesId = 'echo_custom_lantern';
  const customAffixId = 'affix_custom_lantern_oath';
  const customRelicId = 'relic_custom_lantern_bell';

  const customSpecies: SpeciesDef = {
    ...baseEcho,
    id: customSpeciesId,
    name: '夜灯鸮',
    title: '残灯巡檐者',
    description: '栖于残殿灯笼梁上的回声夜兽，善以余振引契。',
    baseStats: {
      maxHp: 120,
      atk: 16,
      def: 8,
      spd: 15,
    },
    startingShield: 4,
    basePactBp: 3100,
    bondCondition: { kind: 'min_weakness', value: 1 },
  };

  const customAffix: AffixDef = {
    id: customAffixId,
    name: '灯誓',
    description: '在场结契率 +4%，每战首次命中额外施加 1 层回声。',
    rarity: 'rare',
    clanAffinity: 'echo',
    statMod: {
      pactBonusBp: 400,
    },
    effects: [
      {
        hook: 'on_hit',
        oncePerBattle: true,
        op: {
          op: 'apply_status',
          statusId: 'echo',
          stacks: 1,
          duration: 3,
          target: 'enemy',
        },
      },
    ],
  };

  const baseRelic = CONTENT_PACK.relics.find((r) => r.id === 'relic_night_lantern')!;
  const customRelic: RelicDef = {
    ...baseRelic,
    id: customRelicId,
    name: '青灯小铎',
    description: '自定义测试遗物，验证自定义内容包在基线与存档中的往返。',
  };

  const customEncounters: readonly FloorEncounterEntry[] = [
    {
      floorMin: 1,
      floorMax: 5,
      speciesId: customSpeciesId,
      weight: 100,
      tier: 'common',
      enemySlots: [{ speciesId: customSpeciesId, row: 'front', levelScaleBp: 10000 }],
    },
    {
      floorMin: 1,
      floorMax: 5,
      speciesId: customSpeciesId,
      weight: 100,
      tier: 'elite',
      enemySlots: [{ speciesId: customSpeciesId, row: 'front', levelScaleBp: 10000 }],
    },
    ...CONTENT_PACK.encounters.filter((e) => e.tier === 'boss'),
  ];

  const pack: ContentPack = {
    ...CONTENT_PACK,
    species: [...CONTENT_PACK.species, customSpecies],
    affixes: [...CONTENT_PACK.affixes, customAffix],
    relics: [...CONTENT_PACK.relics, customRelic],
    encounters: customEncounters,
  };

  return { pack, customSpeciesId, customAffixId, customRelicId };
}

describe('Save Migration, Custom ContentPack Round-Trip & Corrupted Save Hardening', () => {
  describe('1. Legacy Meta v1 -> v2 Migration & Canonicalization', () => {
    it.each([
      { totalSpeciesCount: 24, pactedCount: 12 },
      { totalSpeciesCount: 48, pactedCount: 14 },
      { totalSpeciesCount: 72, pactedCount: 20 },
      { totalSpeciesCount: 84, pactedCount: 24 },
    ])(
      'canonicalizes unsorted v1 codex affixes/keys & relics for historical roster size $totalSpeciesCount with stable metaHash across save/reload and backup round-trip',
      ({ totalSpeciesCount, pactedCount }) => {
        const storage = new MemoryStorage();
        // Unsorted code-unit order: stone_shell > sharp_fang > night_stride > deep_miasma
        const unsortedAffixes = [
          'affix_stone_shell',
          'affix_sharp_fang',
          'affix_night_stride',
          'affix_deep_miasma',
        ];
        const expectedSortedAffixes = [...unsortedAffixes].sort(compareCodeUnits);
        expect(unsortedAffixes).not.toEqual(expectedSortedAffixes);

        const unsortedRelics = ['relic_vermilion_cord', 'relic_night_lantern', 'relic_corrode_censer'];
        const expectedSortedRelics = [...unsortedRelics].sort(compareCodeUnits);
        expect(unsortedRelics).not.toEqual(expectedSortedRelics);

        const legacyCodex = buildUnsortedLegacyCodex(totalSpeciesCount, pactedCount, unsortedAffixes);
        const expectedKeysSorted = Object.keys(legacyCodex.entries).sort(compareCodeUnits);
        expect(Object.keys(legacyCodex.entries)).not.toEqual(expectedKeysSorted);

        storage.setItem(
          META_STORAGE_KEY,
          JSON.stringify({
            schemaVersion: 1,
            savedAt: 1795100000000,
            codex: legacyCodex,
            unlockedRelicIds: unsortedRelics,
            bestFloor: 5,
            runsCompleted: 1,
            runsAttempted: 3,
          }),
        );

        // 1. Load & migrate v1 -> v2
        const migrated = loadMetaSave(storage);
        expect(migrated.status).toBe('ok');
        if (migrated.status !== 'ok') return;

        expect(migrated.data.schemaVersion).toBe(META_SCHEMA_VERSION);
        expect(migrated.data.migratedFromVersion).toBe(1);
        expect(migrated.data.savedAt).toBe(1795100000000);
        // Preserves legacy roster totals verbatim (boot plan owns denominator healing)
        expect(migrated.data.codex.totalSpeciesCount).toBe(totalSpeciesCount);
        expect(migrated.data.codex.pactedSpeciesCount).toBe(pactedCount);
        expect(migrated.data.codex.globalBonusBp).toBe(legacyCodex.globalBonusBp);
        // Canonical code-unit ordering for entry keys, discoveredAffixes, and unlockedRelicIds
        expect(Object.keys(migrated.data.codex.entries)).toEqual(expectedKeysSorted);
        expect(migrated.data.unlockedRelicIds).toEqual(expectedSortedRelics);
        for (const [id, entry] of Object.entries(migrated.data.codex.entries)) {
          if (legacyCodex.entries[id]!.discoveredAffixes.length > 0) {
            expect(entry.discoveredAffixes).toEqual(expectedSortedAffixes);
          }
        }
        expect(migrated.data.metaHash).toBe(computeMetaHash(migrated.data));

        // 2. Persist migrated v2 and reload -> metaHash MUST stay byte-identical (no drift from affix sorting!)
        const saveRes = saveMetaProgress(migrated.data, storage, () => 1798000001000);
        expect(saveRes).toEqual({ ok: true });

        const reloaded = loadMetaSave(storage);
        expect(reloaded.status).toBe('ok');
        if (reloaded.status !== 'ok') return;

        expect(reloaded.data.migratedFromVersion).toBeUndefined();
        expect(reloaded.data.metaHash).toBe(migrated.data.metaHash);
        expect(reloaded.data.codex).toEqual(migrated.data.codex);
        expect(reloaded.data.unlockedRelicIds).toEqual(expectedSortedRelics);

        // 3. Export & re-import NC1 backup code from migrated payload cleanly
        const exported = exportMetaBackupCode(migrated.data);
        expect(exported.ok).toBe(true);
        if (!exported.ok) return;

        const imported = importMetaBackupCode(exported.code, undefined, {
          mode: 'replace',
          content: CONTENT_PACK,
        });
        expect(imported.ok).toBe(true);
        if (!imported.ok) return;
        expect(imported.meta.codex.pactedSpeciesCount).toBe(pactedCount);
        expect(imported.meta.codex.totalSpeciesCount).toBe(CONTENT_PACK.species.length);
        expect(imported.meta.unlockedRelicIds).toEqual(expectedSortedRelics);
        for (const [id, entry] of Object.entries(imported.meta.codex.entries)) {
          if (legacyCodex.entries[id]!.discoveredAffixes.length > 0) {
            expect(entry.discoveredAffixes).toEqual(expectedSortedAffixes);
          }
        }
      },
    );

    it('loads legacy v2 meta saves without optional chronicle/difficultyRecords or lastRunSummary.relicsCollected/codexBoundBefore and seamlessly appends settled runs', () => {
      const storage = new MemoryStorage();
      const starters = [...DEFAULT_STARTER_SPECIES_IDS];
      const entries: Record<string, CodexEntry> = {};
      for (const sid of starters) {
        entries[sid] = {
          speciesId: sid,
          seenCount: 2,
          pactedCount: 1,
          discoveredAffixes: [],
        };
      }
      const codex: CodexSnapshot = {
        entries,
        pactedSpeciesCount: starters.length,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: Math.floor((starters.length * 1000) / CONTENT_PACK.species.length),
      };
      const baseMeta: MetaProgress = {
        codex,
        unlockedRelicIds: ['relic_night_lantern'],
        bestFloor: 3,
        runsCompleted: 0,
        runsAttempted: 1,
      };
      const evaluated = evaluateMetaProgress(baseMeta, CONTENT_PACK);
      // Early v2 shape: no chronicle, no difficultyRecords, lastRunSummary lacks relicsCollected & codexBoundBefore
      const legacyV2Body: MetaHashInput = {
        schemaVersion: META_SCHEMA_VERSION,
        codex,
        unlockedRelicIds: ['relic_night_lantern'],
        bestFloor: 3,
        runsCompleted: 0,
        runsAttempted: 1,
        unlockedStarterIds: evaluated.unlockedStarterIds,
        unlockedStartingRelicIds: evaluated.unlockedStartingRelicIds,
        unlockedDifficultyIds: evaluated.unlockedDifficultyIds,
        unlockedRuleIds: evaluated.unlockedRuleIds,
        selectedStarterIds: starters,
        selectedStartingRelicId: null,
        selectedDifficultyId: 'standard',
        lastRunSummary: {
          outcome: 'gameover',
          floorReached: 3,
          maxFloors: 5,
          newlyPactedSpeciesIds: [starters[0]!],
          battlesWon: 4,
          difficultyId: 'standard',
          deathCause: 'floor_3_boss',
        },
        lastRunUnlocks: [],
      };
      const expectedHash = computeMetaHash(legacyV2Body);
      storage.setItem(
        META_STORAGE_KEY,
        JSON.stringify({
          ...legacyV2Body,
          savedAt: 1796000000000,
          metaHash: expectedHash,
        }),
      );

      const loaded = loadMetaSave(storage);
      expect(loaded.status).toBe('ok');
      if (loaded.status !== 'ok') return;

      expect(loaded.data.metaHash).toBe(expectedHash);
      expect(loaded.data.chronicle).toBeUndefined();
      expect(loaded.data.difficultyRecords).toBeUndefined();
      expect(loaded.data.lastRunSummary?.relicsCollected).toBeUndefined();
      expect(loaded.data.lastRunSummary?.codexBoundBefore).toBeUndefined();

      // Settle a new terminal victory run onto this legacy v2 meta
      const baseRun = createRun(7011, {
        starterParty: starters.map((speciesId) => ({ speciesId })),
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const victoryState: RunState = {
        ...baseRun,
        phase: 'victory',
        floor: 5,
        stats: {
          ...baseRun.stats,
          battlesWon: 7,
          maxFloorReached: 5,
        },
      };
      const committed = commitSettledRunToStorage(
        loaded.data,
        victoryState,
        CONTENT_PACK,
        storage,
        () => 1798000002000,
      );
      expect(committed.metaWrite).toEqual({ ok: true });
      expect(committed.meta.runsAttempted).toBe(2);
      expect(committed.meta.runsCompleted).toBe(1);
      expect(committed.meta.bestFloor).toBe(5);
      expect(committed.meta.chronicle?.length).toBe(1);
      expect(committed.meta.difficultyRecords?.standard?.victories).toBe(1);
      expect(committed.meta.lastRunSummary?.relicsCollected).toBe(0);
      expect(committed.meta.lastRunSummary?.codexBoundBefore).toBe(starters.length);

      const reloaded = loadMetaSave(storage);
      expect(reloaded.status).toBe('ok');
      if (reloaded.status !== 'ok') return;
      expect(reloaded.data.metaHash).toBe(computeMetaHash(reloaded.data));
      expect(reloaded.data.chronicle?.length).toBe(1);
      expect(reloaded.data.difficultyRecords?.standard?.victories).toBe(1);
    });
  });

  describe('2. Legacy Run v1 Migration (pactFactors.breakdown.bonusBp)', () => {
    it('upgrades legacy omitted-bonusBp mid-battle saves (positive & negative, with & without preRunBaseline) so immediate re-save succeeds', () => {
      // Positive bonusBp: relic_vermilion_cord (+1800) + affix_spirit_calm (+500) = +2300
      const posBattle = enterFirstBattleWithPack(9401, CONTENT_PACK, {
        starterParty: [{ speciesId: 'echo_eave', affixes: ['affix_spirit_calm'] }],
        startingRelicIds: ['relic_vermilion_cord'],
      });
      expect(posBattle.battle!.pactFactors.breakdown.bonusBp).toBe(2300);

      const { bonusBp: _strippedPos, ...legacyPosBreakdown } = posBattle.battle!.pactFactors.breakdown;
      void _strippedPos;
      const legacyPosState: RunState = {
        ...posBattle,
        battle: {
          ...posBattle.battle!,
          pactFactors: {
            ...posBattle.battle!.pactFactors,
            breakdown: legacyPosBreakdown,
          },
        },
      };

      // Case A: without preRunBaseline
      const storageNoBaseline = new MemoryStorage();
      const rawNoBaseline = writeRawRunPayload(storageNoBaseline, legacyPosState);
      const loadedNoBaseline = loadRunSave(storageNoBaseline);
      expect(loadedNoBaseline.status).toBe('ok');
      if (loadedNoBaseline.status !== 'ok') return;

      expect(loadedNoBaseline.data.migratedLegacyFields).toEqual(['pact_bonus_bp']);
      expect(loadedNoBaseline.data.state.battle!.pactFactors.breakdown.bonusBp).toBe(2300);
      expect(loadedNoBaseline.data.stateHash).toBe(stateHash(posBattle));
      expect(loadedNoBaseline.data.stateHash).toBe(stateHash(loadedNoBaseline.data.state));
      expect(loadedNoBaseline.data.stateHash).not.toBe(rawNoBaseline.stateHash);
      expect(loadedNoBaseline.data.preRunBaseline).toBeUndefined();
      expect(loadedNoBaseline.data.baselineHash).toBeUndefined();

      // Immediate re-save MUST succeed (previously failed with invalid_run_fields!)
      expect(saveRunState(loadedNoBaseline.data.state, storageNoBaseline, () => 1798000010000)).toEqual({
        ok: true,
      });
      const reloadedNoBaseline = loadRunSave(storageNoBaseline);
      expect(reloadedNoBaseline.status).toBe('ok');
      if (reloadedNoBaseline.status !== 'ok') return;
      expect(reloadedNoBaseline.data.migratedLegacyFields).toBeUndefined();
      expect(reloadedNoBaseline.data.stateHash).toBe(loadedNoBaseline.data.stateHash);
      expect(reloadedNoBaseline.data.state.battle!.pactFactors.breakdown.bonusBp).toBe(2300);

      // Case B: with preRunBaseline -> baselineHash MUST be recomputed against upgraded stateHash
      const storageWithBaseline = new MemoryStorage();
      const baseline: RunPreRunBaseline = {
        bestFloor: 4,
        unlockedRelicIds: ['relic_night_lantern'],
        unboundStarterIds: ['echo_eave'],
      };
      const rawWithBaseline = writeRawRunPayload(storageWithBaseline, legacyPosState, {
        preRunBaseline: baseline,
      });
      const loadedWithBaseline = loadRunSave(storageWithBaseline);
      expect(loadedWithBaseline.status).toBe('ok');
      if (loadedWithBaseline.status !== 'ok') return;

      expect(loadedWithBaseline.data.migratedLegacyFields).toEqual(['pact_bonus_bp']);
      expect(loadedWithBaseline.data.state.battle!.pactFactors.breakdown.bonusBp).toBe(2300);
      expect(loadedWithBaseline.data.stateHash).toBe(stateHash(loadedWithBaseline.data.state));
      expect(loadedWithBaseline.data.preRunBaseline).toEqual(baseline);
      expect(loadedWithBaseline.data.baselineHash).toBe(
        computePreRunBaselineHash(loadedWithBaseline.data.stateHash, baseline),
      );
      expect(loadedWithBaseline.data.baselineHash).not.toBe(rawWithBaseline.baselineHash);

      // Immediate re-save WITH preRunBaseline MUST succeed and reload identically without migration flag
      expect(
        saveRunState(loadedWithBaseline.data.state, storageWithBaseline, () => 1798000011000, {
          preRunBaseline: loadedWithBaseline.data.preRunBaseline,
        }),
      ).toEqual({ ok: true });
      const reloadedWithBaseline = loadRunSave(storageWithBaseline);
      expect(reloadedWithBaseline.status).toBe('ok');
      if (reloadedWithBaseline.status !== 'ok') return;
      expect(reloadedWithBaseline.data.migratedLegacyFields).toBeUndefined();
      expect(reloadedWithBaseline.data.stateHash).toBe(loadedWithBaseline.data.stateHash);
      expect(reloadedWithBaseline.data.baselineHash).toBe(loadedWithBaseline.data.baselineHash);
      expect(reloadedWithBaseline.data.preRunBaseline).toEqual(baseline);

      // Case C: negative expectedPactBonusBp (-100 from relic_echo_bell)
      const negBattle = enterFirstBattleWithPack(9402, CONTENT_PACK, {
        starterParty: [{ speciesId: 'echo_eave' }],
        startingRelicIds: ['relic_echo_bell'],
      });
      expect(negBattle.battle!.pactFactors.breakdown.bonusBp).toBe(-100);
      const { bonusBp: _strippedNeg, ...legacyNegBreakdown } = negBattle.battle!.pactFactors.breakdown;
      void _strippedNeg;
      const legacyNegState: RunState = {
        ...negBattle,
        battle: {
          ...negBattle.battle!,
          pactFactors: {
            ...negBattle.battle!.pactFactors,
            breakdown: legacyNegBreakdown,
          },
        },
      };
      const negStorage = new MemoryStorage();
      writeRawRunPayload(negStorage, legacyNegState);
      const loadedNeg = loadRunSave(negStorage);
      expect(loadedNeg.status).toBe('ok');
      if (loadedNeg.status !== 'ok') return;
      expect(loadedNeg.data.migratedLegacyFields).toEqual(['pact_bonus_bp']);
      expect(loadedNeg.data.state.battle!.pactFactors.breakdown.bonusBp).toBe(-100);
      expect(saveRunState(loadedNeg.data.state, negStorage, () => 1798000012000)).toEqual({ ok: true });

      // Case D: relicSynergyMode 3-piece bond synergy (+1400bp) omitted-bonusBp upgrade
      const bondRelics = CONTENT_PACK.relics
        .filter(
          (r) =>
            (r.synergyTags ?? []).includes('bond') &&
            !r.effects.some((e) => e.hook === 'on_pact_calc') &&
            r.downside?.hook !== 'on_pact_calc',
        )
        .slice(0, 3);
      if (bondRelics.length === 3) {
        const synRun = createRun(9409, {
          starterParty: [{ speciesId: 'echo_eave' }],
          relicSynergyMode: true,
          maxFloors: 5,
          content: CONTENT_PACK,
        });
        const with3Bond: RunState = {
          ...synRun,
          relics: bondRelics.map((r) => ({
            id: r.id,
            active: true,
            charges: 0,
            maxCharges: null,
            triggeredCount: 0,
          })),
        };
        const synEnc = with3Bond.dungeon.encounters.find((e) => !e.resolved)!;
        const synAdj = findAdjacentMoveToTarget(with3Bond.dungeon, synEnc.pos);
        const synBattle = step(
          {
            ...with3Bond,
            dungeon: updateFloorVisibility({
              ...with3Bond.dungeon,
              playerPos: synAdj.from,
              encounters: with3Bond.dungeon.encounters.map((e) =>
                e.id === synEnc.id ? { ...e, resolved: false, aiState: 'idle' as const } : e,
              ),
            }),
          },
          { type: 'move', dir: synAdj.dir },
          CONTENT_PACK,
        );
        expect(synBattle.phase).toBe('battle');
        expect(synBattle.battle!.pactFactors.breakdown.bonusBp).toBe(1400);
        const { bonusBp: _strippedSyn, ...legacySynBreakdown } =
          synBattle.battle!.pactFactors.breakdown;
        void _strippedSyn;
        const legacySynState: RunState = {
          ...synBattle,
          battle: {
            ...synBattle.battle!,
            pactFactors: {
              ...synBattle.battle!.pactFactors,
              breakdown: legacySynBreakdown,
            },
          },
        };
        const synStorage = new MemoryStorage();
        writeRawRunPayload(synStorage, legacySynState);
        const loadedSyn = loadRunSave(synStorage);
        expect(loadedSyn.status).toBe('ok');
        if (loadedSyn.status === 'ok') {
          expect(loadedSyn.data.migratedLegacyFields).toEqual(['pact_bonus_bp']);
          expect(loadedSyn.data.state.battle!.pactFactors.breakdown.bonusBp).toBe(1400);
          expect(saveRunState(loadedSyn.data.state, synStorage, () => 1798000013000)).toEqual({
            ok: true,
          });
        }
      }
    });

    it('leaves modern bonusBp saves and neutral expectedPactBonusBp === 0 saves untouched without migratedLegacyFields', () => {
      // Modern save with explicit bonusBp
      const modernStorage = new MemoryStorage();
      const modernBattle = enterFirstBattleWithPack(9403, CONTENT_PACK, {
        starterParty: [{ speciesId: 'echo_eave', affixes: ['affix_spirit_calm'] }],
        startingRelicIds: ['relic_vermilion_cord'],
      });
      const modernHash = stateHash(modernBattle);
      expect(saveRunState(modernBattle, modernStorage, () => 1798000020000)).toEqual({ ok: true });
      const loadedModern = loadRunSave(modernStorage);
      expect(loadedModern.status).toBe('ok');
      if (loadedModern.status !== 'ok') return;
      expect(loadedModern.data.migratedLegacyFields).toBeUndefined();
      expect(loadedModern.data.stateHash).toBe(modernHash);
      expect(loadedModern.data.state.battle!.pactFactors.breakdown.bonusBp).toBe(2300);

      // Neutral save with expectedPactBonusBp === 0 (bonusBp omitted)
      const neutralStorage = new MemoryStorage();
      const neutralBattle = enterFirstBattleWithPack(9404, CONTENT_PACK, {
        starterParty: [{ speciesId: 'echo_eave' }],
      });
      expect(neutralBattle.battle!.pactFactors.breakdown.bonusBp).toBeUndefined();
      const neutralHash = stateHash(neutralBattle);
      expect(saveRunState(neutralBattle, neutralStorage, () => 1798000021000)).toEqual({ ok: true });
      const loadedNeutral = loadRunSave(neutralStorage);
      expect(loadedNeutral.status).toBe('ok');
      if (loadedNeutral.status !== 'ok') return;
      expect(loadedNeutral.data.migratedLegacyFields).toBeUndefined();
      expect(loadedNeutral.data.stateHash).toBe(neutralHash);
      expect(loadedNeutral.data.state.battle!.pactFactors.breakdown.bonusBp).toBeUndefined();
    });

    it('preserves strict anti-tamper on legacy omitted-bonusBp saves (wrong chanceBp, tampered hashes, explicit bonusBp: 0, wrong bonusBp)', () => {
      const posBattle = enterFirstBattleWithPack(9405, CONTENT_PACK, {
        starterParty: [{ speciesId: 'echo_eave', affixes: ['affix_spirit_calm'] }],
        startingRelicIds: ['relic_vermilion_cord'],
      });
      const neutralBattle = enterFirstBattleWithPack(9406, CONTENT_PACK, {
        starterParty: [{ speciesId: 'echo_eave' }],
      });
      const { bonusBp: _stripped, ...legacyBreakdown } = posBattle.battle!.pactFactors.breakdown;
      void _stripped;
      const validLegacyPos: RunState = {
        ...posBattle,
        battle: {
          ...posBattle.battle!,
          pactFactors: {
            ...posBattle.battle!.pactFactors,
            breakdown: legacyBreakdown,
          },
        },
      };

      // 1. Legacy omitted bonusBp with wrong chanceBp (even with freshly re-signed stateHash)
      const wrongChanceStorage = new MemoryStorage();
      const wrongChanceState: RunState = {
        ...validLegacyPos,
        battle: {
          ...validLegacyPos.battle!,
          pactFactors: {
            ...validLegacyPos.battle!.pactFactors,
            chanceBp: Math.max(500, validLegacyPos.battle!.pactFactors.chanceBp - 100),
          },
        },
      };
      writeRawRunPayload(wrongChanceStorage, wrongChanceState);
      expect(loadRunSave(wrongChanceStorage)).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
      expect(wrongChanceStorage.getItem(RUN_STORAGE_KEY)).toBeNull();

      // 2. Legacy omitted bonusBp with single-char flipped stateHash
      const badHashStorage = new MemoryStorage();
      const realLegacyHash = stateHash(validLegacyPos);
      writeRawRunPayload(badHashStorage, validLegacyPos, {
        stateHashOverride: flipFirstHexChar(realLegacyHash),
      });
      expect(loadRunSave(badHashStorage)).toEqual({
        status: 'corrupted',
        reason: 'state_hash_mismatch',
      });
      expect(badHashStorage.getItem(RUN_STORAGE_KEY)).toBeNull();

      // 3. Legacy omitted bonusBp with tampered baselineHash
      const badBaselineStorage = new MemoryStorage();
      const baseline: RunPreRunBaseline = {
        bestFloor: 2,
        unlockedRelicIds: [],
        unboundStarterIds: ['echo_eave'],
      };
      const realBaselineHash = computePreRunBaselineHash(realLegacyHash, baseline);
      writeRawRunPayload(badBaselineStorage, validLegacyPos, {
        preRunBaseline: baseline,
        baselineHashOverride: flipFirstHexChar(realBaselineHash),
      });
      expect(loadRunSave(badBaselineStorage)).toEqual({
        status: 'corrupted',
        reason: 'baseline_hash_mismatch',
      });

      // 4. Forged explicit bonusBp: 0 when expected === 0
      const zeroOnNeutralStorage = new MemoryStorage();
      const zeroOnNeutral: RunState = {
        ...neutralBattle,
        battle: {
          ...neutralBattle.battle!,
          pactFactors: {
            ...neutralBattle.battle!.pactFactors,
            breakdown: {
              ...neutralBattle.battle!.pactFactors.breakdown,
              bonusBp: 0,
            },
          },
        },
      };
      writeRawRunPayload(zeroOnNeutralStorage, zeroOnNeutral);
      expect(loadRunSave(zeroOnNeutralStorage)).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });

      // 5. Forged explicit bonusBp: 0 when expected !== 0
      const zeroOnPosStorage = new MemoryStorage();
      const zeroOnPos: RunState = {
        ...posBattle,
        battle: {
          ...posBattle.battle!,
          pactFactors: {
            ...posBattle.battle!.pactFactors,
            breakdown: {
              ...posBattle.battle!.pactFactors.breakdown,
              bonusBp: 0,
            },
          },
        },
      };
      writeRawRunPayload(zeroOnPosStorage, zeroOnPos);
      expect(loadRunSave(zeroOnPosStorage)).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });

      // 6. Forged wrong non-zero bonusBp
      const wrongBonusStorage = new MemoryStorage();
      const wrongBonus: RunState = {
        ...posBattle,
        battle: {
          ...posBattle.battle!,
          pactFactors: {
            ...posBattle.battle!.pactFactors,
            breakdown: {
              ...posBattle.battle!.pactFactors.breakdown,
              bonusBp: 1800,
            },
          },
        },
      };
      writeRawRunPayload(wrongBonusStorage, wrongBonus);
      expect(loadRunSave(wrongBonusStorage)).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    });
  });

  describe('3. Custom / Evolved ContentPack Run Save Round-Trip', () => {
    it('round-trips a real sim battle with custom species, custom pactBonusBp + oncePerBattle affix, custom encounter, and custom preRunBaseline, while rejecting without custom content', () => {
      const { pack, customSpeciesId, customAffixId, customRelicId } = buildCustomExpansionPack();

      const battleStart = enterFirstBattleWithPack(9501, pack, {
        starterParty: [{ speciesId: customSpeciesId, affixes: [customAffixId] }],
      });
      expect(battleStart.phase).toBe('battle');
      expect(battleStart.party.members[0]?.speciesId).toBe(customSpeciesId);
      expect(battleStart.party.members[0]?.affixes).toEqual([customAffixId]);
      expect(battleStart.battle!.enemies[0]?.speciesId).toBe(customSpeciesId);
      expect(battleStart.battle!.pactFactors.breakdown.baseBp).toBe(3100);
      expect(battleStart.battle!.pactFactors.breakdown.bonusBp).toBe(400);
      expect(battleStart.codex.entries[customSpeciesId]?.discoveredAffixes).toContain(customAffixId);

      // Execute a real attack step so the custom affix's `oncePerBattle` on_hit effect triggers and populates `triggeredOnceKeys`!
      const afterTurn = step(battleStart, { type: 'use_skill', skillIndex: 0 }, pack);
      expect(afterTurn.phase).toBe('battle');
      const expectedOnceKey = `${afterTurn.party.members[0]!.uid}:affix:${customAffixId}:0`;
      expect(afterTurn.battle!.triggeredOnceKeys).toContain(expectedOnceKey);

      const preRunBaseline: RunPreRunBaseline = {
        bestFloor: 2,
        unlockedRelicIds: [customRelicId],
        unboundStarterIds: [customSpeciesId],
      };

      // Save & reload WITH custom pack -> MUST succeed with identical hashes and preRunBaseline
      const storage = new MemoryStorage();
      const saveRes = saveRunState(afterTurn, storage, () => 1798000030000, {
        content: pack,
        preRunBaseline,
      });
      expect(saveRes).toEqual({ ok: true });

      const loadedCustom = loadRunSave(storage, { content: pack });
      expect(loadedCustom.status).toBe('ok');
      if (loadedCustom.status !== 'ok') return;

      expect(loadedCustom.data.stateHash).toBe(stateHash(afterTurn));
      expect(loadedCustom.data.preRunBaseline).toEqual(preRunBaseline);
      expect(loadedCustom.data.baselineHash).toBe(
        computePreRunBaselineHash(loadedCustom.data.stateHash, preRunBaseline),
      );
      expect(loadedCustom.data.state.battle!.triggeredOnceKeys).toContain(expectedOnceKey);
      expect(loadedCustom.data.state.battle!.pactFactors.breakdown.bonusBp).toBe(400);
      expect(loadedCustom.data.migratedLegacyFields).toBeUndefined();

      // Legacy omitted-bonusBp migration ALSO respects custom pack affix pactBonusBp!
      const { bonusBp: _customStripped, ...legacyCustomBreakdown } = afterTurn.battle!.pactFactors.breakdown;
      void _customStripped;
      const legacyCustomState: RunState = {
        ...afterTurn,
        battle: {
          ...afterTurn.battle!,
          pactFactors: {
            ...afterTurn.battle!.pactFactors,
            breakdown: legacyCustomBreakdown,
          },
        },
      };
      const legacyCustomStorage = new MemoryStorage();
      writeRawRunPayload(legacyCustomStorage, legacyCustomState, { preRunBaseline });
      const migratedCustom = loadRunSave(legacyCustomStorage, { content: pack });
      expect(migratedCustom.status).toBe('ok');
      if (migratedCustom.status !== 'ok') return;
      expect(migratedCustom.data.migratedLegacyFields).toEqual(['pact_bonus_bp']);
      expect(migratedCustom.data.state.battle!.pactFactors.breakdown.bonusBp).toBe(400);
      expect(migratedCustom.data.stateHash).toBe(stateHash(afterTurn));
      expect(
        saveRunState(migratedCustom.data.state, legacyCustomStorage, () => 1798000031000, {
          content: pack,
          preRunBaseline: migratedCustom.data.preRunBaseline,
        }),
      ).toEqual({ ok: true });

      // Negative control: loading custom-pack save WITHOUT `{ content: pack }` MUST reject as corrupted / invalid_run_fields
      const defaultStorage = new MemoryStorage();
      expect(
        saveRunState(afterTurn, defaultStorage, () => 1798000032000, {
          content: pack,
          preRunBaseline,
        }),
      ).toEqual({ ok: true });
      const rejectedByDefault = loadRunSave(defaultStorage);
      expect(rejectedByDefault).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
      expect(defaultStorage.getItem(RUN_STORAGE_KEY)).toBeNull();
    });

    it('round-trips custom species/affix explore saves with custom content and strictly rejects default-only species when loaded against a trimmed custom ContentPack', () => {
      const { pack, customSpeciesId, customAffixId, customRelicId } = buildCustomExpansionPack();
      const customExplore = createRun(9502, {
        starterParty: [{ speciesId: customSpeciesId, affixes: [customAffixId] }],
        maxFloors: 5,
        content: pack,
      });
      const preRunBaseline: RunPreRunBaseline = {
        bestFloor: 1,
        unlockedRelicIds: [customRelicId],
        unboundStarterIds: [customSpeciesId],
      };

      const storage = new MemoryStorage();
      expect(
        saveRunState(customExplore, storage, () => 1798000033000, {
          content: pack,
          preRunBaseline,
        }),
      ).toEqual({ ok: true });
      const okLoaded = loadRunSave(storage, { content: pack });
      expect(okLoaded.status).toBe('ok');
      if (okLoaded.status === 'ok') {
        expect(okLoaded.data.stateHash).toBe(stateHash(customExplore));
        expect(okLoaded.data.preRunBaseline).toEqual(preRunBaseline);
      }

      // Rejects when validated against default CONTENT_PACK (does not know customSpeciesId/customAffixId)
      expect(loadRunSave(storage)).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });

      // Reverse negative control: a valid default-pack run using a removed default species MUST be
      // rejected when validated against a trimmed custom ContentPack (proves no silent fallback to global KNOWN_SPECIES_BY_ID).
      const removedSpeciesId = 'ember_candle';
      const trimmedPack: ContentPack = {
        ...CONTENT_PACK,
        species: CONTENT_PACK.species.filter((s) => s.id !== removedSpeciesId),
        encounters: CONTENT_PACK.encounters.filter(
          (e) =>
            e.speciesId !== removedSpeciesId &&
            !(e.enemySlots?.some((slot) => slot.speciesId === removedSpeciesId) ?? false),
        ),
      };
      const defaultRun = createRun(9503, {
        starterParty: [{ speciesId: removedSpeciesId }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const trimmedStorage = new MemoryStorage();
      expect(saveRunState(defaultRun, trimmedStorage, () => 1798000034000)).toEqual({ ok: true });
      expect(loadRunSave(trimmedStorage, { content: trimmedPack })).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    });

    it('[Audit #1] enforces custom ContentPack encounter allowEvade and custom non-standard difficultyId without leaking CONTENT_PACK defaults', () => {
      // A. Custom ContentPack marks a custom species encounter allowEvade: false -> stripping allowEvade MUST be rejected under custom pack
      const { pack: baseCustom, customSpeciesId } = buildCustomExpansionPack();
      const customDifficultyId = 'eclipse_trial';
      const customNoEvadePack: ContentPack = {
        ...baseCustom,
        difficulties: [
          ...(CONTENT_PACK.difficulties ?? []),
          {
            id: customDifficultyId,
            name: '蚀夜试炼',
            description: '自定义高难试炼，用于验证自定义内容包难度校验。',
            order: 99,
            enemyScaleBp: 11200,
            enemyExtraShield: 2,
            floorHostilityStart: 5,
          },
        ],
        encounters: [
          {
            floorMin: 1,
            floorMax: 5,
            speciesId: customSpeciesId,
            weight: 100,
            tier: 'common',
            allowEvade: false,
            enemySlots: [{ speciesId: customSpeciesId, row: 'front', levelScaleBp: 10000 }],
          },
          {
            floorMin: 1,
            floorMax: 5,
            speciesId: customSpeciesId,
            weight: 100,
            tier: 'elite',
            allowEvade: false,
            enemySlots: [{ speciesId: customSpeciesId, row: 'front', levelScaleBp: 10000 }],
          },
          ...CONTENT_PACK.encounters.filter((e) => e.tier === 'boss'),
        ],
      };

      const noEvadeBattle = enterFirstBattleWithPack(9510, customNoEvadePack, {
        starterParty: [{ speciesId: customSpeciesId }],
      });
      expect(noEvadeBattle.battle!.allowEvade).toBe(false);

      // Stripping allowEvade: false and re-signing stateHash MUST be rejected under customNoEvadePack
      const { allowEvade: _strippedEvade, ...strippedBattle } = noEvadeBattle.battle!;
      void _strippedEvade;
      const forgedEvadable: RunState = {
        ...noEvadeBattle,
        battle: strippedBattle,
      };
      const forgedStorage = new MemoryStorage();
      writeRawRunPayload(forgedStorage, forgedEvadable);
      expect(loadRunSave(forgedStorage, { content: customNoEvadePack })).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });

      // B. Custom ContentPack overrides a CONTENT_PACK mandatory-no-evade encounter to evadable -> MUST save & load cleanly!
      const noEvadeBase = CONTENT_PACK.encounters.find(
        (e) =>
          e.tier !== 'boss' &&
          e.allowEvade === false &&
          e.enemySlots !== undefined &&
          e.enemySlots.length > 0,
      )!;
      expect(noEvadeBase).toBeDefined();
      const targetFloor = noEvadeBase.floorMin;
      const evadableOverridePack: ContentPack = {
        ...CONTENT_PACK,
        encounters: [
          {
            ...noEvadeBase,
            floorMin: 1,
            floorMax: Math.max(5, targetFloor),
            tier: 'common',
            allowEvade: true,
          },
          {
            ...noEvadeBase,
            floorMin: 1,
            floorMax: Math.max(5, targetFloor),
            tier: 'elite',
            allowEvade: true,
          },
          ...CONTENT_PACK.encounters.filter((e) => e.tier === 'boss'),
        ],
      };
      let overrideRun = createRun(9511, {
        starterParty: [{ speciesId: 'echo_eave' }],
        maxFloors: Math.max(5, targetFloor),
        content: evadableOverridePack,
      });
      for (let f = 1; f < targetFloor; f += 1) {
        overrideRun = step(
          {
            ...overrideRun,
            dungeon: {
              ...overrideRun.dungeon,
              playerPos: overrideRun.dungeon.stairsPos,
              stairsUnlocked: true,
              encounters: overrideRun.dungeon.encounters.map((e) =>
                e.tier === 'boss' ? { ...e, resolved: true } : e,
              ),
            },
          },
          { type: 'interact' },
          evadableOverridePack,
        );
      }
      const matchingTierEnc = overrideRun.dungeon.encounters.find(
        (e) => e.tier === noEvadeBase.tier && !e.resolved,
      );
      expect(matchingTierEnc).toBeDefined();
      const adj = findAdjacentMoveToTarget(overrideRun.dungeon, matchingTierEnc!.pos);
      const overrideBattle = step(
        {
          ...overrideRun,
          dungeon: updateFloorVisibility({
            ...overrideRun.dungeon,
            playerPos: adj.from,
            encounters: overrideRun.dungeon.encounters.map((e) =>
              e.id === matchingTierEnc!.id ? { ...e, resolved: false, aiState: 'idle' as const } : e,
            ),
          }),
        },
        { type: 'move', dir: adj.dir },
        evadableOverridePack,
      );
      expect(overrideBattle.phase).toBe('battle');
      expect(overrideBattle.battle!.allowEvade).toBeUndefined();
      const overrideStorage = new MemoryStorage();
      expect(
        saveRunState(overrideBattle, overrideStorage, () => 1798000035000, {
          content: evadableOverridePack,
        }),
      ).toEqual({ ok: true });
      expect(loadRunSave(overrideStorage, { content: evadableOverridePack }).status).toBe('ok');
      // Negative control: default CONTENT_PACK still enforces allowEvade:false on that exact Floor-5 encounter!
      expect(saveRunState(overrideBattle, new MemoryStorage(), () => 1798000035001)).toEqual({
        ok: false,
        reason: 'invalid_run_fields',
      });

      // C. Custom non-standard difficultyId accepted under customNoEvadePack and rejected under default CONTENT_PACK
      const customDiffRun = createRun(9512, {
        starterParty: [{ speciesId: customSpeciesId }],
        difficultyId: customDifficultyId,
        maxFloors: 5,
        content: customNoEvadePack,
      });
      expect(customDiffRun.difficultyId).toBe(customDifficultyId);
      const diffStorage = new MemoryStorage();
      expect(
        saveRunState(customDiffRun, diffStorage, () => 1798000036000, {
          content: customNoEvadePack,
        }),
      ).toEqual({ ok: true });
      const loadedDiff = loadRunSave(diffStorage, { content: customNoEvadePack });
      expect(loadedDiff.status).toBe('ok');
      expect(loadRunSave(diffStorage)).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    });

    it('[Audit #2 & #6] fails closed without throwing on malformed custom ContentPack arrays and supports small (<19 species) custom packs', () => {
      const sampleRun = createRun(9513, {
        starterParty: [{ speciesId: 'echo_eave' }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const sampleMeta: MetaProgress = {
        codex: sampleRun.codex,
        unlockedRelicIds: [],
        bestFloor: 1,
        runsCompleted: 0,
        runsAttempted: 1,
      };

      const malformedPacks: readonly ContentPack[] = [
        {} as unknown as ContentPack,
        {
          ...CONTENT_PACK,
          species: [null as unknown as SpeciesDef],
          relics: [undefined as unknown as RelicDef],
          affixes: [null as unknown as AffixDef],
          skills: [null as unknown as SkillDef],
          encounters: [null as unknown as FloorEncounterEntry],
        },
        // [RedTeam P1-2] Deep malformed sub-shapes that previously passed shallow id checks and threw TypeError
        {
          ...CONTENT_PACK,
          unlockRules: [
            { id: 'r1', reward: { kind: 'difficulty', difficultyId: 'ashen' } },
          ] as unknown as ContentPack['unlockRules'],
        },
        {
          ...CONTENT_PACK,
          defaultStarterSpeciesIds: { length: 1 } as unknown as readonly string[],
        },
        {
          ...CONTENT_PACK,
          relics: [{ id: 'relic_night_lantern' } as unknown as RelicDef],
        },
        {
          ...CONTENT_PACK,
          encounters: [
            {
              speciesId: 'echo_eave',
              floorMin: 1,
              floorMax: 5,
              weight: 100,
              tier: 'common',
              allowEvade: false,
              enemySlots: [null],
            } as unknown as FloorEncounterEntry,
          ],
        },
        {
          ...CONTENT_PACK,
          skills: [{ id: 'echo_pulse' } as unknown as SkillDef],
        },
        {
          ...CONTENT_PACK,
          affixes: [{ id: 'affix_spirit_calm', effects: [null] } as unknown as AffixDef],
        },
        {
          ...CONTENT_PACK,
          species: [{ id: 'echo_eave' } as unknown as SpeciesDef],
        },
        // [RedTeam R2 P1-1 & P1-2 & P2-2] Battle-phase & unlockRule crash vectors
        {
          ...CONTENT_PACK,
          relics: [{ id: 'relic_night_lantern', effects: [] } as unknown as RelicDef],
        },
        {
          ...CONTENT_PACK,
          relics: [
            {
              id: 'relic_night_lantern',
              synergyTags: ['bond'],
              effects: [{ hook: 'on_hit', op: { op: 'apply_status', stacks: 1 } }],
            } as unknown as RelicDef,
          ],
        },
        {
          ...CONTENT_PACK,
          relics: [
            {
              id: 'relic_night_lantern',
              synergyTags: ['bond'],
              effects: [
                {
                  hook: 'on_hit',
                  triggerStatusId: null,
                  op: { op: 'apply_status', statusId: 'corrode', stacks: 1, target: 'enemy' },
                },
              ],
            } as unknown as RelicDef,
          ],
        },
        {
          ...CONTENT_PACK,
          unlockRules: [
            {
              id: 'r_bad_clan',
              order: 1,
              reward: { kind: 'difficulty', difficultyId: 'standard' },
              condition: { kind: 'clan_complete', clan: Object.create(null) },
            },
          ] as unknown as ContentPack['unlockRules'],
        },
        {
          ...CONTENT_PACK,
          species: [
            {
              ...CONTENT_PACK.species[0]!,
              clan: '__proto__' as unknown as SpeciesDef['clan'],
            },
          ],
        },
        {
          get species(): readonly SpeciesDef[] {
            throw new Error('hostile_pack_getter');
          },
        } as unknown as ContentPack,
        // [RedTeam R3 P1-3] Malformed SkillDef apply_status.stacks & legacy statusStacks
        {
          ...CONTENT_PACK,
          skills: [
            {
              ...CONTENT_PACK.skills[0]!,
              effects: [
                {
                  kind: 'apply_status',
                  statusId: 'corrode',
                  stacks: Object.create(null),
                  target: 'target',
                },
              ],
            } as unknown as SkillDef,
            ...CONTENT_PACK.skills.slice(1),
          ],
        },
        {
          ...CONTENT_PACK,
          skills: [
            {
              ...CONTENT_PACK.skills[0]!,
              effects: undefined,
              effect: 'apply_status',
              statusId: 'corrode',
              statusStacks: Object.create(null),
            } as unknown as SkillDef,
            ...CONTENT_PACK.skills.slice(1),
          ],
        },
        // [RedTeam R4 Finding 3 & Finding 4] SkillDef.element = Object.create(null), non-string synergyTags,
        // and malformed damage.power (ensuring 100% single-source parity between chronicle.ts & storage.ts)
        {
          ...CONTENT_PACK,
          skills: CONTENT_PACK.skills.map((s) =>
            s.id === 'echo_toll'
              ? ({ ...s, element: Object.create(null) } as unknown as SkillDef)
              : s,
          ),
        },
        {
          ...CONTENT_PACK,
          relics: [
            {
              ...CONTENT_PACK.relics[0]!,
              synergyTags: [123 as unknown as string],
            },
            ...CONTENT_PACK.relics.slice(1),
          ],
        },
        {
          ...CONTENT_PACK,
          skills: [
            {
              ...CONTENT_PACK.skills[0]!,
              effects: [{ kind: 'damage', power: Object.create(null) }],
            } as unknown as SkillDef,
            ...CONTENT_PACK.skills.slice(1),
          ],
        },
      ];

      // Build a real battle-phase RunState holding active relic_night_lantern and an on_enter species
      // (echo_bell has echo_toll) so R4 Finding 3 (computeMaxTurn1AdvantageHits -> isWuXingAdvantageSave) executes!
      const onEnterSpecies = CONTENT_PACK.species.find((sp) => sp.skillIds.includes('echo_toll'))!;
      const battleWithRelic = enterFirstBattleWithPack(20001, CONTENT_PACK, {
        starterParty: [{ speciesId: onEnterSpecies.id }, { speciesId: 'seal_stele' }],
        startingRelicIds: ['relic_night_lantern'],
      });
      const validExportForBadPack = exportMetaBackupCode(sampleMeta);
      expect(validExportForBadPack.ok).toBe(true);
      const validCodeForBadPack = validExportForBadPack.ok ? validExportForBadPack.code : '';

      for (const badPack of malformedPacks) {
        const storage = new MemoryStorage();
        expect(saveRunState(sampleRun, storage, () => 1798000037000)).toEqual({ ok: true });
        expect(saveMetaProgress(sampleMeta, storage, () => 1798000037000)).toEqual({ ok: true });

        expect(() => saveRunState(sampleRun, storage, () => 1798000038000, { content: badPack })).not.toThrow();
        expect(saveRunState(sampleRun, storage, () => 1798000038000, { content: badPack })).toEqual({
          ok: false,
          reason: 'invalid_run_fields',
        });

        expect(() => saveRunState(battleWithRelic, storage, () => 1798000038000, { content: badPack })).not.toThrow();
        expect(saveRunState(battleWithRelic, storage, () => 1798000038000, { content: badPack })).toEqual({
          ok: false,
          reason: 'invalid_run_fields',
        });

        expect(() => loadRunSave(storage, { content: badPack })).not.toThrow();
        expect(loadRunSave(storage, { content: badPack })).toEqual({
          status: 'corrupted',
          reason: 'invalid_run_fields',
        });

        expect(() => loadMetaSave(storage, { content: badPack })).not.toThrow();
        expect(loadMetaSave(storage, { content: badPack })).toEqual({
          status: 'corrupted',
          reason: 'invalid_meta_fields',
        });

        expect(() => saveMetaProgress(sampleMeta, storage, () => 1798000038000, { content: badPack })).not.toThrow();
        expect(saveMetaProgress(sampleMeta, storage, () => 1798000038000, { content: badPack }).ok).toBe(false);

        // [RedTeam R3 P1-4 & R4 Finding 4] Meta validation & portable backup APIs (replace + merge) must fail closed
        expect(() => isValidMetaProgress(sampleMeta, { content: badPack })).not.toThrow();
        expect(isValidMetaProgress(sampleMeta, { content: badPack })).toBe(false);

        expect(() => exportMetaBackupCode(sampleMeta, { content: badPack })).not.toThrow();
        expect(exportMetaBackupCode(sampleMeta, { content: badPack })).toEqual({
          ok: false,
          reason: 'invalid_meta',
        });

        expect(() => importMetaBackupCode(validCodeForBadPack, undefined, { content: badPack })).not.toThrow();
        expect(importMetaBackupCode(validCodeForBadPack, undefined, { content: badPack })).toEqual({
          ok: false,
          reason: 'invalid_meta',
        });

        expect(() =>
          importMetaBackupCode(validCodeForBadPack, sampleMeta, { mode: 'merge', content: badPack }),
        ).not.toThrow();
        expect(
          importMetaBackupCode(validCodeForBadPack, sampleMeta, { mode: 'merge', content: badPack }),
        ).toEqual({
          ok: false,
          reason: 'invalid_meta',
        });

        expect(() => importMetaBackupToStorage(validCodeForBadPack, storage, { content: badPack })).not.toThrow();
        expect(importMetaBackupToStorage(validCodeForBadPack, storage, { content: badPack })).toEqual({
          ok: false,
          reason: 'invalid_meta',
        });
      }

      // [RedTeam R4 Finding 4] Stateful getter ContentPack that passes initial validation reads
      // and throws on a subsequent read inside merge/storage/meta evaluation must never throw uncaught!
      const makeDelayedThrowPack = (throwAfterSpeciesReads: number): ContentPack => {
        let reads = 0;
        return {
          ...CONTENT_PACK,
          get species(): readonly SpeciesDef[] {
            reads += 1;
            if (reads > throwAfterSpeciesReads) {
              throw new Error(`delayed_hostile_getter_read_${reads}`);
            }
            return CONTENT_PACK.species;
          },
        };
      };
      for (const threshold of [1, 2, 3, 4, 5, 6, 8, 12]) {
        const delayedStorage = new MemoryStorage();
        expect(saveMetaProgress(sampleMeta, delayedStorage, () => 1798000037000)).toEqual({ ok: true });
        expect(() =>
          importMetaBackupCode(validCodeForBadPack, sampleMeta, {
            mode: 'merge',
            content: makeDelayedThrowPack(threshold),
          }),
        ).not.toThrow();
        expect(() =>
          importMetaBackupToStorage(validCodeForBadPack, delayedStorage, {
            mode: 'merge',
            content: makeDelayedThrowPack(threshold),
          }),
        ).not.toThrow();
        expect(() =>
          saveMetaProgress(sampleMeta, delayedStorage, () => 1798000038000, {
            content: makeDelayedThrowPack(threshold),
          }),
        ).not.toThrow();
        expect(() =>
          loadMetaSave(delayedStorage, { content: makeDelayedThrowPack(threshold) }),
        ).not.toThrow();
      }

      // Small (<19 species) valid custom ContentPack round-trip
      const smallSpecies = CONTENT_PACK.species.slice(0, 6);
      const smallIds = new Set(smallSpecies.map((s) => s.id));
      const smallPack: ContentPack = {
        ...CONTENT_PACK,
        species: smallSpecies,
        encounters: [
          {
            floorMin: 1,
            floorMax: 5,
            speciesId: smallSpecies[0]!.id,
            weight: 100,
            tier: 'common',
            enemySlots: [{ speciesId: smallSpecies[0]!.id, row: 'front', levelScaleBp: 10000 }],
          },
          {
            floorMin: 1,
            floorMax: 5,
            speciesId: smallSpecies[1]!.id,
            weight: 100,
            tier: 'elite',
            enemySlots: [{ speciesId: smallSpecies[1]!.id, row: 'front', levelScaleBp: 10000 }],
          },
          {
            floorMin: 1,
            floorMax: 5,
            speciesId: smallSpecies[2]!.id,
            weight: 100,
            tier: 'boss',
            enemySlots: [{ speciesId: smallSpecies[2]!.id, row: 'front', levelScaleBp: 10000 }],
          },
        ],
      };
      expect(smallIds.size).toBe(6);
      const smallRun = createRun(9514, {
        starterParty: [{ speciesId: smallSpecies[0]!.id }],
        maxFloors: 3,
        content: smallPack,
      });
      expect(smallRun.codex.totalSpeciesCount).toBe(6);
      const smallStorage = new MemoryStorage();
      expect(saveRunState(smallRun, smallStorage, () => 1798000039000, { content: smallPack })).toEqual({
        ok: true,
      });
      const loadedSmall = loadRunSave(smallStorage, { content: smallPack });
      expect(loadedSmall.status).toBe('ok');
      if (loadedSmall.status === 'ok') {
        expect(loadedSmall.data.state.codex.totalSpeciesCount).toBe(6);
      }
    });
  });

  describe('4. Comprehensive Corrupted Save Matrix & Dual-Slot Isolation', () => {
    function seedValidMeta(storage: StorageLike): string {
      const starters = [...DEFAULT_STARTER_SPECIES_IDS];
      const entries: Record<string, CodexEntry> = {};
      for (const sid of starters) {
        entries[sid] = {
          speciesId: sid,
          seenCount: 1,
          pactedCount: 1,
          discoveredAffixes: [],
        };
      }
      const meta: MetaProgress = {
        codex: {
          entries,
          pactedSpeciesCount: starters.length,
          totalSpeciesCount: CONTENT_PACK.species.length,
          globalBonusBp: Math.floor((starters.length * 1000) / CONTENT_PACK.species.length),
        },
        unlockedRelicIds: ['relic_night_lantern'],
        bestFloor: 2,
        runsCompleted: 0,
        runsAttempted: 1,
      };
      expect(saveMetaProgress(meta, storage, () => 1798000040000)).toEqual({ ok: true });
      return storage.getItem(META_STORAGE_KEY)!;
    }

    function seedValidRun(storage: StorageLike): RunState {
      const run = createRun(9601, {
        starterParty: [{ speciesId: 'echo_eave' }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      expect(saveRunState(run, storage, () => 1798000040000)).toEqual({ ok: true });
      return run;
    }

    it('rejects malformed JSON, binary garbage, non-object roots, invalid/future schemaVersion, oversized payloads, and prototype-pollution keys across BOTH slots', () => {
      const invalidJsonAndRoots: ReadonlyArray<{
        readonly label: string;
        readonly raw: string;
        readonly expectedReason: string;
      }> = [
        { label: 'truncated JSON', raw: '{"schemaVersion":1,"state":', expectedReason: 'invalid_json' },
        {
          label: 'binary/control-char garbage',
          raw: '\u0000\u0001\u0002\u001f\ufffd\u007fnot-json',
          expectedReason: 'invalid_json',
        },
        { label: 'root null', raw: 'null', expectedReason: 'non_object_payload' },
        { label: 'root array', raw: '[]', expectedReason: 'non_object_payload' },
        { label: 'root string', raw: '"corrupted"', expectedReason: 'non_object_payload' },
        { label: 'root number', raw: '42', expectedReason: 'non_object_payload' },
        { label: 'root boolean', raw: 'true', expectedReason: 'non_object_payload' },
      ];

      for (const tc of invalidJsonAndRoots) {
        const storage = new MemoryStorage();
        const validMetaRaw = seedValidMeta(storage);
        storage.setItem(RUN_STORAGE_KEY, tc.raw);

        const runRes = loadRunSave(storage);
        expect(runRes, `run slot (${tc.label})`).toEqual({
          status: 'corrupted',
          reason: tc.expectedReason,
        });
        expect(storage.getItem(RUN_STORAGE_KEY), `corrupted run (${tc.label}) auto-wiped`).toBeNull();
        expect(storage.getItem(META_STORAGE_KEY), `valid meta untouched (${tc.label})`).toBe(validMetaRaw);

        // Now test same malformed payload in meta slot while run slot holds a valid run
        const metaStorage = new MemoryStorage();
        const validRun = seedValidRun(metaStorage);
        metaStorage.setItem(META_STORAGE_KEY, tc.raw);

        const metaRes = loadMetaSave(metaStorage);
        expect(metaRes, `meta slot (${tc.label})`).toEqual({
          status: 'corrupted',
          reason: tc.expectedReason,
        });
        // Corrupted meta MUST be preserved untouched in storage!
        expect(metaStorage.getItem(META_STORAGE_KEY)).toBe(tc.raw);
        // Valid run in RUN_STORAGE_KEY MUST still load cleanly!
        const isolatedRun = loadRunSave(metaStorage);
        expect(isolatedRun.status).toBe('ok');
        if (isolatedRun.status === 'ok') {
          expect(isolatedRun.data.stateHash).toBe(stateHash(validRun));
        }
      }

      // Schema version edge cases for Meta slot:
      // non-positive / non-integer schemaVersion -> corrupted / missing_schema_version (locked by m3-save-hub-unlocks contract);
      // string or future > 2 -> version_mismatch
      const metaVersionCases: ReadonlyArray<{
        readonly label: string;
        readonly raw: string;
        readonly expected: ReturnType<typeof loadMetaSave>;
      }> = [
        {
          label: 'missing schemaVersion',
          raw: JSON.stringify({ savedAt: 1 }),
          expected: { status: 'corrupted', reason: 'missing_schema_version' },
        },
        {
          label: 'schemaVersion 0',
          raw: JSON.stringify({ schemaVersion: 0 }),
          expected: { status: 'corrupted', reason: 'missing_schema_version' },
        },
        {
          label: 'negative schemaVersion -1',
          raw: JSON.stringify({ schemaVersion: -1 }),
          expected: { status: 'corrupted', reason: 'missing_schema_version' },
        },
        {
          label: 'float schemaVersion 1.5',
          raw: JSON.stringify({ schemaVersion: 1.5 }),
          expected: { status: 'corrupted', reason: 'missing_schema_version' },
        },
        {
          label: 'string schemaVersion "2"',
          raw: JSON.stringify({ schemaVersion: '2' }),
          expected: { status: 'version_mismatch', foundVersion: '2' },
        },
        {
          label: 'future schemaVersion 3',
          raw: JSON.stringify({ schemaVersion: 3 }),
          expected: { status: 'version_mismatch', foundVersion: 3 },
        },
        {
          label: 'future schemaVersion 99',
          raw: JSON.stringify({ schemaVersion: 99 }),
          expected: { status: 'version_mismatch', foundVersion: 99 },
        },
      ];
      for (const tc of metaVersionCases) {
        const storage = new MemoryStorage();
        storage.setItem(META_STORAGE_KEY, tc.raw);
        expect(loadMetaSave(storage), `meta ${tc.label}`).toEqual(tc.expected);
        // Preserved untouched for safety / future versions
        expect(storage.getItem(META_STORAGE_KEY)).toBe(tc.raw);
      }

      // Schema version edge cases for Run slot (only SAVE_SCHEMA_VERSION === 1 is valid)
      const runVersionCases: ReadonlyArray<{
        readonly label: string;
        readonly raw: string;
        readonly expected: ReturnType<typeof loadRunSave>;
      }> = [
        {
          label: 'missing schemaVersion',
          raw: JSON.stringify({ savedAt: 1 }),
          expected: { status: 'corrupted', reason: 'missing_schema_version' },
        },
        {
          label: 'schemaVersion 0',
          raw: JSON.stringify({ schemaVersion: 0 }),
          expected: { status: 'version_mismatch', foundVersion: 0 },
        },
        {
          label: 'negative schemaVersion -1',
          raw: JSON.stringify({ schemaVersion: -1 }),
          expected: { status: 'version_mismatch', foundVersion: -1 },
        },
        {
          label: 'float schemaVersion 1.5',
          raw: JSON.stringify({ schemaVersion: 1.5 }),
          expected: { status: 'version_mismatch', foundVersion: 1.5 },
        },
        {
          label: 'string schemaVersion "1"',
          raw: JSON.stringify({ schemaVersion: '1' }),
          expected: { status: 'version_mismatch', foundVersion: '1' },
        },
        {
          label: 'future schemaVersion 2',
          raw: JSON.stringify({ schemaVersion: 2 }),
          expected: { status: 'version_mismatch', foundVersion: 2 },
        },
      ];
      for (const tc of runVersionCases) {
        const storage = new MemoryStorage();
        storage.setItem(RUN_STORAGE_KEY, tc.raw);
        expect(loadRunSave(storage), `run ${tc.label}`).toEqual(tc.expected);
        expect(storage.getItem(RUN_STORAGE_KEY)).toBeNull();
      }

      // Oversized payloads (> 256 KiB meta / > 1 MiB run)
      const oversizedMetaStorage = new MemoryStorage();
      const oversizedMetaRaw = 'x'.repeat(256 * 1024 + 1);
      oversizedMetaStorage.setItem(META_STORAGE_KEY, oversizedMetaRaw);
      expect(loadMetaSave(oversizedMetaStorage)).toEqual({
        status: 'corrupted',
        reason: 'oversized_payload',
      });
      expect(oversizedMetaStorage.getItem(META_STORAGE_KEY)).toBe(oversizedMetaRaw);

      const oversizedRunStorage = new MemoryStorage();
      const validMetaBeforeOversizedRun = seedValidMeta(oversizedRunStorage);
      oversizedRunStorage.setItem(RUN_STORAGE_KEY, 'y'.repeat(1024 * 1024 + 1));
      expect(loadRunSave(oversizedRunStorage)).toEqual({
        status: 'corrupted',
        reason: 'oversized_payload',
      });
      expect(oversizedRunStorage.getItem(RUN_STORAGE_KEY)).toBeNull();
      expect(oversizedRunStorage.getItem(META_STORAGE_KEY)).toBe(validMetaBeforeOversizedRun);

      // Nested prototype-pollution keys (`__proto__`, `constructor`, `prototype`) in raw JSON
      for (const dangerousKey of ['__proto__', 'constructor', 'prototype'] as const) {
        const metaProtoStorage = new MemoryStorage();
        const validMeta = seedValidMeta(metaProtoStorage);
        const poisonedMeta = validMeta.replace(
          '"entries":{',
          `"entries":{"${dangerousKey}":{"polluted":true},`,
        );
        metaProtoStorage.setItem(META_STORAGE_KEY, poisonedMeta);
        expect(loadMetaSave(metaProtoStorage), `meta nested ${dangerousKey}`).toEqual({
          status: 'corrupted',
          reason: 'invalid_meta_fields',
        });
        expect(metaProtoStorage.getItem(META_STORAGE_KEY)).toBe(poisonedMeta);

        const runProtoStorage = new MemoryStorage();
        seedValidRun(runProtoStorage);
        const rawRun = runProtoStorage.getItem(RUN_STORAGE_KEY)!;
        const poisonedRun = rawRun.replace(
          '"entries":{',
          `"entries":{"${dangerousKey}":{"polluted":true},`,
        );
        runProtoStorage.setItem(RUN_STORAGE_KEY, poisonedRun);
        expect(loadRunSave(runProtoStorage), `run nested ${dangerousKey}`).toEqual({
          status: 'corrupted',
          reason: 'invalid_run_fields',
        });
        expect(runProtoStorage.getItem(RUN_STORAGE_KEY)).toBeNull();
      }
    });

    it('detects single-char hex flips in metaHash, stateHash, and baselineHash cleanly', () => {
      // 1. Single-char flip in metaHash
      const metaStorage = new MemoryStorage();
      seedValidMeta(metaStorage);
      const parsedMeta = JSON.parse(metaStorage.getItem(META_STORAGE_KEY)!) as Record<string, unknown>;
      parsedMeta['metaHash'] = flipFirstHexChar(parsedMeta['metaHash'] as string);
      const tamperedMetaRaw = JSON.stringify(parsedMeta);
      metaStorage.setItem(META_STORAGE_KEY, tamperedMetaRaw);
      expect(loadMetaSave(metaStorage)).toEqual({
        status: 'corrupted',
        reason: 'meta_hash_mismatch',
      });
      // Preserved untouched
      expect(metaStorage.getItem(META_STORAGE_KEY)).toBe(tamperedMetaRaw);

      // 2. Single-char flip in stateHash
      const runHashStorage = new MemoryStorage();
      const validRun = seedValidRun(runHashStorage);
      const parsedRun = JSON.parse(runHashStorage.getItem(RUN_STORAGE_KEY)!) as Record<string, unknown>;
      parsedRun['stateHash'] = flipFirstHexChar(parsedRun['stateHash'] as string);
      runHashStorage.setItem(RUN_STORAGE_KEY, JSON.stringify(parsedRun));
      expect(loadRunSave(runHashStorage)).toEqual({
        status: 'corrupted',
        reason: 'state_hash_mismatch',
      });
      expect(runHashStorage.getItem(RUN_STORAGE_KEY)).toBeNull();

      // 3. Single-char flip in baselineHash
      const baselineStorage = new MemoryStorage();
      const baseline: RunPreRunBaseline = {
        bestFloor: 1,
        unlockedRelicIds: ['relic_night_lantern'],
        unboundStarterIds: ['echo_eave'],
      };
      expect(
        saveRunState(validRun, baselineStorage, () => 1798000041000, { preRunBaseline: baseline }),
      ).toEqual({ ok: true });
      const parsedBaselineRun = JSON.parse(baselineStorage.getItem(RUN_STORAGE_KEY)!) as Record<
        string,
        unknown
      >;
      parsedBaselineRun['baselineHash'] = flipFirstHexChar(parsedBaselineRun['baselineHash'] as string);
      baselineStorage.setItem(RUN_STORAGE_KEY, JSON.stringify(parsedBaselineRun));
      expect(loadRunSave(baselineStorage)).toEqual({
        status: 'corrupted',
        reason: 'baseline_hash_mismatch',
      });
      expect(baselineStorage.getItem(RUN_STORAGE_KEY)).toBeNull();
    });

    it('degrades gracefully when StorageLike is unavailable or throws QuotaExceededError / SecurityError, and isolates corrupted slots in resolveBootPlan', () => {
      const sampleRun = createRun(9602, {
        starterParty: [{ speciesId: 'echo_eave' }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const sampleMeta: MetaProgress = {
        codex: sampleRun.codex,
        unlockedRelicIds: [],
        bestFloor: 1,
        runsCompleted: 0,
        runsAttempted: 1,
      };

      // Null storage
      expect(loadMetaSave(null)).toEqual({ status: 'empty', reason: 'storage_unavailable' });
      expect(loadRunSave(null)).toEqual({ status: 'empty', reason: 'storage_unavailable' });
      expect(saveMetaProgress(sampleMeta, null)).toEqual({ ok: false, reason: 'unavailable' });
      expect(saveRunState(sampleRun, null)).toEqual({ ok: false, reason: 'unavailable' });

      // SecurityError on getItem / removeItem
      const securityErrorStorage: StorageLike = {
        getItem: () => {
          const err = new Error('Storage access denied');
          err.name = 'SecurityError';
          throw err;
        },
        setItem: () => {
          const err = new Error('Storage access denied');
          err.name = 'SecurityError';
          throw err;
        },
        removeItem: () => {
          const err = new Error('Storage access denied');
          err.name = 'SecurityError';
          throw err;
        },
      };
      expect(loadMetaSave(securityErrorStorage)).toEqual({
        status: 'empty',
        reason: 'storage_unavailable',
      });
      expect(loadRunSave(securityErrorStorage)).toEqual({
        status: 'empty',
        reason: 'storage_unavailable',
      });
      expect(saveMetaProgress(sampleMeta, securityErrorStorage)).toEqual({
        ok: false,
        reason: 'quota_or_write_error',
      });
      expect(saveRunState(sampleRun, securityErrorStorage)).toEqual({
        ok: false,
        reason: 'quota_or_write_error',
      });

      // QuotaExceededError on setItem while getItem works; removeItem throwing during corrupt run cleanup does not throw
      const quotaAndRemoveThrowStorage: StorageLike = {
        getItem: (key) => (key === RUN_STORAGE_KEY ? '{bad-json' : null),
        setItem: () => {
          const err = new Error('Quota exceeded');
          err.name = 'QuotaExceededError';
          throw err;
        },
        removeItem: () => {
          const err = new Error('Read-only storage');
          err.name = 'SecurityError';
          throw err;
        },
      };
      expect(saveMetaProgress(sampleMeta, quotaAndRemoveThrowStorage)).toEqual({
        ok: false,
        reason: 'quota_or_write_error',
      });
      expect(saveRunState(sampleRun, quotaAndRemoveThrowStorage)).toEqual({
        ok: false,
        reason: 'quota_or_write_error',
      });
      expect(loadRunSave(quotaAndRemoveThrowStorage)).toEqual({
        status: 'corrupted',
        reason: 'invalid_json',
      });

      // Dual-slot boot isolation: future-version meta disables persistMeta so it is never overwritten,
      // while corrupted run falls back cleanly to a fresh run with notice: 'run_degraded'
      const dualStorage = new MemoryStorage();
      const futureMetaRaw = JSON.stringify({ schemaVersion: 99, savedAt: 1 });
      dualStorage.setItem(META_STORAGE_KEY, futureMetaRaw);
      dualStorage.setItem(RUN_STORAGE_KEY, '{"schemaVersion":1,"broken":true');

      const metaRes = loadMetaSave(dualStorage);
      const runRes = loadRunSave(dualStorage);
      expect(metaRes).toEqual({ status: 'version_mismatch', foundVersion: 99 });
      expect(runRes).toEqual({ status: 'corrupted', reason: 'invalid_json' });
      expect(dualStorage.getItem(META_STORAGE_KEY)).toBe(futureMetaRaw);
      expect(dualStorage.getItem(RUN_STORAGE_KEY)).toBeNull();

      const bootPlan = resolveBootPlan(parseBootQuery(''), metaRes, runRes, {
        defaultSeed: 9603,
        defaultFloors: 5,
        authoritativeTotalSpecies: CONTENT_PACK.species.length,
        content: CONTENT_PACK,
      });
      expect(bootPlan.mode).toBe('fresh');
      expect(bootPlan.notice).toBe('run_degraded');
      expect(bootPlan.persistMeta).toBe(false);
      expect(bootPlan.persistRun).toBe(true);
    });
  });

  describe('5. R68/R69 Boss Anti-Tamper Bypass Closures (Audit #7 & #8)', () => {
    function enterF5BossLocal(
      seed: number,
      party: readonly string[],
      content: ContentPack = CONTENT_PACK,
    ): RunState {
      let state = createRun(seed, {
        starterParty: party.map((speciesId) => ({ speciesId })),
        content,
        maxFloors: 5,
      });
      for (let floor = 1; floor < 5; floor += 1) {
        state = step(
          {
            ...state,
            dungeon: {
              ...state.dungeon,
              playerPos: state.dungeon.stairsPos,
              stairsUnlocked: true,
              encounters: state.dungeon.encounters.map((e) =>
                e.tier === 'boss' ? { ...e, resolved: true } : e,
              ),
            },
          },
          { type: 'interact' },
          content,
        );
      }
      const rawBoss = state.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved)!;
      const bossNode: EncounterNode = { ...rawBoss, speciesId: 'corrode_fume' };
      const adj = findAdjacentMoveToTarget(state.dungeon, bossNode.pos);
      const entered = step(
        {
          ...state,
          dungeon: updateFloorVisibility({
            ...state.dungeon,
            playerPos: adj.from,
            encounters: state.dungeon.encounters.map((e) =>
              e.id === bossNode.id ? bossNode : { ...e, resolved: true },
            ),
            shrines: state.dungeon.shrines.map((s) => ({ ...s, claimed: true })),
          }),
        },
        { type: 'move', dir: adj.dir },
        content,
      );
      if (entered.phase !== 'battle' || entered.battle === null) {
        throw new Error('Expected F5 boss battle');
      }
      return entered;
    }

    function synthesizeTurn2P3F5Boss(
      start: RunState,
      enemyShieldBroken: boolean,
      content: ContentPack = CONTENT_PACK,
    ): RunState {
      const battle = start.battle!;
      const boss = battle.enemies[0]!;
      const spec = BOSS_ARCHETYPE_REGISTRY.f5_abyss_fume!;
      const p2Tr = spec.phaseTransitions[0]!;
      const p3Tr = spec.phaseTransitions[1]!;
      const p3Charge = spec.phaseCharges![3]!;
      const p3ThresholdHp = Math.max(1, Math.floor((boss.maxHp * spec.phaseThresholdsBp[1]!) / 10000));
      const summonBase = content.species.find((sp) => sp.id === 'corrode_moss')!;
      const bossScale = boss.powerScaleBp ?? 10000;
      const summonScale = Math.max(
        1000,
        Math.floor((bossScale * p2Tr.summon!.scaleRatioBp + 5000) / 10000),
      );
      const summonUnit = {
        uid: 'enemy_summon_1_audit7',
        speciesId: summonBase.id,
        element: summonBase.element,
        clan: summonBase.clan,
        row: 'back' as const,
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
      const p3Boss = {
        ...boss,
        hp: p3ThresholdHp,
        shield: Math.max(p3Tr.shieldGain, p3Charge.chargeShieldGain),
        element: 'wood' as const,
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
      const brokenEnemyUids = enemyShieldBroken ? [boss.uid] : [];
      const intents3 = buildEnemyIntents(
        enemies3,
        start.party.members[start.party.activeIndex],
        2,
        content,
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
        enemyShieldBroken,
        3,
        content,
        0,
        0,
        brokenEnemyUids,
        {},
        isBossPhaseLockedForPact(bs3, p3Boss),
      );
      return {
        ...start,
        stats: {
          ...start.stats,
          damageDealt: 100,
        },
        battle: {
          ...battle,
          turn: 2,
          enemies: enemies3,
          enemyIntents: intents3,
          enemyShieldBroken,
          ...(brokenEnemyUids.length > 0 ? { brokenEnemyUids } : {}),
          bossState: bs3,
          pactFactors: pf3,
        },
        lastEvents: [{ type: 'fled', succeeded: false, hostilityDelta: 0 }],
      };
    }

    it('[Audit #7] rejects status-amplifier/wrong-hook relic Turn-1 EoT bypass and unbroken P2 shield bypass with zero dead adds', () => {
      // 1. Relic with triggerStatusId: 'seal' (status amplifier, NOT unconditional corrode application)
      //    or wrong hook ('on_damaged') MUST NOT unlock Turn-2 Phase-3 for plain seal_stele + seal_ink party
      const amplifierRelicPack: ContentPack = {
        ...CONTENT_PACK,
        relics: [
          ...CONTENT_PACK.relics,
          {
            id: 'relic_audit7_seal_amp_corrode',
            name: '印蚀增幅测试',
            description: '仅作用于已有印记的触发词条，不应触发首回合蚀伤。',
            category: 'combat',
            rarity: 'common',
            synergyTags: ['corrode'],
            upsideSummary: 'test',
            downsideSummary: 'none',
            effects: [
              {
                hook: 'on_hit',
                triggerStatusId: 'seal',
                op: { op: 'apply_status', statusId: 'corrode', stacks: 1, duration: 2, target: 'enemy' },
              },
            ],
          },
          {
            id: 'relic_audit7_wrong_hook_corrode',
            name: '受击蚀伤测试',
            description: 'on_damaged 钩子不施加状态。',
            category: 'combat',
            rarity: 'common',
            synergyTags: ['corrode'],
            upsideSummary: 'test',
            downsideSummary: 'none',
            effects: [
              {
                hook: 'on_damaged',
                op: { op: 'apply_status', statusId: 'corrode', stacks: 1, duration: 2, target: 'enemy' },
              },
            ],
          },
        ],
      };
      for (const relicId of ['relic_audit7_seal_amp_corrode', 'relic_audit7_wrong_hook_corrode']) {
        const start = enterF5BossLocal(20001, ['seal_stele', 'seal_ink'], amplifierRelicPack);
        const withRelic: RunState = {
          ...start,
          relics: [
            {
              id: relicId,
              active: true,
              charges: 0,
              maxCharges: null,
              triggeredCount: 0,
            },
          ],
        };
        const forged = synthesizeTurn2P3F5Boss(withRelic, true, amplifierRelicPack);
        const store = new MemoryStorage();
        writeRawRunPayload(store, forged);
        expect(loadRunSave(store, { content: amplifierRelicPack }), relicId).toEqual({
          status: 'corrupted',
          reason: 'invalid_run_fields',
        });
      }

      // 2. Unbroken P2 shield bypass: 3-member party with pactAttempts:1, enemyEnrageStacks:0,
      //    stats.pactsSucceeded:1, but ALL non-boss adds are still ALIVE (hp > 0) -> MUST reject!
      const start3 = enterF5BossLocal(20001, ['echo_well', 'seal_stele', 'corrode_rust']);
      const base3 = synthesizeTurn2P3F5Boss(start3, false);
      expect(base3.battle!.enemies.slice(1).every((e) => e.hp > 0)).toBe(true);
      const forgedNoDeadAdd: RunState = {
        ...base3,
        stats: { ...base3.stats, pactsAttempted: 1, pactsSucceeded: 1 },
        battle: {
          ...base3.battle!,
          pactAttempts: 1,
          enemyEnrageStacks: 0,
        },
      };
      const noDeadAddStore = new MemoryStorage();
      writeRawRunPayload(noDeadAddStore, forgedNoDeadAdd);
      expect(loadRunSave(noDeadAddStore)).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });

      // 3. [RedTeam P1-3] Un-pacted dead add bypass: setting enemies[1] to hp:0/shield:0 without
      //    pacting it into codex & party.members MUST NOT bypass Turn-2 P3 boss anti-tamper checks.
      const deadAdd = base3.battle!.enemies[1]!;
      const enemiesWithDeadAdd = base3.battle!.enemies.map((e, idx) =>
        idx === 1 ? { ...e, hp: 0, shield: 0, statuses: [] } : e,
      );
      const intentsWithoutDeadAdd = buildEnemyIntents(
        enemiesWithDeadAdd,
        base3.party.members[base3.party.activeIndex],
        2,
        CONTENT_PACK,
        {},
        3,
        base3.party.members,
        0,
        base3.battle!.bossState!,
      );
      const pfDeadAdd = computePactFactors(
        enemiesWithDeadAdd[0]!,
        base3.party,
        base3.floorHostility,
        true,
        base3.battle!.enemyShieldBroken,
        enemiesWithDeadAdd.filter((e) => e.hp > 0).length,
        CONTENT_PACK,
        0,
        0,
        base3.battle!.brokenEnemyUids ?? [],
        {},
        isBossPhaseLockedForPact(base3.battle!.bossState!, enemiesWithDeadAdd[0]!),
      );
      const forgedUnpactedDeadAdd: RunState = {
        ...base3,
        stats: { ...base3.stats, pactsAttempted: 1, pactsSucceeded: 1 },
        battle: {
          ...base3.battle!,
          enemies: enemiesWithDeadAdd,
          enemyIntents: intentsWithoutDeadAdd,
          pactAttempts: 1,
          enemyEnrageStacks: 0,
          pactFactors: pfDeadAdd,
        },
      };
      const unpactedDeadAddStore = new MemoryStorage();
      writeRawRunPayload(unpactedDeadAddStore, forgedUnpactedDeadAdd);
      expect(loadRunSave(unpactedDeadAddStore), 'un-pacted dead add').toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });

      // Even if codex already has pactedCount >= 1 for that species, Turn-1 pact replacement
      // requires the recruited species to be in party.members AND pactAttempts === 1.
      const prevCodexEntry = base3.codex.entries[deadAdd.speciesId];
      const entriesWithAddPacted: Record<string, CodexEntry> = {
        ...base3.codex.entries,
        [deadAdd.speciesId]: {
          speciesId: deadAdd.speciesId,
          seenCount: Math.max(1, prevCodexEntry?.seenCount ?? 1),
          pactedCount: 1,
          discoveredAffixes: prevCodexEntry?.discoveredAffixes ?? [],
        },
      };
      const pactedCnt = Object.values(entriesWithAddPacted).filter((e) => e.pactedCount > 0).length;
      const forgedAbsentFromParty: RunState = {
        ...forgedUnpactedDeadAdd,
        codex: {
          entries: entriesWithAddPacted,
          pactedSpeciesCount: pactedCnt,
          totalSpeciesCount: base3.codex.totalSpeciesCount,
          globalBonusBp: Math.min(1000, Math.floor((pactedCnt * 1000) / base3.codex.totalSpeciesCount)),
        },
      };
      const absentPartyStore = new MemoryStorage();
      writeRawRunPayload(absentPartyStore, forgedAbsentFromParty);
      expect(loadRunSave(absentPartyStore), 'dead add absent from party.members').toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });

      // 4. [RedTeam R2 P1-3] Exploit B: default starter corrode_moss ALREADY in party.members & codex,
      //    forging dead P2 summon (corrode_moss) with unbroken P2 shield and zero creaturesLost/damageTaken
      //    (and starter hostility > 0) MUST STILL be rejected!
      const startMoss = enterF5BossLocal(20001, ['echo_well', 'seal_stele', 'corrode_moss']);
      const baseMoss = synthesizeTurn2P3F5Boss(startMoss, false);
      const summonDeadMoss = baseMoss.battle!.enemies[2]!;
      expect(summonDeadMoss.speciesId).toBe('corrode_moss');
      const enemiesDeadSummon = baseMoss.battle!.enemies.map((e, idx) =>
        idx === 2 ? { ...e, hp: 0, shield: 0, statuses: [] } : e,
      );
      const intentsDeadSummon = buildEnemyIntents(
        enemiesDeadSummon,
        baseMoss.party.members[baseMoss.party.activeIndex],
        2,
        CONTENT_PACK,
        {},
        3,
        baseMoss.party.members,
        0,
        baseMoss.battle!.bossState!,
      );
      const pfDeadSummon = computePactFactors(
        enemiesDeadSummon[0]!,
        baseMoss.party,
        baseMoss.floorHostility,
        true,
        false,
        enemiesDeadSummon.filter((e) => e.hp > 0).length,
        CONTENT_PACK,
        0,
        0,
        [],
        {},
        isBossPhaseLockedForPact(baseMoss.battle!.bossState!, enemiesDeadSummon[0]!),
      );
      const forgedStarterSummonExploit: RunState = {
        ...baseMoss,
        stats: {
          ...baseMoss.stats,
          pactsAttempted: 1,
          pactsSucceeded: 1,
          damageTaken: 10,
          creaturesLost: 1,
        },
        battle: {
          ...baseMoss.battle!,
          enemies: enemiesDeadSummon,
          enemyIntents: intentsDeadSummon,
          pactAttempts: 1,
          enemyEnrageStacks: 0,
          pactFactors: pfDeadSummon,
        },
      };
      const starterSummonStore = new MemoryStorage();
      writeRawRunPayload(starterSummonStore, forgedStarterSummonExploit);
      expect(
        loadRunSave(starterSummonStore),
        'starter corrode_moss dead-summon bypass (hostility > 0)',
      ).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });

      // Even if a forged member has hostility: 0, without damageTaken > 0 & creaturesLost >= 1 it MUST reject!
      const forgedZeroDamageTaken: RunState = {
        ...forgedStarterSummonExploit,
        stats: {
          ...baseMoss.stats,
          pactsAttempted: 1,
          pactsSucceeded: 1,
          damageTaken: 0,
          creaturesLost: 0,
        },
        party: {
          ...baseMoss.party,
          members: baseMoss.party.members.map((m, idx) =>
            idx === 2 ? { ...m, hostility: 0 } : m,
          ),
        },
      };
      const zeroDmgStore = new MemoryStorage();
      writeRawRunPayload(zeroDmgStore, forgedZeroDamageTaken);
      expect(
        loadRunSave(zeroDmgStore),
        'zero damageTaken/creaturesLost dead-summon bypass',
      ).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });

      // 5. [RedTeam R3 P1-1] Combined Exploit B+: hostility: 0 + damageTaken: 10 + creaturesLost: 1
      //    on a party/codex whose pacted species have ZERO passive pierceShield skills MUST STILL reject!
      const forgedCombinedExploitBPlus: RunState = {
        ...forgedStarterSummonExploit,
        party: {
          ...baseMoss.party,
          members: baseMoss.party.members.map((m, idx) =>
            idx === 2 ? { ...m, hostility: 0 } : m,
          ),
        },
      };
      const combinedStore = new MemoryStorage();
      writeRawRunPayload(combinedStore, forgedCombinedExploitBPlus);
      expect(
        loadRunSave(combinedStore),
        'combined Exploit B+ (hostility:0 + damageTaken:10 + creaturesLost:1 without passive pierceShield in codex)',
      ).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });

      // 6. [RedTeam R4 Finding 1]:
      //    (a) creaturesLost === 0 + on_enter passive pierceShield (echo_spark_in) in codex MUST BE REJECTED
      //        because a living bench replacement can never have fired on_enter on Turn 1!
      const sparkSpecies = CONTENT_PACK.species.find((sp) => sp.skillIds.includes('echo_spark_in'))!;
      expect(sparkSpecies).toBeDefined();
      const codexWithPassivePierce: RunState['codex'] = {
        entries: {
          ...forgedCombinedExploitBPlus.codex.entries,
          [sparkSpecies.id]: {
            speciesId: sparkSpecies.id,
            seenCount: 1,
            pactedCount: 1,
            discoveredAffixes: [],
          },
        },
        pactedSpeciesCount:
          Object.values({
            ...forgedCombinedExploitBPlus.codex.entries,
            [sparkSpecies.id]: {
              speciesId: sparkSpecies.id,
              seenCount: 1,
              pactedCount: 1,
              discoveredAffixes: [],
            },
          }).filter((e) => e.pactedCount > 0).length,
        totalSpeciesCount: forgedCombinedExploitBPlus.codex.totalSpeciesCount,
        globalBonusBp: Math.min(
          1000,
          Math.floor(
            (Object.values({
              ...forgedCombinedExploitBPlus.codex.entries,
              [sparkSpecies.id]: {
                speciesId: sparkSpecies.id,
                seenCount: 1,
                pactedCount: 1,
                discoveredAffixes: [],
              },
            }).filter((e) => e.pactedCount > 0).length *
              1000) /
              forgedCombinedExploitBPlus.codex.totalSpeciesCount,
          ),
        ),
      };
      const forgedOnEnterZeroLost: RunState = {
        ...forgedCombinedExploitBPlus,
        codex: codexWithPassivePierce,
        stats: {
          ...forgedCombinedExploitBPlus.stats,
          damageTaken: 10,
          creaturesLost: 0,
        },
      };
      const onEnterZeroLostStore = new MemoryStorage();
      writeRawRunPayload(onEnterZeroLostStore, forgedOnEnterZeroLost);
      expect(
        loadRunSave(onEnterZeroLostStore),
        'R4 Finding 1: creaturesLost === 0 MUST reject on_enter pierceShield exemption',
      ).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });

      //    (b) Positive control (creaturesLost === 0): custom-pack species with `on_hit` pierceShield: true
      //        legitimately qualifies for living bench replacement!
      const onHitPierceSkill: SkillDef = {
        id: 'custom_on_hit_pierce_r4',
        name: '反刺穿盾测试',
        description: '受击反震穿盾。',
        element: 'fire',
        clan: 'echo',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'damage',
        power: 30,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 30, pierceShield: true }],
      };
      const onHitPierceSpecies: SpeciesDef = {
        ...sparkSpecies,
        id: 'custom_on_hit_pierce_beast_r4',
        skillIds: ['echo_ripple', 'custom_on_hit_pierce_r4'],
      };
      const onHitPiercePack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, onHitPierceSkill],
        species: [...CONTENT_PACK.species, onHitPierceSpecies],
      };
      const onHitEntries: Record<string, CodexEntry> = {
        ...forgedCombinedExploitBPlus.codex.entries,
        [onHitPierceSpecies.id]: {
          speciesId: onHitPierceSpecies.id,
          seenCount: 1,
          pactedCount: 1,
          discoveredAffixes: [],
        },
      };
      const onHitPactedCnt = Object.values(onHitEntries).filter((e) => e.pactedCount > 0).length;
      const onHitTotal = onHitPiercePack.species.length;
      const livingBenchOnHitRun: RunState = {
        ...forgedCombinedExploitBPlus,
        codex: {
          entries: onHitEntries,
          pactedSpeciesCount: onHitPactedCnt,
          totalSpeciesCount: onHitTotal,
          globalBonusBp: Math.min(1000, Math.floor((onHitPactedCnt * 1000) / onHitTotal)),
        },
        stats: {
          ...forgedCombinedExploitBPlus.stats,
          damageTaken: 10,
          creaturesLost: 0,
        },
      };
      const livingBenchOnHitStore = new MemoryStorage();
      writeRawRunPayload(livingBenchOnHitStore, livingBenchOnHitRun);
      expect(
        loadRunSave(livingBenchOnHitStore, { content: onHitPiercePack }).status,
        'positive control: living bench replacement (creaturesLost === 0) with on_hit pierceShield species in codex',
      ).toBe('ok');

      //    (c) Positive control (creaturesLost === 1): active sparkSpecies (on_enter echo_spark_in) fainted,
      //        pacted add promoted to activeIndex === 0, row === 'front' MUST succeed!
      const promotedMembers = [
        { ...forgedCombinedExploitBPlus.party.members[2]!, row: 'front' as const, hostility: 0 },
        { ...forgedCombinedExploitBPlus.party.members[0]!, row: 'back' as const, hp: 0, shield: 0 },
        { ...forgedCombinedExploitBPlus.party.members[1]!, row: 'back' as const },
      ];
      const promotedParty: RunState['party'] = {
        ...forgedCombinedExploitBPlus.party,
        members: promotedMembers,
        activeIndex: 0,
      };
      const promotedIntents = buildEnemyIntents(
        forgedCombinedExploitBPlus.battle!.enemies,
        promotedMembers[0],
        2,
        CONTENT_PACK,
        {},
        3,
        promotedMembers,
        0,
        forgedCombinedExploitBPlus.battle!.bossState!,
      );
      const promotedPf = computePactFactors(
        forgedCombinedExploitBPlus.battle!.enemies[0]!,
        promotedParty,
        forgedCombinedExploitBPlus.floorHostility,
        true,
        false,
        forgedCombinedExploitBPlus.battle!.enemies.filter((e) => e.hp > 0).length,
        CONTENT_PACK,
        0,
        0,
        [],
        {},
        isBossPhaseLockedForPact(
          forgedCombinedExploitBPlus.battle!.bossState!,
          forgedCombinedExploitBPlus.battle!.enemies[0]!,
        ),
      );
      const promotedActiveRecruit: RunState = {
        ...forgedCombinedExploitBPlus,
        codex: codexWithPassivePierce,
        party: promotedParty,
        battle: {
          ...forgedCombinedExploitBPlus.battle!,
          enemyIntents: promotedIntents,
          pactFactors: promotedPf,
        },
      };
      const promotedStore = new MemoryStorage();
      writeRawRunPayload(promotedStore, promotedActiveRecruit);
      expect(
        loadRunSave(promotedStore).status,
        'positive control: Turn-1 promoted recruited unit at activeIndex === 0, row === front',
      ).toBe('ok');
    });

    it('[RedTeam P2-1 & P2-2] preserves first-wins duplicate custom-pack ID parity and skips untrimmed relic IDs in battle rewards', () => {
      // P2-1: Duplicate custom-pack relic ID: first entry has +1000 pact bp, second has 0.
      // sim (relics.ts) uses first-wins, so save/load with first-wins bonusBp MUST succeed.
      const dupRelicId = 'relic_p2_dup_first_wins';
      const firstRelic: RelicDef = {
        id: dupRelicId,
        name: '先胜测试遗物',
        description: '首条生效。',
        category: 'pact',
        rarity: 'common',
        synergyTags: ['pact'],
        upsideSummary: '+10% 结契率',
        downsideSummary: '无',
        effects: [
          {
            hook: 'on_pact_calc',
            op: { op: 'modify_pact_bp', value: 1000 },
          },
        ],
      };
      const secondRelic: RelicDef = {
        ...firstRelic,
        description: '次条应被忽略。',
        effects: [],
      };
      const paddedRelic: RelicDef = {
        ...secondRelic,
        id: ' padded_relic_p2 ',
        name: '首尾空白遗物',
      };
      const dupPack: ContentPack = {
        ...CONTENT_PACK,
        relics: [firstRelic, secondRelic, paddedRelic, ...CONTENT_PACK.relics],
      };

      const start = enterF5BossLocal(20001, ['echo_eave', 'corrode_moss'], dupPack);
      const battle = start.battle!;
      const boss = battle.enemies[0]!;
      const pfWithFirstWins = computePactFactors(
        boss,
        start.party,
        start.floorHostility,
        true,
        battle.enemyShieldBroken,
        battle.enemies.filter((e) => e.hp > 0).length,
        dupPack,
        0,
        1000,
        battle.brokenEnemyUids ?? [],
        {},
        isBossPhaseLockedForPact(battle.bossState!, boss),
      );
      expect(pfWithFirstWins.breakdown.bonusBp).toBe(1000);
      const runWithDupRelic: RunState = {
        ...start,
        relics: [
          {
            id: dupRelicId,
            active: true,
            charges: 0,
            maxCharges: null,
            triggeredCount: 0,
          },
        ],
        battle: {
          ...battle,
          pactFactors: pfWithFirstWins,
        },
      };
      const dupStore = new MemoryStorage();
      expect(
        saveRunState(runWithDupRelic, dupStore, () => 1798000099000, { content: dupPack }),
      ).toEqual({ ok: true });
      expect(loadRunSave(dupStore, { content: dupPack }).status).toBe('ok');

      // P2-2 + R3 P1-2: Verify exact sim parity for pendingBattleReward on custom packs with
      // (a) 2-relic pool containing trimmed ID (' padded_relic_p2 ') AND
      // (b) duplicate relic ID where second entry has higher rarity ('rare' beats 'common' in sim).
      const runEliteForReward = (pack: ContentPack, seed: number): RunState => {
        const baseRun = createRun(seed, {
          starterParty: [{ speciesId: 'echo_eave' }],
          maxFloors: 5,
          content: pack,
          battleRewardMode: true,
        });
        const eliteEnc =
          baseRun.dungeon.encounters.find((e) => e.tier === 'elite') ??
          baseRun.dungeon.encounters[0]!;
        const eliteNode: EncounterNode = { ...eliteEnc, tier: 'elite', resolved: false, aiState: 'idle' };
        const eliteAdj = findAdjacentMoveToTarget(baseRun.dungeon, eliteNode.pos);
        const entered = step(
          {
            ...baseRun,
            dungeon: updateFloorVisibility({
              ...baseRun.dungeon,
              playerPos: eliteAdj.from,
              encounters: baseRun.dungeon.encounters.map((e) =>
                e.id === eliteNode.id ? eliteNode : { ...e, resolved: true },
              ),
            }),
          },
          { type: 'move', dir: eliteAdj.dir },
          pack,
        );
        expect(entered.phase).toBe('battle');
        const boosted: RunState = {
          ...entered,
          party: {
            ...entered.party,
            members: entered.party.members.map((m) => ({ ...m, atk: 500 })),
          },
          battle: {
            ...entered.battle!,
            enemies: entered.battle!.enemies.map((e) => ({ ...e, hp: 1, shield: 0 })),
          },
        };
        return step(boosted, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
      };

      // (a) 2-relic pool [paddedRelic, firstRelic]: sim trims ' padded_relic_p2 ' -> 'padded_relic_p2'
      //     and emits BOTH in pendingBattleReward.relicIds; save/load MUST match sim 100%!
      const twoRelicPaddedPack: ContentPack = {
        ...CONTENT_PACK,
        relics: [paddedRelic, firstRelic],
      };
      const postEliteTwo = runEliteForReward(twoRelicPaddedPack, 20002);
      expect(postEliteTwo.pendingBattleReward?.relicIds).toContain('padded_relic_p2');
      expect(postEliteTwo.pendingBattleReward?.relicIds).toContain(firstRelic.id);
      const rewardStoreA = new MemoryStorage();
      expect(
        saveRunState(postEliteTwo, rewardStoreA, () => 1798000099100, {
          content: twoRelicPaddedPack,
        }),
      ).toEqual({ ok: true });
      expect(loadRunSave(rewardStoreA, { content: twoRelicPaddedPack }).status).toBe('ok');

      // [RedTeam R4 Finding 2] Actually claim the trimmed 'padded_relic_p2' via real sim choose_reward
      // and verify BOTH run save/load AND meta save/load round-trip cleanly!
      const paddedOptionIdx = postEliteTwo.pendingBattleReward!.relicIds.indexOf('padded_relic_p2');
      expect(paddedOptionIdx).toBeGreaterThanOrEqual(0);
      const afterClaimPadded = step(
        postEliteTwo,
        { type: 'choose_reward', optionIndex: paddedOptionIdx },
        twoRelicPaddedPack,
      );
      expect(afterClaimPadded.relics.some((r) => r.id === 'padded_relic_p2')).toBe(true);
      const claimedStoreA = new MemoryStorage();
      expect(
        saveRunState(afterClaimPadded, claimedStoreA, () => 1798000099150, {
          content: twoRelicPaddedPack,
        }),
      ).toEqual({ ok: true });
      expect(loadRunSave(claimedStoreA, { content: twoRelicPaddedPack }).status).toBe('ok');
      const metaWithPaddedRelic: MetaProgress = {
        codex: afterClaimPadded.codex,
        unlockedRelicIds: ['padded_relic_p2'],
        bestFloor: 1,
        runsCompleted: 0,
        runsAttempted: 1,
      };
      expect(
        saveMetaProgress(metaWithPaddedRelic, claimedStoreA, () => 1798000099160, {
          content: twoRelicPaddedPack,
        }),
      ).toEqual({ ok: true });
      expect(loadMetaSave(claimedStoreA, { content: twoRelicPaddedPack }).status).toBe('ok');

      // [RedTeam R5 P1] Trimmed relic ID ('padded_relic_p2') must ALSO round-trip through
      // pendingShrineOffer (shrineChoiceMode), elite_trial_resolved (eliteTrialMode), and altar_resolved (altarMode)!
      const shrineRun = createRun(20004, {
        starterParty: [{ speciesId: 'echo_eave' }],
        maxFloors: 5,
        content: twoRelicPaddedPack,
        shrineChoiceMode: true,
      });
      const shrineNode = shrineRun.dungeon.shrines[0]!;
      expect(shrineNode).toBeDefined();
      const shrineAdj = findAdjacentMoveToTarget(shrineRun.dungeon, shrineNode.pos);
      const afterShrine = step(
        {
          ...shrineRun,
          dungeon: updateFloorVisibility({
            ...shrineRun.dungeon,
            playerPos: shrineAdj.from,
            encounters: shrineRun.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
          }),
        },
        { type: 'move', dir: shrineAdj.dir },
        twoRelicPaddedPack,
      );
      expect(afterShrine.pendingShrineOffer?.relicIds).toContain('padded_relic_p2');
      const shrineStore = new MemoryStorage();
      expect(
        saveRunState(afterShrine, shrineStore, () => 1798000099170, {
          content: twoRelicPaddedPack,
        }),
      ).toEqual({ ok: true });
      expect(loadRunSave(shrineStore, { content: twoRelicPaddedPack }).status).toBe('ok');

      // elite_trial_resolved (rare_relic) & altar_resolved (charge_and_relic) with trimmed 'padded_relic_p2'
      const singlePaddedPack: ContentPack = {
        ...CONTENT_PACK,
        relics: [{ ...paddedRelic, rarity: 'rare' }],
      };
      let trialBaseRun = createRun(20005, {
        starterParty: [{ speciesId: 'echo_eave' }],
        maxFloors: 5,
        content: singlePaddedPack,
        eliteTrialMode: true,
        altarMode: true,
        battleRewardMode: false,
      });
      // Advance to Floor 2 so both eliteTrials (F1+) and altars (F2+) are guaranteed present!
      trialBaseRun = step(
        {
          ...trialBaseRun,
          dungeon: {
            ...trialBaseRun.dungeon,
            playerPos: trialBaseRun.dungeon.stairsPos,
            stairsUnlocked: true,
            encounters: trialBaseRun.dungeon.encounters.map((e) =>
              e.tier === 'boss' ? { ...e, resolved: true } : e,
            ),
          },
        },
        { type: 'interact' },
        singlePaddedPack,
      );
      const paddedRelicInst = {
        id: 'padded_relic_p2',
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      };
      const trialNode = trialBaseRun.dungeon.eliteTrials?.[0];
      expect(trialNode).toBeDefined();
      {
        const trialResolvedRun: RunState = {
          ...trialBaseRun,
          relics: [paddedRelicInst],
          stats: { ...trialBaseRun.stats, battlesWon: 1 },
          dungeon: {
            ...trialBaseRun.dungeon,
            eliteTrials: trialBaseRun.dungeon.eliteTrials!.map((t) =>
              t.id === trialNode!.id ? { ...t, rewardKind: 'rare_relic' as const, resolved: true } : t,
            ),
          },
          lastEvents: [
            {
              type: 'elite_trial_resolved',
              eliteTrialId: trialNode!.id,
              kind: trialNode!.kind,
              rewardKind: 'rare_relic',
              choice: 'accept',
              relicId: 'padded_relic_p2',
            },
          ],
        };
        const trialStore = new MemoryStorage();
        expect(
          saveRunState(trialResolvedRun, trialStore, () => 1798000099180, {
            content: singlePaddedPack,
          }),
        ).toEqual({ ok: true });
        expect(loadRunSave(trialStore, { content: singlePaddedPack }).status).toBe('ok');
      }
      const altarNode = trialBaseRun.dungeon.altars?.[0];
      expect(altarNode).toBeDefined();
      {
        const altarIdx = altarNode!.pos.y * trialBaseRun.dungeon.width + altarNode!.pos.x;
        const altarVisible = trialBaseRun.dungeon.visible.map((v, idx) =>
          idx === altarIdx ? true : v,
        );
        const altarExplored = trialBaseRun.dungeon.explored.map((v, idx) =>
          idx === altarIdx ? true : v,
        );
        const altarPendingRun: RunState = {
          ...trialBaseRun,
          pendingAltarId: altarNode!.id,
          dungeon: {
            ...trialBaseRun.dungeon,
            playerPos: altarNode!.pos,
            visible: altarVisible,
            explored: altarExplored,
            altars: trialBaseRun.dungeon.altars!.map((a) =>
              a.id === altarNode!.id ? { ...a, kind: 'charge_pact' as const, used: false } : a,
            ),
          },
        };
        const altarResolvedRun = step(
          altarPendingRun,
          { type: 'choose_altar', choice: 'offer' },
          singlePaddedPack,
        );
        expect(altarResolvedRun.lastEvents).toEqual([
          expect.objectContaining({
            type: 'altar_resolved',
            altarId: altarNode!.id,
            kind: 'charge_pact',
            choice: 'offer',
            effect: 'charge_and_relic',
            relicId: 'padded_relic_p2',
          }),
        ]);
        const altarStore = new MemoryStorage();
        expect(
          saveRunState(altarResolvedRun, altarStore, () => 1798000099190, {
            content: singlePaddedPack,
          }),
        ).toEqual({ ok: true });
        expect(loadRunSave(altarStore, { content: singlePaddedPack }).status).toBe('ok');
      }

      // (b) Duplicate relic ID [common, rare] alongside other common relics: sim promotes dupRelicId
      //     to the 'rare' bucket (highest rarity wins) so elite rewards MUST prioritize dupRelicId!
      const rareDupSecond: RelicDef = { ...secondRelic, rarity: 'rare' };
      const commonFillerA: RelicDef = { ...firstRelic, id: 'relic_p2_filler_a', rarity: 'common' };
      const commonFillerB: RelicDef = { ...firstRelic, id: 'relic_p2_filler_b', rarity: 'common' };
      const commonFillerC: RelicDef = { ...firstRelic, id: 'relic_p2_filler_c', rarity: 'common' };
      const dupRarityPack: ContentPack = {
        ...CONTENT_PACK,
        relics: [firstRelic, rareDupSecond, commonFillerA, commonFillerB, commonFillerC],
      };
      const postEliteDupRarity = runEliteForReward(dupRarityPack, 20003);
      expect(postEliteDupRarity.pendingBattleReward?.relicIds).toContain(dupRelicId);
      const rewardStoreB = new MemoryStorage();
      expect(
        saveRunState(postEliteDupRarity, rewardStoreB, () => 1798000099200, {
          content: dupRarityPack,
        }),
      ).toEqual({ ok: true });
      expect(loadRunSave(rewardStoreB, { content: dupRarityPack }).status).toBe('ok');
    });

    it('[Audit #8] rejects forged pact-based boss_charge_interrupted(clear_adds) with wrong targetUid, mismatched chanceBp, or enemyEnrageStacks >= pactAttempts', () => {
      const rawW = enterF5BossLocal(20001, ['seal_stele', 'echo_well', 'corrode_rust']);
      const startW: RunState = {
        ...rawW,
        party: {
          ...rawW.party,
          members: rawW.party.members.map((m, idx) =>
            idx === 0 ? { ...m, atk: 260, maxHp: 300, hp: 300 } : { ...m, maxHp: 300, hp: 300 },
          ),
        },
      };
      const t2W = step(startW, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, CONTENT_PACK);
      const t3Switched = step(t2W, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
      const t3W = step(t3Switched, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
      const intIdx = t3W.lastEvents.findIndex((ev) => ev.type === 'boss_charge_interrupted');
      expect(intIdx).toBeGreaterThanOrEqual(0);
      const intEv = t3W.lastEvents[intIdx] as Extract<
        RunState['lastEvents'][number],
        { readonly type: 'boss_charge_interrupted' }
      >;
      const bossUnit = t3W.battle!.enemies[0]!;
      const deadAdd = t3W.battle!.enemies[1]!;
      expect(deadAdd.hp).toBe(0);
      expect(deadAdd.shield).toBe(0);

      const updatedCodexEntries: Record<string, CodexEntry> = {
        ...t3W.codex.entries,
        [deadAdd.speciesId]: {
          speciesId: deadAdd.speciesId,
          seenCount: Math.max(1, t3W.codex.entries[deadAdd.speciesId]?.seenCount ?? 1),
          pactedCount: 1,
          discoveredAffixes: t3W.codex.entries[deadAdd.speciesId]?.discoveredAffixes ?? [],
        },
      };
      const updatedPactedCount = Object.values(updatedCodexEntries).filter(
        (entry) => entry.pactedCount > 0,
      ).length;
      const withPactedCodex: RunState['codex'] = {
        entries: updatedCodexEntries,
        pactedSpeciesCount: updatedPactedCount,
        totalSpeciesCount: t3W.codex.totalSpeciesCount,
        globalBonusBp: Math.min(
          1000,
          Math.floor((updatedPactedCount * 1000) / t3W.codex.totalSpeciesCount),
        ),
      };
      const pfWithPactedCodex = computePactFactors(
        bossUnit,
        t3W.party,
        t3W.floorHostility,
        true,
        t3W.battle!.enemyShieldBroken,
        t3W.battle!.enemies.filter((e) => e.hp > 0).length,
        CONTENT_PACK,
        0,
        0,
        t3W.battle!.brokenEnemyUids ?? [],
        {},
        isBossPhaseLockedForPact(t3W.battle!.bossState!, bossUnit),
      );

      // Positive control: valid add-pact clear_adds with matching targetUid, chanceBp, and enemyEnrageStacks < pactAttempts MUST load cleanly
      const validAddPact: RunState = {
        ...t3W,
        stats: { ...t3W.stats, pactsAttempted: 1, pactsSucceeded: 1 },
        battle: {
          ...t3W.battle!,
          pactAttempts: 1,
          enemyEnrageStacks: 0,
          pactFactors: pfWithPactedCodex,
        },
        codex: withPactedCodex,
        lastEvents: [
          ...t3W.lastEvents.slice(0, intIdx),
          {
            type: 'pact_attempted',
            speciesId: deadAdd.speciesId,
            targetUid: deadAdd.uid,
            chanceBp: 8000,
          },
          {
            type: 'pact_resolved',
            speciesId: deadAdd.speciesId,
            succeeded: true,
            chanceBp: 8000,
            enraged: false,
          },
          { ...intEv, reason: 'clear_adds' },
          ...t3W.lastEvents.slice(intIdx + 1),
        ],
      };
      const validStore = new MemoryStorage();
      writeRawRunPayload(validStore, validAddPact);
      expect(loadRunSave(validStore).status).toBe('ok');

      // A. Wrong targetUid (points at boss instead of the dead add!)
      const wrongTargetUid: RunState = {
        ...validAddPact,
        lastEvents: [
          ...t3W.lastEvents.slice(0, intIdx),
          {
            type: 'pact_attempted',
            speciesId: deadAdd.speciesId,
            targetUid: bossUnit.uid,
            chanceBp: 8000,
          },
          {
            type: 'pact_resolved',
            speciesId: deadAdd.speciesId,
            succeeded: true,
            chanceBp: 8000,
            enraged: false,
          },
          { ...intEv, reason: 'clear_adds' },
          ...t3W.lastEvents.slice(intIdx + 1),
        ],
      };
      const storeA = new MemoryStorage();
      writeRawRunPayload(storeA, wrongTargetUid);
      expect(loadRunSave(storeA), 'wrong targetUid').toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });

      // B. Mismatched chanceBp between pact_attempted (5000) and pact_resolved (8000)
      const mismatchedChance: RunState = {
        ...validAddPact,
        lastEvents: [
          ...t3W.lastEvents.slice(0, intIdx),
          {
            type: 'pact_attempted',
            speciesId: deadAdd.speciesId,
            targetUid: deadAdd.uid,
            chanceBp: 5000,
          },
          {
            type: 'pact_resolved',
            speciesId: deadAdd.speciesId,
            succeeded: true,
            chanceBp: 8000,
            enraged: false,
          },
          { ...intEv, reason: 'clear_adds' },
          ...t3W.lastEvents.slice(intIdx + 1),
        ],
      };
      const storeB = new MemoryStorage();
      writeRawRunPayload(storeB, mismatchedChance);
      expect(loadRunSave(storeB), 'mismatched chanceBp').toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });

      // C. Failed battle pact (enemyEnrageStacks === pactAttempts === 1) cannot have a succeeded add-pact clear_adds
      const enragedHostility = t3W.floorHostility + 5;
      const pfEnraged = computePactFactors(
        bossUnit,
        t3W.party,
        enragedHostility,
        true,
        t3W.battle!.enemyShieldBroken,
        t3W.battle!.enemies.filter((e) => e.hp > 0).length,
        CONTENT_PACK,
        0,
        0,
        t3W.battle!.brokenEnemyUids ?? [],
        {},
        isBossPhaseLockedForPact(t3W.battle!.bossState!, bossUnit),
      );
      const allPactsFailed: RunState = {
        ...validAddPact,
        floorHostility: enragedHostility,
        stats: { ...t3W.stats, pactsAttempted: 2, pactsSucceeded: 1 },
        battle: {
          ...t3W.battle!,
          pactAttempts: 1,
          enemyEnrageStacks: 1,
          pactFactors: pfEnraged,
        },
      };
      const storeC = new MemoryStorage();
      writeRawRunPayload(storeC, allPactsFailed);
      expect(loadRunSave(storeC), 'enemyEnrageStacks === pactAttempts').toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });

      // D. [RedTeam R3 P2-2] Non-adjacent pact_attempted -> intervening event -> pact_resolved MUST reject!
      const nonAdjacentPact: RunState = {
        ...validAddPact,
        lastEvents: [
          ...t3W.lastEvents.slice(0, intIdx),
          {
            type: 'pact_attempted',
            speciesId: deadAdd.speciesId,
            targetUid: deadAdd.uid,
            chanceBp: 8000,
          },
          {
            type: 'fled',
            succeeded: false,
            hostilityDelta: 0,
          },
          {
            type: 'pact_resolved',
            speciesId: deadAdd.speciesId,
            succeeded: true,
            chanceBp: 8000,
            enraged: false,
          },
          { ...intEv, reason: 'clear_adds' },
          ...t3W.lastEvents.slice(intIdx + 1),
        ],
      };
      const storeD = new MemoryStorage();
      writeRawRunPayload(storeD, nonAdjacentPact);
      expect(loadRunSave(storeD), 'non-adjacent pact_attempted/pact_resolved').toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    });

    it('[R75-1][P1] enforces capability and Turn-1 upper-bound anti-tamper validation on battle.hostilityReliefByUid', () => {
      // Find a starter species with ZERO calm_hostility skills (e.g. ember_candle)
      const nonCalmStarter = CONTENT_PACK.species.find(
        (sp) =>
          sp.id === 'ember_candle' &&
          !sp.skillIds.some((sid) =>
            CONTENT_PACK.skills
              .find((sk) => sk.id === sid)
              ?.effects?.some((ef) => ef.kind === 'calm_hostility'),
          ),
      );
      expect(nonCalmStarter).toBeDefined();

      const enterNormal = (
        seed: number,
        partyIds: readonly string[],
        relicIds: readonly string[] = [],
        relicSynergyMode = false,
      ): RunState => {
        const base = createRun(seed, {
          starterParty: partyIds.map((speciesId) => ({ speciesId })),
          content: CONTENT_PACK,
          maxFloors: 5,
          ...(relicSynergyMode ? { relicSynergyMode: true } : {}),
        });
        const withRelics: RunState =
          relicIds.length > 0
            ? {
                ...base,
                relics: relicIds.map((id) => ({
                  id,
                  active: true,
                  charges: 0,
                  maxCharges: null,
                  triggeredCount: 0,
                })),
              }
            : base;
        const enc = withRelics.dungeon.encounters.find((e) => !e.resolved && e.tier !== 'boss')!;
        const dirs: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
          { dir: 'up', dx: 0, dy: -1 },
          { dir: 'down', dx: 0, dy: 1 },
          { dir: 'left', dx: -1, dy: 0 },
          { dir: 'right', dx: 1, dy: 0 },
        ];
        for (const d of dirs) {
          const x = enc.pos.x - d.dx;
          const y = enc.pos.y - d.dy;
          if (
            x >= 0 &&
            y >= 0 &&
            x < withRelics.dungeon.width &&
            y < withRelics.dungeon.height &&
            withRelics.dungeon.tiles[y * withRelics.dungeon.width + x] !== 'wall' &&
            !withRelics.dungeon.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y)
          ) {
            const entered = step(
              {
                ...withRelics,
                dungeon: updateFloorVisibility({ ...withRelics.dungeon, playerPos: { x, y } }),
              },
              { type: 'move', dir: d.dir },
              CONTENT_PACK,
            );
            expect(entered.phase).toBe('battle');
            return entered;
          }
        }
        throw new Error(`No walkable neighbor for encounter in seed=${String(seed)}`);
      };

      // 1. Forged Turn-1 hostilityReliefByUid: { [uid]: 1000 } (and 1) with ZERO relief relics and ZERO calm_hostility skills MUST be rejected!
      const noCapBattle = enterNormal(86101, ['ember_candle']);
      const enemy0 = noCapBattle.battle!.enemies[0]!;
      const zeroedEnemy0 = { ...enemy0, hostility: 0 };
      const zeroedEnemies = noCapBattle.battle!.enemies.map((e, idx) =>
        idx === 0 ? zeroedEnemy0 : e,
      );
      const zeroedPactFactors = computePactFactors(
        zeroedEnemy0,
        noCapBattle.party,
        noCapBattle.floorHostility,
        false,
        noCapBattle.battle!.enemyShieldBroken,
        zeroedEnemies.filter((e) => e.hp > 0).length,
        CONTENT_PACK,
        noCapBattle.battle!.enemyAdvantageHits,
        0,
        noCapBattle.battle!.brokenEnemyUids,
        noCapBattle.battle!.enemyAdvantageHitsByUid,
      );
      for (const forgedCredit of [1, 1000]) {
        const forgedNoCap: RunState = {
          ...noCapBattle,
          battle: {
            ...noCapBattle.battle!,
            enemies: zeroedEnemies,
            pactFactors: zeroedPactFactors,
            hostilityReliefByUid: { [enemy0.uid]: forgedCredit },
          },
        };
        const badStore = new MemoryStorage();
        writeRawRunPayload(badStore, forgedNoCap);
        expect(
          loadRunSave(badStore),
          `forged Turn-1 relief=${String(forgedCredit)} with zero capability`,
        ).toEqual({
          status: 'corrupted',
          reason: 'invalid_run_fields',
        });
      }

      // 2. Legitimate Turn-1 relic_soothe_chime (-48) relief save MUST load 'ok', while forged over-bound relief (expected+1 / 1000) MUST reject!
      const sootheBattle = enterNormal(86102, ['ember_candle'], ['relic_soothe_chime']);
      const sootheEnemy0 = sootheBattle.battle!.enemies[0]!;
      const legitimateRelief = sootheBattle.battle!.hostilityReliefByUid![sootheEnemy0.uid]!;
      expect(legitimateRelief).toBeGreaterThan(0);
      expect(legitimateRelief).toBeLessThan(48);

      const okSootheStore = new MemoryStorage();
      expect(saveRunState(sootheBattle, okSootheStore).ok).toBe(true);
      expect(loadRunSave(okSootheStore).status).toBe('ok');

      for (const overCredit of [legitimateRelief + 1, 48, 1000]) {
        const forgedOverBound: RunState = {
          ...sootheBattle,
          battle: {
            ...sootheBattle.battle!,
            hostilityReliefByUid: {
              ...sootheBattle.battle!.hostilityReliefByUid!,
              [sootheEnemy0.uid]: overCredit,
            },
          },
        };
        const overStore = new MemoryStorage();
        writeRawRunPayload(overStore, forgedOverBound);
        expect(
          loadRunSave(overStore),
          `forged Turn-1 over-bound relief=${String(overCredit)} with relic_soothe_chime (max=${String(legitimateRelief)})`,
        ).toEqual({
          status: 'corrupted',
          reason: 'invalid_run_fields',
        });
      }

      // 3. Legitimate Turn-1 bond 3pc synergy (-8) + relic_blunt_chisel (-24) = -32 relief save MUST load 'ok'!
      const bond3Relics = [
        'relic_blunt_chisel',
        ...CONTENT_PACK.relics
          .filter(
            (r) =>
              r.id !== 'relic_blunt_chisel' &&
              r.synergyTags.includes('bond') &&
              !r.effects.some((e) => e.op.op === 'modify_hostility') &&
              r.downside?.op.op !== 'modify_hostility',
          )
          .slice(0, 2)
          .map((r) => r.id),
      ];
      expect(bond3Relics).toHaveLength(3);
      const synergyBattle = enterNormal(86103, ['ember_candle'], bond3Relics, true);
      expect(synergyBattle.battle!.hostilityReliefByUid).toBeDefined();
      const okSynergyStore = new MemoryStorage();
      expect(saveRunState(synergyBattle, okSynergyStore).ok).toBe(true);
      expect(loadRunSave(okSynergyStore).status).toBe('ok');

      // 4. Legitimate Turn-2 post-calm-skill save (corrode_moss casts uni_moss_dew -10 after relic_soothe_chime) MUST load 'ok'!
      const calmStart = enterNormal(86104, ['corrode_moss', 'ember_candle'], ['relic_soothe_chime']);
      const calmAfterT1 = step(
        calmStart,
        { type: 'use_skill', skillIndex: 2, targetIndex: 0 },
        CONTENT_PACK,
      );
      expect(calmAfterT1.phase).toBe('battle');
      expect(calmAfterT1.battle!.turn).toBe(2);
      const calmEnemy0 = calmAfterT1.battle!.enemies[0]!;
      expect(calmAfterT1.battle!.hostilityReliefByUid![calmEnemy0.uid]).toBe(
        calmStart.battle!.hostilityReliefByUid![calmEnemy0.uid]! + 10,
      );
      const okCalmStore = new MemoryStorage();
      expect(saveRunState(calmAfterT1, okCalmStore).ok).toBe(true);
      expect(loadRunSave(okCalmStore).status).toBe('ok');

      // 5. Legitimate post-pact-replacement save: calm_hostility ally banks relief on Turn 1, then gets replaced
      //    by a non-calm enemy via successful pact on Turn 2 (leaving pactAttempts=1 > enemyEnrageStacks=0) -> MUST load 'ok'!
      const calmReplaceStart = enterNormal(86105, ['corrode_moss', 'ember_candle', 'ember_candle']);
      expect(calmReplaceStart.battle!.enemies.length).toBeGreaterThanOrEqual(2);
      // Cast uni_moss_dew on enemy0 (or weaken & calm) until enemy1 has banked relief after relic_soothe_chime or calm
      const calmSoothe2 = enterNormal(86105, ['corrode_moss', 'ember_candle', 'ember_candle'], ['relic_soothe_chime']);
      const afterCalmT1 = step(
        calmSoothe2,
        { type: 'use_skill', skillIndex: 2, targetIndex: 1 },
        CONTENT_PACK,
      );
      expect(afterCalmT1.phase).toBe('battle');
      // Now pact enemy0 replacing slot 0 (corrode_moss, the ONLY calm_hostility party member!), leaving enemy1 alive with banked relief > battleStart bound!
      let postReplace: RunState | undefined;
      for (let lane = 1; lane <= 120; lane += 1) {
        const cand = step(
          {
            ...afterCalmT1,
            rngState: [lane * 13 + 1, lane * 29 + 3, lane * 43 + 5, lane * 59 + 7],
          },
          { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: 0 },
          CONTENT_PACK,
        );
        const ev = cand.lastEvents.find((e) => e.type === 'pact_resolved');
        if (ev !== undefined && ev.type === 'pact_resolved' && ev.succeeded && cand.phase === 'battle') {
          postReplace = cand;
          break;
        }
      }
      expect(postReplace).toBeDefined();
      expect(postReplace!.battle!.pactAttempts).toBe(1);
      expect(postReplace!.battle!.enemyEnrageStacks).toBe(0);
      expect(postReplace!.battle!.hostilityReliefByUid).toBeDefined();
      const okReplaceStore = new MemoryStorage();
      expect(saveRunState(postReplace!, okReplaceStore).ok).toBe(true);
      expect(loadRunSave(okReplaceStore).status).toBe('ok');
    });

    it('[R90-1A][P1] bounds Turn-2+ battle.hostilityReliefByUid by party per-turn calm capability while accepting legitimate Turn-2/Turn-3 calm saves', () => {
      const enterNormalWithPack = (
        seed: number,
        partyIds: readonly string[],
        pack: ContentPack,
        relicIds: readonly string[] = [],
      ): RunState => {
        const base = createRun(seed, {
          starterParty: partyIds.map((speciesId) => ({ speciesId })),
          content: pack,
          maxFloors: 5,
        });
        const withRelics: RunState =
          relicIds.length > 0
            ? {
                ...base,
                relics: relicIds.map((id) => ({
                  id,
                  active: true,
                  charges: 0,
                  maxCharges: null,
                  triggeredCount: 0,
                })),
              }
            : base;
        const enc = withRelics.dungeon.encounters.find((e) => !e.resolved && e.tier !== 'boss')!;
        const dirs: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
          { dir: 'up', dx: 0, dy: -1 },
          { dir: 'down', dx: 0, dy: 1 },
          { dir: 'left', dx: -1, dy: 0 },
          { dir: 'right', dx: 1, dy: 0 },
        ];
        for (const d of dirs) {
          const x = enc.pos.x - d.dx;
          const y = enc.pos.y - d.dy;
          if (
            x >= 0 &&
            y >= 0 &&
            x < withRelics.dungeon.width &&
            y < withRelics.dungeon.height &&
            withRelics.dungeon.tiles[y * withRelics.dungeon.width + x] !== 'wall' &&
            !withRelics.dungeon.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y)
          ) {
            const entered = step(
              {
                ...withRelics,
                dungeon: updateFloorVisibility({ ...withRelics.dungeon, playerPos: { x, y } }),
              },
              { type: 'move', dir: d.dir },
              pack,
            );
            expect(entered.phase).toBe('battle');
            return entered;
          }
        }
        throw new Error(`No walkable neighbor for encounter in seed=${String(seed)}`);
      };

      // 1. Custom pack with a small -4 active calm skill (`r90_small_calm`) and low-hostility enemies (baseHostility = 2):
      //    Turn 1 -> cast -4 -> Turn 2 legitimate relief = 2; Turn 2 -> cast -4 -> Turn 3 legitimate relief = 6.
      //    Forged Turn-2 relief = 1000 (or 3) MUST be rejected!
      const smallCalmSkill: SkillDef = {
        id: 'r90_small_calm',
        name: '微抚',
        description: '微幅降低敌方敌意 4。',
        element: 'water',
        clan: 'seal',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'apply_status',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'calm_hostility', delta: -4 }],
      };
      const baseEmber = CONTENT_PACK.species.find((s) => s.id === 'ember_candle')!;
      const smallCalmStarter: SpeciesDef = {
        ...baseEmber,
        id: 'r90_small_calm_starter',
        baseStats: { maxHp: 400, atk: 12, def: 12, spd: 99 },
        skillIds: ['basic_strike', 'r90_small_calm'],
      };
      const lowHostilitySpecies = CONTENT_PACK.species.map((s) => ({
        ...s,
        baseHostility: 2,
        baseStats: { ...s.baseStats, maxHp: Math.max(s.baseStats.maxHp, 150) },
      }));
      const smallCalmPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, smallCalmSkill],
        species: [...lowHostilitySpecies, smallCalmStarter],
      };

      const startSmall = enterNormalWithPack(90101, ['r90_small_calm_starter'], smallCalmPack);
      const t2Small = step(
        startSmall,
        { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
        smallCalmPack,
      );
      expect(t2Small.phase).toBe('battle');
      expect(t2Small.battle!.turn).toBe(2);
      const smallEnemy0 = t2Small.battle!.enemies[0]!;
      expect(smallEnemy0.hostility).toBe(0);
      expect(t2Small.battle!.hostilityReliefByUid).toEqual({ [smallEnemy0.uid]: 2 });

      // Legitimate Turn-2 save with -4 calm skill MUST pass
      const okT2Store = new MemoryStorage();
      expect(saveRunState(t2Small, okT2Store, undefined, { content: smallCalmPack }).ok).toBe(true);
      expect(loadRunSave(okT2Store, { content: smallCalmPack }).status).toBe('ok');

      // Forged Turn-2 saves with 1000 or 3 (> 4 - 2 = 2) MUST be rejected!
      for (const forgedCredit of [3, 1000]) {
        const forgedT2: RunState = {
          ...t2Small,
          battle: {
            ...t2Small.battle!,
            hostilityReliefByUid: { [smallEnemy0.uid]: forgedCredit },
          },
        };
        const badT2Store = new MemoryStorage();
        writeRawRunPayload(badT2Store, forgedT2);
        expect(
          loadRunSave(badT2Store, { content: smallCalmPack }),
          `forged Turn-2 relief=${String(forgedCredit)} with -4 calm skill`,
        ).toEqual({
          status: 'corrupted',
          reason: 'invalid_run_fields',
        });
      }

      // Legitimate Turn-3 save (second cast of -4 -> relief = 6) MUST pass, while forged 7 / 1000 MUST reject!
      const t3Small = step(
        t2Small,
        { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
        smallCalmPack,
      );
      expect(t3Small.phase).toBe('battle');
      expect(t3Small.battle!.turn).toBe(3);
      expect(t3Small.battle!.hostilityReliefByUid).toEqual({ [smallEnemy0.uid]: 6 });
      const okT3Store = new MemoryStorage();
      expect(saveRunState(t3Small, okT3Store, undefined, { content: smallCalmPack }).ok).toBe(true);
      expect(loadRunSave(okT3Store, { content: smallCalmPack }).status).toBe('ok');

      for (const forgedCredit of [7, 1000]) {
        const forgedT3: RunState = {
          ...t3Small,
          battle: {
            ...t3Small.battle!,
            hostilityReliefByUid: { [smallEnemy0.uid]: forgedCredit },
          },
        };
        const badT3Store = new MemoryStorage();
        writeRawRunPayload(badT3Store, forgedT3);
        expect(
          loadRunSave(badT3Store, { content: smallCalmPack }),
          `forged Turn-3 relief=${String(forgedCredit)} with -4 calm skill`,
        ).toEqual({
          status: 'corrupted',
          reason: 'invalid_run_fields',
        });
      }

      // 2. Real CONTENT_PACK Turn-2 save (`corrode_moss` with `uni_moss_dew` -10 + `relic_soothe_chime` -48):
      //    legitimate relief passes, while forged 1000 relief on Turn 2 MUST be rejected!
      const realStart = enterNormalWithPack(
        90102,
        ['corrode_moss', 'ember_candle'],
        CONTENT_PACK,
        ['relic_soothe_chime'],
      );
      const realT2 = step(
        realStart,
        { type: 'use_skill', skillIndex: 2, targetIndex: 0 },
        CONTENT_PACK,
      );
      expect(realT2.phase).toBe('battle');
      expect(realT2.battle!.turn).toBe(2);
      const realEnemy0 = realT2.battle!.enemies[0]!;
      const realLegitCredit = realT2.battle!.hostilityReliefByUid![realEnemy0.uid]!;
      expect(realLegitCredit).toBeGreaterThan(0);
      expect(realLegitCredit).toBeLessThan(100);

      const okRealStore = new MemoryStorage();
      expect(saveRunState(realT2, okRealStore).ok).toBe(true);
      expect(loadRunSave(okRealStore).status).toBe('ok');

      const forgedRealT2: RunState = {
        ...realT2,
        battle: {
          ...realT2.battle!,
          hostilityReliefByUid: {
            ...realT2.battle!.hostilityReliefByUid!,
            [realEnemy0.uid]: 1000,
          },
        },
      };
      const badRealStore = new MemoryStorage();
      writeRawRunPayload(badRealStore, forgedRealT2);
      expect(loadRunSave(badRealStore)).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });

      // 3. Positive control: custom `on_break` calm passive on Turn 2 MUST load 'ok' without false rejection!
      const onBreakCalmSkill: SkillDef = {
        id: 'r90_on_break_calm',
        name: '破盾安抚',
        description: '击破护盾时降低敌意 12。',
        element: 'fire',
        clan: 'seal',
        trigger: 'on_break',
        target: 'enemy_active',
        effect: 'apply_status',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'calm_hostility', delta: -12 }],
      };
      const shieldBreakStrike: SkillDef = {
        id: 'r90_strip_strike',
        name: '破甲击',
        description: '击碎目标护盾。',
        element: 'fire',
        clan: 'ember',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'strip_shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'strip_shield', power: 100 }],
      };
      const onBreakStarter: SpeciesDef = {
        ...baseEmber,
        id: 'r90_on_break_starter',
        baseStats: { maxHp: 400, atk: 20, def: 12, spd: 99 },
        skillIds: ['r90_strip_strike', 'r90_on_break_calm'],
      };
      const shieldedLowHostilitySpecies = CONTENT_PACK.species.map((s) => ({
        ...s,
        baseHostility: 4,
        startingShield: 10,
        baseStats: { ...s.baseStats, maxHp: Math.max(s.baseStats.maxHp, 200) },
      }));
      const onBreakPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, onBreakCalmSkill, shieldBreakStrike],
        species: [...shieldedLowHostilitySpecies, onBreakStarter],
      };
      const breakStart = enterNormalWithPack(90103, ['r90_on_break_starter'], onBreakPack);
      const breakT2 = step(
        breakStart,
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        onBreakPack,
      );
      expect(breakT2.phase).toBe('battle');
      expect(breakT2.battle!.turn).toBe(2);
      const breakEnemy0 = breakT2.battle!.enemies[0]!;
      expect(breakT2.battle!.hostilityReliefByUid).toEqual({ [breakEnemy0.uid]: 8 });
      const okBreakStore = new MemoryStorage();
      expect(saveRunState(breakT2, okBreakStore, undefined, { content: onBreakPack }).ok).toBe(true);
      expect(loadRunSave(okBreakStore, { content: onBreakPack }).status).toBe('ok');
    });

    it('[R90-1B][P1] clamps initialEnemyHostility to 1000 BEFORE adding battleStartHostilityDelta for custom ContentPacks', () => {
      const baseRelic = CONTENT_PACK.relics[0]!;
      const megaSootheRelic: RelicDef = {
        ...baseRelic,
        id: 'r90_mega_soothe_relic',
        name: '极静铃',
        description: '开战时敌意 -1000。',
        rarity: 'rare',
        synergyTags: ['bond'],
        effects: [{ hook: 'on_battle_start', op: { op: 'modify_hostility', delta: -1000 } }],
        downside: undefined,
      };
      const enterCalmSkill: SkillDef = {
        id: 'r90_enter_calm_10',
        name: '初见安抚',
        description: '入场时敌意 -10。',
        element: 'water',
        clan: 'seal',
        trigger: 'on_enter',
        target: 'enemy_all',
        effect: 'apply_status',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'calm_hostility', delta: -10 }],
      };
      const baseEmber = CONTENT_PACK.species.find((s) => s.id === 'ember_candle')!;
      const enterCalmStarter: SpeciesDef = {
        ...baseEmber,
        id: 'r90_enter_calm_starter',
        skillIds: ['basic_strike', 'r90_enter_calm_10'],
      };
      const highHostilitySpecies = CONTENT_PACK.species.map((s) => ({
        ...s,
        baseHostility: 1200,
      }));
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        relics: [...CONTENT_PACK.relics, megaSootheRelic],
        skills: [...CONTENT_PACK.skills, enterCalmSkill],
        species: [...highHostilitySpecies, enterCalmStarter],
      };

      const base = createRun(90104, {
        starterParty: [{ speciesId: 'r90_enter_calm_starter' }],
        content: customPack,
        maxFloors: 5,
      });
      const withRelic: RunState = {
        ...base,
        relics: [
          {
            id: 'r90_mega_soothe_relic',
            active: true,
            charges: 0,
            maxCharges: null,
            triggeredCount: 0,
          },
        ],
      };
      const enc = withRelic.dungeon.encounters.find((e) => !e.resolved && e.tier !== 'boss')!;
      const dirs: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
        { dir: 'up', dx: 0, dy: -1 },
        { dir: 'down', dx: 0, dy: 1 },
        { dir: 'left', dx: -1, dy: 0 },
        { dir: 'right', dx: 1, dy: 0 },
      ];
      let entered: RunState | undefined;
      for (const d of dirs) {
        const x = enc.pos.x - d.dx;
        const y = enc.pos.y - d.dy;
        if (
          x >= 0 &&
          y >= 0 &&
          x < withRelic.dungeon.width &&
          y < withRelic.dungeon.height &&
          withRelic.dungeon.tiles[y * withRelic.dungeon.width + x] !== 'wall' &&
          !withRelic.dungeon.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y)
        ) {
          entered = step(
            {
              ...withRelic,
              dungeon: updateFloorVisibility({ ...withRelic.dungeon, playerPos: { x, y } }),
            },
            { type: 'move', dir: d.dir },
            customPack,
          );
          break;
        }
      }
      expect(entered).toBeDefined();
      expect(entered!.phase).toBe('battle');
      expect(entered!.battle!.turn).toBe(1);
      const enemy0 = entered!.battle!.enemies[0]!;
      // Live sim clamps 1200 -> 1000 before applying -1000 -> 0, then on_enter -10 banks 10 relief!
      expect(enemy0.hostility).toBe(0);
      expect(entered!.battle!.hostilityReliefByUid?.[enemy0.uid]).toBe(10);

      // Legitimate Turn-1 save MUST NOT be falsely rejected!
      const okStore = new MemoryStorage();
      expect(saveRunState(entered!, okStore, undefined, { content: customPack }).ok).toBe(true);
      expect(loadRunSave(okStore, { content: customPack }).status).toBe('ok');

      // Forged Turn-1 credit (11 > 10) MUST still be rejected!
      const forgedOver: RunState = {
        ...entered!,
        battle: {
          ...entered!.battle!,
          hostilityReliefByUid: {
            ...entered!.battle!.hostilityReliefByUid!,
            [enemy0.uid]: 11,
          },
        },
      };
      const badStore = new MemoryStorage();
      writeRawRunPayload(badStore, forgedOver);
      expect(loadRunSave(badStore, { content: customPack })).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    });

    it('[R90-2][P2] validates ECMA-262 canonical array-index key order on numeric enemy UIDs in hostilityReliefByUid', () => {
      const base = createRun(90201, {
        starterParty: [{ speciesId: 'ember_candle' }],
        content: CONTENT_PACK,
        maxFloors: 5,
      });
      const withSoothe: RunState = {
        ...base,
        relics: [
          {
            id: 'relic_soothe_chime',
            active: true,
            charges: 0,
            maxCharges: null,
            triggeredCount: 0,
          },
        ],
      };
      const enc = withSoothe.dungeon.encounters.find((e) => !e.resolved && e.tier !== 'boss')!;
      const dirs: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
        { dir: 'up', dx: 0, dy: -1 },
        { dir: 'down', dx: 0, dy: 1 },
        { dir: 'left', dx: -1, dy: 0 },
        { dir: 'right', dx: 1, dy: 0 },
      ];
      let battleState: RunState | undefined;
      for (const d of dirs) {
        const x = enc.pos.x - d.dx;
        const y = enc.pos.y - d.dy;
        if (
          x >= 0 &&
          y >= 0 &&
          x < withSoothe.dungeon.width &&
          y < withSoothe.dungeon.height &&
          withSoothe.dungeon.tiles[y * withSoothe.dungeon.width + x] !== 'wall' &&
          !withSoothe.dungeon.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y)
        ) {
          battleState = step(
            {
              ...withSoothe,
              dungeon: updateFloorVisibility({ ...withSoothe.dungeon, playerPos: { x, y } }),
            },
            { type: 'move', dir: d.dir },
            CONTENT_PACK,
          );
          break;
        }
      }
      expect(battleState?.battle).toBeDefined();
      const templateEnemy = battleState!.battle!.enemies[0]!;
      const baseCredit = battleState!.battle!.hostilityReliefByUid![templateEnemy.uid]!;
      expect(baseCredit).toBeGreaterThan(0);

      // Build 3 living zero-hostility enemies with numeric & non-numeric UIDs: '10', '2', 'enemy_1'
      const numericEnemies = [
        { ...templateEnemy, uid: '10', hostility: 0, row: 'front' as const },
        { ...templateEnemy, uid: '2', hostility: 0, row: 'back' as const },
        { ...templateEnemy, uid: 'enemy_1', hostility: 0, row: 'back' as const },
      ];
      const reliefMap = new Map<string, number>([
        ['10', baseCredit],
        ['2', baseCredit],
        ['enemy_1', baseCredit],
      ]);
      const serializedRelief = serializeHostilityReliefByUid(reliefMap, numericEnemies);
      expect(serializedRelief).toBeDefined();
      expect(Object.keys(serializedRelief!)).toEqual(['2', '10', 'enemy_1']);

      const numericBattleState: RunState = {
        ...battleState!,
        battle: {
          ...battleState!.battle!,
          enemies: numericEnemies,
          enemyIntents: buildEnemyIntents(
            numericEnemies,
            battleState!.party.members[battleState!.party.activeIndex],
            battleState!.battle!.turn,
            CONTENT_PACK,
            battleState!.battle!.skillCooldowns,
            1,
            battleState!.party.members,
          ),
          pactTargetUid: numericEnemies[0]!.uid,
          pactFactors: computePactFactors(
            numericEnemies[0]!,
            battleState!.party,
            battleState!.floorHostility,
            false,
            battleState!.battle!.enemyShieldBroken,
            numericEnemies.length,
            CONTENT_PACK,
            battleState!.battle!.enemyAdvantageHits,
            0,
            battleState!.battle!.brokenEnemyUids,
            battleState!.battle!.enemyAdvantageHitsByUid,
          ),
          hostilityReliefByUid: serializedRelief!,
        },
      };

      const roundTripStore = new MemoryStorage();
      writeRawRunPayload(roundTripStore, numericBattleState);
      const loaded = loadRunSave(roundTripStore);
      expect(loaded.status).toBe('ok');
      if (loaded.status === 'ok') {
        expect(Object.keys(loaded.data.state.battle!.hostilityReliefByUid!)).toEqual([
          '2',
          '10',
          'enemy_1',
        ]);
      }

      // Negative control: genuinely unsorted non-index keys MUST still be rejected!
      const unsortedEnemies = [
        { ...templateEnemy, uid: '2', hostility: 0, row: 'front' as const },
        { ...templateEnemy, uid: 'enemy_b', hostility: 0, row: 'back' as const },
        { ...templateEnemy, uid: 'enemy_a', hostility: 0, row: 'back' as const },
      ];
      const unsortedRelief: Record<string, number> = {};
      unsortedRelief['2'] = baseCredit;
      unsortedRelief['enemy_b'] = baseCredit;
      unsortedRelief['enemy_a'] = baseCredit;
      const unsortedState: RunState = {
        ...numericBattleState,
        battle: {
          ...numericBattleState.battle!,
          enemies: unsortedEnemies,
          enemyIntents: buildEnemyIntents(
            unsortedEnemies,
            battleState!.party.members[battleState!.party.activeIndex],
            battleState!.battle!.turn,
            CONTENT_PACK,
            battleState!.battle!.skillCooldowns,
            1,
            battleState!.party.members,
          ),
          pactTargetUid: unsortedEnemies[0]!.uid,
          hostilityReliefByUid: unsortedRelief,
        },
      };
      const badOrderStore = new MemoryStorage();
      writeRawRunPayload(badOrderStore, unsortedState);
      expect(loadRunSave(badOrderStore)).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    });
  });
});
