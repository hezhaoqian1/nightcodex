import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  DEFAULT_UNLOCK_RULES,
  buildHubRunLoadout,
  createDefaultMetaProgress,
} from '../src/save/progression';
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { findPath } from '../src/sim/dungeon/movement';
import {
  createRun,
  stateHash,
  step,
  type CodexEntry,
  type ContentPack,
  type Direction,
  type RunState,
  type VaultNode,
} from '../src/sim/index';

class MemoryStorage implements StorageLike {
  public readonly store = new Map<string, string>();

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

const DIRS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function writeHashValidRun(storage: StorageLike, state: unknown): void {
  const castState = state as RunState;
  let computed = 'deadbeefdeadbeefdeadbeefdeadbeef';
  try {
    computed = stateHash(castState);
  } catch {
    // Fallback hash if mutated payload cannot be hashed.
  }
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796500000000,
      stateHash: computed,
      state: castState,
    }),
  );
}

function stepDir(
  from: { readonly x: number; readonly y: number },
  to: { readonly x: number; readonly y: number },
): Direction | null {
  if (to.x > from.x) return 'right';
  if (to.x < from.x) return 'left';
  if (to.y > from.y) return 'down';
  if (to.y < from.y) return 'up';
  return null;
}

function walkIntoEncounter(
  initial: RunState,
  predicate: (enc: RunState['dungeon']['encounters'][number]) => boolean = () => true,
  content?: ContentPack,
): RunState {
  let state = initial;
  for (let i = 0; i < 160 && state.phase === 'explore'; i += 1) {
    const enc = state.dungeon.encounters.find((e) => !e.resolved && predicate(e));
    if (enc === undefined) break;
    const path = findPath(state.dungeon, state.dungeon.playerPos, enc.pos);
    if (path === null || path.length < 2) break;
    const dir = stepDir(state.dungeon.playerPos, path[1]!);
    if (dir === null) break;
    state = step(state, { type: 'move', dir }, content);
  }
  if (state.phase === 'battle' && state.battle !== null) {
    return state;
  }
  throw new Error('Failed to walk into battle with encounter');
}

function stepIntoEncounter(
  state: RunState,
  predicate: (enc: RunState['dungeon']['encounters'][number]) => boolean = () => true,
  content?: ContentPack,
): RunState {
  const enc = state.dungeon.encounters.find((e) => !e.resolved && predicate(e));
  if (enc === undefined) {
    throw new Error('Expected matching unresolved encounter');
  }
  const { width, height, tiles } = state.dungeon;
  for (const d of DIRS) {
    const px = enc.pos.x - d.dx;
    const py = enc.pos.y - d.dy;
    if (px >= 0 && py >= 0 && px < width && py < height && tiles[py * width + px] !== 'wall') {
      const positioned: RunState = {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: { x: px, y: py },
          encounters: state.dungeon.encounters.map((e) =>
            e.id === enc.id ? e : { ...e, resolved: true },
          ),
        },
      };
      const entered = step(positioned, { type: 'move', dir: d.dir }, content);
      if (entered.phase === 'battle' && entered.battle !== null) {
        return entered;
      }
    }
  }
  throw new Error('Failed to enter battle with encounter');
}

function descendToFloor(initial: RunState, targetFloor: number, content?: ContentPack): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    const onUnlockedStairs: RunState = {
      ...state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    };
    state = step(onUnlockedStairs, { type: 'descend' }, content);
  }
  return state;
}

function stepOntoVault(
  state: RunState,
  content?: ContentPack,
  options?: { readonly preserveEncounters?: boolean },
): { readonly entered: RunState; readonly vault: VaultNode } {
  const vault = state.dungeon.vaults?.find((v) => !v.opened);
  if (vault === undefined) {
    throw new Error(`Expected an unopened vault on Floor ${String(state.floor)}`);
  }
  const { width, height, tiles } = state.dungeon;
  for (const d of DIRS) {
    const px = vault.pos.x - d.dx;
    const py = vault.pos.y - d.dy;
    if (px < 0 || px >= width || py < 0 || py >= height) continue;
    if (tiles[py * width + px] === 'wall') continue;
    const blocked =
      options?.preserveEncounters === true &&
      state.dungeon.encounters.some((e) => !e.resolved && e.pos.x === px && e.pos.y === py);
    if (blocked) continue;
    const nextVisible = [...state.dungeon.visible];
    const nextExplored = [...state.dungeon.explored];
    nextVisible[py * width + px] = true;
    nextExplored[py * width + px] = true;
    const positioned: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
        visible: nextVisible,
        explored: nextExplored,
        encounters:
          options?.preserveEncounters === true
            ? state.dungeon.encounters
            : state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
        shrines: state.dungeon.shrines.map((s) => ({ ...s, claimed: true })),
      },
    };
    const entered = step(positioned, { type: 'move', dir: d.dir }, content);
    return { entered, vault };
  }
  throw new Error('Expected walkable tile adjacent to vault');
}

function pactFallbackEncounter(
  seed: number,
  starterIds: readonly string[] = ['starter_echo'],
  replaceSlotIndex?: number,
): RunState {
  const run = createRun(seed, {
    starterParty: starterIds.map((speciesId) => ({ speciesId })),
    maxFloors: 3,
  });
  let cur = walkIntoEncounter(run, (e) => e.tier !== 'boss');
  // Use probe_weakness (skillIndex 1) to build weakness & pact chance, then attempt_pact.
  for (let i = 0; i < 3 && cur.phase === 'battle'; i += 1) {
    cur = step(cur, { type: 'use_skill', skillIndex: 1 });
  }
  for (let attempt = 0; attempt < 3 && cur.phase === 'battle'; attempt += 1) {
    const next = step(cur, {
      type: 'attempt_pact',
      targetIndex: 0,
      ...(replaceSlotIndex !== undefined ? { replaceSlotIndex } : {}),
    });
    cur = next;
    if (cur.stats.pactsSucceeded >= 1) {
      return cur;
    }
  }
  throw new Error(`Fallback pact did not succeed on seed ${String(seed)}`);
}

function pactNextFallbackEncounterInRun(
  startState: RunState,
  predicate: (enc: RunState['dungeon']['encounters'][number]) => boolean,
  replaceSlotIndex?: number,
): RunState {
  const basePacts = startState.stats.pactsSucceeded;
  let cur = stepIntoEncounter(startState, predicate);
  for (let i = 0; i < 3 && cur.phase === 'battle'; i += 1) {
    cur = step(cur, { type: 'use_skill', skillIndex: 1 });
  }
  for (let attempt = 0; attempt < 3 && cur.phase === 'battle'; attempt += 1) {
    cur = step(cur, {
      type: 'attempt_pact',
      targetIndex: 0,
      ...(replaceSlotIndex !== undefined ? { replaceSlotIndex } : {}),
    });
    if (cur.stats.pactsSucceeded > basePacts) {
      return cur;
    }
  }
  throw new Error('Second fallback pact did not succeed');
}

describe('R22 Findings 1 & 4 + mon-qa [18:11] & R23 [P1-1] Vault Hardening + mon-ui [17:14] Progression', () => {
  // ---------------------------------------------------------------------------
  // 1. R22 Finding 1 [P1]: Contentless fallback pact save/load symmetry & anti-tamper
  // ---------------------------------------------------------------------------
  describe('[R22 Finding 1] Pure fallback pact round-trip & smuggling rejection', () => {
    it('accepts genuine contentless fallback pact saves (explore, subsequent battle, replaced-wild, and restart)', () => {
      // Find a deterministic seed starting from seed 2 where fallback pact succeeds via real step()
      let postPact: RunState | null = null;
      for (let seed = 2; seed <= 40; seed += 1) {
        try {
          const candidate = pactFallbackEncounter(seed);
          if (candidate.stats.pactsSucceeded >= 1 && candidate.party.members.length >= 2) {
            postPact = candidate;
            break;
          }
        } catch {
          // Try next seed
        }
      }
      expect(postPact).not.toBeNull();
      const pactedRun = postPact!;
      expect(pactedRun.phase).toBe('explore');
      expect(pactedRun.party.members).toHaveLength(2);
      const recruited = pactedRun.party.members[1]!;
      expect(recruited.speciesId).toMatch(/^wild_/);
      expect(recruited.skillIds).toEqual([]);
      expect(recruited.affixes).toEqual([]);
      expect(pactedRun.codex.entries[recruited.speciesId]?.pactedCount).toBeGreaterThanOrEqual(1);
      expect(pactedRun.stats.newlyPactedSpeciesIds).toContain(recruited.speciesId);

      // 1a. Post-pact explore save/load round-trip
      const storageExplore = new MemoryStorage();
      expect(saveRunState(pactedRun, storageExplore, () => 1796500001000).ok).toBe(true);
      const loadedExplore = loadRunSave(storageExplore);
      expect(loadedExplore.status).toBe('ok');
      if (loadedExplore.status === 'ok') {
        expect(stateHash(loadedExplore.data.state)).toBe(stateHash(pactedRun));
      }

      // 1b. Subsequent battle with recruited fallback member in party -> save/load round-trip
      const hasMoreEncounters = pactedRun.dungeon.encounters.some((e) => !e.resolved);
      if (hasMoreEncounters) {
        const nextBattle = stepIntoEncounter(pactedRun, (e) => !e.resolved);
        expect(nextBattle.phase).toBe('battle');
        const storageBattle = new MemoryStorage();
        expect(saveRunState(nextBattle, storageBattle, () => 1796500002000).ok).toBe(true);
        const loadedBattle = loadRunSave(storageBattle);
        expect(loadedBattle.status).toBe('ok');
        if (loadedBattle.status === 'ok') {
          expect(stateHash(loadedBattle.data.state)).toBe(stateHash(nextBattle));
        }
      }

      // 1c. Restart carrying recruited fallback member in party (stats reset to 0, party keeps wild_*)
      const restarted = step(pactedRun, { type: 'restart', seed: 202 });
      expect(restarted.party.members.some((m) => m.speciesId === recruited.speciesId)).toBe(true);
      expect(restarted.stats.pactsSucceeded).toBe(0);
      const storageRestart = new MemoryStorage();
      expect(saveRunState(restarted, storageRestart, () => 1796500003000).ok).toBe(true);
      const loadedRestart = loadRunSave(storageRestart);
      expect(loadedRestart.status).toBe('ok');
      if (loadedRestart.status === 'ok') {
        expect(stateHash(loadedRestart.data.state)).toBe(stateHash(restarted));
      }

      // 1d. Previously pacted fallback species replaced out of a full party (tracked in newlyPactedSpeciesIds)
      const replacedSpeciesId =
        recruited.speciesId === 'wild_echo_01' ? 'wild_corrode_01' : 'wild_echo_01';
      const replacedCodexEntries: Record<string, CodexEntry> = {
        ...pactedRun.codex.entries,
        [replacedSpeciesId]: {
          speciesId: replacedSpeciesId,
          seenCount: 1,
          pactedCount: 1,
          discoveredAffixes: [],
        },
      };
      const totalPacted = Object.values(replacedCodexEntries).filter((e) => e.pactedCount > 0).length;
      const replacedRun: RunState = {
        ...pactedRun,
        stats: {
          ...pactedRun.stats,
          pactsAttempted: pactedRun.stats.pactsAttempted + 1,
          pactsSucceeded: pactedRun.stats.pactsSucceeded + 1,
          newlyPactedSpeciesIds: [...pactedRun.stats.newlyPactedSpeciesIds, replacedSpeciesId],
        },
        codex: {
          entries: replacedCodexEntries,
          pactedSpeciesCount: totalPacted,
          totalSpeciesCount: pactedRun.codex.totalSpeciesCount,
          globalBonusBp: Math.min(
            1000,
            Math.floor((totalPacted * 1000) / pactedRun.codex.totalSpeciesCount),
          ),
        },
      };
      const storageReplaced = new MemoryStorage();
      writeHashValidRun(storageReplaced, replacedRun);
      expect(loadRunSave(storageReplaced).status).toBe('ok');

      // 1e. Real step(): 3-starter fallback run -> pact wild_* replacing bench starter_ember -> save/load + restart save/load
      let threeStarterPacted: RunState | null = null;
      for (let seed = 2; seed <= 60; seed += 1) {
        try {
          const candidate = pactFallbackEncounter(
            seed,
            ['starter_echo', 'starter_corrode', 'starter_ember'],
            2,
          );
          if (
            candidate.phase === 'explore' &&
            candidate.party.members.length === 3 &&
            !candidate.party.members.some((m) => m.speciesId === 'starter_ember')
          ) {
            threeStarterPacted = candidate;
            break;
          }
        } catch {
          // Try next seed
        }
      }
      expect(threeStarterPacted).not.toBeNull();
      const post3Starter = threeStarterPacted!;
      const firstWildId = post3Starter.party.members[2]!.speciesId;
      expect(firstWildId).toMatch(/^wild_/);
      expect(post3Starter.codex.entries['starter_ember']?.pactedCount).toBeGreaterThanOrEqual(1);
      expect(post3Starter.party.members.some((m) => m.speciesId === 'starter_ember')).toBe(false);

      const storage3Starter = new MemoryStorage();
      expect(saveRunState(post3Starter, storage3Starter, () => 1796500004000).ok).toBe(true);
      const loaded3Starter = loadRunSave(storage3Starter);
      expect(loaded3Starter.status, '3-starter replaced bench starter save/load').toBe('ok');
      if (loaded3Starter.status === 'ok') {
        expect(stateHash(loaded3Starter.data.state)).toBe(stateHash(post3Starter));
      }

      const restarted3Starter = step(post3Starter, { type: 'restart', seed: 303 });
      expect(restarted3Starter.stats.pactsSucceeded).toBe(0);
      expect(restarted3Starter.codex.entries['starter_ember']?.pactedCount).toBeGreaterThanOrEqual(1);
      const storage3StarterRestart = new MemoryStorage();
      expect(saveRunState(restarted3Starter, storage3StarterRestart, () => 1796500005000).ok).toBe(true);
      const loaded3StarterRestart = loadRunSave(storage3StarterRestart);
      expect(loaded3StarterRestart.status, '3-starter replaced starter post-restart save/load').toBe('ok');
      if (loaded3StarterRestart.status === 'ok') {
        expect(stateHash(loaded3StarterRestart.data.state)).toBe(stateHash(restarted3Starter));
      }

      // 1f. Real step(): full-party wild_* replacement (replace firstWildId with a different wild_*) + restart save/load
      let afterWildReplacement: RunState | null = null;
      let searchFloor = post3Starter;
      for (let floorTry = 0; floorTry < 2 && afterWildReplacement === null; floorTry += 1) {
        const diffEncs = searchFloor.dungeon.encounters.filter(
          (e) => !e.resolved && e.tier !== 'boss' && e.speciesId !== firstWildId,
        );
        for (const enc of diffEncs) {
          try {
            const nextState = pactNextFallbackEncounterInRun(
              searchFloor,
              (e) => e.id === enc.id,
              2,
            );
            if (
              nextState.phase === 'explore' &&
              nextState.party.members.length === 3 &&
              !nextState.party.members.some((m) => m.speciesId === firstWildId)
            ) {
              afterWildReplacement = nextState;
              break;
            }
          } catch {
            // Try next encounter
          }
        }
        if (afterWildReplacement === null && searchFloor.floor < searchFloor.maxFloors) {
          searchFloor = descendToFloor(searchFloor, searchFloor.floor + 1);
        }
      }
      expect(afterWildReplacement).not.toBeNull();
      const postWildReplace = afterWildReplacement!;
      const secondWildId = postWildReplace.party.members[2]!.speciesId;
      expect(secondWildId).toMatch(/^wild_/);
      expect(secondWildId).not.toBe(firstWildId);
      expect(postWildReplace.codex.entries[firstWildId]?.pactedCount).toBeGreaterThanOrEqual(1);
      expect(postWildReplace.codex.entries['starter_ember']?.pactedCount).toBeGreaterThanOrEqual(1);

      const restartedWildReplace = step(postWildReplace, { type: 'restart', seed: 404 });
      expect(restartedWildReplace.stats.pactsSucceeded).toBe(0);
      expect(restartedWildReplace.stats.newlyPactedSpeciesIds).toEqual([]);
      expect(restartedWildReplace.party.members).toHaveLength(3);
      expect(restartedWildReplace.party.members.some((m) => m.speciesId === firstWildId)).toBe(false);
      expect(restartedWildReplace.codex.entries[firstWildId]?.pactedCount).toBeGreaterThanOrEqual(1);

      const storageWildReplaceRestart = new MemoryStorage();
      expect(
        saveRunState(restartedWildReplace, storageWildReplaceRestart, () => 1796500006000).ok,
      ).toBe(true);
      const loadedWildReplaceRestart = loadRunSave(storageWildReplaceRestart);
      expect(
        loadedWildReplaceRestart.status,
        'full-party replaced wild_* post-restart save/load',
      ).toBe('ok');
      if (loadedWildReplaceRestart.status === 'ok') {
        expect(stateHash(loadedWildReplaceRestart.data.state)).toBe(
          stateHash(restartedWildReplace),
        );
      }
    });

    it('still rejects mixed [real, wild_*] / [real, starter_*] smuggling, non-empty fallback skills/affixes, forged wild_* in content-pack runs, and unpacted codex inflation', () => {
      const contentRun = createRun(93001, {
        starterParty: [{ speciesId: 'echo_eave' }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const fallbackWithContentRun = createRun(93002, {
        starterParty: [{ speciesId: 'starter_echo' }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const pureFallback = createRun(2, {
        starterParty: [{ speciesId: 'starter_echo' }],
        maxFloors: 3,
      });
      const baseFallbackMember = pureFallback.party.members[0]!;
      const wildMember = {
        ...baseFallbackMember,
        uid: 'beast_wild_test',
        speciesId: 'wild_echo_01',
        row: 'back' as const,
        skillIds: [] as readonly string[],
        affixes: [] as readonly string[],
      };

      const badCases: readonly { readonly label: string; readonly state: RunState }[] = [
        {
          label: 'mixed [real, wild_echo_01] party',
          state: {
            ...contentRun,
            party: {
              ...contentRun.party,
              members: [contentRun.party.members[0]!, wildMember],
            },
          },
        },
        {
          label: 'mixed [real, starter_echo] party',
          state: {
            ...contentRun,
            party: {
              ...contentRun.party,
              members: [
                contentRun.party.members[0]!,
                { ...baseFallbackMember, uid: 'beast_starter_mix', row: 'back' as const },
              ],
            },
          },
        },
        {
          label: 'pure fallback wild member carrying non-empty skillIds (basic_strike)',
          state: {
            ...pureFallback,
            party: {
              ...pureFallback.party,
              members: [baseFallbackMember, { ...wildMember, skillIds: ['basic_strike'] }],
            },
          },
        },
        {
          label: 'pure fallback wild member carrying real skillIds (ember_pyre)',
          state: {
            ...pureFallback,
            party: {
              ...pureFallback.party,
              members: [baseFallbackMember, { ...wildMember, skillIds: ['ember_pyre'] }],
            },
          },
        },
        {
          label: 'pure fallback wild member carrying affixes',
          state: {
            ...pureFallback,
            party: {
              ...pureFallback.party,
              members: [baseFallbackMember, { ...wildMember, affixes: ['affix_sharp_fang'] }],
            },
          },
        },
        {
          label: 'forged wild_echo_01 in party of CONTENT_PACK run with starter_echo',
          state: {
            ...fallbackWithContentRun,
            party: {
              ...fallbackWithContentRun.party,
              members: [fallbackWithContentRun.party.members[0]!, wildMember],
            },
          },
        },
        {
          label: 'forged wild_echo_01 in codex of CONTENT_PACK run with starter_echo',
          state: {
            ...fallbackWithContentRun,
            codex: {
              entries: {
                ...fallbackWithContentRun.codex.entries,
                wild_echo_01: {
                  speciesId: 'wild_echo_01',
                  seenCount: 1,
                  pactedCount: 1,
                  discoveredAffixes: [],
                },
              },
              pactedSpeciesCount: 2,
              totalSpeciesCount: fallbackWithContentRun.codex.totalSpeciesCount,
              globalBonusBp: Math.floor(
                (2 * 1000) / fallbackWithContentRun.codex.totalSpeciesCount,
              ),
            },
          },
        },
        {
          label: 'pure fallback wild member combined with difficultyId ashen',
          state: {
            ...pureFallback,
            difficultyId: 'ashen',
            party: {
              ...pureFallback.party,
              members: [baseFallbackMember, wildMember],
            },
          },
        },
        {
          label: 'pure fallback wild member combined with content relic',
          state: {
            ...pureFallback,
            relics: [
              {
                id: 'relic_night_lantern',
                active: true,
                charges: 0,
                maxCharges: null,
                triggeredCount: 0,
              },
            ],
            party: {
              ...pureFallback.party,
              members: [baseFallbackMember, wildMember],
            },
          },
        },
        {
          label: 'unpacted wild_echo_01 forged with pactedCount: 1 in pure fallback codex',
          state: {
            ...pureFallback,
            codex: {
              entries: {
                ...pureFallback.codex.entries,
                wild_echo_01: {
                  speciesId: 'wild_echo_01',
                  seenCount: 1,
                  pactedCount: 1,
                  discoveredAffixes: [],
                },
              },
              pactedSpeciesCount: 2,
              totalSpeciesCount: pureFallback.codex.totalSpeciesCount,
              globalBonusBp: Math.floor((2 * 1000) / pureFallback.codex.totalSpeciesCount),
            },
          },
        },
      ];

      for (const tc of badCases) {
        const storage = new MemoryStorage();
        writeHashValidRun(storage, tc.state);
        expect(loadRunSave(storage), tc.label).toEqual({
          status: 'corrupted',
          reason: 'invalid_run_fields',
        });
      }
    });
  });

  // ---------------------------------------------------------------------------
  // 2. R22 Finding 4 [P1]: Turn-1 shield-passive save symmetry (enemyCanRegainShieldOnTurn1)
  // ---------------------------------------------------------------------------
  describe('[R22 Finding 4] Turn-1 shield-regain passives (on_hit / on_break / on_enter / ally_all)', () => {
    it('accepts real Turn-1 corrode_silt vs boss corrode_soot (uni_rubble_ward on_hit shield regain) and seal_shatter_mark (on_break) while still rejecting forged Turn-1 breaks without shield-regain path', () => {
      // Build a ContentPack where Floor 3 boss encounter is corrode_soot (has uni_rubble_ward on_hit shield!)
      // with boss extraShield small enough that corrode_silt's Turn-1 on_enter corrode_ambush (water vs fire = 1.35x!)
      // breaks corrode_soot's shield AND damages HP -> triggering uni_rubble_ward -> shield === 7 > 0 on Turn 1!
      const bossSootPack: ContentPack = {
        ...CONTENT_PACK,
        encounters: [
          ...CONTENT_PACK.encounters.filter((e) => e.tier !== 'boss'),
          {
            floorMin: 1,
            floorMax: 5,
            speciesId: 'corrode_soot',
            weight: 100,
            tier: 'boss',
            enemySlots: [
              {
                speciesId: 'corrode_soot',
                row: 'front',
                levelScaleBp: 10000,
                extraShield: 4,
              },
            ],
          },
        ],
      };

      const start = createRun(77441, {
        starterParty: [{ speciesId: 'corrode_silt' }],
        maxFloors: 3,
        content: bossSootPack,
      });
      const floor3 = descendToFloor(start, 3, bossSootPack);
      expect(floor3.dungeon.isBossFloor).toBe(true);

      const bossBattle = stepIntoEncounter(floor3, (e) => e.tier === 'boss', bossSootPack);
      expect(bossBattle.phase).toBe('battle');
      expect(bossBattle.battle).not.toBeNull();
      const b = bossBattle.battle!;
      const bossEnemy = b.enemies[0]!;
      expect(b.turn).toBe(1);
      expect(b.isBoss).toBe(true);
      expect(bossEnemy.speciesId).toBe('corrode_soot');
      expect(bossEnemy.skillIds).toContain('uni_rubble_ward');
      // Verify corrode_ambush broke the boss's shield AND uni_rubble_ward restored shield > 0 on Turn 1!
      expect(b.enemyShieldBroken).toBe(true);
      expect(b.brokenEnemyUids).toContain(bossEnemy.uid);
      expect(bossEnemy.shield).toBeGreaterThan(0);

      // Genuine Turn-1 save MUST load cleanly!
      const storage = new MemoryStorage();
      expect(saveRunState(bossBattle, storage, () => 1796500010000).ok).toBe(true);
      const loaded = loadRunSave(storage);
      expect(loaded.status).toBe('ok');
      if (loaded.status === 'ok') {
        expect(stateHash(loaded.data.state)).toBe(stateHash(bossBattle));
      }

      // Real step()-generated Turn-1 on_enter shield regain (`seal_edict` with `seal_decree`):
      // `ember_forge` (`ember_quench` on_enter strip_shield 10) breaks `seal_edict`'s starting shield, then
      // `seal_edict`'s own `on_enter` `seal_decree` restores shield > 0 on Turn 1!
      const edictPack: ContentPack = {
        ...CONTENT_PACK,
        encounters: [
          {
            floorMin: 1,
            floorMax: 5,
            speciesId: 'seal_edict',
            weight: 100,
            tier: 'common',
            enemySlots: [
              {
                speciesId: 'seal_edict',
                row: 'front',
                levelScaleBp: 2500,
              },
            ],
          },
          ...CONTENT_PACK.encounters.filter((e) => e.tier === 'boss'),
        ],
      };
      const edictStart = createRun(77442, {
        starterParty: [{ speciesId: 'ember_forge' }],
        maxFloors: 3,
        content: edictPack,
      });
      const edictBattle = stepIntoEncounter(edictStart, (e) => e.tier !== 'boss', edictPack);
      expect(edictBattle.phase).toBe('battle');
      const eb = edictBattle.battle!;
      const edictEnemy = eb.enemies.find((e) => e.speciesId === 'seal_edict')!;
      expect(eb.turn).toBe(1);
      expect(eb.enemyShieldBroken).toBe(true);
      expect(eb.brokenEnemyUids).toContain(edictEnemy.uid);
      expect(edictEnemy.shield).toBeGreaterThan(0);

      const storageEdict = new MemoryStorage();
      expect(saveRunState(edictBattle, storageEdict, () => 1796500011000).ok).toBe(true);
      const loadedEdict = loadRunSave(storageEdict);
      expect(loadedEdict.status, 'real Turn-1 seal_edict on_enter shield regain save/load').toBe('ok');
      if (loadedEdict.status === 'ok') {
        expect(stateHash(loadedEdict.data.state)).toBe(stateHash(edictBattle));
      }

      // Anti-tamper control 0 (RedTeam Blocker 3): `seal_inscribe` has `seal_shatter_mark` (`on_break`),
      // which triggers ONLY on the ATTACKER — `seal_inscribe` has NO `on_enter`/`on_hit` shield-breaking
      // passive, so it can NEVER trigger `on_break` to regain shield on Turn 1 -> MUST BE REJECTED!
      const inscribeSpec = CONTENT_PACK.species.find((s) => s.id === 'seal_inscribe')!;
      expect(inscribeSpec.skillIds).toContain('seal_shatter_mark');
      const inscribeBossState: RunState = {
        ...bossBattle,
        battle: {
          ...b,
          enemies: [
            {
              ...bossEnemy,
              speciesId: 'seal_inscribe',
              element: inscribeSpec.element,
              clan: inscribeSpec.clan,
              skillIds: [...inscribeSpec.skillIds],
              shield: 4,
            },
          ],
          pactFactors: {
            ...b.pactFactors,
            sameClanCount: 0,
            chanceBp: Math.max(
              500,
              Math.min(
                9500,
                (inscribeSpec.basePactBp ?? 2500) +
                  bossEnemy.weakness * 800 -
                  (bossBattle.floorHostility + bossEnemy.hostility) * 50,
              ),
            ),
            breakdown: {
              baseBp: inscribeSpec.basePactBp ?? 2500,
              weaknessBp: bossEnemy.weakness * 800,
              sameClanBp: 0,
              hostilityPenaltyBp: (bossBattle.floorHostility + bossEnemy.hostility) * 50,
            },
            bondCondition: { kind: 'shield_broken' },
            conditionMet: true,
          },
        },
      };
      const storageInscribe = new MemoryStorage();
      writeHashValidRun(storageInscribe, inscribeBossState);
      expect(
        loadRunSave(storageInscribe),
        'seal_inscribe on_break without Turn-1 shield-break passive MUST be rejected',
      ).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });

      // Anti-tamper control 1: Enemy with NO Turn-1 shield-regain path (`seal_script` — no on_enter/on_hit/on_break shield)
      // forging Turn-1 brokenEnemyUids with shield > 0 MUST STILL BE REJECTED!
      const scriptSpec = CONTENT_PACK.species.find((s) => s.id === 'seal_script')!;
      const forgedNoPassiveState: RunState = {
        ...bossBattle,
        battle: {
          ...b,
          enemies: [
            {
              ...bossEnemy,
              speciesId: 'seal_script',
              element: scriptSpec.element,
              clan: scriptSpec.clan,
              skillIds: [...scriptSpec.skillIds],
              shield: 22,
            },
          ],
          pactFactors: {
            ...b.pactFactors,
            sameClanCount: 0,
            chanceBp: Math.max(
              500,
              Math.min(
                9500,
                (scriptSpec.basePactBp ?? 2500) +
                  bossEnemy.weakness * 800 -
                  (bossBattle.floorHostility + bossEnemy.hostility) * 50,
              ),
            ),
            breakdown: {
              baseBp: scriptSpec.basePactBp ?? 2500,
              weaknessBp: bossEnemy.weakness * 800,
              sameClanBp: 0,
              hostilityPenaltyBp: (bossBattle.floorHostility + bossEnemy.hostility) * 50,
            },
            bondCondition: { kind: 'shield_broken' },
            conditionMet: true,
          },
        },
      };
      const storageForgedScript = new MemoryStorage();
      writeHashValidRun(storageForgedScript, forgedNoPassiveState);
      expect(loadRunSave(storageForgedScript)).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });

      // Anti-tamper control 2: Enemy with ONLY on_turn_end shield (`seal_stele` -> `seal_rebound`)
      // forging Turn-1 brokenEnemyUids with shield > 0 MUST STILL BE REJECTED!
      const steleSpec = CONTENT_PACK.species.find((s) => s.id === 'seal_stele')!;
      const forgedTurnEndOnlyState: RunState = {
        ...bossBattle,
        battle: {
          ...b,
          enemies: [
            {
              ...bossEnemy,
              speciesId: 'seal_stele',
              element: steleSpec.element,
              clan: steleSpec.clan,
              skillIds: [...steleSpec.skillIds],
              shield: 10,
            },
          ],
          pactFactors: {
            ...b.pactFactors,
            sameClanCount: 0,
            chanceBp: Math.max(
              500,
              Math.min(
                9500,
                (steleSpec.basePactBp ?? 2500) +
                  bossEnemy.weakness * 800 -
                  (bossBattle.floorHostility + bossEnemy.hostility) * 50,
              ),
            ),
            breakdown: {
              baseBp: steleSpec.basePactBp ?? 2500,
              weaknessBp: bossEnemy.weakness * 800,
              sameClanBp: 0,
              hostilityPenaltyBp: (bossBattle.floorHostility + bossEnemy.hostility) * 50,
            },
            bondCondition: { kind: 'shield_broken' },
            conditionMet: true,
          },
        },
      };
      const storageForgedStele = new MemoryStorage();
      writeHashValidRun(storageForgedStele, forgedTurnEndOnlyState);
      expect(loadRunSave(storageForgedStele)).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });

      // Anti-tamper control 3: Party WITHOUT any on_enter shield-breaker (corrode_moss) forging Turn-1 brokenEnemyUids
      // even against corrode_soot MUST STILL BE REJECTED!
      const mossSpec = CONTENT_PACK.species.find((s) => s.id === 'corrode_moss')!;
      const forgedNoBreakerParty: RunState = {
        ...bossBattle,
        party: {
          ...bossBattle.party,
          members: [
            {
              ...bossBattle.party.members[0]!,
              speciesId: 'corrode_moss',
              element: mossSpec.element,
              clan: mossSpec.clan,
              skillIds: [...mossSpec.skillIds],
            },
          ],
        },
      };
      const storageForgedParty = new MemoryStorage();
      writeHashValidRun(storageForgedParty, forgedNoBreakerParty);
      expect(loadRunSave(storageForgedParty)).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    });
  });

  // ---------------------------------------------------------------------------
  // 3. mon-qa [18:11] + R23 [P1-1]: Vault anti-tamper semantic gaps & legitimate controls
  // ---------------------------------------------------------------------------
  describe('[mon-qa 18:11 + R23 P1-1] Vault anti-tamper semantic hardening', () => {
    it('closes all vault room, encounter overlap, shrine/sanctuary overlap, alertRadius >= 1, and vault event gaps while preserving legitimate controls', () => {
      const start = createRun(606061, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
        content: CONTENT_PACK,
        maxFloors: 5,
        sanctuaryMode: true,
        vaultMode: true,
      });
      const floor2 = descendToFloor(start, 2, CONTENT_PACK);
      expect(floor2.dungeon.vaults?.length).toBe(1);
      expect(floor2.dungeon.sanctuaries?.length).toBe(1);
      expect(floor2.dungeon.shrines.length).toBeGreaterThanOrEqual(1);

      const { entered: pending, vault: vault0 } = stepOntoVault(floor2, CONTENT_PACK, {
        preserveEncounters: true,
      });
      const afterLeave = step(pending, { type: 'choose_vault', choice: 'leave' }, CONTENT_PACK);
      const afterPlunder = step(pending, { type: 'choose_vault', choice: 'plunder' }, CONTENT_PACK);

      const spawnRoom = floor2.dungeon.rooms.find((r) => r.kind === 'spawn')!;
      const normalRoom = floor2.dungeon.rooms.find((r) => r.kind === 'normal')!;
      const vaultRoom = floor2.dungeon.rooms.find((r) => r.kind === 'vault')!;
      const shrine0 = floor2.dungeon.shrines[0]!;
      const sanctuary0 = floor2.dungeon.sanctuaries![0]!;
      const enc0 = floor2.dungeon.encounters[0]!;

      // --- Legitimate Control A: vaultMode: true with vaults: [] and 0 'vault' rooms ---
      const emptyVaultFloor: RunState = {
        ...floor2,
        dungeon: {
          ...floor2.dungeon,
          vaults: [],
          rooms: floor2.dungeon.rooms.map((r) =>
            r.kind === 'vault' ? { ...r, kind: 'normal' as const } : r,
          ),
        },
      };
      const storageEmptyVault = new MemoryStorage();
      writeHashValidRun(storageEmptyVault, emptyVaultFloor);
      expect(loadRunSave(storageEmptyVault).status, 'vaultMode true with 0 vaults & 0 vault rooms').toBe('ok');

      // --- Legitimate Control B: chasing unresolved encounter standing on vault tile when player is elsewhere ---
      const chasingOnVaultFloor: RunState = {
        ...floor2,
        dungeon: {
          ...floor2.dungeon,
          encounters: floor2.dungeon.encounters.map((e, idx) =>
            idx === 0
              ? { ...e, pos: { ...vault0.pos }, aiState: 'chasing' as const, resolved: false }
              : e,
          ),
        },
      };
      const storageChasingOnVault = new MemoryStorage();
      writeHashValidRun(storageChasingOnVault, chasingOnVaultFloor);
      expect(
        loadRunSave(storageChasingOnVault).status,
        'chasing encounter on vault tile when player elsewhere',
      ).toBe('ok');

      // --- Legitimate Control B2 (RedTeam Blocker 2): real step() chasing non-boss encounter steps onto vault.pos -> battle -> flee -> calmed to idle on vault.pos! ---
      const { width: f2W, height: f2H, tiles: f2Tiles } = floor2.dungeon;
      let fleePlayerPos: { readonly x: number; readonly y: number } | null = null;
      let fleeEncStartPos: { readonly x: number; readonly y: number } | null = null;
      for (const axis of [
        { dx: 1, dy: 0 },
        { dx: 0, dy: 1 },
      ]) {
        const pA = { x: vault0.pos.x + axis.dx, y: vault0.pos.y + axis.dy };
        const pB = { x: vault0.pos.x - axis.dx, y: vault0.pos.y - axis.dy };
        if (
          pA.x >= 0 &&
          pA.x < f2W &&
          pA.y >= 0 &&
          pA.y < f2H &&
          pB.x >= 0 &&
          pB.x < f2W &&
          pB.y >= 0 &&
          pB.y < f2H &&
          f2Tiles[pA.y * f2W + pA.x] !== 'wall' &&
          f2Tiles[pB.y * f2W + pB.x] !== 'wall'
        ) {
          fleePlayerPos = pA;
          fleeEncStartPos = pB;
          break;
        }
      }
      expect(fleePlayerPos).not.toBeNull();
      expect(fleeEncStartPos).not.toBeNull();

      const fleeVisible = [...floor2.dungeon.visible];
      const fleeExplored = [...floor2.dungeon.explored];
      fleeVisible[fleePlayerPos!.y * f2W + fleePlayerPos!.x] = true;
      fleeExplored[fleePlayerPos!.y * f2W + fleePlayerPos!.x] = true;
      const stagedChaser: RunState = {
        ...floor2,
        dungeon: {
          ...floor2.dungeon,
          playerPos: fleePlayerPos!,
          visible: fleeVisible,
          explored: fleeExplored,
          encounters: floor2.dungeon.encounters.map((e, idx) =>
            idx === 0
              ? {
                  ...e,
                  pos: fleeEncStartPos!,
                  tier: 'common' as const,
                  aiState: 'chasing' as const,
                  resolved: false,
                }
              : { ...e, resolved: true },
          ),
        },
      };
      // dev-world @ 24303a7 active-POI avoidance: advanceEncounters MUST NOT push a chasing
      // encounter onto an active unopened vault tile — it detours around vault0.pos instead.
      const chaserAvoidedUnopened = step(stagedChaser, { type: 'wait' }, CONTENT_PACK);
      expect(chaserAvoidedUnopened.phase).toBe('explore');
      expect(chaserAvoidedUnopened.dungeon.encounters[0]!.pos).not.toEqual(vault0.pos);
      expect(chaserAvoidedUnopened.dungeon.encounters[0]!.aiState).toBe('chasing');

      // Once vault0 is already opened (inactive POI per dev-world @ 24303a7), a real step()
      // chasing non-boss encounter can still traverse vault0.pos -> battle -> flee -> idle on vault0.pos.
      const stagedChaserOnOpenedVault: RunState = {
        ...stagedChaser,
        dungeon: {
          ...stagedChaser.dungeon,
          vaults: stagedChaser.dungeon.vaults!.map((v) =>
            v.id === vault0.id ? { ...v, opened: true } : v,
          ),
        },
      };
      // Wait 1: chasing encounter steps 1 tile from fleeEncStartPos onto the opened vault0.pos
      const chaserOnVault = step(stagedChaserOnOpenedVault, { type: 'wait' }, CONTENT_PACK);
      expect(chaserOnVault.phase).toBe('explore');
      expect(chaserOnVault.dungeon.encounters[0]!.pos).toEqual(vault0.pos);
      expect(chaserOnVault.dungeon.encounters[0]!.aiState).toBe('chasing');
      // Wait 2: chasing encounter on vault0.pos (distance 1) engages battle
      const battleFromVault = step(chaserOnVault, { type: 'wait' }, CONTENT_PACK);
      expect(battleFromVault.phase).toBe('battle');
      // Flee: encounter on vault0.pos is calmed back to aiState: 'idle' and stats.encountersAvoided increments!
      const fledFromVault = step(battleFromVault, { type: 'flee' }, CONTENT_PACK);
      expect(fledFromVault.phase).toBe('explore');
      expect(fledFromVault.stats.encountersAvoided).toBeGreaterThanOrEqual(1);
      expect(fledFromVault.dungeon.encounters[0]!.pos).toEqual(vault0.pos);
      expect(fledFromVault.dungeon.encounters[0]!.aiState).toBe('idle');
      expect(fledFromVault.dungeon.encounters[0]!.resolved).toBe(false);

      const storagePostFleeOnVault = new MemoryStorage();
      expect(saveRunState(fledFromVault, storagePostFleeOnVault, () => 1796500019000).ok).toBe(true);
      const loadedPostFlee = loadRunSave(storagePostFleeOnVault);
      expect(loadedPostFlee.status, 'post-flee idle non-boss encounter on vault.pos save/load').toBe(
        'ok',
      );
      if (loadedPostFlee.status === 'ok') {
        expect(stateHash(loadedPostFlee.data.state)).toBe(stateHash(fledFromVault));
      }

      // --- Legitimate Control C: real fallback-heal skim & plunder (healed set, relicId undefined) ---
      const allRelicsHeld = CONTENT_PACK.relics.map((r) => ({
        id: r.id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      }));
      const pendingAllHeld: RunState = { ...pending, relics: allRelicsHeld };
      const skimHealOnly = step(pendingAllHeld, { type: 'choose_vault', choice: 'skim' }, CONTENT_PACK);
      const storageSkimHeal = new MemoryStorage();
      expect(saveRunState(skimHealOnly, storageSkimHeal, () => 1796500020000).ok).toBe(true);
      expect(loadRunSave(storageSkimHeal).status, 'real skim fallback heal round-trip').toBe('ok');

      const plunderHealOnly = step(pendingAllHeld, { type: 'choose_vault', choice: 'plunder' }, CONTENT_PACK);
      const storagePlunderHeal = new MemoryStorage();
      expect(saveRunState(plunderHealOnly, storagePlunderHeal, () => 1796500021000).ok).toBe(true);
      expect(loadRunSave(storagePlunderHeal).status, 'real plunder fallback heal round-trip').toBe('ok');

      // --- Non-vault run for testing vault events when vaultMode !== true ---
      const nonVaultRun = createRun(606062, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        maxFloors: 5,
      });
      expect('vaultMode' in nonVaultRun).toBe(false);

      // --- All tampered vault payloads MUST BE REJECTED ---
      const badCases: readonly { readonly label: string; readonly state: unknown }[] = [
        // Gap 1a: orphan 'vault' room with vaults: []
        {
          label: 'Gap 1a: orphan vault room with vaults: []',
          state: {
            ...floor2,
            dungeon: {
              ...floor2.dungeon,
              vaults: [],
            },
          },
        },
        // Gap 1b: VaultNode placed in a 'normal' room (outside any 'vault' room)
        {
          label: 'Gap 1b: VaultNode outside vault room (in normal room)',
          state: {
            ...floor2,
            dungeon: {
              ...floor2.dungeon,
              vaults: [{ ...vault0, pos: { ...normalRoom.center } }],
            },
          },
        },
        // Gap 1b-2: VaultNode present with 0 'vault' rooms
        {
          label: 'Gap 1b-2: VaultNode present when no room has kind === vault',
          state: {
            ...floor2,
            dungeon: {
              ...floor2.dungeon,
              rooms: floor2.dungeon.rooms.map((r) =>
                r.kind === 'vault' ? { ...r, kind: 'normal' as const } : r,
              ),
            },
          },
        },
        // Gap 1c: VaultNode inside a 'spawn' room (even with an overlapping forged 'vault' room covering spawn)
        {
          label: 'Gap 1c: VaultNode inside spawn room',
          state: {
            ...floor2,
            dungeon: {
              ...floor2.dungeon,
              rooms: [
                ...floor2.dungeon.rooms.filter((r) => r.kind !== 'vault'),
                { ...spawnRoom, id: 99, kind: 'vault' as const },
              ],
              vaults: [{ ...vault0, pos: { ...spawnRoom.center } }],
            },
          },
        },
        // Gap 2: VaultNode overlapping an unresolved 'idle' encounter (encountersAvoided === 0)
        {
          label: 'Gap 2: VaultNode overlapping unresolved idle encounter',
          state: {
            ...floor2,
            dungeon: {
              ...floor2.dungeon,
              encounters: floor2.dungeon.encounters.map((e, idx) =>
                idx === 0
                  ? { ...e, pos: { ...vault0.pos }, aiState: 'idle' as const, resolved: false }
                  : e,
              ),
            },
          },
        },
        // Gap 2b (RedTeam Blocker 2): unresolved 'idle' BOSS overlapping vault.pos MUST STILL BE REJECTED even when encountersAvoided > 0!
        {
          label: 'Gap 2b: VaultNode overlapping unresolved idle boss even with encountersAvoided > 0',
          state: {
            ...fledFromVault,
            dungeon: {
              ...fledFromVault.dungeon,
              isBossFloor: true,
              stairsUnlocked: false,
              encounters: fledFromVault.dungeon.encounters.map((e, idx) =>
                idx === 0
                  ? {
                      ...e,
                      pos: { ...vault0.pos },
                      tier: 'boss' as const,
                      aiState: 'idle' as const,
                      resolved: false,
                    }
                  : e,
              ),
            },
          },
        },
        // Gap 3a: VaultNode with alertRadius: 0 (zero-alert free plunder!)
        {
          label: 'Gap 3a: VaultNode alertRadius: 0',
          state: {
            ...afterLeave,
            dungeon: {
              ...afterLeave.dungeon,
              vaults: [{ ...vault0, alertRadius: 0 }],
            },
          },
        },
        // Gap 3b: vault_entered event with alertRadius: 0
        {
          label: 'Gap 3b: vault_entered event alertRadius: 0',
          state: {
            ...pending,
            lastEvents: [
              {
                type: 'vault_entered',
                vaultId: vault0.id,
                pos: vault0.pos,
                alertRadius: 0,
              },
            ],
          },
        },
        // Gap 4a: vault_resolved carrying BOTH relicId AND healed (skim)
        {
          label: 'Gap 4a: vault_resolved skim carrying both relicId and healed',
          state: {
            ...afterLeave,
            lastEvents: [
              {
                type: 'vault_resolved',
                vaultId: vault0.id,
                choice: 'skim',
                relicId: CONTENT_PACK.relics[0]!.id,
                healed: 10,
                hostilityDelta: 0,
                alertedEncounterIds: [],
              },
            ],
          },
        },
        // Gap 4a-2: vault_resolved carrying BOTH relicId AND healed (plunder)
        {
          label: 'Gap 4a-2: vault_resolved plunder carrying both relicId and healed',
          state: {
            ...afterPlunder,
            lastEvents: [
              {
                type: 'vault_resolved',
                vaultId: vault0.id,
                choice: 'plunder',
                relicId: CONTENT_PACK.relics[0]!.id,
                healed: 15,
                hostilityDelta: 8,
                alertedEncounterIds: [],
              },
            ],
          },
        },
        // R23 P1-1 #1a: vault_resolved carrying NEITHER relicId NOR healed (skim)
        {
          label: 'R23 P1-1: vault_resolved skim carrying neither relicId nor healed',
          state: {
            ...afterLeave,
            lastEvents: [
              {
                type: 'vault_resolved',
                vaultId: vault0.id,
                choice: 'skim',
                hostilityDelta: 0,
                alertedEncounterIds: [],
              },
            ],
          },
        },
        // R23 P1-1 #1b: vault_resolved carrying NEITHER relicId NOR healed (plunder)
        {
          label: 'R23 P1-1: vault_resolved plunder carrying neither relicId nor healed',
          state: {
            ...afterPlunder,
            lastEvents: [
              {
                type: 'vault_resolved',
                vaultId: vault0.id,
                choice: 'plunder',
                hostilityDelta: 8,
                alertedEncounterIds: [],
              },
            ],
          },
        },
        // Gap 4b: vault_entered event inside lastEvents when vaultMode is omitted
        {
          label: 'Gap 4b: vault_entered inside lastEvents when vaultMode omitted',
          state: {
            ...nonVaultRun,
            lastEvents: [
              {
                type: 'vault_entered',
                vaultId: 'vault_f1_0',
                pos: nonVaultRun.dungeon.playerPos,
                alertRadius: 9,
              },
            ],
          },
        },
        // Gap 4b-2: vault_resolved event inside lastEvents when vaultMode is false
        {
          label: 'Gap 4b-2: vault_resolved inside lastEvents when vaultMode is false',
          state: {
            ...nonVaultRun,
            vaultMode: false,
            lastEvents: [
              {
                type: 'vault_resolved',
                vaultId: 'vault_f1_0',
                choice: 'leave',
                hostilityDelta: 0,
                alertedEncounterIds: [],
              },
            ],
          },
        },
        // R23 P1-1 #1c: vault_resolved plunder with hostilityDelta > 8 (9 & 99999)
        {
          label: 'R23 P1-1: vault_resolved plunder with hostilityDelta = 9 (> 8)',
          state: {
            ...afterPlunder,
            lastEvents: [
              {
                type: 'vault_resolved',
                vaultId: vault0.id,
                choice: 'plunder',
                relicId: CONTENT_PACK.relics[0]!.id,
                hostilityDelta: 9,
                alertedEncounterIds: [],
              },
            ],
          },
        },
        {
          label: 'R23 P1-1: vault_resolved plunder with hostilityDelta = 99999',
          state: {
            ...afterPlunder,
            lastEvents: [
              {
                type: 'vault_resolved',
                vaultId: vault0.id,
                choice: 'plunder',
                relicId: CONTENT_PACK.relics[0]!.id,
                hostilityDelta: 99999,
                alertedEncounterIds: [],
              },
            ],
          },
        },
        // R23 P1-1 #1d: vault_resolved plunder with nonexistent alertedEncounterIds
        {
          label: 'R23 P1-1: vault_resolved alertedEncounterIds containing nonexistent encounter ID',
          state: {
            ...afterPlunder,
            lastEvents: [
              {
                type: 'vault_resolved',
                vaultId: vault0.id,
                choice: 'plunder',
                relicId: CONTENT_PACK.relics[0]!.id,
                hostilityDelta: 8,
                alertedEncounterIds: [enc0.id, 'enc_phantom_does_not_exist'],
              },
            ],
          },
        },
        // Phantom vaultId in vault_resolved / vault_entered
        {
          label: 'vault_resolved referencing nonexistent vaultId on current floor',
          state: {
            ...afterPlunder,
            lastEvents: [
              {
                type: 'vault_resolved',
                vaultId: 'vault_phantom_99',
                choice: 'leave',
                hostilityDelta: 0,
                alertedEncounterIds: [],
              },
            ],
          },
        },
        // R23 P1-1 #2a: VaultNode overlapping a CLAIMED shrine (inside vault room)
        {
          label: 'R23 P1-1: VaultNode overlapping claimed shrine',
          state: {
            ...floor2,
            dungeon: {
              ...floor2.dungeon,
              shrines: floor2.dungeon.shrines.map((s, idx) =>
                idx === 0 ? { ...s, claimed: true, pos: { ...vault0.pos } } : s,
              ),
            },
          },
        },
        // R23 P1-1 #2b: VaultNode overlapping a USED sanctuary (inside vault room)
        {
          label: 'R23 P1-1: VaultNode overlapping used sanctuary',
          state: {
            ...floor2,
            dungeon: {
              ...floor2.dungeon,
              sanctuaries: floor2.dungeon.sanctuaries!.map((s, idx) =>
                idx === 0 ? { ...s, used: true, pos: { ...vault0.pos } } : s,
              ),
            },
          },
        },
        // Extra sanity: shrine/sanctuary room vs vault room check (ensuring vaultRoom is valid)
        {
          label: 'vault overlapping claimed shrine via moving vault to shrine pos inside forged vault room',
          state: {
            ...floor2,
            dungeon: {
              ...floor2.dungeon,
              rooms: [
                ...floor2.dungeon.rooms.filter((r) => r.id !== vaultRoom.id),
                {
                  ...vaultRoom,
                  x: shrine0.pos.x,
                  y: shrine0.pos.y,
                  width: 1,
                  height: 1,
                  center: { ...shrine0.pos },
                },
              ],
              shrines: [{ ...shrine0, claimed: true }],
              vaults: [{ ...vault0, pos: { ...shrine0.pos } }],
            },
          },
        },
        {
          label: 'vault overlapping used sanctuary via moving vault to sanctuary pos inside forged vault room',
          state: {
            ...floor2,
            dungeon: {
              ...floor2.dungeon,
              rooms: [
                ...floor2.dungeon.rooms.filter((r) => r.id !== vaultRoom.id),
                {
                  ...vaultRoom,
                  x: sanctuary0.pos.x,
                  y: sanctuary0.pos.y,
                  width: 1,
                  height: 1,
                  center: { ...sanctuary0.pos },
                },
              ],
              sanctuaries: [{ ...sanctuary0, used: true }],
              vaults: [{ ...vault0, pos: { ...sanctuary0.pos } }],
            },
          },
        },
      ];

      for (const tc of badCases) {
        const storage = new MemoryStorage();
        writeHashValidRun(storage, tc.state);
        expect(loadRunSave(storage), tc.label).toEqual({
          status: 'corrupted',
          reason: 'invalid_run_fields',
        });
      }
    });
  });

  // ---------------------------------------------------------------------------
  // 4. mon-ui [17:14]: Progression copy polish & buildHubRunLoadout vaultMode passthrough
  // ---------------------------------------------------------------------------
  describe('[mon-ui 17:14] Progression copy & Hub vaultMode passthrough', () => {
    it('uses nocturnal tone copy for difficulty_ashen and passes through optional vaultMode in buildHubRunLoadout', () => {
      const ashenRule = DEFAULT_UNLOCK_RULES.find((r) => r.id === 'difficulty_ashen');
      expect(ashenRule).toBeDefined();
      expect(ashenRule!.detail).toBe(
        '解锁深夜试炼「灰烬深夜」：敌强 +12%、初始敌盾 +3、每层起始敌意 +5。',
      );
      expect(ashenRule!.detail).not.toContain('进阶难度');
      expect(findForbiddenTerm(ashenRule!.detail ?? '')).toBeNull();

      const meta = createDefaultMetaProgress(CONTENT_PACK);

      // Default (omitted): no vaultMode key leaked into Loadout
      const defaultLoadout = buildHubRunLoadout(meta, CONTENT_PACK, { maxFloors: 5 });
      expect('vaultMode' in defaultLoadout).toBe(false);
      const defaultRun = createRun(55001, defaultLoadout);
      expect('vaultMode' in defaultRun).toBe(false);
      expect('vaults' in defaultRun.dungeon).toBe(false);

      // Explicit false: passed through as false, sim omits vaultMode
      const falseLoadout = buildHubRunLoadout(meta, CONTENT_PACK, {
        maxFloors: 5,
        vaultMode: false,
      });
      expect(falseLoadout.vaultMode).toBe(false);
      const falseRun = createRun(55001, falseLoadout);
      expect('vaultMode' in falseRun).toBe(false);

      // Explicit true: passed through cleanly alongside sanctuaryMode and enables vaults in createRun
      const enabledLoadout = buildHubRunLoadout(meta, CONTENT_PACK, {
        maxFloors: 5,
        sanctuaryMode: true,
        vaultMode: true,
      });
      expect(enabledLoadout.sanctuaryMode).toBe(true);
      expect(enabledLoadout.vaultMode).toBe(true);
      const enabledRun = createRun(55001, enabledLoadout);
      expect(enabledRun.vaultMode).toBe(true);
      expect(enabledRun.dungeon.vaults).toBeDefined();
      expect(enabledRun.dungeon.vaults!.length).toBeGreaterThanOrEqual(1);
    });
  });
});
