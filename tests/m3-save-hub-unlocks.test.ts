import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  DEFAULT_DIFFICULTIES,
  DEFAULT_STARTER_SPECIES_IDS,
  DEFAULT_UNLOCK_RULES,
  META_SCHEMA_VERSION,
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  buildHubRunLoadout,
  commitSettledRunToStorage,
  computeMetaHash,
  createDefaultMetaProgress,
  evaluateMetaProgress,
  loadMetaSave,
  loadRunSave,
  mergeMetaFromRun,
  resolveDefaultStarterSpeciesIds,
  resolvePackDifficulties,
  resolvePackUnlockRules,
  saveMetaProgress,
  saveRunState,
  settleRunToMeta,
  updateHubSelection,
  type HubLastRunSummary,
  type MetaProgress,
  type MetaSavePayload,
  type MetaUnlockNotice,
  type StorageLike,
} from '../src/save/storage';
import {
  createRun,
  stateHash,
  type Clan,
  type CodexEntry,
  type CodexSnapshot,
  type ContentPack,
  type DifficultyDef,
  type RunState,
  type UnlockRuleDef,
} from '../src/sim/index';

class MemoryStorage implements StorageLike {
  public readonly store = new Map<string, string>();
  public throwOnSet = false;
  public throwOnGet = false;

  public getItem(key: string): string | null {
    if (this.throwOnGet) {
      throw new Error('SecurityError');
    }
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    if (this.throwOnSet) {
      throw new Error('QuotaExceededError');
    }
    this.store.set(key, value);
  }

  public removeItem(key: string): void {
    this.store.delete(key);
  }
}

function buildCodexFromPacted(
  pactedSpeciesIds: readonly string[],
  affixesBySpecies?: Readonly<Record<string, readonly string[]>>,
  totalSpeciesCount = CONTENT_PACK.species.length,
): CodexSnapshot {
  const entries: Record<string, CodexEntry> = {};
  for (const speciesId of pactedSpeciesIds) {
    entries[speciesId] = {
      speciesId,
      seenCount: 2,
      pactedCount: 1,
      discoveredAffixes: affixesBySpecies?.[speciesId] ? [...affixesBySpecies[speciesId]!] : [],
    };
  }
  const pactedCount = Object.keys(entries).length;
  const total = Math.max(totalSpeciesCount, pactedCount);
  return {
    entries,
    pactedSpeciesCount: pactedCount,
    totalSpeciesCount: total,
    globalBonusBp: total > 0 ? Math.min(1000, Math.floor((pactedCount * 1000) / total)) : 0,
  };
}

function getSpeciesIdsByClan(clan: Clan, pack: ContentPack = CONTENT_PACK): readonly string[] {
  return pack.species.filter((s) => s.clan === clan).map((s) => s.id);
}

function buildTerminalState(
  seed: number,
  outcome: 'victory' | 'gameover',
  options?: {
    readonly pactedExtraSpeciesIds?: readonly string[];
    readonly relics?: readonly string[];
    readonly difficultyId?: string;
    readonly floor?: number;
    readonly maxFloors?: number;
    readonly battlesWon?: number;
    readonly deathCause?: string | null;
  },
): RunState {
  const maxFloors = options?.maxFloors ?? 5;
  const floor = options?.floor ?? (outcome === 'victory' ? maxFloors : 2);
  const base = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors,
    content: CONTENT_PACK,
  });
  const allPacted = new Set<string>(Object.keys(base.codex.entries));
  const newlyPacted: string[] = [];
  for (const extra of options?.pactedExtraSpeciesIds ?? []) {
    if (!allPacted.has(extra)) {
      allPacted.add(extra);
      newlyPacted.push(extra);
    }
  }
  const codex = buildCodexFromPacted([...allPacted], undefined, CONTENT_PACK.species.length);
  const relics = (options?.relics ?? []).map((id) => ({
    id,
    active: true,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  }));
  return {
    ...base,
    phase: outcome,
    floor,
    maxFloors,
    codex,
    relics,
    ...(options?.difficultyId !== undefined && options.difficultyId !== 'standard'
      ? { difficultyId: options.difficultyId }
      : {}),
    stats: {
      ...base.stats,
      battlesWon: options?.battlesWon ?? 4,
      pactsAttempted: newlyPacted.length,
      pactsSucceeded: newlyPacted.length,
      newlyPactedSpeciesIds: newlyPacted,
      maxFloorReached: Math.max(floor, base.stats.maxFloorReached),
      deathFloor: outcome === 'gameover' ? floor : null,
      deathCause: outcome === 'gameover' ? (options?.deathCause ?? 'battle_defeat') : null,
    },
  };
}

describe('M3 progression constants, originality redline & rule integrity', () => {
  it('references only real species, relics, and difficulties in DEFAULT_UNLOCK_RULES and enforces zero forbidden terms', () => {
    const speciesIds = new Set(CONTENT_PACK.species.map((s) => s.id));
    const relicIds = new Set(CONTENT_PACK.relics.map((r) => r.id));
    const difficultyIds = new Set(DEFAULT_DIFFICULTIES.map((d) => d.id));

    expect(DEFAULT_STARTER_SPECIES_IDS).toEqual(['echo_eave', 'corrode_moss', 'ember_candle']);
    for (const id of DEFAULT_STARTER_SPECIES_IDS) {
      expect(speciesIds.has(id)).toBe(true);
    }

    expect(DEFAULT_DIFFICULTIES.map((d) => d.id)).toEqual(['standard', 'ashen', 'abyssal']);
    expect(DEFAULT_DIFFICULTIES[0]).toMatchObject({
      id: 'standard',
      order: 1,
      name: '常规夜行',
      enemyScaleBp: 10000,
      enemyExtraShield: 0,
      floorHostilityStart: 0,
    });
    expect(DEFAULT_DIFFICULTIES[1]).toMatchObject({
      id: 'ashen',
      order: 2,
      name: '灰烬深夜',
      enemyScaleBp: 11200,
      enemyExtraShield: 3,
      floorHostilityStart: 5,
      badgeLabel: '敌强 +12%',
    });
    expect(DEFAULT_DIFFICULTIES[2]).toMatchObject({
      id: 'abyssal',
      order: 3,
      name: '渊夜试炼',
      enemyScaleBp: 12500,
      enemyExtraShield: 6,
      floorHostilityStart: 10,
      badgeLabel: '敌强 +25%',
    });

    expect(DEFAULT_UNLOCK_RULES.length).toBeGreaterThanOrEqual(15);
    const seenRuleIds = new Set<string>();
    for (const rule of DEFAULT_UNLOCK_RULES) {
      expect(seenRuleIds.has(rule.id)).toBe(false);
      seenRuleIds.add(rule.id);
      if (rule.reward.kind === 'starter_species') {
        expect(speciesIds.has(rule.reward.speciesId), `unknown species ${rule.reward.speciesId}`).toBe(
          true,
        );
      } else if (rule.reward.kind === 'starting_relic') {
        expect(relicIds.has(rule.reward.relicId), `unknown relic ${rule.reward.relicId}`).toBe(true);
      } else {
        expect(
          difficultyIds.has(rule.reward.difficultyId),
          `unknown difficulty ${rule.reward.difficultyId}`,
        ).toBe(true);
      }
    }

    // Strict originality redline: ZERO forbidden terms anywhere in difficulties or unlock rules
    const forbiddenTerms = [
      '野兽',
      '收服',
      '驯兽',
      '捕兽',
      '精灵',
      '捕获',
      '捕捉',
      '抓捕',
      '图鉴',
      '道馆',
      '训练家',
      '训练师',
    ];
    const allTexts = [
      ...DEFAULT_DIFFICULTIES.flatMap((d) => [d.name, d.description, d.badgeLabel ?? '']),
      ...DEFAULT_UNLOCK_RULES.flatMap((r) => [r.title, r.conditionLabel, r.detail ?? '']),
    ];
    for (const text of allTexts) {
      for (const term of forbiddenTerms) {
        expect(text.includes(term), `forbidden term "${term}" found in "${text}"`).toBe(false);
      }
    }
  });

  it('evaluates ALL 7 UnlockCondition kinds purely in integers and ignores unknown species in codex', () => {
    const customRules: readonly UnlockRuleDef[] = [
      {
        id: 'r_default',
        order: 1,
        reward: { kind: 'starter_species', speciesId: 'echo_eave' },
        condition: { kind: 'default' },
        title: '默认檐鸣兽',
        conditionLabel: '初始解锁',
      },
      {
        id: 'r_bound_species',
        order: 2,
        reward: { kind: 'starter_species', speciesId: 'seal_stele' },
        condition: { kind: 'bound_species', speciesId: 'seal_stele' },
        title: '碑印兽',
        conditionLabel: '与碑印兽结契入谱',
      },
      {
        id: 'r_codex_count',
        order: 3,
        reward: { kind: 'starting_relic', relicId: 'relic_night_lantern' },
        condition: { kind: 'codex_bound_count', count: 5 },
        title: '夜巡竹灯',
        conditionLabel: '兽谱入谱 5 种夜兽',
      },
      {
        id: 'r_clan_count',
        order: 4,
        reward: { kind: 'starter_species', speciesId: 'corrode_rust' },
        condition: { kind: 'clan_bound_count', clan: 'corrode', count: 3 },
        title: '锈蚀兽',
        conditionLabel: '蚀渊族入谱 3 种夜兽',
      },
      {
        id: 'r_clan_complete',
        order: 5,
        reward: { kind: 'starter_species', speciesId: 'corrode_abyss' },
        condition: { kind: 'clan_complete', clan: 'corrode' },
        title: '渊蚀兽',
        conditionLabel: '蚀渊族全谱结契',
      },
      {
        id: 'r_reach_floor',
        order: 6,
        reward: { kind: 'starting_relic', relicId: 'relic_vermilion_cord' },
        condition: { kind: 'reach_floor', floor: 4 },
        title: '朱砂契绳',
        conditionLabel: '抵达第 4 层遗迹',
      },
      {
        id: 'r_runs_completed',
        order: 7,
        reward: { kind: 'difficulty', difficultyId: 'abyssal' },
        condition: { kind: 'runs_completed', count: 2 },
        title: '渊夜试炼',
        conditionLabel: '通关 2 次夜行',
      },
    ];
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      unlockRules: customRules,
    };

    // Baseline empty meta: default starters + standard always unlocked
    const emptyEval = evaluateMetaProgress(null, customPack);
    expect(emptyEval.unlockedStarterIds).toEqual(['echo_eave', 'corrode_moss', 'ember_candle']);
    expect(emptyEval.unlockedStartingRelicIds).toEqual([]);
    expect(emptyEval.unlockedDifficultyIds).toEqual(['standard']);
    expect(emptyEval.rules[0]).toMatchObject({
      unlocked: true,
      current: 1,
      target: 1,
      remaining: 0,
      progressLabel: '已解锁',
    });
    expect(emptyEval.rules[1]).toMatchObject({
      unlocked: false,
      current: 0,
      target: 1,
      remaining: 1,
      progressLabel: '0/1',
    });

    // Partial progress + unknown fake species MUST NOT count toward codex_bound_count
    const partialCodex = buildCodexFromPacted(
      ['echo_eave', 'corrode_moss', 'corrode_rust', 'seal_stele', 'fake_unknown_1', 'fake_unknown_2'],
      undefined,
      CONTENT_PACK.species.length + 2,
    );
    const partialMeta: MetaProgress = {
      codex: partialCodex,
      unlockedRelicIds: [],
      bestFloor: 3,
      runsCompleted: 1,
      runsAttempted: 2,
    };
    const partialEval = evaluateMetaProgress(partialMeta, customPack);
    const byId = new Map(partialEval.rules.map((r) => [r.rule.id, r]));
    expect(byId.get('r_bound_species')).toMatchObject({
      unlocked: true,
      current: 1,
      target: 1,
      remaining: 0,
      progressLabel: '1/1',
    });
    // Only 4 known species (fake_unknown_1 & fake_unknown_2 ignored!) -> 4/5 locked
    expect(byId.get('r_codex_count')).toMatchObject({
      unlocked: false,
      current: 4,
      target: 5,
      remaining: 1,
      progressLabel: '4/5',
    });
    expect(byId.get('r_clan_count')).toMatchObject({
      unlocked: false,
      current: 2,
      target: 3,
      remaining: 1,
      progressLabel: '2/3',
    });
    expect(byId.get('r_reach_floor')).toMatchObject({
      unlocked: false,
      current: 3,
      target: 4,
      remaining: 1,
      progressLabel: '3/4',
    });
    expect(byId.get('r_runs_completed')).toMatchObject({
      unlocked: false,
      current: 1,
      target: 2,
      remaining: 1,
      progressLabel: '1/2',
    });

    // Full completion unlocks all 7 rules
    const allCorrode = getSpeciesIdsByClan('corrode');
    const fullMeta: MetaProgress = {
      codex: buildCodexFromPacted([...allCorrode, 'seal_stele']),
      unlockedRelicIds: [],
      bestFloor: 5,
      runsCompleted: 2,
      runsAttempted: 3,
    };
    const fullEval = evaluateMetaProgress(fullMeta, customPack);
    expect(fullEval.rules.every((r) => r.unlocked)).toBe(true);
    expect(fullEval.unlockedStarterIds).toContain('seal_stele');
    expect(fullEval.unlockedStarterIds).toContain('corrode_rust');
    expect(fullEval.unlockedStarterIds).toContain('corrode_abyss');
    expect(fullEval.unlockedStartingRelicIds).toEqual([
      'relic_night_lantern',
      'relic_vermilion_cord',
    ]);
    expect(fullEval.unlockedDifficultyIds).toEqual(['standard', 'abyssal']);
  });

  it('defers seamlessly to custom ContentPack.unlockRules, difficulties, and defaultStarterSpeciesIds', () => {
    const customDifficulties: readonly DifficultyDef[] = [
      {
        id: 'standard',
        order: 1,
        name: '常规试行',
        description: '默认难度',
        enemyScaleBp: 10000,
      },
      {
        id: 'moonless',
        order: 2,
        name: '无月极夜',
        description: '自定义极难模式',
        enemyScaleBp: 13500,
        enemyExtraShield: 8,
        floorHostilityStart: 12,
        maxFloors: 7,
        badgeLabel: '敌强 +35%',
      },
    ];
    const customRules: readonly UnlockRuleDef[] = [
      {
        id: 'custom_moonless',
        order: 10,
        reward: { kind: 'difficulty', difficultyId: 'moonless' },
        condition: { kind: 'reach_floor', floor: 3 },
        title: '无月极夜',
        conditionLabel: '抵达第 3 层',
      },
    ];
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      defaultStarterSpeciesIds: ['seal_stele', 'echo_well'],
      difficulties: customDifficulties,
      unlockRules: customRules,
    };

    expect(resolveDefaultStarterSpeciesIds(customPack)).toEqual(['seal_stele', 'echo_well']);
    expect(resolvePackDifficulties(customPack).map((d) => d.id)).toEqual(['standard', 'moonless']);
    expect(resolvePackUnlockRules(customPack).map((r) => r.id)).toEqual(['custom_moonless']);

    const meta = createDefaultMetaProgress(customPack);
    expect(meta.selectedStarterIds).toEqual(['seal_stele', 'echo_well']);
    expect(meta.unlockedDifficultyIds).toEqual(['standard']);

    const progressed: MetaProgress = { ...meta, bestFloor: 3 };
    const updated = updateHubSelection(progressed, { difficultyId: 'moonless' }, customPack);
    expect(updated.ok).toBe(true);
    if (updated.ok) {
      const loadout = buildHubRunLoadout(updated.meta, customPack);
      expect(loadout.difficultyId).toBe('moonless');
      expect(loadout.maxFloors).toBe(7);
      expect(loadout.starterParty.map((s) => s.speciesId)).toEqual(['seal_stele', 'echo_well']);
    }
  });
});

describe('M3 Hub selection enforcement & buildHubRunLoadout anti-leak', () => {
  it('accepts valid 1-3 unlocked starters/relic/difficulty and rejects empty, >3, duplicate, unknown, or locked selections', () => {
    const corrodeThree = getSpeciesIdsByClan('corrode').slice(0, 3);
    const extraSix = [
      ...corrodeThree,
      'echo_eave',
      'ember_candle',
      'seal_stele',
    ];
    const baseMeta: MetaProgress = {
      codex: buildCodexFromPacted(extraSix),
      unlockedRelicIds: [],
      bestFloor: 3,
      runsCompleted: 0,
      runsAttempted: 1,
    };

    // corrode 3 unlocks corrode_rust; 6 total unlocks relic_night_lantern; ashen/abyssal still locked
    const evalRes = evaluateMetaProgress(baseMeta);
    expect(evalRes.unlockedStarterIds).toContain('corrode_rust');
    expect(evalRes.unlockedStartingRelicIds).toContain('relic_night_lantern');
    expect(evalRes.unlockedDifficultyIds).toEqual(['standard']);

    // Valid: 1 starter + unlocked relic
    const pick1 = updateHubSelection(baseMeta, {
      starterIds: ['corrode_rust'],
      startingRelicId: 'relic_night_lantern',
      difficultyId: 'standard',
    });
    expect(pick1.ok).toBe(true);
    if (pick1.ok) {
      expect(pick1.meta.selectedStarterIds).toEqual(['corrode_rust']);
      expect(pick1.meta.selectedStartingRelicId).toBe('relic_night_lantern');
      expect(pick1.meta.selectedDifficultyId).toBe('standard');

      const loadout = buildHubRunLoadout(pick1.meta, CONTENT_PACK, {
        maxFloors: 5,
        shrineChoiceMode: true,
        sanctuaryMode: true,
        rollStarterAffixes: true,
      });
      expect(loadout.starterParty).toEqual([{ speciesId: 'corrode_rust' }]);
      expect(loadout.startingRelicIds).toEqual(['relic_night_lantern']);
      expect(loadout.difficultyId).toBeUndefined(); // 'standard' MUST be omitted!
      expect(loadout.maxFloors).toBe(5);
      expect(loadout.shrineChoiceMode).toBe(true);
      expect(loadout.sanctuaryMode).toBe(true);
      expect(loadout.rollStarterAffixes).toBe(true);
    }

    // Valid: clear startingRelicId back to null & choose 3 starters
    const pick3 = updateHubSelection(baseMeta, {
      starterIds: ['corrode_rust', 'echo_eave', 'ember_candle'],
      startingRelicId: null,
    });
    expect(pick3.ok).toBe(true);
    if (pick3.ok) {
      expect(pick3.meta.selectedStartingRelicId).toBeNull();
      const loadout = buildHubRunLoadout(pick3.meta);
      expect(loadout.startingRelicIds).toBeUndefined();
    }

    // Rejections
    expect(updateHubSelection(baseMeta, { starterIds: [] }).ok).toBe(false);
    expect(
      updateHubSelection(baseMeta, {
        starterIds: ['echo_eave', 'corrode_moss', 'ember_candle', 'corrode_rust'],
      }).ok,
    ).toBe(false);
    expect(
      updateHubSelection(baseMeta, { starterIds: ['echo_eave', 'echo_eave'] }).ok,
    ).toBe(false);
    expect(
      updateHubSelection(baseMeta, { starterIds: ['corrode_abyss'] }).ok, // locked rare
    ).toBe(false);
    expect(
      updateHubSelection(baseMeta, { starterIds: ['nonexistent_beast'] }).ok,
    ).toBe(false);
    expect(
      updateHubSelection(baseMeta, { startingRelicId: 'relic_vermilion_cord' }).ok, // locked (needs 10)
    ).toBe(false);
    expect(
      updateHubSelection(baseMeta, { startingRelicId: 'relic_fake' }).ok,
    ).toBe(false);
    expect(updateHubSelection(baseMeta, { difficultyId: 'ashen' }).ok).toBe(false);
    expect(updateHubSelection(baseMeta, { difficultyId: 'abyssal' }).ok).toBe(false);
    expect(updateHubSelection(baseMeta, { difficultyId: 'unknown_mode' }).ok).toBe(false);

    // Anti-leak defense: even if someone mutates a MetaProgress object directly in memory with locked selections,
    // buildHubRunLoadout NEVER leaks locked starters, relics, or difficulties!
    const forgedInMemory: MetaProgress = {
      ...baseMeta,
      selectedStarterIds: ['corrode_abyss', 'ember_kiln'],
      selectedStartingRelicId: 'relic_bronze_ruler',
      selectedDifficultyId: 'abyssal',
    };
    const safeLoadout = buildHubRunLoadout(forgedInMemory);
    expect(safeLoadout.starterParty.map((s) => s.speciesId)).toEqual([
      'echo_eave',
      'corrode_moss',
      'ember_candle',
    ]);
    expect(safeLoadout.startingRelicIds).toBeUndefined();
    expect(safeLoadout.difficultyId).toBeUndefined();
  });
});

describe('M3 v1 -> v2 lossless migration, v2 anti-tamper & commitSettledRunToStorage', () => {
  it('losslessly migrates legacy v1 meta save to v2 with derived unlocks and preserves 100% of progress', () => {
    const storage = new MemoryStorage();
    const twelveSpecies = CONTENT_PACK.species.slice(0, 12).map((s) => s.id);
    const v1Codex = buildCodexFromPacted(twelveSpecies, {
      echo_eave: ['affix_sharp_fang', 'affix_stone_shell'],
      corrode_moss: ['affix_wither_dew'],
    });
    const legacyV1Payload = {
      schemaVersion: 1,
      savedAt: 1795910400000,
      codex: v1Codex,
      unlockedRelicIds: ['relic_night_lantern', 'relic_vermilion_cord'],
      bestFloor: 5,
      runsCompleted: 1,
      runsAttempted: 3,
    };
    storage.setItem(META_STORAGE_KEY, JSON.stringify(legacyV1Payload));

    const loaded = loadMetaSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(loaded.data.schemaVersion).toBe(META_SCHEMA_VERSION);
      expect(loaded.data.migratedFromVersion).toBe(1);
      expect(loaded.data.savedAt).toBe(1795910400000);
      expect(loaded.data.codex).toEqual(v1Codex);
      expect(loaded.data.codex.entries['echo_eave']?.discoveredAffixes).toEqual([
        'affix_sharp_fang',
        'affix_stone_shell',
      ]);
      expect(loaded.data.unlockedRelicIds).toEqual(['relic_night_lantern', 'relic_vermilion_cord']);
      expect(loaded.data.bestFloor).toBe(5);
      expect(loaded.data.runsCompleted).toBe(1);
      expect(loaded.data.runsAttempted).toBe(3);

      // Derived unlocks from 12 bound species + 1 victory
      expect(loaded.data.unlockedStartingRelicIds).toContain('relic_night_lantern');
      expect(loaded.data.unlockedStartingRelicIds).toContain('relic_vermilion_cord');
      expect(loaded.data.unlockedDifficultyIds).toEqual(['standard', 'ashen', 'abyssal']);

      // Defaulted hub selections & settlement metadata
      expect(loaded.data.selectedStarterIds).toEqual(['echo_eave', 'corrode_moss', 'ember_candle']);
      expect(loaded.data.selectedStartingRelicId).toBeNull();
      expect(loaded.data.selectedDifficultyId).toBe('standard');
      expect(loaded.data.lastRunSummary).toBeNull();
      expect(loaded.data.lastRunUnlocks).toEqual([]);
      expect(loaded.data.metaHash).toMatch(/^[0-9a-f]{16}$/);

      // Re-saving migrated v2 payload persists cleanly and reloads identically (without migratedFromVersion)
      expect(saveMetaProgress(loaded.data, storage, () => 1795910900000).ok).toBe(true);
      const reloaded = loadMetaSave(storage);
      expect(reloaded.status).toBe('ok');
      if (reloaded.status === 'ok') {
        expect(reloaded.data.schemaVersion).toBe(META_SCHEMA_VERSION);
        expect(reloaded.data.migratedFromVersion).toBeUndefined();
        expect(reloaded.data.metaHash).toBe(loaded.data.metaHash);
      }
    }
  });

  it('rejects tampered v2 metaHash (meta_hash_mismatch) AND forged unlocks with recomputed valid metaHash (tampered_meta_unlocks)', () => {
    const storage = new MemoryStorage();
    const freshMeta = createDefaultMetaProgress();
    expect(saveMetaProgress(freshMeta, storage, () => 1795911000000).ok).toBe(true);

    const saved = JSON.parse(storage.getItem(META_STORAGE_KEY)!) as MetaSavePayload;
    expect(saved.schemaVersion).toBe(META_SCHEMA_VERSION);

    // 1. Tamper bestFloor without updating metaHash -> meta_hash_mismatch
    storage.setItem(META_STORAGE_KEY, JSON.stringify({ ...saved, bestFloor: 5 }));
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'meta_hash_mismatch' });

    // 2. Tamper metaHash hex string -> meta_hash_mismatch
    storage.setItem(META_STORAGE_KEY, JSON.stringify({ ...saved, metaHash: '0000000000000000' }));
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'meta_hash_mismatch' });

    // 3. Forged unlockedStarterIds EVEN WITH valid recomputed metaHash -> tampered_meta_unlocks!
    const forgedStarterBody: Omit<MetaSavePayload, 'savedAt' | 'metaHash'> = {
      schemaVersion: META_SCHEMA_VERSION,
      codex: saved.codex,
      unlockedRelicIds: saved.unlockedRelicIds,
      bestFloor: saved.bestFloor,
      runsCompleted: saved.runsCompleted,
      runsAttempted: saved.runsAttempted,
      unlockedStarterIds: [...saved.unlockedStarterIds, 'corrode_abyss'],
      unlockedStartingRelicIds: saved.unlockedStartingRelicIds,
      unlockedDifficultyIds: saved.unlockedDifficultyIds,
      unlockedRuleIds: saved.unlockedRuleIds,
      selectedStarterIds: saved.selectedStarterIds,
      selectedStartingRelicId: saved.selectedStartingRelicId,
      selectedDifficultyId: saved.selectedDifficultyId,
      lastRunSummary: saved.lastRunSummary,
      lastRunUnlocks: saved.lastRunUnlocks,
    };
    storage.setItem(
      META_STORAGE_KEY,
      JSON.stringify({
        ...forgedStarterBody,
        savedAt: 1795911000000,
        metaHash: computeMetaHash(forgedStarterBody),
      }),
    );
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'tampered_meta_unlocks' });

    // 4. Forged selectedStarterIds (locked species) with valid metaHash -> tampered_meta_unlocks
    const forgedSelectedStarter = {
      ...forgedStarterBody,
      unlockedStarterIds: saved.unlockedStarterIds,
      selectedStarterIds: ['ember_kiln'],
    };
    storage.setItem(
      META_STORAGE_KEY,
      JSON.stringify({
        ...forgedSelectedStarter,
        savedAt: 1795911000000,
        metaHash: computeMetaHash(forgedSelectedStarter),
      }),
    );
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'tampered_meta_unlocks' });

    // 5. Forged selectedStartingRelicId (locked relic) with valid metaHash -> tampered_meta_unlocks
    const forgedSelectedRelic = {
      ...forgedStarterBody,
      unlockedStarterIds: saved.unlockedStarterIds,
      selectedStartingRelicId: 'relic_night_lantern',
    };
    storage.setItem(
      META_STORAGE_KEY,
      JSON.stringify({
        ...forgedSelectedRelic,
        savedAt: 1795911000000,
        metaHash: computeMetaHash(forgedSelectedRelic),
      }),
    );
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'tampered_meta_unlocks' });

    // 6. Forged selectedDifficultyId (locked difficulty) with valid metaHash -> tampered_meta_unlocks
    const forgedSelectedDifficulty = {
      ...forgedStarterBody,
      unlockedStarterIds: saved.unlockedStarterIds,
      selectedDifficultyId: 'abyssal',
    };
    storage.setItem(
      META_STORAGE_KEY,
      JSON.stringify({
        ...forgedSelectedDifficulty,
        savedAt: 1795911000000,
        metaHash: computeMetaHash(forgedSelectedDifficulty),
      }),
    );
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'tampered_meta_unlocks' });

    // 7. Forged unlockedRuleIds with valid metaHash -> tampered_meta_unlocks
    const forgedRuleIds = {
      ...forgedStarterBody,
      unlockedStarterIds: saved.unlockedStarterIds,
      unlockedRuleIds: [...saved.unlockedRuleIds, 'difficulty_abyssal'],
    };
    storage.setItem(
      META_STORAGE_KEY,
      JSON.stringify({
        ...forgedRuleIds,
        savedAt: 1795911000000,
        metaHash: computeMetaHash(forgedRuleIds),
      }),
    );
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'tampered_meta_unlocks' });

    // 8. Forward content patch adding a new rule auto-unlocks for qualifying v2 save without failing anti-tamper!
    const qualifyingMeta: MetaProgress = {
      ...freshMeta,
      bestFloor: 4,
      runsAttempted: 1,
    };
    expect(saveMetaProgress(qualifyingMeta, storage, () => 1795911100000).ok).toBe(true);
    const patchedPack: ContentPack = {
      ...CONTENT_PACK,
      unlockRules: [
        ...DEFAULT_UNLOCK_RULES,
        {
          id: 'patch_new_floor_relic',
          order: 99,
          reward: { kind: 'starting_relic', relicId: 'relic_moss_gourd' },
          condition: { kind: 'reach_floor', floor: 4 },
          title: '青苔药瓢',
          conditionLabel: '抵达第 4 层遗迹',
        },
      ],
    };
    const patchedLoad = loadMetaSave(storage, { content: patchedPack });
    expect(patchedLoad.status).toBe('ok');
    if (patchedLoad.status === 'ok') {
      expect(patchedLoad.data.unlockedStartingRelicIds).toContain('relic_moss_gourd');
      expect(patchedLoad.data.unlockedRuleIds).toContain('patch_new_floor_relic');
    }
  });

  it('rejects prototype pollution inside v2 lastRunSummary, lastRunUnlocks, and selectedStarterIds, plus oversized/future/invalid versions', () => {
    const storage = new MemoryStorage();
    const base = createDefaultMetaProgress();
    expect(saveMetaProgress(base, storage, () => 1795912000000).ok).toBe(true);
    const rawV2 = storage.getItem(META_STORAGE_KEY)!;

    // Prototype pollution in lastRunSummary
    storage.setItem(
      META_STORAGE_KEY,
      rawV2.replace(
        '"lastRunSummary":null',
        '"lastRunSummary":{"__proto__":{"polluted":true},"outcome":"victory","floorReached":1,"maxFloors":5,"newlyPactedSpeciesIds":[],"battlesWon":1,"difficultyId":"standard","deathCause":null}',
      ),
    );
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_meta_fields' });

    // Prototype pollution in lastRunUnlocks
    storage.setItem(
      META_STORAGE_KEY,
      rawV2.replace(
        '"lastRunUnlocks":[]',
        '"lastRunUnlocks":[{"constructor":{"polluted":true},"id":"x","kind":"difficulty","title":"t","detail":"d"}]',
      ),
    );
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_meta_fields' });

    // Prototype pollution key inside selectedStarterIds
    storage.setItem(
      META_STORAGE_KEY,
      rawV2.replace(
        '"selectedStarterIds":["echo_eave","corrode_moss","ember_candle"]',
        '"selectedStarterIds":["__proto__"]',
      ),
    );
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_meta_fields' });

    // Invalid schemaVersion (< 1 or float) -> corrupted
    storage.setItem(META_STORAGE_KEY, JSON.stringify({ schemaVersion: 0, savedAt: 1000 }));
    expect(loadMetaSave(storage)).toEqual({
      status: 'corrupted',
      reason: 'missing_schema_version',
    });
    storage.setItem(META_STORAGE_KEY, JSON.stringify({ schemaVersion: 1.5, savedAt: 1000 }));
    expect(loadMetaSave(storage)).toEqual({
      status: 'corrupted',
      reason: 'missing_schema_version',
    });

    // Future schemaVersion: 9 -> version_mismatch WITHOUT wiping raw slot
    const futureRaw = JSON.stringify({ schemaVersion: 9, savedAt: 1000 });
    storage.setItem(META_STORAGE_KEY, futureRaw);
    expect(loadMetaSave(storage)).toEqual({ status: 'version_mismatch', foundVersion: 9 });
    expect(storage.getItem(META_STORAGE_KEY)).toBe(futureRaw);

    // Oversized payload
    storage.setItem(META_STORAGE_KEY, 'x'.repeat(300 * 1024));
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'oversized_payload' });
  });

  it('settleRunToMeta and commitSettledRunToStorage compute exact unlock diffs, preserve valid hub selections, and clear nightcodex.run.v1', () => {
    const storage = new MemoryStorage();
    // Pre-existing meta with 3 starters already pacted + 0 victories
    const prevMeta: MetaProgress = {
      ...createDefaultMetaProgress(),
      codex: buildCodexFromPacted(['echo_eave', 'corrode_moss', 'ember_candle']),
      bestFloor: 2,
      runsCompleted: 0,
      runsAttempted: 1,
    };
    const prevRun = createRun(20261130, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    expect(saveRunState(prevRun, storage, () => 1795913000000).ok).toBe(true);
    expect(storage.store.has(RUN_STORAGE_KEY)).toBe(true);

    // Victory run that newly pacts 3 more species (2 corrode + 1 seal -> 6 total, 3 corrode, 1st victory!)
    const victoryState = buildTerminalState(20261130, 'victory', {
      pactedExtraSpeciesIds: ['corrode_rust', 'corrode_salt', 'seal_stele'],
      relics: ['relic_night_lantern'],
      floor: 5,
      maxFloors: 5,
      battlesWon: 7,
    });

    const settled = settleRunToMeta(prevMeta, victoryState, CONTENT_PACK);
    expect(settled.runsCompleted).toBe(1);
    expect(settled.runsAttempted).toBe(2);
    expect(settled.bestFloor).toBe(5);
    expect(settled.unlockedRelicIds).toEqual(['relic_night_lantern']);
    expect(settled.lastRunSummary).toEqual<HubLastRunSummary>({
      outcome: 'victory',
      floorReached: 5,
      maxFloors: 5,
      newlyPactedSpeciesIds: ['corrode_rust', 'corrode_salt', 'seal_stele'],
      battlesWon: 7,
      difficultyId: 'standard',
      deathCause: null,
      relicsCollected: 1,
      codexBoundBefore: 3,
    });

    // Exact diff: corrode_rust (corrode 3), relic_night_lantern (codex 6), abyssal (runs_completed 1)
    const unlockIds = (settled.lastRunUnlocks ?? []).map((u: MetaUnlockNotice) => u.id);
    expect(unlockIds).toContain('starter_corrode_rust');
    expect(unlockIds).toContain('relic_start_night_lantern');
    expect(unlockIds).toContain('difficulty_abyssal');
    // Defaults were already unlocked BEFORE this run so MUST NOT appear in lastRunUnlocks diff!
    expect(unlockIds.some((id) => id.startsWith('default_'))).toBe(false);

    // Commit to storage: persists meta v2 and clears nightcodex.run.v1
    const committed = commitSettledRunToStorage(
      prevMeta,
      victoryState,
      CONTENT_PACK,
      storage,
      () => 1795913500000,
    );
    expect(committed.metaWrite).toEqual({ ok: true });
    expect(storage.store.has(RUN_STORAGE_KEY)).toBe(false);

    const reloaded = loadMetaSave(storage);
    expect(reloaded.status).toBe('ok');
    if (reloaded.status === 'ok') {
      expect(reloaded.data.lastRunSummary).toEqual(settled.lastRunSummary);
      expect(reloaded.data.lastRunUnlocks).toEqual(settled.lastRunUnlocks);
      expect(reloaded.data.unlockedStarterIds).toContain('corrode_rust');
      expect(reloaded.data.unlockedStartingRelicIds).toContain('relic_night_lantern');
      expect(reloaded.data.unlockedDifficultyIds).toContain('abyssal');

      // Update hub selection to newly unlocked starter, relic, and abyssal difficulty
      const selected = updateHubSelection(reloaded.data, {
        starterIds: ['corrode_rust', 'echo_eave'],
        startingRelicId: 'relic_night_lantern',
        difficultyId: 'abyssal',
      });
      expect(selected.ok).toBe(true);
      if (selected.ok) {
        // Mid-run mergeMetaFromRun MUST preserve hub selections & lastRunSummary / lastRunUnlocks!
        const midRun = createRun(777, {
          starterParty: [{ speciesId: 'corrode_rust' }, { speciesId: 'echo_eave' }],
          content: CONTENT_PACK,
        });
        const mergedMid = mergeMetaFromRun(selected.meta, midRun, {
          authoritativeTotalSpecies: CONTENT_PACK.species.length,
        });
        expect(mergedMid.selectedStarterIds).toEqual(['corrode_rust', 'echo_eave']);
        expect(mergedMid.selectedStartingRelicId).toBe('relic_night_lantern');
        expect(mergedMid.selectedDifficultyId).toBe('abyssal');
        expect(mergedMid.lastRunSummary).toEqual(settled.lastRunSummary);
        expect(mergedMid.lastRunUnlocks).toEqual(settled.lastRunUnlocks);

        // Subsequent gameover run produces ZERO duplicate unlocks and preserves hub selections
        const gameoverState = buildTerminalState(778, 'gameover', {
          floor: 3,
          maxFloors: 5,
          difficultyId: 'abyssal',
          battlesWon: 2,
          deathCause: 'corrode',
        });
        const afterLoss = settleRunToMeta(selected.meta, gameoverState, CONTENT_PACK);
        expect(afterLoss.runsCompleted).toBe(1);
        expect(afterLoss.runsAttempted).toBe(3);
        expect(afterLoss.lastRunUnlocks).toEqual([]);
        expect(afterLoss.lastRunSummary).toEqual<HubLastRunSummary>({
          outcome: 'gameover',
          floorReached: 3,
          maxFloors: 5,
          newlyPactedSpeciesIds: [],
          battlesWon: 2,
          difficultyId: 'abyssal',
          deathCause: 'corrode',
          relicsCollected: 0,
          codexBoundBefore: 6,
        });
        expect(afterLoss.selectedStarterIds).toEqual(['corrode_rust', 'echo_eave']);
        expect(afterLoss.selectedStartingRelicId).toBe('relic_night_lantern');
        expect(afterLoss.selectedDifficultyId).toBe('abyssal');
      }
    }
  });

  it('validates optional RunState.difficultyId and RunState.startingRelicIds in loadRunSave', () => {
    const storage = new MemoryStorage();
    const base = createRun(20261130, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
    });

    // Valid non-standard difficultyId + valid owned startingRelicIds
    const validEnhanced = createRun(20261130, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      difficultyId: 'ashen',
      startingRelicIds: ['relic_night_lantern'],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    expect(saveRunState(validEnhanced, storage, () => 1000).ok).toBe(true);
    const loadedValid = loadRunSave(storage);
    expect(loadedValid.status).toBe('ok');
    if (loadedValid.status === 'ok') {
      expect(loadedValid.data.state.difficultyId).toBe('ashen');
      expect(loadedValid.data.state.startingRelicIds).toEqual(['relic_night_lantern']);
    }

    const expectRunCorrupted = (mutated: unknown, label: string): void => {
      storage.setItem(
        RUN_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: SAVE_SCHEMA_VERSION,
          savedAt: 1000,
          stateHash: stateHash(mutated as RunState),
          state: mutated,
        }),
      );
      expect(loadRunSave(storage).status, label).toBe('corrupted');
    };

    // Corrupted difficultyId cases (standard must be omitted, empty, whitespace, prototype key, non-string)
    expectRunCorrupted({ ...base, difficultyId: 'standard' }, 'difficultyId standard');
    expectRunCorrupted({ ...base, difficultyId: '' }, 'empty difficultyId');
    expectRunCorrupted({ ...base, difficultyId: ' ashen ' }, 'untrimmed difficultyId');
    expectRunCorrupted({ ...base, difficultyId: '__proto__' }, 'unsafe difficultyId');
    expectRunCorrupted({ ...base, difficultyId: 42 }, 'numeric difficultyId');

    // Corrupted startingRelicIds cases (empty, duplicates, >8, unsafe key, non-array)
    expectRunCorrupted({ ...base, startingRelicIds: [] }, 'empty startingRelicIds');
    expectRunCorrupted(
      { ...base, startingRelicIds: ['relic_night_lantern', 'relic_night_lantern'] },
      'duplicate startingRelicIds',
    );
    expectRunCorrupted(
      {
        ...base,
        startingRelicIds: ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9'],
      },
      'oversized startingRelicIds > 8',
    );
    expectRunCorrupted({ ...base, startingRelicIds: ['__proto__'] }, 'unsafe startingRelicIds');
    expectRunCorrupted({ ...base, startingRelicIds: 'relic_night_lantern' }, 'non-array startingRelicIds');
  });

  it('verifies all 4 clan-3 and clan-complete default rules, partial hub selection updates, alreadyCountedAttempt, and computeMetaHash invariance', () => {
    // 1. All 4 clans: 3 of clan unlocks uncommon specialist, full clan (12/12) unlocks iconic rare
    const expectedByClan: readonly {
      readonly clan: Clan;
      readonly tier3Species: string;
      readonly completeSpecies: string;
    }[] = [
      { clan: 'corrode', tier3Species: 'corrode_rust', completeSpecies: 'corrode_abyss' },
      { clan: 'seal', tier3Species: 'seal_vermilion', completeSpecies: 'seal_script' },
      { clan: 'echo', tier3Species: 'echo_well', completeSpecies: 'echo_chime' },
      { clan: 'ember', tier3Species: 'ember_shrine', completeSpecies: 'ember_kiln' },
    ];
    for (const item of expectedByClan) {
      const clanIds = getSpeciesIdsByClan(item.clan);
      expect(clanIds.length).toBeGreaterThanOrEqual(3);
      const threeMeta: MetaProgress = {
        codex: buildCodexFromPacted(clanIds.slice(0, 3)),
        unlockedRelicIds: [],
        bestFloor: 1,
        runsCompleted: 0,
        runsAttempted: 1,
      };
      const eval3 = evaluateMetaProgress(threeMeta);
      expect(eval3.unlockedStarterIds).toContain(item.tier3Species);
      expect(eval3.unlockedStarterIds).not.toContain(item.completeSpecies);

      const fullClanMeta: MetaProgress = {
        codex: buildCodexFromPacted(clanIds),
        unlockedRelicIds: [],
        bestFloor: 1,
        runsCompleted: 0,
        runsAttempted: 1,
      };
      const evalFull = evaluateMetaProgress(fullClanMeta);
      expect(evalFull.unlockedStarterIds).toContain(item.completeSpecies);
    }

    // 2. Partial updateHubSelection preserves previously selected unlocked starters & relic
    const richMeta: MetaProgress = {
      codex: buildCodexFromPacted(CONTENT_PACK.species.slice(0, 16).map((s) => s.id)),
      unlockedRelicIds: [],
      bestFloor: 5,
      runsCompleted: 1,
      runsAttempted: 2,
    };
    const step1 = updateHubSelection(richMeta, {
      starterIds: ['corrode_rust', 'seal_vermilion'],
      startingRelicId: 'relic_bronze_ruler',
    });
    expect(step1.ok).toBe(true);
    if (step1.ok) {
      const step2 = updateHubSelection(step1.meta, { difficultyId: 'ashen' });
      expect(step2.ok).toBe(true);
      if (step2.ok) {
        expect(step2.meta.selectedStarterIds).toEqual(['corrode_rust', 'seal_vermilion']);
        expect(step2.meta.selectedStartingRelicId).toBe('relic_bronze_ruler');
        expect(step2.meta.selectedDifficultyId).toBe('ashen');
      }
    }

    // 3. settleRunToMeta from null prevMeta & alreadyCountedAttempt guard (always runsAttempted >= runsCompleted)
    const firstVictory = buildTerminalState(9999, 'victory', { floor: 5, maxFloors: 5 });
    const settledFromNull = settleRunToMeta(null, firstVictory, CONTENT_PACK);
    expect(settledFromNull.runsCompleted).toBe(1);
    expect(settledFromNull.runsAttempted).toBe(1);
    expect(settledFromNull.lastRunUnlocks?.map((u) => u.id)).toContain('difficulty_abyssal');
    expect(settledFromNull.lastRunUnlocks?.some((u) => u.id.startsWith('default_'))).toBe(false);

    const alreadyCounted = settleRunToMeta(
      { ...createDefaultMetaProgress(), runsCompleted: 0, runsAttempted: 1 },
      firstVictory,
      CONTENT_PACK,
      { alreadyCountedAttempt: true },
    );
    expect(alreadyCounted.runsCompleted).toBe(1);
    expect(alreadyCounted.runsAttempted).toBe(1);

    // If caller passes alreadyCountedAttempt when prevAttempted === prevCompleted on victory, still guarantees runsAttempted >= runsCompleted
    const clampedAttempt = settleRunToMeta(
      { ...createDefaultMetaProgress(), runsCompleted: 1, runsAttempted: 1 },
      firstVictory,
      CONTENT_PACK,
      { alreadyCountedAttempt: true },
    );
    expect(clampedAttempt.runsCompleted).toBe(2);
    expect(clampedAttempt.runsAttempted).toBe(2);

    // 4. computeMetaHash is invariant to codex entry insertion order & savedAt, and sensitive to field changes
    const storage = new MemoryStorage();
    const codexA = buildCodexFromPacted(['echo_eave', 'corrode_moss']);
    const codexB = buildCodexFromPacted(['corrode_moss', 'echo_eave']);
    expect(saveMetaProgress({ ...createDefaultMetaProgress(), codex: codexA }, storage, () => 1000).ok).toBe(true);
    const savedA = JSON.parse(storage.getItem(META_STORAGE_KEY)!) as MetaSavePayload;
    expect(saveMetaProgress({ ...createDefaultMetaProgress(), codex: codexB }, storage, () => 9999).ok).toBe(true);
    const savedB = JSON.parse(storage.getItem(META_STORAGE_KEY)!) as MetaSavePayload;
    expect(savedA.metaHash).toBe(savedB.metaHash);
    expect(computeMetaHash(savedA)).toBe(savedA.metaHash);

    // Forged unlockedStartingRelicIds and unlockedDifficultyIds with valid recomputed metaHash -> tampered_meta_unlocks
    const forgedRelicUnlock = {
      ...savedA,
      unlockedStartingRelicIds: ['relic_night_lantern'],
    };
    storage.setItem(
      META_STORAGE_KEY,
      JSON.stringify({ ...forgedRelicUnlock, metaHash: computeMetaHash(forgedRelicUnlock) }),
    );
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'tampered_meta_unlocks' });

    const forgedDiffUnlock = {
      ...savedA,
      unlockedDifficultyIds: ['standard', 'ashen'],
    };
    storage.setItem(
      META_STORAGE_KEY,
      JSON.stringify({ ...forgedDiffUnlock, metaHash: computeMetaHash(forgedDiffUnlock) }),
    );
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'tampered_meta_unlocks' });

    // Invalid lastRunSummary (floorReached > maxFloors) -> invalid_meta_fields
    const badSummary = {
      ...savedA,
      lastRunSummary: {
        outcome: 'victory' as const,
        floorReached: 9,
        maxFloors: 5,
        newlyPactedSpeciesIds: [],
        battlesWon: 1,
        difficultyId: 'standard',
        deathCause: null,
      },
    };
    storage.setItem(
      META_STORAGE_KEY,
      JSON.stringify({ ...badSummary, metaHash: computeMetaHash(badSummary) }),
    );
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_meta_fields' });
  });
});

describe('M3 RedTeam R1 hardening regressions (P1 semantic anti-tamper, non-terminal guard & P2 edge cases)', () => {
  it('[R1-P1-1] enforces strict MetaUnlockNotice target IDs, rejects forged lastRunSummary & lastRunUnlocks even with valid metaHash, and keeps saveMetaProgress write-side loadable', () => {
    const storage = new MemoryStorage();
    const baseMeta: MetaProgress = {
      ...createDefaultMetaProgress(),
      codex: buildCodexFromPacted(['echo_eave', 'corrode_moss', 'ember_candle']),
      bestFloor: 2,
      runsCompleted: 0,
      runsAttempted: 1,
    };
    expect(saveMetaProgress(baseMeta, storage, () => 1795920000000).ok).toBe(true);
    const saved = JSON.parse(storage.getItem(META_STORAGE_KEY)!) as MetaSavePayload;

    const writeSignedV2 = (overrides: Partial<MetaSavePayload>): void => {
      const next: MetaSavePayload = {
        ...saved,
        ...overrides,
      };
      const signed: MetaSavePayload = {
        ...next,
        metaHash: computeMetaHash(next),
      };
      storage.setItem(META_STORAGE_KEY, JSON.stringify(signed));
    };

    // 1. Structural notice validation: missing required target ID per kind OR unrelated target ID -> invalid_meta_fields
    writeSignedV2({
      lastRunUnlocks: [
        {
          id: 'default_starter_echo_eave',
          kind: 'starter_species',
          title: '檐鸣兽',
          detail: '缺少 speciesId',
        },
      ],
    });
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_meta_fields' });

    writeSignedV2({
      lastRunUnlocks: [
        {
          id: 'relic_start_night_lantern',
          kind: 'starting_relic',
          title: '夜巡竹灯',
          detail: '缺少 relicId',
        },
      ],
    });
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_meta_fields' });

    writeSignedV2({
      lastRunUnlocks: [
        {
          id: 'default_difficulty_standard',
          kind: 'difficulty',
          title: '常规夜行',
          detail: '缺少 difficultyId',
        },
      ],
    });
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_meta_fields' });

    writeSignedV2({
      lastRunUnlocks: [
        {
          id: 'default_starter_echo_eave',
          kind: 'starter_species',
          title: '檐鸣兽',
          detail: '混入无关 relicId',
          speciesId: 'echo_eave',
          relicId: 'relic_night_lantern',
        },
      ],
    });
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_meta_fields' });

    // 2. Semantic anti-tamper on lastRunSummary (all with valid recomputed metaHash -> tampered_meta_unlocks!)
    // 2a. lastRunSummary !== null while runsAttempted === 0
    writeSignedV2({
      runsAttempted: 0,
      runsCompleted: 0,
      lastRunSummary: {
        outcome: 'gameover',
        floorReached: 1,
        maxFloors: 5,
        newlyPactedSpeciesIds: [],
        battlesWon: 0,
        difficultyId: 'standard',
        deathCause: 'battle_defeat',
      },
    });
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'tampered_meta_unlocks' });

    // 2b. outcome === 'victory' while runsCompleted === 0
    writeSignedV2({
      runsAttempted: 1,
      runsCompleted: 0,
      lastRunSummary: {
        outcome: 'victory',
        floorReached: 2,
        maxFloors: 5,
        newlyPactedSpeciesIds: [],
        battlesWon: 3,
        difficultyId: 'standard',
        deathCause: null,
      },
    });
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'tampered_meta_unlocks' });

    // 2c. outcome === 'victory' with non-null deathCause
    const victoryCapable: MetaProgress = {
      ...baseMeta,
      bestFloor: 5,
      runsCompleted: 1,
      runsAttempted: 1,
    };
    expect(saveMetaProgress(victoryCapable, storage, () => 1795920001000).ok).toBe(true);
    const savedVictoryBase = JSON.parse(storage.getItem(META_STORAGE_KEY)!) as MetaSavePayload;
    const victoryWithDeath = {
      ...savedVictoryBase,
      lastRunSummary: {
        outcome: 'victory' as const,
        floorReached: 5,
        maxFloors: 5,
        newlyPactedSpeciesIds: [],
        battlesWon: 5,
        difficultyId: 'standard',
        deathCause: 'corrode',
      },
    };
    storage.setItem(
      META_STORAGE_KEY,
      JSON.stringify({ ...victoryWithDeath, metaHash: computeMetaHash(victoryWithDeath) }),
    );
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'tampered_meta_unlocks' });

    // 2d. floorReached > bestFloor
    writeSignedV2({
      bestFloor: 2,
      runsAttempted: 1,
      lastRunSummary: {
        outcome: 'gameover',
        floorReached: 4,
        maxFloors: 5,
        newlyPactedSpeciesIds: [],
        battlesWon: 2,
        difficultyId: 'standard',
        deathCause: 'battle_defeat',
      },
    });
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'tampered_meta_unlocks' });

    // 2e. newlyPactedSpeciesIds contains species not pacted in codex.entries
    writeSignedV2({
      bestFloor: 2,
      runsAttempted: 1,
      lastRunSummary: {
        outcome: 'gameover',
        floorReached: 2,
        maxFloors: 5,
        newlyPactedSpeciesIds: ['corrode_abyss'],
        battlesWon: 1,
        difficultyId: 'standard',
        deathCause: 'battle_defeat',
      },
    });
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'tampered_meta_unlocks' });

    // 2f. difficultyId in lastRunSummary is locked (not in authDifficultySet)
    writeSignedV2({
      bestFloor: 2,
      runsAttempted: 1,
      lastRunSummary: {
        outcome: 'gameover',
        floorReached: 2,
        maxFloors: 5,
        newlyPactedSpeciesIds: [],
        battlesWon: 1,
        difficultyId: 'abyssal',
        deathCause: 'battle_defeat',
      },
    });
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'tampered_meta_unlocks' });

    // 3. Semantic anti-tamper on lastRunUnlocks (forged rule id OR forged target id with valid metaHash -> tampered_meta_unlocks!)
    writeSignedV2({
      lastRunUnlocks: [
        {
          id: 'difficulty_abyssal',
          kind: 'difficulty',
          title: '渊夜试炼',
          detail: '伪造未解锁难度通知',
          difficultyId: 'abyssal',
        },
      ],
    });
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'tampered_meta_unlocks' });

    // Known unlocked rule ID paired with forged locked target ID -> tampered_meta_unlocks!
    writeSignedV2({
      lastRunUnlocks: [
        {
          id: 'default_starter_echo_eave',
          kind: 'starter_species',
          title: '渊蚀兽',
          detail: '合法规则 ID 偷换未解锁目标',
          speciesId: 'corrode_abyss',
        },
      ],
    });
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'tampered_meta_unlocks' });

    // Cross-rule reward spoofing (valid unlocked rule ID swapped to a different unlocked target) -> tampered_meta_unlocks!
    writeSignedV2({
      lastRunUnlocks: [
        {
          id: 'default_starter_echo_eave',
          kind: 'starter_species',
          title: '苔蚀兽',
          detail: '跨规则篡改奖励目标',
          speciesId: 'corrode_moss',
        },
      ],
    });
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'tampered_meta_unlocks' });

    // 4. Write-side hygiene in saveMetaProgress:
    // 4a. Unbounded counters (> 1_000_000_000) are clamped to MAX_BOUNDED_RUN_INT so payload always reloads ok
    expect(
      saveMetaProgress(
        {
          ...baseMeta,
          runsCompleted: 5_000_000_000,
          runsAttempted: 9_000_000_000,
        },
        storage,
        () => 1795920002000,
      ).ok,
    ).toBe(true);
    const loadedClamped = loadMetaSave(storage);
    expect(loadedClamped.status).toBe('ok');
    if (loadedClamped.status === 'ok') {
      expect(loadedClamped.data.runsCompleted).toBe(1_000_000_000);
      expect(loadedClamped.data.runsAttempted).toBe(1_000_000_000);
    }

    // 4b. Sanitizing NaN/Infinity/negative counters drops inconsistent lastRunSummary & filters unearned lastRunUnlocks
    //     so saveMetaProgress NEVER writes an unloadable v2 save!
    expect(
      saveMetaProgress(
        {
          ...baseMeta,
          bestFloor: Number.NaN,
          runsCompleted: Number.POSITIVE_INFINITY,
          runsAttempted: -5,
          lastRunSummary: {
            outcome: 'victory',
            floorReached: 5,
            maxFloors: 5,
            newlyPactedSpeciesIds: ['corrode_abyss'],
            battlesWon: 7,
            difficultyId: 'abyssal',
            deathCause: null,
          },
          lastRunUnlocks: [
            {
              id: 'default_starter_echo_eave',
              kind: 'starter_species',
              title: '檐鸣兽',
              detail: '合法已解锁',
              speciesId: 'echo_eave',
            },
            {
              id: 'difficulty_abyssal',
              kind: 'difficulty',
              title: '渊夜试炼',
              detail: '未解锁应被过滤',
              difficultyId: 'abyssal',
            },
          ],
        },
        storage,
        () => 1795920003000,
      ).ok,
    ).toBe(true);
    const loadedSanitized = loadMetaSave(storage);
    expect(loadedSanitized.status).toBe('ok');
    if (loadedSanitized.status === 'ok') {
      expect(loadedSanitized.data.bestFloor).toBe(0);
      expect(loadedSanitized.data.runsCompleted).toBe(0);
      expect(loadedSanitized.data.runsAttempted).toBe(0);
      expect(loadedSanitized.data.lastRunSummary).toBeNull();
      expect(loadedSanitized.data.lastRunUnlocks.map((u) => u.id)).toEqual([
        'default_starter_echo_eave',
      ]);
    }
  });

  it('[R1-P1-2] guards non-terminal phases (explore/battle/reward) in settleRunToMeta and commitSettledRunToStorage without clobbering meta or clearing run save', () => {
    const storage = new MemoryStorage();
    const priorVictory = buildTerminalState(3100, 'victory', {
      pactedExtraSpeciesIds: ['corrode_rust'],
      floor: 5,
      maxFloors: 5,
      battlesWon: 6,
    });
    const priorCommitted = commitSettledRunToStorage(
      null,
      priorVictory,
      CONTENT_PACK,
      storage,
      () => 1795921000000,
    );
    expect(priorCommitted.metaWrite).toEqual({ ok: true });
    const metaRawBefore = storage.getItem(META_STORAGE_KEY)!;

    // Active explore run persisted in nightcodex.run.v1
    const exploreRun = createRun(3101, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    expect(exploreRun.phase).toBe('explore');
    expect(saveRunState(exploreRun, storage, () => 1795921100000).ok).toBe(true);
    const runRawBefore = storage.getItem(RUN_STORAGE_KEY)!;

    const nonTerminalStates: readonly RunState[] = [
      exploreRun,
      { ...exploreRun, phase: 'battle' },
      { ...exploreRun, phase: 'reward' },
    ];

    for (const activeState of nonTerminalStates) {
      // settleRunToMeta with existing prevMeta MUST NOT fabricate gameover, increment attempts, or clobber summary/unlocks
      const settled = settleRunToMeta(priorCommitted.meta, activeState, CONTENT_PACK);
      expect(settled.runsAttempted).toBe(priorCommitted.meta.runsAttempted);
      expect(settled.runsCompleted).toBe(priorCommitted.meta.runsCompleted);
      expect(settled.lastRunSummary).toEqual(priorCommitted.meta.lastRunSummary);
      expect(settled.lastRunUnlocks).toEqual(priorCommitted.meta.lastRunUnlocks);

      // settleRunToMeta with null prevMeta MUST return default meta (not fabricated gameover with runsAttempted: 1)
      const settledFromNull = settleRunToMeta(null, activeState, CONTENT_PACK);
      expect(settledFromNull.runsAttempted).toBe(0);
      expect(settledFromNull.runsCompleted).toBe(0);
      expect(settledFromNull.lastRunSummary).toBeNull();
      expect(settledFromNull.lastRunUnlocks).toEqual([]);

      // commitSettledRunToStorage MUST NOT touch meta slot, MUST NOT clear run slot, and MUST return invalid_phase
      const commitRes = commitSettledRunToStorage(
        priorCommitted.meta,
        activeState,
        CONTENT_PACK,
        storage,
        () => 1795921200000,
      );
      expect(commitRes.metaWrite).toEqual({ ok: false, reason: 'invalid_phase' });
      expect(commitRes.meta.runsAttempted).toBe(priorCommitted.meta.runsAttempted);
      expect(commitRes.meta.lastRunSummary).toEqual(priorCommitted.meta.lastRunSummary);
      expect(storage.getItem(META_STORAGE_KEY)).toBe(metaRawBefore);
      expect(storage.getItem(RUN_STORAGE_KEY)).toBe(runRawBefore);
    }
  });

  it('[R1-P2] fixes alreadyCountedAttempt=0 floor, filters unpacted newlyPactedSpeciesIds, clears deathCause on victory, ignores invalid-target rules, and losslessly migrates legacy 24-species v1 saves', () => {
    const storage = new MemoryStorage();

    // 1. alreadyCountedAttempt: true with prevAttempted === 0 or prevMeta === null still yields runsAttempted >= 1 (loadable!)
    const lossState = buildTerminalState(4100, 'gameover', {
      floor: 2,
      maxFloors: 5,
      deathCause: 'corrode',
    });
    const settledZeroAttempt = settleRunToMeta(
      { ...createDefaultMetaProgress(), runsCompleted: 0, runsAttempted: 0 },
      lossState,
      CONTENT_PACK,
      { alreadyCountedAttempt: true },
    );
    expect(settledZeroAttempt.runsAttempted).toBe(1);
    expect(saveMetaProgress(settledZeroAttempt, storage, () => 1795922000000).ok).toBe(true);
    expect(loadMetaSave(storage).status).toBe('ok');

    const settledNullAttempt = settleRunToMeta(null, lossState, CONTENT_PACK, {
      alreadyCountedAttempt: true,
    });
    expect(settledNullAttempt.runsAttempted).toBe(1);
    expect(saveMetaProgress(settledNullAttempt, storage, () => 1795922001000).ok).toBe(true);
    expect(loadMetaSave(storage).status).toBe('ok');

    // 2. Unpacted IDs in terminalState.stats.newlyPactedSpeciesIds are filtered out & victory forces deathCause: null
    const dirtyVictoryBase = buildTerminalState(4101, 'victory', {
      pactedExtraSpeciesIds: ['corrode_rust'],
      floor: 5,
      maxFloors: 5,
    });
    const dirtyVictory: RunState = {
      ...dirtyVictoryBase,
      stats: {
        ...dirtyVictoryBase.stats,
        newlyPactedSpeciesIds: ['corrode_rust', 'seal_edict', 'unpacted_ghost'],
        deathCause: 'stray_cause',
      },
    };
    const cleanSettled = settleRunToMeta(null, dirtyVictory, CONTENT_PACK);
    expect(cleanSettled.lastRunSummary?.newlyPactedSpeciesIds).toEqual(['corrode_rust']);
    expect(cleanSettled.lastRunSummary?.deathCause).toBeNull();
    expect(saveMetaProgress(cleanSettled, storage, () => 1795922002000).ok).toBe(true);
    expect(loadMetaSave(storage).status).toBe('ok');

    // 3. Rules with invalid/unknown reward targets are NOT added to unlockedRuleIds and do NOT emit MetaUnlockNotice
    const invalidTargetRules: readonly UnlockRuleDef[] = [
      ...DEFAULT_UNLOCK_RULES,
      {
        id: 'broken_species_rule',
        order: 90,
        reward: { kind: 'starter_species', speciesId: 'nonexistent_species_999' },
        condition: { kind: 'default' },
        title: '无效夜兽规则',
        conditionLabel: '初始解锁',
      },
      {
        id: 'broken_relic_rule',
        order: 91,
        reward: { kind: 'starting_relic', relicId: 'nonexistent_relic_999' },
        condition: { kind: 'reach_floor', floor: 1 },
        title: '无效遗物规则',
        conditionLabel: '抵达第 1 层',
      },
      {
        id: 'broken_difficulty_rule',
        order: 92,
        reward: { kind: 'difficulty', difficultyId: 'nonexistent_diff_999' },
        condition: { kind: 'runs_completed', count: 1 },
        title: '无效难度规则',
        conditionLabel: '通关 1 次',
      },
    ];
    const packWithBrokenRules: ContentPack = {
      ...CONTENT_PACK,
      unlockRules: invalidTargetRules,
    };
    const evalBroken = evaluateMetaProgress(
      { ...createDefaultMetaProgress(packWithBrokenRules), bestFloor: 5, runsCompleted: 1, runsAttempted: 1 },
      packWithBrokenRules,
    );
    expect(evalBroken.unlockedRuleIds).not.toContain('broken_species_rule');
    expect(evalBroken.unlockedRuleIds).not.toContain('broken_relic_rule');
    expect(evalBroken.unlockedRuleIds).not.toContain('broken_difficulty_rule');

    const settledBrokenPack = settleRunToMeta(null, dirtyVictoryBase, packWithBrokenRules);
    const brokenNoticeIds = (settledBrokenPack.lastRunUnlocks ?? []).map((n) => n.id);
    expect(brokenNoticeIds).not.toContain('broken_species_rule');
    expect(brokenNoticeIds).not.toContain('broken_relic_rule');
    expect(brokenNoticeIds).not.toContain('broken_difficulty_rule');
    expect(saveMetaProgress(settledBrokenPack, storage, () => 1795922003000, { content: packWithBrokenRules }).ok).toBe(true);
    expect(loadMetaSave(storage, { content: packWithBrokenRules }).status).toBe('ok');

    // 4. Legacy 24-species v1 save lossless v1 -> v2 migration
    const legacy24Roster = CONTENT_PACK.species.slice(0, 24).map((s) => s.id);
    const legacy12Pacted = legacy24Roster.slice(0, 12); // 3 corrode, 3 seal, 3 echo, 3 ember!
    const legacy24Codex = buildCodexFromPacted(
      legacy12Pacted,
      {
        echo_eave: ['affix_sharp_fang'],
        seal_stele: ['affix_stone_shell'],
      },
      24,
    );
    expect(legacy24Codex.totalSpeciesCount).toBe(24);
    expect(legacy24Codex.pactedSpeciesCount).toBe(12);
    expect(legacy24Codex.globalBonusBp).toBe(500);

    storage.setItem(
      META_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: 1,
        savedAt: 1795800000000,
        codex: legacy24Codex,
        unlockedRelicIds: ['relic_night_lantern', 'relic_moss_gourd'],
        bestFloor: 5,
        runsCompleted: 1,
        runsAttempted: 4,
      }),
    );

    const migrated24 = loadMetaSave(storage);
    expect(migrated24.status).toBe('ok');
    if (migrated24.status === 'ok') {
      expect(migrated24.data.schemaVersion).toBe(META_SCHEMA_VERSION);
      expect(migrated24.data.migratedFromVersion).toBe(1);
      expect(migrated24.data.codex.totalSpeciesCount).toBe(24);
      expect(migrated24.data.codex.pactedSpeciesCount).toBe(12);
      expect(migrated24.data.codex.globalBonusBp).toBe(500);
      expect(migrated24.data.codex.entries['seal_stele']?.discoveredAffixes).toEqual([
        'affix_stone_shell',
      ]);
      expect(migrated24.data.unlockedRelicIds).toEqual(['relic_moss_gourd', 'relic_night_lantern']);
      expect(migrated24.data.bestFloor).toBe(5);
      expect(migrated24.data.runsCompleted).toBe(1);
      expect(migrated24.data.runsAttempted).toBe(4);
      // All 4 clan-3 specialists + 2 starting relics (6 & 10) + both difficulties (12 & 1 win) unlocked!
      expect(migrated24.data.unlockedStarterIds).toContain('corrode_rust');
      expect(migrated24.data.unlockedStarterIds).toContain('seal_vermilion');
      expect(migrated24.data.unlockedStarterIds).toContain('echo_well');
      expect(migrated24.data.unlockedStarterIds).toContain('ember_shrine');
      expect(migrated24.data.unlockedStartingRelicIds).toEqual([
        'relic_night_lantern',
        'relic_vermilion_cord',
      ]);
      expect(migrated24.data.unlockedDifficultyIds).toEqual(['standard', 'ashen', 'abyssal']);

      // Re-persisting the migrated 24-species save writes valid v2 that reloads cleanly
      expect(saveMetaProgress(migrated24.data, storage, () => 1795922004000).ok).toBe(true);
      const reloaded24 = loadMetaSave(storage);
      expect(reloaded24.status).toBe('ok');
      if (reloaded24.status === 'ok') {
        expect(reloaded24.data.schemaVersion).toBe(META_SCHEMA_VERSION);
        expect(reloaded24.data.migratedFromVersion).toBeUndefined();
        expect(reloaded24.data.codex.totalSpeciesCount).toBe(24);
        expect(reloaded24.data.codex.pactedSpeciesCount).toBe(12);
      }
    }
  });
});
