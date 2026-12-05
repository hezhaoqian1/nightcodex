import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => null,
      };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = { off: () => {}, once: () => {} };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import {
  buildHubRunLoadout,
  createDefaultMetaProgress,
  loadMetaSave,
  loadRunSave,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  saveMetaProgress,
  saveRunState,
  updateHubSelection,
  type MetaProgress,
  type RunPreRunBaseline,
  type StorageLike,
} from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { updateFloorVisibility } from '../src/sim/dungeon/fov';
import {
  createRun,
  stateHash,
  step,
  type CodexEntry,
  type ContentPack,
  type Direction,
  type Input,
  type Point,
  type RelicDef,
  type RunState,
} from '../src/sim/index';
import type { BaseCampView } from '../src/ui/baseCampView';

function createMemoryStorage(): StorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

function writeTamperedRun(
  storage: StorageLike,
  mutatedState: RunState,
  options?: { readonly content?: ContentPack },
): ReturnType<typeof loadRunSave> {
  const hash = stateHash(mutatedState);
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796600200000,
      stateHash: hash,
      state: mutatedState,
    }),
  );
  return loadRunSave(storage, options);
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

function stepIntoFirstEncounter(run: RunState, pack: ContentPack): RunState {
  const enc = run.dungeon.encounters[0]!;
  const { from, dir } = findAdjacentMoveToTarget(run.dungeon, enc.pos);
  const movedFloor = updateFloorVisibility({
    ...run.dungeon,
    playerPos: from,
    encounters: run.dungeon.encounters.map((e, idx) =>
      idx === 0 ? { ...e, resolved: false, aiState: 'idle' as const } : { ...e, resolved: true },
    ),
  });
  return step({ ...run, dungeon: movedFloor }, { type: 'move', dir }, pack);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('[R59-1][P2] step() handles unknown and malformed runtime Input without throwing TypeError', () => {
  it('returns an action_ignored RunState (saveable & hash-stable) for null, primitive, missing-type, and unknown-type inputs in both explore and battle phases', () => {
    const storage = createMemoryStorage();
    const exploreRun = createRun(59001, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const battleRun = stepIntoFirstEncounter(exploreRun, CONTENT_PACK);
    expect(battleRun.phase).toBe('battle');
    expect(battleRun.battle).not.toBeNull();
    const victoryRun: RunState = {
      ...exploreRun,
      phase: 'victory',
      battle: null,
    };
    const gameoverRun: RunState = {
      ...exploreRun,
      phase: 'gameover',
      battle: null,
      party: {
        ...exploreRun.party,
        members: exploreRun.party.members.map((m) => ({ ...m, hp: 0 })),
      },
    };

    const malformedInputs: readonly unknown[] = [
      null,
      undefined,
      42,
      'move',
      {},
      { type: '' },
      { type: 123 },
      { type: 'bogus_runtime_action', payload: true },
    ];

    for (const baseState of [exploreRun, battleRun, victoryRun, gameoverRun]) {
      for (const badInput of malformedInputs) {
        let next: RunState | undefined;
        expect(
          () => {
            next = step(baseState, badInput as Input, CONTENT_PACK);
          },
          `step() in phase=${baseState.phase} must not throw on ${JSON.stringify(badInput)}`,
        ).not.toThrow();

        expect(next).toBeDefined();
        expect(next!.phase).toBe(baseState.phase);
        expect(next!.tick).toBe(baseState.tick + 1);
        expect(next!.party).toEqual(baseState.party);
        expect(next!.dungeon).toEqual(baseState.dungeon);
        expect(next!.battle).toEqual(baseState.battle);
        expect(next!.lastEvents).toHaveLength(1);
        expect(next!.lastEvents[0]).toMatchObject({
          type: 'action_ignored',
          reason: 'unknown_input',
        });

        // Resumable phases must remain cleanly saveable & reloadable
        if (baseState.phase === 'explore' || baseState.phase === 'battle') {
          expect(saveRunState(next!, storage, () => 1796600201000)).toEqual({ ok: true });
          const reloaded = loadRunSave(storage);
          expect(reloaded.status).toBe('ok');
          if (reloaded.status === 'ok') {
            expect(stateHash(reloaded.data.state)).toBe(stateHash(next!));
          }
        }
      }
    }
  });
});

describe('[R59-2][P2] Full closure of stale meta codex across Base Camp boot, updateHubSelection, & Embark', () => {
  function buildStale72MetaWithLastRun(): MetaProgress {
    const bound12 = CONTENT_PACK.species.slice(0, 12);
    const entries: Record<string, CodexEntry> = {};
    for (const sp of bound12) {
      entries[sp.id] = {
        speciesId: sp.id,
        seenCount: 2,
        pactedCount: 1,
        discoveredAffixes: [],
      };
    }
    const base = createDefaultMetaProgress(CONTENT_PACK);
    return {
      ...base,
      codex: {
        entries,
        pactedSpeciesCount: 12,
        totalSpeciesCount: 72,
        globalBonusBp: 166, // floor(12 * 1000 / 72) = 166 -> 1.7% (stale vs 12/84 = 142 bp -> 1.4%)
      },
      bestFloor: 3,
      runsCompleted: 0,
      runsAttempted: 2,
      lastRunSummary: {
        outcome: 'gameover',
        floorReached: 3,
        maxFloors: 5,
        battlesWon: 5,
        newlyPactedSpeciesIds: [bound12[11]!.id],
        difficultyId: 'standard',
        deathCause: null,
        codexBoundBefore: 11,
        relicsCollected: 2,
      },
    };
  }

  it('updateHubSelection and buildHubRunLoadout normalize stale legacy codex denominators while loadMetaSave preserves legacy storage contract', () => {
    const storage = createMemoryStorage();
    const staleMeta = buildStale72MetaWithLastRun();
    const authoritativeTotal = CONTENT_PACK.species.length;
    const expectedBp = Math.floor((12 * 1000) / authoritativeTotal);
    expect(authoritativeTotal).toBeGreaterThan(72);
    expect(expectedBp).toBe(142);

    expect(saveMetaProgress(staleMeta, storage, () => 1796600210000).ok).toBe(true);

    // 1. Legacy loadMetaSave contract stays untouched (preserves 72/166)
    const loadedLegacy = loadMetaSave(storage);
    expect(loadedLegacy.status).toBe('ok');
    if (loadedLegacy.status !== 'ok') return;
    expect(loadedLegacy.data.codex.totalSpeciesCount).toBe(72);
    expect(loadedLegacy.data.codex.globalBonusBp).toBe(166);

    // 2. updateHubSelection normalizes stale codex denominator & globalBonusBp for CONTENT_PACK
    const updated = updateHubSelection(
      loadedLegacy.data,
      { starterIds: ['echo_eave', 'corrode_moss', 'ember_candle'] },
      CONTENT_PACK,
    );
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.meta.codex.totalSpeciesCount).toBe(authoritativeTotal);
    expect(updated.meta.codex.pactedSpeciesCount).toBe(12);
    expect(updated.meta.codex.globalBonusBp).toBe(expectedBp);

    // 3. buildHubRunLoadout also normalizes stale codex directly
    const loadout = buildHubRunLoadout(loadedLegacy.data, CONTENT_PACK);
    expect(loadout.codex?.totalSpeciesCount).toBe(authoritativeTotal);
    expect(loadout.codex?.globalBonusBp).toBe(expectedBp);
  });

  it('heals stale meta codex immediately on Base Camp boot, display, Hub edits, and Embark in ExploreScene', () => {
    const storage = createMemoryStorage();
    const staleMeta = buildStale72MetaWithLastRun();
    const authoritativeTotal = CONTENT_PACK.species.length;
    const expectedBp = Math.floor((12 * 1000) / authoritativeTotal);
    expect(saveMetaProgress(staleMeta, storage, () => 1796600211000).ok).toBe(true);

    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('window', {
      location: { search: '' },
      addEventListener: () => {},
      removeEventListener: () => {},
    });

    interface BaseCampSceneAccess {
      metaProgress: MetaProgress | null;
      runState: RunState | null;
      openBaseCampOnCreate: boolean;
      baseCampOpen: boolean;
      ensureBaseCampMeta: () => MetaProgress;
      buildCurrentBaseCampView: () => BaseCampView;
      handleBaseCampSelectRelic: (relicId: string | null) => void;
      embarkFromBaseCamp: () => void;
      dispose: () => void;
    }

    const scene = new ExploreScene() as unknown as BaseCampSceneAccess;
    try {
      // 1. Booted directly into Base Camp (meta has lastRunSummary, no active run save)
      expect(scene.openBaseCampOnCreate).toBe(true);
      expect(scene.metaProgress).not.toBeNull();
      expect(scene.metaProgress!.codex.totalSpeciesCount).toBe(authoritativeTotal);
      expect(scene.metaProgress!.codex.globalBonusBp).toBe(expectedBp);

      // 2. Base Camp view shows healed 1.4% (142 bp / 84 species), NOT stale 1.7% (166 bp / 72 species)
      const view = scene.buildCurrentBaseCampView();
      expect(view.codexTotalSpecies).toBe(authoritativeTotal);
      expect(view.codexBoundCount).toBe(12);
      expect(view.globalBonusPct).toBe(1.4);
      expect(view.lastRun?.bonusPctAfter).toBe(1.4);

      // 3. Persisted meta save in localStorage is already healed on Base Camp boot
      const savedAfterBoot = loadMetaSave(storage);
      expect(savedAfterBoot.status).toBe('ok');
      if (savedAfterBoot.status === 'ok') {
        expect(savedAfterBoot.data.codex.totalSpeciesCount).toBe(authoritativeTotal);
        expect(savedAfterBoot.data.codex.globalBonusBp).toBe(expectedBp);
      }

      // 4. Hub edit preserves healed codex both in memory and in localStorage
      scene.baseCampOpen = true;
      scene.handleBaseCampSelectRelic(null);
      expect(scene.metaProgress!.codex.totalSpeciesCount).toBe(authoritativeTotal);
      expect(scene.metaProgress!.codex.globalBonusBp).toBe(expectedBp);
      const savedAfterEdit = loadMetaSave(storage);
      expect(savedAfterEdit.status).toBe('ok');
      if (savedAfterEdit.status === 'ok') {
        expect(savedAfterEdit.data.codex.totalSpeciesCount).toBe(authoritativeTotal);
        expect(savedAfterEdit.data.codex.globalBonusBp).toBe(expectedBp);
      }

      // 5. Clicking Embark creates a fresh run with healed codex denominator & bonusBp
      scene.embarkFromBaseCamp();
      expect(scene.runState).not.toBeNull();
      expect(scene.runState!.codex.totalSpeciesCount).toBe(authoritativeTotal);
      expect(scene.runState!.codex.globalBonusBp).toBe(expectedBp);

      // 6. Defensive guard: even if stale meta is injected directly, ensureBaseCampMeta normalizes it
      scene.metaProgress = staleMeta;
      const ensured = scene.ensureBaseCampMeta();
      expect(ensured.codex.totalSpeciesCount).toBe(authoritativeTotal);
      expect(ensured.codex.globalBonusBp).toBe(expectedBp);
    } finally {
      scene.dispose();
    }
  });
});

describe('[R59-4][P2] saveRunState & loadRunSave validate custom-pack relics via options.content while rejecting unknown relics', () => {
  const customRelicId = 'relic_custom_r59_lantern';
  const customRelic: RelicDef = {
    id: customRelicId,
    name: '青铜夜灯',
    rarity: 'rare',
    category: 'pact',
    synergyTags: ['bond'],
    description: 'Custom test relic for R59-4 validation (+1 vision, +400bp pact)',
    upsideSummary: '视野 +1，结契率 +4%',
    downsideSummary: '无',
    dungeonMod: { visionRadiusDelta: 1 },
    effects: [
      {
        hook: 'on_pact_calc',
        op: { op: 'modify_pact_bp', value: 400 },
        oncePerBattle: true,
      },
    ],
  };

  function buildCustomRelicPack(onlyCustomRelics = false): ContentPack {
    return {
      ...CONTENT_PACK,
      relics: onlyCustomRelics ? [customRelic] : [...CONTENT_PACK.relics, customRelic],
      unlockRules: [
        ...(CONTENT_PACK.unlockRules ?? []),
        {
          id: 'unlock_relic_custom_r59_lantern',
          order: 999,
          title: '青铜夜灯',
          conditionLabel: '默认解锁',
          reward: { kind: 'starting_relic', relicId: customRelicId },
          condition: { kind: 'default' },
        },
      ],
    };
  }

  it('round-trips custom-pack starting relic, custom vision/pact bonus, custom shrine offer, and custom preRunBaseline via options.content, while rejecting stock/forged relics', () => {
    const storage = createMemoryStorage();
    const customPack = buildCustomRelicPack(false);

    // 1. Real createRun with custom starting relic (+1 visionRadius, +400bp pact bonus)
    const run = createRun(59010, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: customPack,
      startingRelicIds: [customRelicId],
      shrineChoiceMode: true,
    });
    expect(run.relics.some((r) => r.id === customRelicId)).toBe(true);
    expect(run.startingRelicIds).toEqual([customRelicId]);
    expect(run.dungeon.visionRadius).toBe(8); // base 7 + customRelic visionRadiusDelta 1

    const baseline: RunPreRunBaseline = {
      bestFloor: 2,
      unlockedRelicIds: [customRelicId],
      unboundStarterIds: [],
    };

    // Save & reload WITH { content: customPack } MUST succeed!
    expect(
      saveRunState(run, storage, () => 1796600220000, {
        content: customPack,
        preRunBaseline: baseline,
      }),
    ).toEqual({ ok: true });
    const loadedExplore = loadRunSave(storage, { content: customPack });
    expect(loadedExplore.status, 'custom starting relic explore run must reload').toBe('ok');
    if (loadedExplore.status === 'ok') {
      expect(stateHash(loadedExplore.data.state)).toBe(stateHash(run));
      expect(loadedExplore.data.preRunBaseline?.unlockedRelicIds).toEqual([customRelicId]);
    }

    // 2. Real battle entry with custom relic (verifies computeExpectedPactBonusBp with customPack!)
    const battleRun = stepIntoFirstEncounter(run, customPack);
    expect(battleRun.phase).toBe('battle');
    expect(battleRun.battle).not.toBeNull();
    expect(battleRun.battle!.pactFactors.breakdown.bonusBp).toBe(400);

    expect(
      saveRunState(battleRun, storage, () => 1796600221000, { content: customPack }),
    ).toEqual({ ok: true });
    const loadedBattle = loadRunSave(storage, { content: customPack });
    expect(loadedBattle.status, 'custom relic battle run (pactBonusBp=400) must reload').toBe('ok');
    if (loadedBattle.status === 'ok') {
      expect(stateHash(loadedBattle.data.state)).toBe(stateHash(battleRun));
    }

    // 3. Real shrine offer & claim of custom relic (single-relic custom pack guarantees shrine offers customRelicId!)
    const singleRelicPack = buildCustomRelicPack(true);
    const shrineRun = createRun(59011, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: singleRelicPack,
      shrineChoiceMode: true,
    });
    const shrine = shrineRun.dungeon.shrines[0]!;
    const { from, dir } = findAdjacentMoveToTarget(shrineRun.dungeon, shrine.pos);
    const stagedForShrine: RunState = {
      ...shrineRun,
      dungeon: updateFloorVisibility({
        ...shrineRun.dungeon,
        playerPos: from,
        encounters: shrineRun.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      }),
    };
    const offeredState = step(stagedForShrine, { type: 'move', dir }, singleRelicPack);
    expect(offeredState.pendingShrineOffer?.relicIds).toEqual([customRelicId]);

    expect(
      saveRunState(offeredState, storage, () => 1796600222000, { content: singleRelicPack }),
    ).toEqual({ ok: true });
    const loadedOffered = loadRunSave(storage, { content: singleRelicPack });
    expect(loadedOffered.status, 'pendingShrineOffer with custom relic must reload').toBe('ok');

    const claimedState = step(
      offeredState,
      { type: 'choose_reward', optionIndex: 0 },
      singleRelicPack,
    );
    expect(claimedState.relics.some((r) => r.id === customRelicId)).toBe(true);
    expect(
      saveRunState(claimedState, storage, () => 1796600223000, { content: singleRelicPack }),
    ).toEqual({ ok: true });
    const loadedClaimed = loadRunSave(storage, { content: singleRelicPack });
    expect(loadedClaimed.status, 'claimed custom shrine relic must reload').toBe('ok');

    // 4. Anti-tamper control A: stock saveRunState/loadRunSave WITHOUT { content: customPack } MUST reject custom relic!
    expect(saveRunState(run, storage, () => 1796600224000).ok).toBe(false);
    expect(
      writeTamperedRun(storage, run).status,
      'custom relic must still be rejected without options.content',
    ).toBe('corrupted');

    // 5. Anti-tamper control B: forged relic ID NOT in customPack.relics MUST still be rejected even WITH { content: customPack }!
    const forgedRelicRun: RunState = {
      ...run,
      relics: [
        ...run.relics,
        {
          id: 'relic_forged_not_in_pack',
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ],
    };
    expect(
      saveRunState(forgedRelicRun, storage, () => 1796600225000, { content: customPack }).ok,
    ).toBe(false);
    expect(
      writeTamperedRun(storage, forgedRelicRun, { content: customPack }).status,
      'forged relic ID not present in customPack must be rejected',
    ).toBe('corrupted');

    // 6. Anti-tamper control C: forged relic ID inside pendingShrineOffer MUST be rejected WITH { content: customPack }!
    const forgedShrineOffer: RunState = {
      ...offeredState,
      pendingShrineOffer: {
        ...offeredState.pendingShrineOffer!,
        relicIds: ['relic_forged_not_in_pack'],
      },
    };
    expect(
      saveRunState(forgedShrineOffer, storage, () => 1796600226000, { content: singleRelicPack })
        .ok,
    ).toBe(false);
    expect(
      writeTamperedRun(storage, forgedShrineOffer, { content: singleRelicPack }).status,
      'forged relic ID in pendingShrineOffer must be rejected',
    ).toBe('corrupted');
  });

  it('[R59-4-R2] round-trips real battleRewardMode custom-pack battle_reward_offered -> battle_reward_claimed saves and rejects forged/unoffered claims', () => {
    const storage = createMemoryStorage();
    const singleRelicPack = buildCustomRelicPack(true);

    const run = createRun(59020, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: singleRelicPack,
      battleRewardMode: true,
    });
    const eliteIdx = run.dungeon.encounters.findIndex((e) => e.tier === 'elite' && !e.resolved);
    expect(eliteIdx).toBeGreaterThanOrEqual(0);
    const eliteEnc = run.dungeon.encounters[eliteIdx]!;
    const { from, dir } = findAdjacentMoveToTarget(run.dungeon, eliteEnc.pos);
    const stagedForElite: RunState = {
      ...run,
      party: {
        ...run.party,
        members: run.party.members.map((m) => ({ ...m, atk: 500, hp: 300, maxHp: 300 })),
      },
      dungeon: updateFloorVisibility({
        ...run.dungeon,
        playerPos: from,
        encounters: run.dungeon.encounters.map((e, idx) =>
          idx === eliteIdx
            ? { ...e, resolved: false, aiState: 'idle' as const }
            : { ...e, resolved: true },
        ),
      }),
    };

    let battleState = step(stagedForElite, { type: 'move', dir }, singleRelicPack);
    expect(battleState.phase).toBe('battle');
    expect(battleState.battle).not.toBeNull();
    // Bring enemies to 1 HP / 0 shield so a single real attack wins the elite fight cleanly
    battleState = {
      ...battleState,
      battle: {
        ...battleState.battle!,
        enemies: battleState.battle!.enemies.map((e) => ({ ...e, hp: 1, shield: 0 })),
      },
    };

    let offeredState = battleState;
    let guard = 0;
    while (offeredState.phase === 'battle' && guard < 10) {
      guard += 1;
      offeredState = step(offeredState, { type: 'use_skill', skillIndex: 0 }, singleRelicPack);
    }
    expect(offeredState.phase).toBe('explore');
    expect(offeredState.pendingBattleReward?.source).toBe('elite');
    expect(offeredState.pendingBattleReward?.relicIds).toEqual([customRelicId]);
    expect(
      offeredState.lastEvents.some(
        (ev) => ev.type === 'battle_reward_offered' && ev.relicIds.includes(customRelicId),
      ),
    ).toBe(true);

    // 1. Offered state round-trips cleanly with { content: singleRelicPack }
    expect(
      saveRunState(offeredState, storage, () => 1796600230000, { content: singleRelicPack }),
    ).toEqual({ ok: true });
    const loadedOffered = loadRunSave(storage, { content: singleRelicPack });
    expect(loadedOffered.status, 'custom-pack battle_reward_offered must reload').toBe('ok');

    // 2. Claiming the offered custom relic produces battle_reward_claimed and MUST round-trip with { content: singleRelicPack }!
    const claimedState = step(
      offeredState,
      { type: 'choose_reward', optionIndex: 0 },
      singleRelicPack,
    );
    expect(claimedState.pendingBattleReward).toBeUndefined();
    expect(claimedState.relics.some((r) => r.id === customRelicId)).toBe(true);
    expect(
      claimedState.lastEvents.some(
        (ev) => ev.type === 'battle_reward_claimed' && ev.relicId === customRelicId,
      ),
    ).toBe(true);

    expect(
      saveRunState(claimedState, storage, () => 1796600231000, { content: singleRelicPack }),
    ).toEqual({ ok: true });
    const loadedClaimed = loadRunSave(storage, { content: singleRelicPack });
    expect(loadedClaimed.status, 'custom-pack battle_reward_claimed must reload').toBe('ok');
    if (loadedClaimed.status === 'ok') {
      expect(stateHash(loadedClaimed.data.state)).toBe(stateHash(claimedState));
    }

    // 3. Anti-tamper A: without options.content, custom-pack battle_reward_claimed MUST be rejected!
    expect(saveRunState(claimedState, storage, () => 1796600232000).ok).toBe(false);
    expect(
      writeTamperedRun(storage, claimedState).status,
      'custom-pack battle_reward_claimed must be rejected without options.content',
    ).toBe('corrupted');

    // 4. Anti-tamper B: forged battle_reward_claimed.relicId not in the offer MUST be rejected even WITH { content: customPack }!
    const customPackWithExtra = buildCustomRelicPack(false);
    const unofferedRelicId = CONTENT_PACK.relics.find((r) => r.id !== customRelicId)!.id;
    const forgedClaim: RunState = {
      ...claimedState,
      relics: [
        {
          id: unofferedRelicId,
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ],
      lastEvents: claimedState.lastEvents.map((ev) =>
        ev.type === 'battle_reward_claimed' ? { ...ev, relicId: unofferedRelicId } : ev,
      ),
    };
    expect(
      saveRunState(forgedClaim, storage, () => 1796600233000, { content: singleRelicPack }).ok,
    ).toBe(false);
    expect(
      writeTamperedRun(storage, forgedClaim, { content: singleRelicPack }).status,
      'forged battle_reward_claimed.relicId outside customPack must be rejected',
    ).toBe('corrupted');
    // Even against a pack containing relic_custom_unoffered_common (2 rare + 1 common => elite 2-choice offer picks only the 2 rare relics),
    // claiming the unoffered common relic MUST be rejected!
    const packWhereOtherIsUnoffered: ContentPack = {
      ...customPackWithExtra,
      relics: [
        customRelic,
        { ...customRelic, id: 'relic_custom_r59_second_rare', rarity: 'rare' },
        { ...customRelic, id: 'relic_custom_unoffered_common', rarity: 'common' },
      ],
    };
    const forgedUnofferedClaim: RunState = {
      ...claimedState,
      relics: [
        {
          id: 'relic_custom_unoffered_common',
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ],
      lastEvents: claimedState.lastEvents.map((ev) =>
        ev.type === 'battle_reward_claimed'
          ? { ...ev, relicId: 'relic_custom_unoffered_common' }
          : ev,
      ),
    };
    expect(
      saveRunState(forgedUnofferedClaim, storage, () => 1796600234000, {
        content: packWhereOtherIsUnoffered,
      }).ok,
    ).toBe(false);
  });
});
