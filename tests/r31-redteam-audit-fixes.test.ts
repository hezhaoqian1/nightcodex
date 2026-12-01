import { describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { resolveBrowserRunModeFlags } from '../src/save/browserModes';
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  commitSettledRunToStorage,
  createDefaultMetaProgress,
  loadRunSave,
  mergeMetaFromRun,
  parseBootQuery,
  resolveDefaultStarterSpeciesIds,
  saveRunState,
  settleRunToMeta,
  type StorageLike,
} from '../src/save/storage';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type RunState,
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

function enterFirstBattle(seed = 20260501, extraLoadout: Partial<Parameters<typeof createRun>[1]> = {}): RunState {
  const base = createRun(seed, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
    maxFloors: 5,
    content: CONTENT_PACK,
    ...extraLoadout,
  });
  const enc = base.dungeon.encounters.find((e) => !e.resolved);
  if (!enc) throw new Error('Expected encounter');
  const { width, height, tiles } = base.dungeon;
  const dirs = [
    { dir: 'up' as const, dx: 0, dy: -1 },
    { dir: 'down' as const, dx: 0, dy: 1 },
    { dir: 'left' as const, dx: -1, dy: 0 },
    { dir: 'right' as const, dx: 1, dy: 0 },
  ];
  for (const d of dirs) {
    const px = enc.pos.x - d.dx;
    const py = enc.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall') continue;
    const next = step(
      { ...base, dungeon: { ...base.dungeon, playerPos: { x: px, y: py } } },
      { type: 'move', dir: d.dir },
      CONTENT_PACK,
    );
    if (next.phase === 'battle' && next.battle !== null) {
      return next;
    }
  }
  throw new Error('Could not enter battle');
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

describe('RedTeam R31 Strict Quality Audit Fixes (5 mon-core P1/P2 bugs)', () => {
  it('[R31-1] saveRunState validates non-object/malformed input without throwing or wiping existing valid saves, and save/query entrypoints survive null/malformed args', () => {
    const storage = new MemoryStorage();
    const validRun = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    expect(saveRunState(validRun, storage, () => 1_700_000_000_000).ok).toBe(true);
    const savedRawBefore = storage.getItem(RUN_STORAGE_KEY);
    expect(savedRawBefore).not.toBeNull();

    // 1. null / undefined / members:[null] must NOT throw and must preserve existing valid save
    const resNull = saveRunState(null as unknown as RunState, storage);
    expect(resNull).toEqual({ ok: false, reason: 'invalid_run_fields' });
    expect(storage.getItem(RUN_STORAGE_KEY)).toBe(savedRawBefore);

    const resNullMember = saveRunState(
      { ...validRun, party: { ...validRun.party, members: [null] } } as unknown as RunState,
      storage,
    );
    expect(resNullMember).toEqual({ ok: false, reason: 'invalid_run_fields' });
    expect(storage.getItem(RUN_STORAGE_KEY)).toBe(savedRawBefore);

    // Sparse array hole (new Array(2)) must also be rejected without wiping existing save
    const sparseMembers = new Array(2);
    const resSparseMembers = saveRunState(
      { ...validRun, party: { ...validRun.party, members: sparseMembers } } as unknown as RunState,
      storage,
    );
    expect(resSparseMembers).toEqual({ ok: false, reason: 'invalid_run_fields' });
    expect(storage.getItem(RUN_STORAGE_KEY)).toBe(savedRawBefore);

    // 2. Malformed non-terminal empty party / empty object must NOT wipe existing valid save
    const resMalformedEmptyParty = saveRunState(
      { phase: 'explore', party: { members: [] } } as unknown as RunState,
      storage,
    );
    expect(resMalformedEmptyParty).toEqual({ ok: false, reason: 'invalid_run_fields' });
    expect(storage.getItem(RUN_STORAGE_KEY)).toBe(savedRawBefore);

    const resEmptyObj = saveRunState({} as unknown as RunState, storage);
    expect(resEmptyObj).toEqual({ ok: false, reason: 'invalid_run_fields' });
    expect(storage.getItem(RUN_STORAGE_KEY)).toBe(savedRawBefore);

    // 3. Valid terminal gameover run still clears the saved active run as expected
    const terminalRun: RunState = {
      ...validRun,
      phase: 'gameover',
      party: {
        ...validRun.party,
        members: validRun.party.members.map((m) => ({ ...m, hp: 0 })),
      },
    };
    const resTerminal = saveRunState(terminalRun, storage);
    expect(resTerminal).toEqual({ ok: false, reason: 'invalid_phase' });
    expect(storage.getItem(RUN_STORAGE_KEY)).toBeNull();

    // 4. Related entrypoints must never throw uncaught TypeError on null / {} inputs
    const defaultMeta = createDefaultMetaProgress(CONTENT_PACK);
    expect(() =>
      commitSettledRunToStorage(null, null as unknown as RunState, CONTENT_PACK, storage),
    ).not.toThrow();
    expect(
      commitSettledRunToStorage(null, null as unknown as RunState, CONTENT_PACK, storage).metaWrite,
    ).toEqual({ ok: false, reason: 'invalid_phase' });

    expect(() => settleRunToMeta(null, null as unknown as RunState, CONTENT_PACK)).not.toThrow();
    expect(() =>
      mergeMetaFromRun(defaultMeta, {} as unknown as RunState, { content: CONTENT_PACK }),
    ).not.toThrow();
    expect(() => parseBootQuery(null as unknown as string)).not.toThrow();
    expect(() => resolveBrowserRunModeFlags(null as unknown as string)).not.toThrow();
    expect(resolveBrowserRunModeFlags(null as unknown as string).legacy).toBe(false);
  });

  it('[R31-2] handleBattleSwitch & promoteReplacementIfNeeded never emit out-of-bounds active_switched.fromIndex so post-switch battle saves remain valid', () => {
    const battleState = enterFirstBattle(20260502);
    const oobActiveBattle: RunState = {
      ...battleState,
      party: {
        ...battleState.party,
        activeIndex: 5,
      },
    };
    const switched = step(oobActiveBattle, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(switched.party.activeIndex).toBe(1);
    const badSwitchEvent = switched.lastEvents.find(
      (ev) => ev.type === 'active_switched' && (ev.fromIndex < 0 || ev.fromIndex >= switched.party.members.length),
    );
    expect(badSwitchEvent).toBeUndefined();

    const storage = new MemoryStorage();
    const saveRes = saveRunState(switched, storage, () => 1_700_000_000_000);
    expect(saveRes).toEqual({ ok: true });
    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(stateHash(loaded.data.state)).toBe(stateHash(switched));
    }

    // Negative activeIndex (-1) in battle switch is equally guarded
    const negActiveBattle: RunState = {
      ...battleState,
      party: { ...battleState.party, activeIndex: -1 },
    };
    const switchedNeg = step(negActiveBattle, { type: 'switch_active', memberIndex: 0 }, CONTENT_PACK);
    expect(switchedNeg.party.activeIndex).toBe(0);
    expect(
      switchedNeg.lastEvents.find(
        (ev) => ev.type === 'active_switched' && ev.fromIndex < 0,
      ),
    ).toBeUndefined();
    expect(saveRunState(switchedNeg, new MemoryStorage()).ok).toBe(true);
  });

  it('[R31-3] empty-party restart and resolveDefaultStarterSpeciesIds are 100% invariant to ContentPack.species array order', () => {
    const reversedPack: ContentPack = {
      ...CONTENT_PACK,
      species: [...CONTENT_PACK.species].reverse(),
    };

    const emptyBase = createRun(77, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const emptyPartyRun: RunState = {
      ...emptyBase,
      party: { ...emptyBase.party, members: [] },
    };
    const restartFwd = step(emptyPartyRun, { type: 'restart', seed: 88 }, CONTENT_PACK);
    const restartRev = step(emptyPartyRun, { type: 'restart', seed: 88 }, reversedPack);
    expect(restartFwd.party.members[0]?.speciesId).toBe(restartRev.party.members[0]?.speciesId);
    expect(stateHash(restartFwd)).toBe(stateHash(restartRev));

    // Custom pack without defaultStarterSpeciesIds and without hardcoded default starter IDs
    const baseSpec = CONTENT_PACK.species[0]!;
    const customSpeciesFwd = ['z_creature', 'a_creature', 'm_creature', 'b_creature'].map((id) => ({
      ...baseSpec,
      id,
      name: id,
    }));
    const customPackFwd: ContentPack = {
      ...CONTENT_PACK,
      defaultStarterSpeciesIds: undefined,
      species: customSpeciesFwd,
    };
    const customPackRev: ContentPack = {
      ...customPackFwd,
      species: [...customSpeciesFwd].reverse(),
    };
    expect(resolveDefaultStarterSpeciesIds(customPackFwd)).toEqual(
      resolveDefaultStarterSpeciesIds(customPackRev),
    );
    expect(resolveDefaultStarterSpeciesIds(customPackFwd)).toEqual([
      'a_creature',
      'b_creature',
      'm_creature',
    ]);
  });

  it('[R31-4] step({ type: "move", dir }) rejects invalid or prototype-chain direction strings without throwing or polluting save state', () => {
    const base = createRun(99, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });

    for (const badDir of ['diagonal', 'toString', 'constructor', '__proto__', '', undefined, 123] as const) {
      const next = step(
        base,
        { type: 'move', dir: badDir as unknown as 'up' },
        CONTENT_PACK,
      );
      expect(next.phase).toBe('explore');
      expect(next.dungeon.playerPos).toEqual(base.dungeon.playerPos);
      expect(next.lastEvents).toEqual([
        { type: 'action_ignored', inputType: 'move', reason: 'invalid_direction' },
      ]);
      expect(saveRunState(next, new MemoryStorage()).ok).toBe(true);
    }
  });

  it('[R31-5] save anti-tamper rejects X-Ray visionRadius, omitted non-zero pact breakdown.bonusBp, and forged skillCooldowns/triggeredOnceKeys', () => {
    const base = createRun(20260505, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });

    // 1. X-Ray visionRadius (9999999) rejected on both saveRunState & loadRunSave
    const xrayRun: RunState = {
      ...base,
      dungeon: { ...base.dungeon, visionRadius: 9_999_999 },
    };
    expect(saveRunState(xrayRun, new MemoryStorage())).toEqual({
      ok: false,
      reason: 'invalid_run_fields',
    });
    expect(writeTamperedRun(xrayRun)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // 2. Omitting non-zero pactFactors.breakdown.bonusBp (with relic_vermilion_cord +1800) rejected
    const cordBattle = enterFirstBattle(20260506, {
      startingRelicIds: ['relic_vermilion_cord'],
    });
    expect(cordBattle.battle?.pactFactors.breakdown.bonusBp).toBe(1800);
    const { bonusBp: _dropped, ...breakdownWithoutBonus } = cordBattle.battle!.pactFactors.breakdown;
    const omittedBonusBattle: RunState = {
      ...cordBattle,
      battle: {
        ...cordBattle.battle!,
        pactFactors: {
          ...cordBattle.battle!.pactFactors,
          breakdown: breakdownWithoutBonus,
        },
      },
    };
    expect(saveRunState(omittedBonusBattle, new MemoryStorage())).toEqual({
      ok: false,
      reason: 'invalid_run_fields',
    });
    // Legacy pre-bonusBp saves remain backward-compatible on loadRunSave when chanceBp still matches,
    // while mismatched bonusBp is strictly rejected on both saveRunState & loadRunSave.
    expect(writeTamperedRun(omittedBonusBattle).status).toBe('ok');
    const wrongBonusBattle: RunState = {
      ...cordBattle,
      battle: {
        ...cordBattle.battle!,
        pactFactors: {
          ...cordBattle.battle!.pactFactors,
          breakdown: { ...cordBattle.battle!.pactFactors.breakdown, bonusBp: 900 },
        },
      },
    };
    expect(writeTamperedRun(wrongBonusBattle)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // 3. Forged skillCooldowns & forged triggeredOnceKeys rejected
    const forgedCooldownBattle: RunState = {
      ...cordBattle,
      battle: {
        ...cordBattle.battle!,
        skillCooldowns: { 'forged:skill': 999_999 },
      },
    };
    expect(writeTamperedRun(forgedCooldownBattle)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    const forgedOnceKeyBattle: RunState = {
      ...cordBattle,
      battle: {
        ...cordBattle.battle!,
        triggeredOnceKeys: ['forged_once_key'],
      },
    };
    expect(writeTamperedRun(forgedOnceKeyBattle)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // Positive control: genuine battle state with relic_vermilion_cord saves & loads cleanly
    const cleanStorage = new MemoryStorage();
    expect(saveRunState(cordBattle, cleanStorage).ok).toBe(true);
    expect(loadRunSave(cleanStorage).status).toBe('ok');
  });
});
