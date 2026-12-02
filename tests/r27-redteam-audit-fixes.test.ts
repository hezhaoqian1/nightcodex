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
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly game = { canvas: { style: { cursor: '' } } };
      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { SANCTUARY_UNLOCK_RULES } from '../src/data/unlocks';
import {
  RUN_STORAGE_KEY,
  createDefaultMetaProgress,
  evaluateMetaProgress,
  loadRunSave,
  saveRunState,
  type MetaProgress,
  type StorageLike,
} from '../src/save/storage';
import { resolveNextSettlementUnlockGoal } from '../src/save/unlockGoals';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  createRun,
  stateHash,
  step,
  type CodexSnapshot,
  type ContentPack,
  type CreatureInstance,
  type RunState,
  type TrapNode,
} from '../src/sim/index';
import { createLiveViewModelSource, projectRunStateToViewModel } from '../src/ui/liveAdapter';

class MemoryStorage implements StorageLike {
  public readonly store = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  public setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
  public removeItem(key: string): void {
    this.store.delete(key);
  }
}

function makeCodex(speciesIds: readonly string[]): CodexSnapshot {
  const entries: Record<
    string,
    {
      readonly speciesId: string;
      readonly seenCount: number;
      readonly pactedCount: number;
      readonly discoveredAffixes: readonly string[];
    }
  > = {};
  for (const id of speciesIds) {
    entries[id] = { speciesId: id, seenCount: 1, pactedCount: 1, discoveredAffixes: [] };
  }
  const total = CONTENT_PACK.species.length;
  const count = Object.keys(entries).length;
  return {
    entries,
    pactedSpeciesCount: count,
    totalSpeciesCount: total,
    globalBonusBp: Math.min(1000, Math.floor((count * 1000) / total)),
  };
}

function makeVeteranCodexAllClans(): CodexSnapshot {
  const byClan = new Map<string, string[]>();
  for (const sp of CONTENT_PACK.species) {
    const arr = byClan.get(sp.clan) ?? [];
    arr.push(sp.id);
    byClan.set(sp.clan, arr);
  }
  const picked: string[] = [];
  for (const ids of byClan.values()) {
    picked.push(...ids);
  }
  return makeCodex(picked);
}

function writeRawSave(storage: MemoryStorage, state: RunState): void {
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: 1,
      savedAt: 1796350000000,
      stateHash: stateHash(state),
      state,
    }),
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('R26/R27 Read-Only RedTeam Audit Fixes (P0 + P1 + P2)', () => {
  it('[R26-Settlement + R27 P0-1] attributes DoT enemy name on real step() gameover where state.battle === null (stateless & stateful liveAdapter)', () => {
    const base = createRun(20261130, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const enc = base.dungeon.encounters.find((e) => !e.resolved)!;
    // Place player orthogonally adjacent to the encounter so stepping bumps into battle cleanly
    const dirs = [
      { dx: 0, dy: -1, dir: 'down' as const },
      { dx: 0, dy: 1, dir: 'up' as const },
      { dx: -1, dy: 0, dir: 'right' as const },
      { dx: 1, dy: 0, dir: 'left' as const },
    ];
    let entered: RunState | null = null;
    for (const d of dirs) {
      const px = enc.pos.x + d.dx;
      const py = enc.pos.y + d.dy;
      const idx = py * base.dungeon.width + px;
      if (
        px >= 0 &&
        py >= 0 &&
        px < base.dungeon.width &&
        py < base.dungeon.height &&
        base.dungeon.tiles[idx] !== 'wall'
      ) {
        const staged: RunState = {
          ...base,
          dungeon: { ...base.dungeon, playerPos: { x: px, y: py } },
        };
        const next = step(staged, { type: 'move', dir: d.dir }, CONTENT_PACK);
        if (next.phase === 'battle' && next.battle !== null) {
          entered = next;
          break;
        }
      }
    }
    expect(entered).not.toBeNull();

    // Sole ally has 4 HP & high DEF (survives 1 enemy's min-1 hit -> 3 HP), then 10-stack corrode DoT kills ally at EOT -> deathCause === 'corrode' with battle === null!
    const liveBattle: RunState = {
      ...entered!,
      party: {
        ...entered!.party,
        members: [
          {
            ...entered!.party.members[0]!,
            hp: 4,
            def: 999,
            shield: 0,
            statuses: [{ id: 'corrode', stacks: 10, duration: 3 }],
          },
        ],
      },
      battle: {
        ...entered!.battle!,
        enemies: [
          {
            ...entered!.battle!.enemies[0]!,
            speciesId: 'corrode_abyss',
            hp: 500,
            maxHp: 500,
            atk: 0,
            spd: 1,
            shield: 20,
          },
        ],
      },
    };

    // Stateful live source observes liveBattle -> gameover transition
    let current = liveBattle;
    const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });
    const battleSnap = source.getSnapshot();
    expect(battleSnap.phase).toBe('battle');

    // Real step(): ally acts, end-of-turn corrode DoT kills sole ally -> gameover with battle: null!
    const afterCorrodeKo = step(
      liveBattle,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterCorrodeKo.phase).toBe('gameover');
    expect(afterCorrodeKo.battle).toBeNull();
    expect(afterCorrodeKo.stats.deathCause).toBe('corrode');

    // 1. Stateful source remembers exact live battle enemy (渊蚀兽)
    current = afterCorrodeKo;
    const statefulSnap = source.getSnapshot();
    expect(statefulSnap.settlement?.deathCauseName).toBe('侵蚀余毒 · 渊蚀兽');

    // 2. Stateless projection falls back to adjacent unresolved EncounterNode on dungeon
    const expectedEncName = CONTENT_PACK.species.find((s) => s.id === enc.speciesId)!.name;
    const statelessVm = projectRunStateToViewModel(afterCorrodeKo, { content: CONTENT_PACK });
    expect(statelessVm.settlement?.deathCauseName).toBe(`侵蚀余毒 · ${expectedEncName}`);
  });

  it('[R26-Settlement P1-1] ignores partial unlockedRelicIds shrine loot and stale cached unlockedStarterIds to stay 100% aligned with evaluateMetaProgress', () => {
    const steleRule = SANCTUARY_UNLOCK_RULES.find((r) => r.id === 'starter_seal_stele');
    const lanternRule = SANCTUARY_UNLOCK_RULES.find((r) => r.id === 'relic_start_night_lantern');
    if (
      !steleRule ||
      steleRule.condition.kind !== 'codex_bound_count' ||
      !lanternRule ||
      lanternRule.condition.kind !== 'codex_bound_count'
    ) {
      throw new Error('Expected codex_bound_count rules for starter_seal_stele and relic_start_night_lantern');
    }
    const steleTarget = steleRule.condition.count;
    const lanternTarget = lanternRule.condition.count;

    // Build a (lanternTarget - 1)-species codex where seal_stele is already unlocked and no locked clan sits at 2/3
    // (1 per clan for 4 bound; echo=3 + corrode=1 + ember=1 for 5 bound)
    const preLanternSpecies =
      lanternTarget - 1 === 4
        ? ['echo_eave', 'corrode_moss', 'ember_candle', 'seal_stele']
        : ['echo_eave', 'corrode_moss', 'ember_candle', 'echo_bamboo', 'echo_string'];
    expect(preLanternSpecies).toHaveLength(lanternTarget - 1);
    const codexBeforeLantern = makeCodex(preLanternSpecies);

    // 1. Partial meta carrying in-run shrine loot unlockedRelicIds must NOT hide locked starting relic 夜巡竹灯
    const partialGoal = resolveNextSettlementUnlockGoal(codexBeforeLantern, CONTENT_PACK, {
      bestFloor: 2,
      runsCompleted: 0,
      unlockedRelicIds: ['relic_night_lantern'],
    });
    expect(partialGoal).not.toBeNull();
    expect(partialGoal?.id).toBe('relic_start_night_lantern');
    expect(partialGoal?.remaining).toBe(1);

    // 2. Stale/tampered cached unlockedStarterIds on MetaProgress must NOT diverge from evaluateMetaProgress
    const codex3 = makeCodex(['echo_eave', 'corrode_moss', 'ember_candle']);
    const staleMeta: MetaProgress = {
      ...createDefaultMetaProgress(CONTENT_PACK),
      codex: codex3,
      bestFloor: 1,
      runsCompleted: 0,
      unlockedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle', 'seal_stele'],
      unlockedRuleIds: ['starter_seal_stele'],
    };
    const evaluated3 = evaluateMetaProgress(staleMeta, CONTENT_PACK);
    expect(evaluated3.unlockedStarterIds).not.toContain('seal_stele');
    const goalFromStale = resolveNextSettlementUnlockGoal(codex3, CONTENT_PACK, staleMeta);
    expect(goalFromStale?.id).toBe('starter_seal_stele');
    expect(goalFromStale?.remaining).toBe(steleTarget - 3);
  });

  it('[R26-Settlement + R27 P1-2] passes career metaProgress into settlement projection so veteran defeats never show unlocked 渊夜试炼 as locked', () => {
    const codex24 = makeVeteranCodexAllClans();
    const baseVeteranMeta: MetaProgress = {
      ...createDefaultMetaProgress(CONTENT_PACK),
      codex: codex24,
      bestFloor: 5,
      runsCompleted: 1,
      runsAttempted: 2,
    };
    const evaluated = evaluateMetaProgress(baseVeteranMeta, CONTENT_PACK);
    expect(evaluated.unlockedDifficultyIds).toContain('abyssal');

    const veteranMeta: MetaProgress = {
      ...baseVeteranMeta,
      unlockedStarterIds: evaluated.unlockedStarterIds,
      unlockedStartingRelicIds: evaluated.unlockedStartingRelicIds,
      unlockedDifficultyIds: evaluated.unlockedDifficultyIds,
      unlockedRuleIds: evaluated.unlockedRuleIds,
    };

    const run = createRun(20261140, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      difficultyId: 'abyssal',
      codex: codex24,
      content: CONTENT_PACK,
    });
    const defeated: RunState = {
      ...run,
      phase: 'gameover',
      floor: 3,
      battle: null,
      stats: { ...run.stats, maxFloorReached: 3, deathFloor: 3, deathCause: 'party_defeated' },
    };

    // Direct projection with career meta
    const directVm = projectRunStateToViewModel(defeated, {
      content: CONTENT_PACK,
      meta: veteranMeta,
    });
    expect(directVm.settlement?.nextMilestoneLabel).not.toContain('渊夜试炼');
    expect(directVm.settlement?.carryoverBullets?.[2]).not.toContain('渊夜试炼');

    // Live source cache invalidates when meta updates from null -> veteranMeta
    let liveMeta: MetaProgress | null = null;
    const source = createLiveViewModelSource(() => defeated, {
      content: CONTENT_PACK,
      getMetaProgress: () => liveMeta,
    });
    const beforeMeta = source.getSnapshot();
    expect(beforeMeta.settlement?.nextMilestoneLabel).toContain('渊夜试炼');

    liveMeta = veteranMeta;
    const afterMeta = source.getSnapshot();
    expect(afterMeta.settlement?.nextMilestoneLabel).not.toContain('渊夜试炼');
    expect(afterMeta.settlement?.carryoverBullets?.[2]).not.toContain('渊夜试炼');
  });

  it('[R26-Settlement P2-1 & P2-2] guards malformed non-string SpeciesDef.name and prevents ExploreScene bullet-1 duplication', () => {
    const badPack: ContentPack = {
      ...CONTENT_PACK,
      species: CONTENT_PACK.species.map((s) =>
        s.id === 'seal_stele' ? { ...s, name: 12345 as unknown as string } : s,
      ),
    };
    const codex3 = makeCodex(['echo_eave', 'corrode_moss', 'ember_candle']);
    expect(() => resolveNextSettlementUnlockGoal(codex3, badPack, null)).not.toThrow();

    const base = createRun(20261141, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: badPack,
    });
    const battleEnemy: CreatureInstance = {
      ...base.party.members[0]!,
      uid: 'e_bad',
      speciesId: 'seal_stele',
    };
    expect(() =>
      projectRunStateToViewModel(
        {
          ...base,
          phase: 'gameover',
          battle: null,
          stats: { ...base.stats, deathCause: 'corrode' },
        },
        { content: badPack, lastBattleEnemies: [battleEnemy] },
      ),
    ).not.toThrow();

    // Verify ExploreScene.readSnapshot does not duplicate nextUnlockGoal.label into bullet 1 when runBonusDeltaLabel is null
    const scene = Object.create(ExploreScene.prototype) as Record<string, unknown>;
    const codex3Run: RunState = {
      ...base,
      phase: 'gameover',
      codex: codex3,
      battle: null,
      stats: { ...base.stats, newlyPactedSpeciesIds: ['echo_bamboo'] },
    };
    const rawVm = projectRunStateToViewModel(codex3Run, { content: CONTENT_PACK });
    scene.isPreview = false;
    scene.runState = codex3Run;
    scene.metaProgress = null;
    scene.saveNotice = null;
    scene.saveWriteFailed = false;
    scene.persistRun = false;
    scene.persistMeta = false;
    scene.hasSavedProgress = false;
    scene.lastRunPrevCodexCount = 3; // forces syncedPrev (3) !== settlement.previousCodexBoundCount (2) AND delta === 0!
    scene.lastRunRelicsCollected = 0;
    scene.relicToast = null;
    scene.battleEntrance = { isActive: () => false, isInputLocked: () => false };
    scene.vmSource = { getSnapshot: () => rawVm };
    const steleRule = SANCTUARY_UNLOCK_RULES.find((r) => r.id === 'starter_seal_stele');
    const expectedRemaining = Math.max(
      0,
      (steleRule?.condition.kind === 'codex_bound_count' ? steleRule.condition.count : 5) - 3,
    );
    const expectedSteleGoalLabel = `距解锁新首发「碑印兽」还差 ${expectedRemaining} 种入谱`;
    const patched = (scene.readSnapshot as () => typeof rawVm).call(scene);
    const b1 = patched.settlement?.carryoverBullets?.[1] ?? '';
    const b2 = patched.settlement?.carryoverBullets?.[2] ?? '';
    expect(b2).toContain(expectedSteleGoalLabel);
    expect(b1).not.toContain(expectedSteleGoalLabel);
  });

  it('[R26-Trap P0] accepts legitimate save when chasing boss stands on an active trap with a trap-free cardinal neighbor, and rejects boxed-in forged boss', () => {
    const run = createRun(17, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      trapMode: true,
      vaultMode: true,
      sanctuaryMode: true,
      content: CONTENT_PACK,
    });
    // Build a realistic F3 boss floor with trapMode: true
    let state = run;
    for (let f = 1; f < 3; f += 1) {
      const staged: RunState = {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: state.dungeon.stairsPos,
          stairsUnlocked: true,
        },
      };
      state = step(staged, { type: 'interact' }, CONTENT_PACK);
    }
    expect(state.floor).toBe(3);
    const boss = state.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved)!;
    const trap = state.dungeon.traps!.find((t) => !t.triggered && !t.disarmed)!;
    expect(boss).toBeDefined();
    expect(trap).toBeDefined();

    // 1. Legitimate chasing boss standing on an active trap tile (has trap-free neighbor) -> MUST load OK!
    const chasingBossOnTrap: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        encounters: state.dungeon.encounters.map((e) =>
          e.id === boss.id ? { ...e, aiState: 'chasing' as const, pos: trap.pos } : e,
        ),
      },
    };
    const storage1 = new MemoryStorage();
    expect(saveRunState(chasingBossOnTrap, storage1).ok).toBe(true);
    expect(loadRunSave(storage1).status).toBe('ok');

    // 2. Forged chasing boss on active trap surrounded by active traps on all walkable cardinal neighbors -> MUST be rejected!
    const { width, height, tiles } = state.dungeon;
    const extraTraps: TrapNode[] = [...state.dungeon.traps!];
    const cardinals = [
      { x: trap.pos.x, y: trap.pos.y - 1 },
      { x: trap.pos.x + 1, y: trap.pos.y },
      { x: trap.pos.x, y: trap.pos.y + 1 },
      { x: trap.pos.x - 1, y: trap.pos.y },
    ];
    let idxCounter = 0;
    for (const c of cardinals) {
      if (
        c.x >= 0 &&
        c.y >= 0 &&
        c.x < width &&
        c.y < height &&
        tiles[c.y * width + c.x] !== 'wall' &&
        !extraTraps.some((t) => t.pos.x === c.x && t.pos.y === c.y)
      ) {
        idxCounter += 1;
        extraTraps.push({
          id: `forged_seal_boss_${idxCounter}`,
          pos: c,
          kind: 'spike_plate',
          triggered: false,
          disarmed: false,
          visible: true,
        });
      }
    }
    const boxedBoss: RunState = {
      ...chasingBossOnTrap,
      dungeon: {
        ...chasingBossOnTrap.dungeon,
        traps: extraTraps,
      },
    };
    const storage2 = new MemoryStorage();
    writeRawSave(storage2, boxedBoss);
    expect(loadRunSave(storage2)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
  });

  it('[R26-Trap P2-1 & P2-2] rejects tampered saves sealing off a normal room with active traps and rejects disarmed/null-actor trap_triggered events', () => {
    const run = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      trapMode: true,
      content: CONTENT_PACK,
    });
    const { width, height, tiles, rooms, playerPos } = run.dungeon;
    const trap0 = run.dungeon.traps![0]!;

    // 1. P2-2a: trap_triggered with matchedTrap.disarmed === true -> rejected!
    const disarmedTrigger: RunState = {
      ...run,
      dungeon: {
        ...run.dungeon,
        playerPos: trap0.pos,
        traps: run.dungeon.traps!.map((t) =>
          t.id === trap0.id ? { ...t, triggered: true, disarmed: true } : t,
        ),
      },
      lastEvents: [
        {
          type: 'trap_triggered',
          trapId: trap0.id,
          kind: trap0.kind,
          pos: trap0.pos,
          actorUid: run.party.members[0]!.uid,
          damage: 0,
          chargeGained: 0,
          hostilityDelta: 0,
        },
      ],
    };
    const s1 = new MemoryStorage();
    writeRawSave(s1, disarmedTrigger);
    expect(loadRunSave(s1)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // 2. P2-2b: trap_triggered with actorUid === null in resumable explore phase -> rejected!
    const nullActorTrigger: RunState = {
      ...run,
      dungeon: {
        ...run.dungeon,
        playerPos: trap0.pos,
        traps: run.dungeon.traps!.map((t) =>
          t.id === trap0.id ? { ...t, triggered: true, disarmed: false } : t,
        ),
      },
      lastEvents: [
        {
          type: 'trap_triggered',
          trapId: trap0.id,
          kind: trap0.kind,
          pos: trap0.pos,
          actorUid: null,
          damage: 0,
          chargeGained: 0,
          hostilityDelta: 0,
        },
      ],
    };
    const s2 = new MemoryStorage();
    writeRawSave(s2, nullActorTrigger);
    expect(loadRunSave(s2)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // 3. P2-1: Sealing off a normal room behind active traps -> rejected!
    const normalRoom = rooms.find(
      (r) =>
        r.kind === 'normal' &&
        !(
          playerPos.x >= r.x &&
          playerPos.x < r.x + r.width &&
          playerPos.y >= r.y &&
          playerPos.y < r.y + r.height
        ),
    )!;
    expect(normalRoom).toBeDefined();
    // Find all corridor/non-room walkable border tiles immediately outside normalRoom
    const doorwayTiles: { x: number; y: number }[] = [];
    for (let ry = normalRoom.y - 1; ry <= normalRoom.y + normalRoom.height; ry += 1) {
      for (let rx = normalRoom.x - 1; rx <= normalRoom.x + normalRoom.width; rx += 1) {
        const inside =
          rx >= normalRoom.x &&
          rx < normalRoom.x + normalRoom.width &&
          ry >= normalRoom.y &&
          ry < normalRoom.y + normalRoom.height;
        if (inside || rx < 0 || ry < 0 || rx >= width || ry >= height) continue;
        // Must be orthogonally adjacent to an interior walkable tile of normalRoom
        const adj = [
          [rx - 1, ry],
          [rx + 1, ry],
          [rx, ry - 1],
          [rx, ry + 1],
        ].some(
          ([ax, ay]) =>
            ax! >= normalRoom.x &&
            ax! < normalRoom.x + normalRoom.width &&
            ay! >= normalRoom.y &&
            ay! < normalRoom.y + normalRoom.height &&
            tiles[ay! * width + ax!] !== 'wall',
        );
        if (adj && tiles[ry * width + rx] !== 'wall') {
          doorwayTiles.push({ x: rx, y: ry });
        }
      }
    }
    expect(doorwayTiles.length).toBeGreaterThan(0);
    expect(doorwayTiles.length).toBeLessThanOrEqual(12);
    const sealedRoomTraps: TrapNode[] = doorwayTiles.map((pos, idx) => ({
      id: `seal_normal_room_${idx}`,
      pos,
      kind: 'spike_plate',
      triggered: false,
      disarmed: false,
      visible: true,
    }));
    const sealedState: RunState = {
      ...run,
      dungeon: {
        ...run.dungeon,
        traps: sealedRoomTraps,
      },
    };
    const s3 = new MemoryStorage();
    writeRawSave(s3, sealedState);
    expect(loadRunSave(s3)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
  });
});
