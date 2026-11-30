import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { loadRunSave, saveRunState, type StorageLike } from '../src/save/storage';
import { rollDeterministicAffixes } from '../src/sim/battle/index';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type CreatureInstance,
  type RunState,
} from '../src/sim/index';

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

function compareUtf16(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function applyBpHalfUp(base: number, bp: number, minValue: number): number {
  if (bp === 0) {
    return Math.max(minValue, base);
  }
  return Math.max(minValue, Math.floor((base * (10000 + bp) + 5000) / 10000));
}

function computeExpectedStatsFromAffixes(
  speciesId: string,
  affixes: readonly string[],
  floor: number,
  content: ContentPack,
  maxHpRelicDeltaBps: readonly number[] = [],
  codexBonusBp = 0,
): { readonly maxHp: number; readonly atk: number; readonly def: number; readonly spd: number } {
  const sp = content.species.find((s) => s.id === speciesId);
  if (sp === undefined) {
    throw new Error(`Missing species ${speciesId}`);
  }
  let maxHpBp = 0;
  let atkBp = 0;
  let defBp = 0;
  let hpFlat = 0;
  let atkFlat = 0;
  let defFlat = 0;
  let spdFlat = 0;
  for (const id of affixes) {
    const mod = content.affixes.find((a) => a.id === id)?.statMod;
    if (mod !== undefined) {
      maxHpBp += mod.maxHpBp ?? 0;
      atkBp += mod.atkBp ?? 0;
      defBp += mod.defBp ?? 0;
      hpFlat += mod.hpFlat ?? 0;
      atkFlat += mod.atkFlat ?? 0;
      defFlat += mod.defFlat ?? 0;
      spdFlat += mod.spdFlat ?? 0;
    }
  }
  const safeCodexBp =
    Number.isFinite(codexBonusBp) && codexBonusBp > 0
      ? Math.min(1000, Math.floor(codexBonusBp))
      : 0;
  const gainedLevels = Math.max(0, Math.floor(floor) - 1);
  let maxHp =
    applyBpHalfUp(Math.max(1, sp.baseStats.maxHp + hpFlat), maxHpBp + safeCodexBp, 1) +
    gainedLevels * 3;
  const atk =
    applyBpHalfUp(Math.max(1, sp.baseStats.atk + atkFlat), atkBp + safeCodexBp, 1) +
    gainedLevels * 1;
  const def =
    applyBpHalfUp(Math.max(0, sp.baseStats.def + defFlat), defBp + safeCodexBp, 0) +
    gainedLevels * 1;
  const spd = Math.max(1, sp.baseStats.spd + spdFlat);

  for (const deltaBp of maxHpRelicDeltaBps) {
    maxHp = Math.max(1, Math.floor((maxHp * (10000 + deltaBp) + 5000) / 10000));
  }
  return { maxHp, atk, def, spd };
}

function makeBattleStateForPact(
  baseRun: RunState,
  opts: {
    readonly targetSpeciesId: string;
    readonly floor?: number;
    readonly partyMembers?: readonly CreatureInstance[];
    readonly activeIndex?: number;
    readonly relics?: RunState['relics'];
    readonly targetAffixes?: readonly string[];
  },
): RunState {
  const floor = opts.floor ?? baseRun.floor;
  const encounter = baseRun.dungeon.encounters.find((e) => !e.resolved) ?? baseRun.dungeon.encounters[0];
  if (encounter === undefined) {
    throw new Error('Expected at least one encounter on floor');
  }
  const targetDef = CONTENT_PACK.species.find((s) => s.id === opts.targetSpeciesId);
  if (targetDef === undefined) {
    throw new Error(`Unknown species ${opts.targetSpeciesId}`);
  }
  const enemy: CreatureInstance = {
    uid: 'enemy_pact_target',
    speciesId: targetDef.id,
    element: targetDef.element,
    clan: targetDef.clan,
    row: 'front',
    level: floor,
    hp: Math.max(1, Math.floor(targetDef.baseStats.maxHp / 4)),
    maxHp: targetDef.baseStats.maxHp,
    shield: 0,
    atk: targetDef.baseStats.atk,
    def: targetDef.baseStats.def,
    spd: 1, // ensure player acts first
    charge: 1,
    maxCharge: 4,
    weakness: 5,
    hostility: 0,
    skillIds: [...targetDef.skillIds],
    affixes: opts.targetAffixes ?? [],
    statuses: [],
  };

  const members = opts.partyMembers ?? baseRun.party.members;
  const activeIndex = opts.activeIndex ?? baseRun.party.activeIndex;
  const relics = opts.relics ?? baseRun.relics;

  return {
    ...baseRun,
    floor,
    maxFloors: Math.max(baseRun.maxFloors, floor),
    floorHostility: 0,
    dungeon: {
      ...baseRun.dungeon,
      floorIndex: floor,
    },
    party: {
      ...baseRun.party,
      members,
      activeIndex,
    },
    relics,
    phase: 'battle',
    stats: {
      ...baseRun.stats,
      maxFloorReached: Math.max(baseRun.stats.maxFloorReached, floor),
    },
    battle: {
      turn: 1,
      encounterId: encounter.id,
      enemies: [enemy],
      enemyIntents: [],
      enemyEnrageStacks: 0,
      enemyShieldBroken: true,
      enemyAdvantageHits: 2,
      skillCooldowns: {},
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactTargetUid: enemy.uid,
      pactFactors: {
        weakness: 5,
        sameClanCount: 1,
        hostility: 0,
        chanceBp: 9500,
        breakdown: {
          baseBp: 4500,
          weaknessBp: 4000,
          sameClanBp: 800,
          hostilityPenaltyBp: 0,
        },
        bondCondition: targetDef.bondCondition ?? null,
        conditionMet: true,
      },
      awaitingAction: 'player',
      isBoss: encounter.tier === 'boss',
    },
  };
}

function findSucceededPactRun(
  buildState: (seed: number) => RunState,
  input: { readonly type: 'attempt_pact'; readonly targetIndex?: number; readonly replaceSlotIndex?: number },
  content: ContentPack = CONTENT_PACK,
): { readonly before: RunState; readonly after: RunState; readonly seed: number } {
  for (let seed = 4201; seed < 4240; seed += 1) {
    const before = deepFreeze(buildState(seed));
    const after = step(before, input, content);
    const resolved = after.lastEvents.find((e) => e.type === 'pact_resolved');
    if (resolved !== undefined && resolved.type === 'pact_resolved' && resolved.succeeded) {
      return { before, after, seed };
    }
  }
  throw new Error('Expected at least one seed to succeed at attempt_pact');
}

describe('Playability Batch B — X-P0-1 deterministic affix rolling & codex discoveredAffixes', () => {
  it('keeps src/sim/index.ts runtime exports strictly locked to createRun, stateHash, step', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });

  it('rollDeterministicAffixes returns [] for undefined/empty affixes and rolls 1-2 distinct valid IDs deterministically', () => {
    expect(rollDeterministicAffixes(undefined, () => 0)).toEqual([]);
    expect(
      rollDeterministicAffixes({ ...CONTENT_PACK, affixes: [] }, () => 0),
    ).toEqual([]);

    const validIds = new Set(CONTENT_PACK.affixes.map((a) => a.id));

    // Roll < 4500 -> 2 distinct affixes
    const seqTwo = [1000, 0, 0];
    let idxTwo = 0;
    const rolledTwo = rollDeterministicAffixes(CONTENT_PACK, () => seqTwo[idxTwo++] ?? 0);
    expect(rolledTwo).toHaveLength(2);
    expect(new Set(rolledTwo).size).toBe(2);
    for (const id of rolledTwo) {
      expect(validIds.has(id)).toBe(true);
    }

    // Roll >= 4500 -> 1 affix
    const seqOne = [4500, 15];
    let idxOne = 0;
    const rolledOne = rollDeterministicAffixes(CONTENT_PACK, () => seqOne[idxOne++] ?? 0);
    expect(rolledOne).toHaveLength(1);
    expect(validIds.has(rolledOne[0]!)).toBe(true);
  });

  it('createRun with rollStarterAffixes: true rolls 1-2 affixes, applies stat mods, populates sorted codex discoveredAffixes, and keeps default backward compat', () => {
    const validIds = new Set(CONTENT_PACK.affixes.map((a) => a.id));
    const starters = [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ] as const;

    // Default (omitting rollStarterAffixes) keeps affixes: [] for backward compatibility
    const defaultRun = createRun(7777, {
      starterParty: starters,
      content: CONTENT_PACK,
    });
    for (const member of defaultRun.party.members) {
      expect(member.affixes).toEqual([]);
      expect(defaultRun.codex.entries[member.speciesId]?.discoveredAffixes).toEqual([]);
    }

    // With rollStarterAffixes: true
    const runA = createRun(7777, {
      starterParty: starters,
      content: CONTENT_PACK,
      rollStarterAffixes: true,
    });
    const runB = createRun(7777, {
      starterParty: starters,
      content: CONTENT_PACK,
      rollStarterAffixes: true,
    });

    expect(stateHash(runA)).toBe(stateHash(runB));
    const roundTripped = JSON.parse(JSON.stringify(runA)) as RunState;
    expect(stateHash(roundTripped)).toBe(stateHash(runA));

    let sawTwoAffixes = false;
    for (const member of runA.party.members) {
      expect(member.affixes.length).toBeGreaterThanOrEqual(1);
      expect(member.affixes.length).toBeLessThanOrEqual(2);
      expect(new Set(member.affixes).size).toBe(member.affixes.length);
      if (member.affixes.length === 2) {
        sawTwoAffixes = true;
      }
      for (const affixId of member.affixes) {
        expect(validIds.has(affixId)).toBe(true);
      }

      const expectedStats = computeExpectedStatsFromAffixes(
        member.speciesId,
        member.affixes,
        1,
        CONTENT_PACK,
      );
      expect(member.maxHp).toBe(expectedStats.maxHp);
      expect(member.hp).toBe(expectedStats.maxHp);
      expect(member.atk).toBe(expectedStats.atk);
      expect(member.def).toBe(expectedStats.def);
      expect(member.spd).toBe(expectedStats.spd);

      const expectedCodexAffixes = [...member.affixes].sort(compareUtf16);
      expect(runA.codex.entries[member.speciesId]?.discoveredAffixes).toEqual(expectedCodexAffixes);
    }

    // Across multiple seeds, both 1-affix and 2-affix rolls occur deterministically
    for (let s = 7778; s <= 7790 && !sawTwoAffixes; s += 1) {
      const sample = createRun(s, {
        starterParty: starters,
        content: CONTENT_PACK,
        rollStarterAffixes: true,
      });
      if (sample.party.members.some((m) => m.affixes.length === 2)) {
        sawTwoAffixes = true;
      }
    }
    expect(sawTwoAffixes).toBe(true);

    // Explicit spec.affixes is preserved even when rollStarterAffixes: true, and merges UTF-16 sorted with carried codex
    const explicitRun = createRun(7777, {
      starterParty: [
        { speciesId: 'echo_eave', affixes: ['affix_sharp_fang', 'affix_alkali_frost'] },
      ],
      content: CONTENT_PACK,
      rollStarterAffixes: true,
      codex: {
        entries: {
          echo_eave: {
            speciesId: 'echo_eave',
            seenCount: 2,
            pactedCount: 1,
            discoveredAffixes: ['affix_wither_dew', 'affix_sharp_fang'],
          },
        },
        pactedSpeciesCount: 1,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: Math.floor((1 * 1000) / CONTENT_PACK.species.length),
      },
    });
    expect(explicitRun.party.members[0]?.affixes).toEqual([
      'affix_sharp_fang',
      'affix_alkali_frost',
    ]);
    expect(explicitRun.codex.entries['echo_eave']?.discoveredAffixes).toEqual([
      'affix_alkali_frost',
      'affix_sharp_fang',
      'affix_wither_dew',
    ]);

    // ExploreScene live createRun enables rollStarterAffixes: true
    const exploreSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    expect(exploreSrc).toMatch(/createRun\([\s\S]{0,400}rollStarterAffixes:\s*true/);
  });
});

describe('Playability Batch B — X-P0-2 full-party 3/3 pact replacement, floor/affix/relic scaling & save round-trip', () => {
  it('(a) replaces the first fainted ally first when party is 3/3', () => {
    const { after } = findSucceededPactRun(
      (seed) => {
        const base = createRun(seed, {
          starterParty: [
            { speciesId: 'echo_eave' },
            { speciesId: 'corrode_moss' },
            { speciesId: 'ember_candle' },
          ],
          content: CONTENT_PACK,
          rollStarterAffixes: true,
        });
        const m0 = base.party.members[0]!;
        const m1Fainted: CreatureInstance = { ...base.party.members[1]!, hp: 0 };
        const m2Low: CreatureInstance = { ...base.party.members[2]!, hp: 1 };
        return makeBattleStateForPact(base, {
          targetSpeciesId: 'seal_stele',
          partyMembers: [m0, m1Fainted, m2Low],
          activeIndex: 0,
        });
      },
      { type: 'attempt_pact' },
    );

    expect(after.phase).toBe('explore');
    expect(after.party.members).toHaveLength(3);
    expect(after.party.activeIndex).toBe(0);
    expect(after.party.members[0]?.speciesId).toBe('echo_eave');
    expect(after.party.members[0]?.row).toBe('front');
    expect(after.party.members[1]?.speciesId).toBe('seal_stele');
    expect(after.party.members[1]?.row).toBe('back');
    expect(after.party.members[1]?.hp).toBeGreaterThan(0);
    expect(after.party.members[2]?.speciesId).toBe('ember_candle');
    expect(after.party.members[2]?.row).toBe('back');
  });

  it('(b) replaces weakest bench ally by (rarityRank asc, hpRatioBp asc, idx desc) for higher-rarity or new same-rarity species, and skips duplicate same-rarity when all alive', () => {
    // 1. Bench tie-break by hpRatioBp asc: slot 1 (common, 50% HP) vs slot 2 (common, 100% HP) -> replaces slot 1
    const lowerRatio = findSucceededPactRun(
      (seed) => {
        const base = createRun(seed, {
          starterParty: [
            { speciesId: 'echo_eave' },
            { speciesId: 'corrode_moss' },
            { speciesId: 'ember_candle' },
          ],
          content: CONTENT_PACK,
          rollStarterAffixes: true,
        });
        const m0 = base.party.members[0]!;
        const m1 = { ...base.party.members[1]!, hp: Math.floor(base.party.members[1]!.maxHp / 2) };
        const m2 = { ...base.party.members[2]!, hp: base.party.members[2]!.maxHp };
        return makeBattleStateForPact(base, {
          targetSpeciesId: 'seal_stele', // common, new species
          partyMembers: [m0, m1, m2],
          activeIndex: 0,
        });
      },
      { type: 'attempt_pact' },
    );
    expect(lowerRatio.after.party.members[1]?.speciesId).toBe('seal_stele');
    expect(lowerRatio.after.party.members[2]?.speciesId).toBe('ember_candle');

    // 2. Bench tie-break by idx desc when rarity & hpRatioBp tied (both 100% HP common) -> replaces slot 2
    const idxTie = findSucceededPactRun(
      (seed) => {
        const base = createRun(seed, {
          starterParty: [
            { speciesId: 'echo_eave' },
            { speciesId: 'corrode_moss' },
            { speciesId: 'ember_candle' },
          ],
          content: CONTENT_PACK,
          rollStarterAffixes: true,
        });
        return makeBattleStateForPact(base, {
          targetSpeciesId: 'seal_stele', // common, new species
          activeIndex: 0,
        });
      },
      { type: 'attempt_pact' },
    );
    expect(idxTie.after.party.members[1]?.speciesId).toBe('corrode_moss');
    expect(idxTie.after.party.members[2]?.speciesId).toBe('seal_stele');

    // 3. Bench tie-break by rarityRank asc: slot 1 is rare (10% HP), slot 2 is common (100% HP) -> rare target replaces slot 2 (common)
    const rarityTie = findSucceededPactRun(
      (seed) => {
        const base = createRun(seed, {
          starterParty: [
            { speciesId: 'echo_eave' },
            { speciesId: 'corrode_abyss' }, // rare
            { speciesId: 'ember_candle' }, // common
          ],
          content: CONTENT_PACK,
          rollStarterAffixes: true,
        });
        const m0 = base.party.members[0]!;
        const m1RareLow = { ...base.party.members[1]!, hp: 5 };
        const m2CommonFull = { ...base.party.members[2]!, hp: base.party.members[2]!.maxHp };
        return makeBattleStateForPact(base, {
          targetSpeciesId: 'echo_chime', // rare
          partyMembers: [m0, m1RareLow, m2CommonFull],
          activeIndex: 0,
        });
      },
      { type: 'attempt_pact' },
    );
    expect(rarityTie.after.party.members[1]?.speciesId).toBe('corrode_abyss');
    expect(rarityTie.after.party.members[2]?.speciesId).toBe('echo_chime');

    // 4. Duplicate common species when all 3 alive and no explicit replaceSlotIndex -> does NOT replace bench, still updates codex
    const dupCommon = findSucceededPactRun(
      (seed) => {
        const base = createRun(seed, {
          starterParty: [
            { speciesId: 'echo_eave' },
            { speciesId: 'corrode_moss' },
            { speciesId: 'ember_candle' },
          ],
          content: CONTENT_PACK,
          rollStarterAffixes: true,
        });
        return makeBattleStateForPact(base, {
          targetSpeciesId: 'corrode_moss', // already owned common
          activeIndex: 0,
        });
      },
      { type: 'attempt_pact' },
    );
    expect(dupCommon.after.party.members.map((m) => m.speciesId)).toEqual([
      'echo_eave',
      'corrode_moss',
      'ember_candle',
    ]);
    expect(dupCommon.after.codex.entries['corrode_moss']?.pactedCount).toBe(2);
    expect(dupCommon.after.stats.pactsSucceeded).toBe(1);
  });

  it('(c) honors explicit replaceSlotIndex for bench slots and refuses replacing living activeIndex', () => {
    // Explicit replaceSlotIndex: 1 overrides weaker slot 2 and even allows replacing with duplicate species
    const explicitBench = findSucceededPactRun(
      (seed) => {
        const base = createRun(seed, {
          starterParty: [
            { speciesId: 'echo_eave' },
            { speciesId: 'corrode_abyss' }, // rare on slot 1
            { speciesId: 'ember_candle' }, // common on slot 2
          ],
          content: CONTENT_PACK,
          rollStarterAffixes: true,
        });
        return makeBattleStateForPact(base, {
          targetSpeciesId: 'echo_eave', // duplicate common
          activeIndex: 0,
        });
      },
      { type: 'attempt_pact', replaceSlotIndex: 1 },
    );
    expect(explicitBench.after.party.members[0]?.speciesId).toBe('echo_eave');
    expect(explicitBench.after.party.members[1]?.speciesId).toBe('echo_eave');
    expect(explicitBench.after.party.members[1]?.uid).not.toBe(
      explicitBench.after.party.members[0]?.uid,
    );
    expect(explicitBench.after.party.members[2]?.speciesId).toBe('ember_candle');

    // Explicit replaceSlotIndex: 0 (living activeIndex) falls back to bench replacement rather than replacing living active beast
    const activeProtected = findSucceededPactRun(
      (seed) => {
        const base = createRun(seed, {
          starterParty: [
            { speciesId: 'echo_eave' },
            { speciesId: 'corrode_moss' },
            { speciesId: 'ember_candle' },
          ],
          content: CONTENT_PACK,
          rollStarterAffixes: true,
        });
        return makeBattleStateForPact(base, {
          targetSpeciesId: 'seal_stele',
          activeIndex: 0,
        });
      },
      { type: 'attempt_pact', replaceSlotIndex: 0 },
    );
    expect(activeProtected.after.party.members[0]?.speciesId).toBe('echo_eave');
    expect(activeProtected.after.party.members[0]?.row).toBe('front');
    expect(activeProtected.after.party.members[2]?.speciesId).toBe('seal_stele');
    expect(activeProtected.after.party.members[2]?.row).toBe('back');
  });

  it('(d) sets level === floor, adds floor growth, rolls real affixes, applies active modify_max_hp_bp relic, records sorted codex discoveredAffixes, and round-trips through loadRunSave', () => {
    const validAffixIds = new Set(CONTENT_PACK.affixes.map((a) => a.id));
    const { before, after } = findSucceededPactRun(
      (seed) => {
        const base = createRun(seed, {
          starterParty: [
            { speciesId: 'echo_eave' },
            { speciesId: 'corrode_moss' },
            { speciesId: 'ember_candle' },
          ],
          content: CONTENT_PACK,
          rollStarterAffixes: true,
        });
        return makeBattleStateForPact(base, {
          targetSpeciesId: 'corrode_abyss', // rare, floor 3
          floor: 3,
          relics: [
            {
              id: 'relic_dark_iron_bell', // +1800 bp modify_max_hp_bp
              active: true,
              charges: 0,
              maxCharges: null,
              triggeredCount: 0,
            },
          ],
        });
      },
      { type: 'attempt_pact', replaceSlotIndex: 2 },
    );

    expect(after.phase).toBe('explore');
    const recruited = after.party.members[2];
    expect(recruited).toBeDefined();
    expect(recruited?.speciesId).toBe('corrode_abyss');
    expect(recruited?.level).toBe(3);
    expect(recruited?.row).toBe('back');
    expect(recruited?.affixes.length).toBeGreaterThanOrEqual(1);
    expect(recruited?.affixes.length).toBeLessThanOrEqual(2);
    for (const id of recruited!.affixes) {
      expect(validAffixIds.has(id)).toBe(true);
    }

    const expected = computeExpectedStatsFromAffixes(
      'corrode_abyss',
      recruited!.affixes,
      3,
      CONTENT_PACK,
      [1800],
      before.codex.globalBonusBp,
    );
    expect(recruited?.maxHp).toBe(expected.maxHp);
    expect(recruited?.atk).toBe(expected.atk);
    expect(recruited?.def).toBe(expected.def);
    expect(recruited?.spd).toBe(expected.spd);
    expect(recruited?.hp).toBeGreaterThanOrEqual(1);
    expect(recruited?.hp).toBeLessThanOrEqual(recruited!.maxHp);

    // Codex discoveredAffixes populated, deduplicated, UTF-16 sorted
    expect(after.codex.entries['corrode_abyss']?.pactedCount).toBe(1);
    expect(after.codex.entries['corrode_abyss']?.discoveredAffixes).toEqual(
      [...recruited!.affixes].sort(compareUtf16),
    );

    // loadRunSave round-trip succeeds cleanly on post-pact state
    const storage = createMemoryStorage();
    const writeRes = saveRunState(after, storage);
    expect(writeRes.ok).toBe(true);
    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(loaded.data.stateHash).toBe(stateHash(after));
      expect(stateHash(loaded.data.state)).toBe(stateHash(after));
    }

    // Target with pre-existing affixes inherits them verbatim (not re-rolled) and merges into codex
    const inherited = findSucceededPactRun(
      (seed) => {
        const base = createRun(seed, {
          starterParty: [
            { speciesId: 'echo_eave' },
            { speciesId: 'corrode_moss' },
            { speciesId: 'ember_candle' },
          ],
          content: CONTENT_PACK,
          rollStarterAffixes: true,
        });
        return makeBattleStateForPact(base, {
          targetSpeciesId: 'seal_jade',
          floor: 2,
          targetAffixes: ['affix_sharp_fang', 'affix_alkali_frost'],
        });
      },
      { type: 'attempt_pact', replaceSlotIndex: 2 },
    );
    expect(inherited.after.party.members[2]?.affixes).toEqual([
      'affix_sharp_fang',
      'affix_alkali_frost',
    ]);
    expect(inherited.after.codex.entries['seal_jade']?.discoveredAffixes).toEqual([
      'affix_alkali_frost',
      'affix_sharp_fang',
    ]);
  });
});
