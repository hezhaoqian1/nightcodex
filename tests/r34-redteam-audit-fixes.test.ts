/**
 * RedTeam R34 strict quality retrospective regression suite (RED -> GREEN).
 *
 * Covers all 3 `mon-core` findings from RedTeam R34 auditor (`37459ff6`):
 * - [R34-1][P1]: Veteran & full-collection `MetaProgress` (60 species x 10..96 affixes,
 *   96 relics, 10 chronicle entries) passes `saveMetaProgress`/`loadMetaSave` and MUST
 *   also export & import losslessly via `NC1-` backup codes without hitting a premature
 *   32 KiB `oversized` ceiling.
 * - [R34-2][P2]: `isValidHubLastRunSummary` & `settleRunToMeta` reject/sanitize empty,
 *   whitespace-only, padded, and prototype-chain (`__proto__`/`constructor`/`prototype`)
 *   `deathCause` values consistently with `storage.ts`.
 * - [R34-3][P2]: `buildChronicleEntryFromRunState` & `settleRunToMeta` attribute real
 *   simulator `gameover` (`battle === null`) `finalFoeSpeciesId` to `stats.deathCause`
 *   (or the adjacent unresolved encounter for status-DoT deaths) instead of misattributing
 *   non-boss Floor-1 defeats to the unencountered floor boss.
 */

import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { createRun, step, type RunState } from '../src/sim/index';
import {
  buildChronicleEntryFromRunState,
  MAX_CHRONICLE_ENTRIES,
  type RunChronicleEntry,
} from '../src/save/chronicleCore';
import {
  createDefaultMetaProgress,
  evaluateMetaProgress,
  settleRunToMeta,
  type MetaProgress,
} from '../src/save/progression';
import {
  exportMetaBackupCode,
  importMetaBackupCode,
  isValidHubLastRunSummary,
  isValidMetaProgress,
  MAX_BACKUP_CODE_CHARS,
} from '../src/save/chronicle';
import {
  loadMetaSave,
  saveMetaProgress,
  type StorageLike,
} from '../src/save/storage';

class MemoryStorage implements StorageLike {
  private readonly store = new Map<string, string>();
  getItem(key: string): string | null {
    return this.store.has(key) ? (this.store.get(key) ?? null) : null;
  }
  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
}

function buildFullOrVeteranMeta(affixesPerSpecies: number, relicCount: number): MetaProgress {
  const base = createDefaultMetaProgress(CONTENT_PACK);
  const allSpeciesIds = CONTENT_PACK.species.map((sp) => sp.id);
  const allAffixIds = CONTENT_PACK.affixes.slice(0, affixesPerSpecies).map((a) => a.id);
  const allRelicIds = CONTENT_PACK.relics.slice(0, relicCount).map((r) => r.id);

  const entries: Record<string, {
    readonly speciesId: string;
    readonly seenCount: number;
    readonly pactedCount: number;
    readonly discoveredAffixes: readonly string[];
  }> = {};

  for (const spId of allSpeciesIds) {
    entries[spId] = {
      speciesId: spId,
      seenCount: 12,
      pactedCount: 4,
      discoveredAffixes: [...allAffixIds],
    };
  }

  const chronicle: RunChronicleEntry[] = Array.from({ length: MAX_CHRONICLE_ENTRIES }, (_, idx) => ({
    runNumber: 50 - idx,
    seed: 10000 + idx,
    difficulty: 'standard',
    outcome: idx % 2 === 0 ? 'victory' : 'defeat',
    maxFloor: 5,
    turns: 140 + idx,
    defeatedCount: 14,
    bondedCount: 3,
    partySpeciesIds: ['seal_vermilion', 'echo_eave', 'corrode_moss'],
    relicIds: allRelicIds.slice(0, 8),
    finalFoeSpeciesId: 'corrode_abyss',
    recordedOrder: 50 - idx,
  }));

  const draft: MetaProgress = {
    ...base,
    runsAttempted: 50,
    runsCompleted: 25,
    bestFloor: 5,
    codex: {
      totalSpeciesCount: allSpeciesIds.length,
      pactedSpeciesCount: allSpeciesIds.length,
      globalBonusBp: 1000,
      entries,
    },
    unlockedRelicIds: allRelicIds,
    chronicle,
    difficultyRecords: {
      standard: {
        runs: 50,
        victories: 25,
        currentStreak: 1,
        bestStreak: 6,
        bestFloor: 5,
        fastestVictoryTurns: 140,
      },
    },
  };
  const evaluated = evaluateMetaProgress(draft, CONTENT_PACK);
  return {
    ...draft,
    unlockedStarterIds: evaluated.unlockedStarterIds,
    unlockedStartingRelicIds: evaluated.unlockedStartingRelicIds,
    unlockedDifficultyIds: evaluated.unlockedDifficultyIds,
    unlockedRuleIds: evaluated.unlockedRuleIds,
    selectedDifficultyId: 'standard',
  };
}

function makeNonBossGameoverRun(seed: number, deathCause: string | null): {
  readonly run: RunState;
  readonly nonBossSpeciesId: string;
  readonly bossSpeciesId: string;
} {
  let state = createRun(seed, {
    starterParty: [
      { speciesId: 'seal_vermilion' },
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
    ],
    content: CONTENT_PACK,
    shrineChoiceMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    trapMode: true,
    floorThemeMode: true,
    dedupeFloorEncounters: true,
    battleRewardMode: true,
  });
  for (let floor = 1; floor < 3; floor += 1) {
    state = {
      ...state,
      dungeon: {
        ...state.dungeon,
        stairsUnlocked: true,
        playerPos: state.dungeon.stairsPos,
        encounters: state.dungeon.encounters.map((enc) => ({ ...enc, resolved: true })),
      },
    };
    state = step(state, { type: 'descend' }, CONTENT_PACK);
  }

  const bossEnc = state.dungeon.encounters.find((enc) => enc.tier === 'boss');
  const nonBossEnc = state.dungeon.encounters.find(
    (enc) => enc.tier !== 'boss' && enc.speciesId !== bossEnc?.speciesId,
  );
  if (!bossEnc || !nonBossEnc) {
    throw new Error('Expected both boss and distinct non-boss encounter on Floor 3');
  }

  const run: RunState = {
    ...state,
    tick: 42,
    phase: 'gameover',
    battle: null,
    dungeon: {
      ...state.dungeon,
      playerPos: { x: nonBossEnc.pos.x, y: nonBossEnc.pos.y },
    },
    stats: {
      ...state.stats,
      stepsTaken: 24,
      battlesWon: 1,
      deathFloor: 3,
      deathCause,
    },
  };

  return {
    run,
    nonBossSpeciesId: nonBossEnc.speciesId,
    bossSpeciesId: bossEnc.speciesId,
  };
}

describe('RedTeam R34 strict quality retrospective fixes', () => {
  it('[R34-1][P1] exports & roundtrips veteran (60x10) and full-collection (60x96) MetaProgress via NC1 backup codes', () => {
    const cases: readonly { label: string; affixes: number; relics: number }[] = [
      { label: 'veteran 60x10 + 80 relics', affixes: 10, relics: 80 },
      {
        label: 'full collection 60x96 + 96 relics',
        affixes: CONTENT_PACK.affixes.length,
        relics: CONTENT_PACK.relics.length,
      },
    ];

    for (const tc of cases) {
      const storage = new MemoryStorage();
      const meta = buildFullOrVeteranMeta(tc.affixes, tc.relics);
      expect(isValidMetaProgress(meta, { content: CONTENT_PACK }), tc.label).toBe(true);

      const saved = saveMetaProgress(meta, storage, () => 1_700_000_000_000, {
        content: CONTENT_PACK,
      });
      expect(saved.ok, `${tc.label}: saveMetaProgress`).toBe(true);
      const loaded = loadMetaSave(storage, { content: CONTENT_PACK });
      expect(loaded.status, `${tc.label}: loadMetaSave`).toBe('ok');

      const exported = exportMetaBackupCode(meta, { content: CONTENT_PACK });
      expect(exported.ok, `${tc.label}: exportMetaBackupCode`).toBe(true);
      if (!exported.ok) {
        continue;
      }
      expect(exported.code.length, `${tc.label}: within MAX_BACKUP_CODE_CHARS`).toBeLessThanOrEqual(
        MAX_BACKUP_CODE_CHARS,
      );

      const imported = importMetaBackupCode(exported.code, undefined, {
        content: CONTENT_PACK,
        mode: 'replace',
      });
      expect(imported.ok, `${tc.label}: importMetaBackupCode`).toBe(true);
      if (imported.ok) {
        expect(imported.meta.codex.pactedSpeciesCount).toBe(CONTENT_PACK.species.length);
        expect(imported.meta.unlockedRelicIds.length).toBe(tc.relics);
        expect(imported.meta.chronicle?.length).toBe(MAX_CHRONICLE_ENTRIES);
      }
    }
  });

  it('[R34-2][P2] rejects empty, whitespace, padded, and prototype-chain deathCause in HubLastRunSummary and sanitizes in settleRunToMeta', () => {
    const validSummary = {
      outcome: 'gameover' as const,
      floorReached: 2,
      maxFloors: 5,
      newlyPactedSpeciesIds: [],
      battlesWon: 3,
      difficultyId: 'standard',
      deathCause: 'corrode_rust',
      relicsCollected: 1,
      codexBoundBefore: 3,
    };
    expect(isValidHubLastRunSummary(validSummary)).toBe(true);

    const badCauses = ['', '   ', ' corrode_rust ', '__proto__', 'constructor', 'prototype'];
    for (const badCause of badCauses) {
      expect(
        isValidHubLastRunSummary({ ...validSummary, deathCause: badCause }),
        `isValidHubLastRunSummary must reject ${JSON.stringify(badCause)}`,
      ).toBe(false);

      const { run } = makeNonBossGameoverRun(701, badCause);
      const settled = settleRunToMeta(null, run, CONTENT_PACK);
      expect(
        isValidMetaProgress(settled, { content: CONTENT_PACK }),
        `settleRunToMeta must yield valid MetaProgress for ${JSON.stringify(badCause)}`,
      ).toBe(true);
      if (badCause.trim() === 'corrode_rust') {
        expect(settled.lastRunSummary?.deathCause).toBe('corrode_rust');
      } else {
        expect(settled.lastRunSummary?.deathCause).toBeNull();
      }
    }

    // Tampered MetaProgress carrying empty or prototype-key deathCause must also fail full validation & export.
    const baseValid = settleRunToMeta(null, makeNonBossGameoverRun(704, 'corrode_rust').run, CONTENT_PACK);
    for (const forgedCause of ['', '__proto__', 'constructor', 'prototype']) {
      const forgedMeta: MetaProgress = {
        ...baseValid,
        lastRunSummary: {
          ...baseValid.lastRunSummary!,
          deathCause: forgedCause,
        },
      };
      expect(isValidMetaProgress(forgedMeta, { content: CONTENT_PACK }), forgedCause).toBe(false);
      expect(exportMetaBackupCode(forgedMeta, { content: CONTENT_PACK }), forgedCause).toEqual({
        ok: false,
        reason: 'invalid_meta',
      });
    }
  });

  it('[R34-3][P2] attributes real gameover chronicle finalFoeSpeciesId to stats.deathCause (or adjacent encounter on status DoT) instead of unencountered floor boss', () => {
    const { run: directKillRun, nonBossSpeciesId, bossSpeciesId } = makeNonBossGameoverRun(
      702,
      'corrode_rust',
    );
    expect(nonBossSpeciesId).not.toBe(bossSpeciesId);
    const killerId = nonBossSpeciesId;
    const directKillExact: RunState = {
      ...directKillRun,
      stats: { ...directKillRun.stats, deathCause: killerId },
    };

    const directEntry = buildChronicleEntryFromRunState(directKillExact, {
      runNumber: 1,
      difficulty: 'standard',
      floorReached: 1,
    });
    expect(directEntry.finalFoeSpeciesId).toBe(killerId);
    expect(directEntry.finalFoeSpeciesId).not.toBe(bossSpeciesId);

    const settledDirect = settleRunToMeta(null, directKillExact, CONTENT_PACK);
    expect(settledDirect.chronicle?.[0]?.finalFoeSpeciesId).toBe(killerId);

    // Status-DoT death (deathCause='corrode') at non-boss encounter tile should resolve to that
    // adjacent unresolved encounter rather than blaming the distant Floor-1 boss.
    const { run: statusDotRun, nonBossSpeciesId: dotFoeId } = makeNonBossGameoverRun(
      703,
      'corrode',
    );
    const dotEntry = buildChronicleEntryFromRunState(statusDotRun, {
      runNumber: 2,
      difficulty: 'standard',
      floorReached: 1,
    });
    expect(dotEntry.finalFoeSpeciesId).toBe(dotFoeId);

    // Real Boss battle gameover (with 49a0520 Boss deathCause attribution) still attributes to Boss lead.
    let f3 = createRun(5, {
      starterParty: [
        { speciesId: 'seal_vermilion' },
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
      ],
      content: CONTENT_PACK,
      shrineChoiceMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      trapMode: true,
      floorThemeMode: true,
      dedupeFloorEncounters: true,
      battleRewardMode: true,
    });
    for (let floor = 1; floor < 3; floor += 1) {
      f3 = {
        ...f3,
        dungeon: {
          ...f3.dungeon,
          stairsUnlocked: true,
          playerPos: f3.dungeon.stairsPos,
          encounters: f3.dungeon.encounters.map((enc) => ({ ...enc, resolved: true })),
        },
      };
      f3 = step(f3, { type: 'descend' }, CONTENT_PACK);
    }
    const f3Boss = f3.dungeon.encounters.find((enc) => enc.tier === 'boss')!;
    const f3BossGameover: RunState = {
      ...f3,
      phase: 'gameover',
      battle: null,
      stats: { ...f3.stats, deathFloor: 3, deathCause: f3Boss.speciesId },
    };
    const f3Settled = settleRunToMeta(null, f3BossGameover, CONTENT_PACK);
    expect(f3Settled.chronicle?.[0]?.finalFoeSpeciesId).toBe(f3Boss.speciesId);

    // [R34-R2] Malformed null playerPos / null encounter slots must never throw TypeError,
    // and non-species simulator cause `'boss_ultimate'` must be skipped even without knownSpeciesIds.
    const malformedNullPos = {
      ...statusDotRun,
      dungeon: {
        ...statusDotRun.dungeon,
        playerPos: null,
        encounters: [null, ...statusDotRun.dungeon.encounters],
      },
    } as unknown as RunState;
    expect(() => settleRunToMeta(null, malformedNullPos, CONTENT_PACK)).not.toThrow();
    const bossUltimateRun: RunState = {
      ...directKillRun,
      stats: { ...directKillRun.stats, deathCause: 'boss_ultimate' },
    };
    const bossUltimateEntry = buildChronicleEntryFromRunState(bossUltimateRun, {
      runNumber: 3,
      difficulty: 'standard',
      floorReached: 3,
    });
    expect(bossUltimateEntry.finalFoeSpeciesId).not.toBe('boss_ultimate');
    expect(bossUltimateEntry.finalFoeSpeciesId).toBe(nonBossSpeciesId);
  });
});
