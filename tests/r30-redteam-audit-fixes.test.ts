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
  type ContentPack,
  type Input,
  type RunState,
  type SimEvent,
} from '../src/sim/index';

class MemoryStorage implements StorageLike {
  private readonly map = new Map<string, string>();

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }
}

function writeTamperedRun(state: unknown): ReturnType<typeof loadRunSave> {
  const storage = new MemoryStorage();
  const payload = {
    schemaVersion: SAVE_SCHEMA_VERSION,
    savedAt: 1_700_000_000_000,
    stateHash: stateHash(state as RunState),
    state,
  };
  storage.setItem(RUN_STORAGE_KEY, JSON.stringify(payload));
  return loadRunSave(storage);
}

function createBaseRun(seed = 20260409, overrides: Partial<Parameters<typeof createRun>[1]> = {}): RunState {
  return createRun(seed, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'seal_stele' }],
    maxFloors: 5,
    content: CONTENT_PACK,
    ...overrides,
  });
}

function stepOntoTile(
  state: RunState,
  target: { readonly x: number; readonly y: number },
  content: ContentPack = CONTENT_PACK,
): RunState {
  const { width, height, tiles } = state.dungeon;
  const dirs = [
    { dir: 'up' as const, dx: 0, dy: -1 },
    { dir: 'down' as const, dx: 0, dy: 1 },
    { dir: 'left' as const, dx: -1, dy: 0 },
    { dir: 'right' as const, dx: 1, dy: 0 },
  ];
  for (const { dir, dx, dy } of dirs) {
    const nx = target.x - dx;
    const ny = target.y - dy;
    if (nx < 0 || ny < 0 || nx >= width || ny >= height) {
      continue;
    }
    if (tiles[ny * width + nx] === 'wall') {
      continue;
    }
    const positioned: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: nx, y: ny },
      },
    };
    return step(positioned, { type: 'move', dir }, content);
  }
  throw new Error(`No walkable neighbor for (${target.x},${target.y})`);
}

function enterFirstBattle(state: RunState, content: ContentPack = CONTENT_PACK): RunState {
  const enc = state.dungeon.encounters.find((e) => !e.resolved);
  if (enc === undefined) {
    throw new Error('No unresolved encounter on floor');
  }
  const entered = stepOntoTile(state, enc.pos, content);
  if (entered.phase !== 'battle' || entered.battle === null) {
    throw new Error(`Expected battle phase, got ${entered.phase}`);
  }
  return entered;
}

describe('RedTeam R30 Cross-Commit Quality Audit Fixes (CORE-1..CORE-4)', () => {
  it('[CORE-1] enforces 100% ContentPack array-order invariance across encounters, relics, and affixes', () => {
    const reversedAll: ContentPack = {
      ...CONTENT_PACK,
      encounters: [...CONTENT_PACK.encounters].reverse(),
      relics: [...CONTENT_PACK.relics].reverse(),
      affixes: [...CONTENT_PACK.affixes].reverse(),
    };

    for (let seed = 20260409; seed < 20260417; seed += 1) {
      const loadoutBase = {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
        maxFloors: 5,
        rollStarterAffixes: true,
        shrineChoiceMode: true,
        sanctuaryMode: true,
        vaultMode: true,
        trapMode: true,
        floorThemeMode: true,
        battleRewardMode: true,
      } as const;

      const runA = createRun(seed, { ...loadoutBase, content: CONTENT_PACK });
      const runB = createRun(seed, { ...loadoutBase, content: reversedAll });

      expect(runA.party.members[0]?.affixes).toEqual(runB.party.members[0]?.affixes);
      expect(runA.party.members[1]?.affixes).toEqual(runB.party.members[1]?.affixes);
      expect(runA.dungeon.encounters.map((e) => `${e.tier}:${e.speciesId}`)).toEqual(
        runB.dungeon.encounters.map((e) => `${e.tier}:${e.speciesId}`),
      );
      expect(stateHash(runA)).toBe(stateHash(runB));

      // Shrine choice offer sampling must be invariant to content.relics order
      const shrineA = runA.dungeon.shrines[0];
      const shrineB = runB.dungeon.shrines[0];
      if (shrineA !== undefined && shrineB !== undefined) {
        const offeredA = step(
          { ...runA, dungeon: { ...runA.dungeon, playerPos: shrineA.pos } },
          { type: 'interact' },
          CONTENT_PACK,
        );
        const offeredB = step(
          { ...runB, dungeon: { ...runB.dungeon, playerPos: shrineB.pos } },
          { type: 'interact' },
          reversedAll,
        );
        expect(offeredA.pendingShrineOffer).toEqual(offeredB.pendingShrineOffer);
        expect(stateHash(offeredA)).toBe(stateHash(offeredB));
      }

      // Vault skim & plunder relic candidate selection must be invariant to content.relics order
      const vaultA = runA.dungeon.vaults?.[0];
      const vaultB = runB.dungeon.vaults?.[0];
      if (vaultA !== undefined && vaultB !== undefined) {
        for (const choice of ['skim', 'plunder'] as const) {
          const enteredA = step(
            { ...runA, dungeon: { ...runA.dungeon, playerPos: vaultA.pos } },
            { type: 'interact' },
            CONTENT_PACK,
          );
          const enteredB = step(
            { ...runB, dungeon: { ...runB.dungeon, playerPos: vaultB.pos } },
            { type: 'interact' },
            reversedAll,
          );
          const resolvedA = step(enteredA, { type: 'choose_vault', choice }, CONTENT_PACK);
          const resolvedB = step(enteredB, { type: 'choose_vault', choice }, reversedAll);
          expect(resolvedA.relics.map((r) => r.id)).toEqual(resolvedB.relics.map((r) => r.id));
          expect(stateHash(resolvedA)).toBe(stateHash(resolvedB));
        }
      }
    }

    // Fallback partner resolution (no explicit partnerSpeciesId) must also be order-invariant
    const noExplicitPartnerEncounters = CONTENT_PACK.encounters
      .filter((e) => e.floorMin === 1 && e.tier === 'common')
      .slice(0, 8)
      .map(({ partnerSpeciesId: _p, enemySlots: _s, ...rest }) => rest);
    const packPartnerA: ContentPack = { ...CONTENT_PACK, encounters: noExplicitPartnerEncounters };
    const packPartnerB: ContentPack = {
      ...CONTENT_PACK,
      encounters: [...noExplicitPartnerEncounters].reverse(),
    };
    const rPA = enterFirstBattle(
      createRun(30301, { starterParty: [{ speciesId: 'echo_eave' }], content: packPartnerA }),
      packPartnerA,
    );
    const rPB = enterFirstBattle(
      createRun(30301, { starterParty: [{ speciesId: 'echo_eave' }], content: packPartnerB }),
      packPartnerB,
    );
    expect(rPA.battle?.enemies.map((e) => e.speciesId)).toEqual(
      rPB.battle?.enemies.map((e) => e.speciesId),
    );
    expect(stateHash(rPA)).toBe(stateHash(rPB));

    // Duplicate species IDs with conflicting rarities must be order-invariant on boss floors
    const baseSp = CONTENT_PACK.species[0]!;
    const spRareAlt = { ...baseSp, id: 'sp_rare_alt', rarity: 'rare' as const };
    const spDupCommon = { ...baseSp, id: 'sp_dup', rarity: 'common' as const };
    const spDupBoss = { ...baseSp, id: ' sp_dup ', rarity: 'boss' as const };
    const dupBossEncounters = [
      { floorMin: 1, floorMax: 5, speciesId: baseSp.id, weight: 10, tier: 'common' as const },
      { floorMin: 3, floorMax: 3, speciesId: 'sp_dup', weight: 10, tier: 'boss' as const },
      { floorMin: 3, floorMax: 3, speciesId: 'sp_rare_alt', weight: 10, tier: 'boss' as const },
    ];
    const packDup1: ContentPack = {
      ...CONTENT_PACK,
      species: [spDupCommon, spDupBoss, spRareAlt, baseSp],
      encounters: dupBossEncounters,
    };
    const packDup2: ContentPack = {
      ...CONTENT_PACK,
      species: [spDupBoss, spDupCommon, spRareAlt, baseSp],
      encounters: [...dupBossEncounters].reverse(),
    };
    const descendToFloor3 = (pack: ContentPack): RunState => {
      let s = createRun(12345, {
        starterParty: [{ speciesId: baseSp.id }],
        maxFloors: 5,
        content: pack,
      });
      for (let f = 1; f < 3; f += 1) {
        s = step(
          { ...s, dungeon: { ...s.dungeon, stairsUnlocked: true, playerPos: s.dungeon.stairsPos } },
          { type: 'descend' },
          pack,
        );
      }
      return s;
    };
    const dupF3A = descendToFloor3(packDup1);
    const dupF3B = descendToFloor3(packDup2);
    const bossA = dupF3A.dungeon.encounters.find((e) => e.tier === 'boss')?.speciesId;
    const bossB = dupF3B.dungeon.encounters.find((e) => e.tier === 'boss')?.speciesId;
    expect(bossA).toBe('sp_dup');
    expect(bossB).toBe('sp_dup');
    expect(stateHash(dupF3A)).toBe(stateHash(dupF3B));
  });

  it('[CORE-2] refuses invalid or oversized RunState writes in saveRunState without destroying the last valid save', () => {
    const storage = new MemoryStorage();
    const validRun = createBaseRun(77101);
    expect(saveRunState(validRun, storage, () => 1_700_000_000_000)).toEqual({ ok: true });
    const rawValidBefore = storage.getItem(RUN_STORAGE_KEY);
    expect(rawValidBefore).not.toBeNull();

    // (a) Active slot fainted while bench ally is alive
    const deadActiveRun: RunState = {
      ...validRun,
      party: {
        ...validRun.party,
        activeIndex: 0,
        members: [
          { ...validRun.party.members[0]!, hp: 0 },
          validRun.party.members[1]!,
        ],
      },
    };
    const resDeadActive = saveRunState(deadActiveRun, storage, () => 1_700_000_000_001);
    expect(resDeadActive.ok).toBe(false);
    expect(resDeadActive.reason).toBe('invalid_run_fields');
    expect(storage.getItem(RUN_STORAGE_KEY)).toBe(rawValidBefore);

    // (b) phase:'battle' with battle:null
    const nullBattleRun: RunState = { ...validRun, phase: 'battle', battle: null };
    const resNullBattle = saveRunState(nullBattleRun, storage, () => 1_700_000_000_002);
    expect(resNullBattle.ok).toBe(false);
    expect(resNullBattle.reason).toBe('invalid_run_fields');
    expect(storage.getItem(RUN_STORAGE_KEY)).toBe(rawValidBefore);

    // (c) Non-canonical opt-in `: false` flag
    const falseFlagRun = { ...validRun, dedupeFloorEncounters: false } as unknown as RunState;
    const resFalseFlag = saveRunState(falseFlagRun, storage, () => 1_700_000_000_003);
    expect(resFalseFlag.ok).toBe(false);
    expect(resFalseFlag.reason).toBe('invalid_run_fields');
    expect(storage.getItem(RUN_STORAGE_KEY)).toBe(rawValidBefore);

    // (d) Reloading must still recover the untouched valid save
    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(stateHash(loaded.data.state)).toBe(stateHash(validRun));
    }

    // (e) Genuinely shape-valid oversized payload (> MAX_RUN_SAVE_CHARS = 1MB) MUST hit the
    // serialized size guard (`quota_or_write_error`, NOT `invalid_run_fields`) without clobbering
    const bigValidRun = createRun(77102, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const oversizedStorage = new MemoryStorage();
    expect(saveRunState(bigValidRun, oversizedStorage, () => 1_700_000_000_010)).toEqual({ ok: true });
    const rawBigBefore = oversizedStorage.getItem(RUN_STORAGE_KEY);

    const allAffixIds = CONTENT_PACK.affixes.map((a) => a.id);
    const buildLargeValidShape = (extraCodexEntries: number): RunState => {
      const codexEntries: Record<
        string,
        {
          readonly speciesId: string;
          readonly seenCount: number;
          readonly pactedCount: number;
          readonly discoveredAffixes: readonly string[];
        }
      > = {};
      for (const sp of CONTENT_PACK.species) {
        codexEntries[sp.id] = {
          speciesId: sp.id,
          seenCount: 1,
          pactedCount: 1,
          discoveredAffixes: allAffixIds,
        };
      }
      for (let i = 0; i < extraCodexEntries; i += 1) {
        const sid = `future_sp_${'z'.repeat(80)}_${String(i).padStart(3, '0')}`;
        codexEntries[sid] = {
          speciesId: sid,
          seenCount: 1,
          pactedCount: 1,
          discoveredAffixes: allAffixIds,
        };
      }
      const totalSpeciesCount = CONTENT_PACK.species.length + extraCodexEntries;
      const pactedSpeciesCount = totalSpeciesCount;
      const w = 128;
      const h = 128;
      const tiles = Array.from({ length: w * h }, (_, idx) => {
        const x = idx % w;
        const y = Math.floor(idx / w);
        if (x === 2 && y === 2) return 'stairs_down' as const;
        if (x >= 1 && x <= 4 && y >= 1 && y <= 4) return 'floor' as const;
        return 'corridor' as const;
      });
      return {
        ...bigValidRun,
        codex: {
          entries: codexEntries,
          pactedSpeciesCount,
          totalSpeciesCount,
          globalBonusBp: 1000,
        },
        dungeon: {
          ...bigValidRun.dungeon,
          width: w,
          height: h,
          playerPos: { x: 1, y: 1 },
          stairsPos: { x: 2, y: 2 },
          tiles,
          visible: Array.from({ length: w * h }, () => true),
          explored: Array.from({ length: w * h }, () => true),
          rooms: [
            { id: 0, x: 1, y: 1, width: 4, height: 4, center: { x: 2, y: 2 }, kind: 'spawn' as const },
          ],
          encounters: Array.from({ length: 256 }, (_, i) => ({
            id: `e_${'x'.repeat(115)}_${String(i).padStart(3, '0')}`,
            speciesId: 'echo_eave',
            pos: { x: (i % 100) + 10, y: Math.floor(i / 100) + 10 },
            tier: 'common' as const,
            aiState: 'idle' as const,
            aggroRadius: 3,
            resolved: false,
          })),
          shrines: Array.from({ length: 256 }, (_, i) => ({
            id: `s_${'y'.repeat(115)}_${String(i).padStart(3, '0')}`,
            pos: { x: (i % 100) + 10, y: Math.floor(i / 100) + 20 },
            claimed: false,
          })),
        },
        lastEvents: Array.from({ length: 512 }, (_, i) => ({
          type: 'attack_resolved' as const,
          actorUid: `a_${'u'.repeat(118)}_${String(i).padStart(4, '0')}`,
          targetUid: `t_${'v'.repeat(118)}_${String(i).padStart(4, '0')}`,
          skillId: `k_${'w'.repeat(118)}_${String(i).padStart(4, '0')}`,
          damage: 10,
          relation: 'neutral' as const,
          isCrit: false,
          blockedByShield: 0,
        })),
      };
    };

    // Control: smaller variant (0 extra codex entries, < 1MB) proves the exact shape IS valid!
    const underLimitControl = buildLargeValidShape(0);
    expect(JSON.stringify(underLimitControl).length).toBeLessThan(1024 * 1024);
    const controlMem = new MemoryStorage();
    expect(saveRunState(underLimitControl, controlMem, () => 1_700_000_000_010)).toEqual({ ok: true });
    expect(loadRunSave(controlMem).status).toBe('ok');

    // Oversized variant (> 1MB) passes isValidRunStateShape and is stopped specifically by MAX_RUN_SAVE_CHARS
    const oversizedState = buildLargeValidShape(220);
    expect(JSON.stringify(oversizedState).length).toBeGreaterThan(1024 * 1024);
    const resOversized = saveRunState(oversizedState, oversizedStorage, () => 1_700_000_000_011);
    expect(resOversized).toEqual({ ok: false, reason: 'quota_or_write_error' });
    expect(oversizedStorage.getItem(RUN_STORAGE_KEY)).toBe(rawBigBefore);
    expect(loadRunSave(oversizedStorage).status).toBe('ok');

    // (f) Terminal/all-dead still clears slot with reason:'invalid_phase'
    const deadRun: RunState = { ...validRun, phase: 'gameover', battle: null };
    expect(saveRunState(deadRun, storage, () => 1_700_000_000_020)).toEqual({
      ok: false,
      reason: 'invalid_phase',
    });
    expect(storage.getItem(RUN_STORAGE_KEY)).toBeNull();
  });

  it('[CORE-3] closes corrupted save bypasses: inner object key whitelists, CreatureInstance semantics, SimEvent bounds, and pendingShrineOffer:null', () => {
    const exploreRun = createBaseRun(88201, {
      shrineChoiceMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      startingRelicIds: ['relic_night_lantern'],
    });
    const battleRun = enterFirstBattle(exploreRun);
    const shrine = exploreRun.dungeon.shrines[0]!;
    const shrinePendingRun = stepOntoTile(exploreRun, shrine.pos, CONTENT_PACK);
    expect(shrinePendingRun.pendingShrineOffer).toBeDefined();

    // Baseline sanity: all 3 legitimate states MUST pass saveRunState + loadRunSave before tampering
    for (const [label, legit] of [
      ['exploreRun', exploreRun],
      ['battleRun', battleRun],
      ['shrinePendingRun', shrinePendingRun],
    ] as const) {
      const storage = new MemoryStorage();
      expect(saveRunState(legit, storage, () => 1_700_000_000_100), label).toEqual({ ok: true });
      const reloaded = loadRunSave(storage);
      expect(reloaded.status, label).toBe('ok');
      if (reloaded.status === 'ok') {
        expect(stateHash(reloaded.data.state), label).toBe(stateHash(legit));
      }
    }

    const firstCodexKey = Object.keys(exploreRun.codex.entries)[0]!;

    const tamperedCases: readonly { readonly label: string; readonly state: unknown }[] = [
      // 1. Inner object extra-key injection (payload bloat / arbitrary properties)
      {
        label: 'extra key on party',
        state: { ...exploreRun, party: { ...exploreRun.party, evil: 'X'.repeat(1000) } },
      },
      {
        label: 'extra key on stats',
        state: { ...exploreRun, stats: { ...exploreRun.stats, evil: 1 } },
      },
      {
        label: 'extra key on codex',
        state: { ...exploreRun, codex: { ...exploreRun.codex, evil: 1 } },
      },
      {
        label: 'extra key on codex entry',
        state: {
          ...exploreRun,
          codex: {
            ...exploreRun.codex,
            entries: {
              ...exploreRun.codex.entries,
              [firstCodexKey]: { ...exploreRun.codex.entries[firstCodexKey]!, evil: 1 },
            },
          },
        },
      },
      {
        label: 'extra key on CreatureInstance',
        state: {
          ...exploreRun,
          party: {
            ...exploreRun.party,
            members: [
              { ...exploreRun.party.members[0]!, evil: 1 },
              exploreRun.party.members[1]!,
            ],
          },
        },
      },
      {
        label: 'extra key on RelicInstance',
        state: {
          ...exploreRun,
          relics: [{ ...exploreRun.relics[0]!, evil: 1 }],
        },
      },
      {
        label: 'extra key on Room',
        state: {
          ...exploreRun,
          dungeon: {
            ...exploreRun.dungeon,
            rooms: [{ ...exploreRun.dungeon.rooms[0]!, evil: 1 }, ...exploreRun.dungeon.rooms.slice(1)],
          },
        },
      },
      {
        label: 'extra key on EncounterNode',
        state: {
          ...exploreRun,
          dungeon: {
            ...exploreRun.dungeon,
            encounters: [
              { ...exploreRun.dungeon.encounters[0]!, evil: 1 },
              ...exploreRun.dungeon.encounters.slice(1),
            ],
          },
        },
      },
      {
        label: 'extra key on ShrineNode',
        state: {
          ...exploreRun,
          dungeon: {
            ...exploreRun.dungeon,
            shrines: [
              { ...exploreRun.dungeon.shrines[0]!, evil: 1 },
              ...exploreRun.dungeon.shrines.slice(1),
            ],
          },
        },
      },
      {
        label: 'extra key on Point (playerPos)',
        state: {
          ...exploreRun,
          dungeon: {
            ...exploreRun.dungeon,
            playerPos: { ...exploreRun.dungeon.playerPos, evil: 1 },
          },
        },
      },
      {
        label: 'extra key on BattleState',
        state: { ...battleRun, battle: { ...battleRun.battle!, evil: 1 } },
      },
      {
        label: 'extra key on EnemyIntent',
        state: {
          ...battleRun,
          battle: {
            ...battleRun.battle!,
            enemyIntents: [
              { ...battleRun.battle!.enemyIntents[0]!, evil: 1 },
              ...battleRun.battle!.enemyIntents.slice(1),
            ],
          },
        },
      },
      {
        label: 'extra key on PactFactors',
        state: {
          ...battleRun,
          battle: {
            ...battleRun.battle!,
            pactFactors: { ...battleRun.battle!.pactFactors, evil: 1 },
          },
        },
      },
      {
        label: 'extra key on pendingShrineOffer',
        state: {
          ...shrinePendingRun,
          pendingShrineOffer: { ...shrinePendingRun.pendingShrineOffer!, evil: 1 },
        },
      },
      {
        label: 'extra key on SimEvent (run_started)',
        state: {
          ...exploreRun,
          lastEvents: [{ ...exploreRun.lastEvents[0]!, evil: 'X'.repeat(1000) }],
        },
      },
      {
        label: 'extra key on StatusEffectState',
        state: {
          ...battleRun,
          party: {
            ...battleRun.party,
            members: [
              {
                ...battleRun.party.members[0]!,
                statuses: [{ id: 'corrode', stacks: 1, duration: 2, evil: 1 }],
              },
              battleRun.party.members[1]!,
            ],
          },
        },
      },

      // 2. CreatureInstance semantic validation gaps
      {
        label: 'CreatureInstance unknown skillId',
        state: {
          ...exploreRun,
          party: {
            ...exploreRun.party,
            members: [
              { ...exploreRun.party.members[0]!, skillIds: ['totally_fake_skill'] },
              exploreRun.party.members[1]!,
            ],
          },
        },
      },
      {
        label: 'CreatureInstance element mismatch vs species definition',
        state: {
          ...exploreRun,
          party: {
            ...exploreRun.party,
            members: [
              {
                ...exploreRun.party.members[0]!,
                element: exploreRun.party.members[0]!.element === 'fire' ? 'water' : 'fire',
              },
              exploreRun.party.members[1]!,
            ],
          },
        },
      },
      {
        label: 'CreatureInstance clan mismatch vs species definition',
        state: {
          ...exploreRun,
          party: {
            ...exploreRun.party,
            members: [
              {
                ...exploreRun.party.members[0]!,
                clan: exploreRun.party.members[0]!.clan === 'ember' ? 'corrode' : 'ember',
              },
              exploreRun.party.members[1]!,
            ],
          },
        },
      },
      {
        label: 'CreatureInstance atk:0',
        state: {
          ...exploreRun,
          party: {
            ...exploreRun.party,
            members: [
              { ...exploreRun.party.members[0]!, atk: 0 },
              exploreRun.party.members[1]!,
            ],
          },
        },
      },

      // 3. SimEvent semantic & numeric bounds
      {
        label: 'SimEvent status_applied with unknown statusId',
        state: {
          ...exploreRun,
          lastEvents: [
            {
              type: 'status_applied',
              targetUid: exploreRun.party.members[0]!.uid,
              statusId: 'BOGUS_STATUS',
              stacks: 1,
            },
          ],
        },
      },
      {
        label: 'SimEvent weakness_applied with totalWeakness > 5',
        state: {
          ...exploreRun,
          lastEvents: [
            {
              type: 'weakness_applied',
              targetUid: exploreRun.party.members[0]!.uid,
              stacks: 1,
              totalWeakness: 99,
            },
          ],
        },
      },
      {
        label: 'SimEvent pact_attempted with chanceBp > 10000',
        state: {
          ...exploreRun,
          lastEvents: [
            {
              type: 'pact_attempted',
              speciesId: 'echo_eave',
              targetUid: 'e_1',
              chanceBp: 999_999,
            },
          ],
        },
      },
      {
        label: 'SimEvent pact_resolved with chanceBp > 10000',
        state: {
          ...exploreRun,
          lastEvents: [
            {
              type: 'pact_resolved',
              speciesId: 'echo_eave',
              succeeded: true,
              chanceBp: 999_999,
              enraged: false,
            },
          ],
        },
      },
      {
        label: 'SimEvent active_switched with OOB fromIndex/toIndex',
        state: {
          ...exploreRun,
          lastEvents: [{ type: 'active_switched', fromIndex: 9, toIndex: 0 }],
        },
      },

      // 4. pendingShrineOffer: null bypasses
      {
        label: 'pendingShrineOffer:null in battle phase',
        state: { ...battleRun, pendingShrineOffer: null },
      },
      {
        label: 'pendingShrineOffer:null in explore phase',
        state: { ...exploreRun, pendingShrineOffer: null },
      },
    ];

    for (const tc of tamperedCases) {
      expect(writeTamperedRun(tc.state), tc.label).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    }
  });

  it('[CORE-4] promotes living bench before battle-start hooks in enterBattle, strips stale flags/pending keys across transitions, and enforces sanctuary tile position', () => {
    // (a) enterBattle with dead activeIndex:0 + battle-start ally_active shield relic (relic_bronze_ruler)
    const baseWithRelic = createRun(99301, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'seal_stele' }],
      startingRelicIds: ['relic_bronze_ruler'],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const enc = baseWithRelic.dungeon.encounters.find((e) => !e.resolved)!;

    // Control: member[1] already active
    const controlExplore: RunState = {
      ...baseWithRelic,
      party: {
        ...baseWithRelic.party,
        activeIndex: 1,
        members: [
          { ...baseWithRelic.party.members[0]!, hp: 0, row: 'back' },
          { ...baseWithRelic.party.members[1]!, row: 'front' },
        ],
      },
    };
    const controlBattle = stepOntoTile(controlExplore, enc.pos, CONTENT_PACK);
    expect(controlBattle.phase).toBe('battle');
    const expectedShield = controlBattle.party.members[1]!.shield;
    expect(expectedShield).toBeGreaterThan(0);

    // Dead activeIndex:0 entering battle must promote member[1] BEFORE battle-start relic hooks
    const deadActiveExplore: RunState = {
      ...baseWithRelic,
      party: {
        ...baseWithRelic.party,
        activeIndex: 0,
        members: [
          { ...baseWithRelic.party.members[0]!, hp: 0, row: 'front' },
          { ...baseWithRelic.party.members[1]!, row: 'back' },
        ],
      },
    };
    const promotedBattle = stepOntoTile(deadActiveExplore, enc.pos, CONTENT_PACK);
    expect(promotedBattle.phase).toBe('battle');
    expect(promotedBattle.party.activeIndex).toBe(1);
    expect(promotedBattle.party.members[1]!.row).toBe('front');
    expect(promotedBattle.party.members[1]!.shield).toBe(expectedShield);

    // OOB activeIndex:5 entering battle must NOT emit OOB fromIndex:5 in active_switched, and must save/reload cleanly
    const oobActiveExplore: RunState = {
      ...baseWithRelic,
      party: {
        ...baseWithRelic.party,
        activeIndex: 5,
        members: [
          { ...baseWithRelic.party.members[0]!, hp: 0, row: 'back' },
          { ...baseWithRelic.party.members[1]!, row: 'back' },
        ],
      },
    };
    const oobBattle = stepOntoTile(oobActiveExplore, enc.pos, CONTENT_PACK);
    expect(oobBattle.phase).toBe('battle');
    expect(oobBattle.party.activeIndex).toBe(1);
    expect(oobBattle.party.members[1]!.shield).toBe(expectedShield);
    for (const ev of oobBattle.lastEvents) {
      if (ev.type === 'active_switched') {
        expect(ev.fromIndex).toBeGreaterThanOrEqual(0);
        expect(ev.fromIndex).toBeLessThan(oobBattle.party.members.length);
      }
    }
    const oobStorage = new MemoryStorage();
    expect(saveRunState(oobBattle, oobStorage, () => 1_700_000_000_200)).toEqual({ ok: true });
    expect(loadRunSave(oobStorage).status).toBe('ok');

    // Explore-phase switch_active repairing OOB activeIndex:5 must NOT emit OOB fromIndex:5 and must save/reload cleanly
    const oobSwitchExplore = step(
      oobActiveExplore,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(oobSwitchExplore.party.activeIndex).toBe(1);
    expect(oobSwitchExplore.party.members[1]!.row).toBe('front');
    expect(oobSwitchExplore.lastEvents).toEqual([]);
    const oobSwitchStorage = new MemoryStorage();
    expect(saveRunState(oobSwitchExplore, oobSwitchStorage, () => 1_700_000_000_205)).toEqual({
      ok: true,
    });
    expect(loadRunSave(oobSwitchStorage).status).toBe('ok');

    // (b) enterBattle, handleDescend, and flee strip pendingShrineOffer:null, pendingSanctuaryId, and explicit `: false` opt-in flags
    const dirtyFlags = {
      shrineChoiceMode: false,
      sanctuaryMode: false,
      vaultMode: false,
      trapMode: false,
      floorThemeMode: false,
      dedupeFloorEncounters: false,
      battleRewardMode: false,
      pendingShrineOffer: null,
    };
    const dirtyExplore = { ...baseWithRelic, ...dirtyFlags } as unknown as RunState;
    const enteredFromDirty = stepOntoTile(dirtyExplore, enc.pos, CONTENT_PACK);
    expect(enteredFromDirty.phase).toBe('battle');
    for (const key of Object.keys(dirtyFlags)) {
      expect(key in enteredFromDirty, `enterBattle stripped ${key}`).toBe(false);
    }

    const dirtyBattle = { ...enteredFromDirty, ...dirtyFlags } as unknown as RunState;
    const fled = step(dirtyBattle, { type: 'flee' }, CONTENT_PACK);
    expect(fled.phase).toBe('explore');
    for (const key of Object.keys(dirtyFlags)) {
      expect(key in fled, `flee stripped ${key}`).toBe(false);
    }

    const readyToDescend = {
      ...dirtyExplore,
      dungeon: {
        ...dirtyExplore.dungeon,
        stairsUnlocked: true,
        playerPos: dirtyExplore.dungeon.stairsPos,
      },
    } as unknown as RunState;
    const descended = step(readyToDescend, { type: 'descend' }, CONTENT_PACK);
    expect(descended.floor).toBe(2);
    for (const key of Object.keys(dirtyFlags)) {
      expect(key in descended, `descend stripped ${key}`).toBe(false);
    }

    // (c) Off-tile pendingSanctuaryId is strictly rejected by saveRunState & loadRunSave (while enterBattle/descend/flee strip stale pendingSanctuaryId)
    let f2SanctuaryRun = createRun(99302, {
      starterParty: [{ speciesId: 'echo_eave' }],
      sanctuaryMode: true,
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    f2SanctuaryRun = step(
      {
        ...f2SanctuaryRun,
        dungeon: {
          ...f2SanctuaryRun.dungeon,
          stairsUnlocked: true,
          playerPos: f2SanctuaryRun.dungeon.stairsPos,
        },
      },
      { type: 'descend' },
      CONTENT_PACK,
    );
    const sanct = f2SanctuaryRun.dungeon.sanctuaries?.[0];
    expect(sanct).toBeDefined();
    const offTilePos =
      sanct!.pos.x === f2SanctuaryRun.dungeon.stairsPos.x &&
      sanct!.pos.y === f2SanctuaryRun.dungeon.stairsPos.y
        ? { x: sanct!.pos.x + 1, y: sanct!.pos.y }
        : f2SanctuaryRun.dungeon.stairsPos;
    const remoteSanctuaryState: RunState = {
      ...f2SanctuaryRun,
      pendingSanctuaryId: sanct!.id,
      dungeon: {
        ...f2SanctuaryRun.dungeon,
        playerPos: offTilePos,
      },
    };
    const remoteMem = new MemoryStorage();
    expect(saveRunState(remoteSanctuaryState, remoteMem, () => 1_700_000_000_250)).toEqual({
      ok: false,
      reason: 'invalid_run_fields',
    });
    expect(writeTamperedRun(remoteSanctuaryState)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
    // Entering battle from a state carrying stale pendingSanctuaryId (e.g. without sanctuaryMode) strips it cleanly
    const f2Enc = f2SanctuaryRun.dungeon.encounters.find((e) => !e.resolved)!;
    const { sanctuaryMode: _omittedSanctuaryMode, ...f2WithoutSanctuaryMode } = f2SanctuaryRun;
    const f2Battled = stepOntoTile(
      { ...f2WithoutSanctuaryMode, pendingSanctuaryId: sanct!.id },
      f2Enc.pos,
      CONTENT_PACK,
    );
    expect(f2Battled.phase).toBe('battle');
    expect('pendingSanctuaryId' in f2Battled).toBe(false);
  });
});
