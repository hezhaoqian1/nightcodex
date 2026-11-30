import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type CodexEntry,
  type CodexSnapshot,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type RunState,
  type SkillDef,
  type SpeciesDef,
  type TileKind,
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

function applyBpHalfUp(base: number, bp: number, minValue: number): number {
  if (bp === 0) {
    return Math.max(minValue, base);
  }
  return Math.max(minValue, Math.floor((base * (10000 + bp) + 5000) / 10000));
}

function computeExpectedRecruitStats(
  speciesId: string,
  affixes: readonly string[],
  floor: number,
  codexBonusBp: number,
  content: ContentPack,
  maxHpRelicDeltaBps: readonly number[] = [],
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

function buildFullCodex(content: ContentPack, overrideGlobalBonusBp?: number): CodexSnapshot {
  const entries: Record<string, CodexEntry> = {};
  for (const sp of content.species) {
    entries[sp.id] = {
      speciesId: sp.id,
      seenCount: 1,
      pactedCount: 1,
      discoveredAffixes: [],
    };
  }
  const totalSpeciesCount = content.species.length;
  return {
    entries,
    pactedSpeciesCount: totalSpeciesCount,
    totalSpeciesCount,
    globalBonusBp: overrideGlobalBonusBp ?? 1000,
  };
}

function makeBattleStateForPact(
  baseRun: RunState,
  opts: {
    readonly targetSpeciesId: string;
    readonly floor?: number;
    readonly codex?: CodexSnapshot;
    readonly relics?: RunState['relics'];
    readonly targetAffixes?: readonly string[];
  },
): RunState {
  const floor = opts.floor ?? baseRun.floor;
  const encounter =
    baseRun.dungeon.encounters.find((e) => !e.resolved) ?? baseRun.dungeon.encounters[0];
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

  return {
    ...baseRun,
    floor,
    maxFloors: Math.max(baseRun.maxFloors, floor),
    floorHostility: 0,
    dungeon: {
      ...baseRun.dungeon,
      floorIndex: floor,
    },
    relics: opts.relics ?? baseRun.relics,
    codex: opts.codex ?? baseRun.codex,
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
  for (let seed = 8801; seed < 8860; seed += 1) {
    const before = deepFreeze(buildState(seed));
    const after = step(before, input, content);
    const resolved = after.lastEvents.find((e) => e.type === 'pact_resolved');
    if (resolved !== undefined && resolved.type === 'pact_resolved' && resolved.succeeded) {
      return { before, after, seed };
    }
  }
  throw new Error('Expected at least one seed to succeed at attempt_pact');
}

function stepIntoEncounter(
  state: RunState,
  targetEncounter: EncounterNode,
  content: ContentPack,
): RunState {
  const approachDirs: readonly { readonly dx: number; readonly dy: number; readonly dir: Direction }[] = [
    { dx: 0, dy: 1, dir: 'up' },
    { dx: 0, dy: -1, dir: 'down' },
    { dx: 1, dy: 0, dir: 'left' },
    { dx: -1, dy: 0, dir: 'right' },
  ];
  const spot = approachDirs.find((d) => {
    const x = targetEncounter.pos.x + d.dx;
    const y = targetEncounter.pos.y + d.dy;
    return (
      x >= 0 &&
      x < state.dungeon.width &&
      y >= 0 &&
      y < state.dungeon.height &&
      state.dungeon.tiles[y * state.dungeon.width + x] !== 'wall' &&
      !state.dungeon.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y)
    );
  });
  if (spot === undefined) {
    throw new Error(`No open adjacent tile found for encounter ${targetEncounter.id}`);
  }
  const positioned: RunState = deepFreeze({
    ...state,
    dungeon: {
      ...state.dungeon,
      playerPos: {
        x: targetEncounter.pos.x + spot.dx,
        y: targetEncounter.pos.y + spot.dy,
      },
    },
  });
  return step(positioned, { type: 'move', dir: spot.dir }, content);
}

describe('R22 & R23 Combat / Sim Bug Fixes', () => {
  it('keeps src/sim/index.ts runtime exports strictly locked to createRun, stateHash, step', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });

  describe('R22 Finding 2 [P1]: createRecruitedCreature applies live Codex resonance globalBonusBp', () => {
    const darkIronBell = [
      {
        id: 'relic_dark_iron_bell', // +1800 bp modify_max_hp_bp
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      },
    ] as const;

    it('applies codex.globalBonusBp = 1000 + relic_dark_iron_bell on < maxSize recruit', () => {
      const fullCodex = buildFullCodex(CONTENT_PACK, 1000);
      const zeroCodex: CodexSnapshot = {
        entries: {},
        pactedSpeciesCount: 0,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: 0,
      };

      const withBonus = findSucceededPactRun(
        (seed) => {
          const base = createRun(seed, {
            starterParty: [{ speciesId: 'echo_eave' }],
            content: CONTENT_PACK,
          });
          return makeBattleStateForPact(base, {
            targetSpeciesId: 'corrode_abyss', // baseStats: hp 100, atk 18, def 11, spd 16
            floor: 2,
            codex: fullCodex,
            relics: darkIronBell,
          });
        },
        { type: 'attempt_pact' },
      );

      const withoutBonus = findSucceededPactRun(
        (seed) => {
          const base = createRun(seed, {
            starterParty: [{ speciesId: 'echo_eave' }],
            content: CONTENT_PACK,
          });
          return makeBattleStateForPact(base, {
            targetSpeciesId: 'corrode_abyss',
            floor: 2,
            codex: zeroCodex,
            relics: darkIronBell,
          });
        },
        { type: 'attempt_pact' },
      );

      expect(withBonus.after.phase).toBe('explore');
      expect(withBonus.after.party.members).toHaveLength(2);
      const recruited = withBonus.after.party.members[1]!;
      const baseline = withoutBonus.after.party.members[1]!;

      const expectedWith1000 = computeExpectedRecruitStats(
        'corrode_abyss',
        recruited.affixes,
        2,
        1000,
        CONTENT_PACK,
        [1800],
      );
      const expectedWith0 = computeExpectedRecruitStats(
        'corrode_abyss',
        baseline.affixes,
        2,
        0,
        CONTENT_PACK,
        [1800],
      );

      // 100 * 1.10 = 110; +3 (F2) = 113; * 1.18 = 133 (vs 122 without codex bonus)
      expect(expectedWith1000).toEqual({ maxHp: 133, atk: 21, def: 13, spd: 16 });
      expect(expectedWith0).toEqual({ maxHp: 122, atk: 19, def: 12, spd: 16 });

      expect(recruited.maxHp).toBe(expectedWith1000.maxHp);
      expect(recruited.atk).toBe(expectedWith1000.atk);
      expect(recruited.def).toBe(expectedWith1000.def);
      expect(recruited.spd).toBe(expectedWith1000.spd);

      expect(baseline.maxHp).toBe(expectedWith0.maxHp);
      expect(baseline.atk).toBe(expectedWith0.atk);
      expect(baseline.def).toBe(expectedWith0.def);
      expect(recruited.maxHp).toBeGreaterThan(baseline.maxHp);
      expect(recruited.atk).toBeGreaterThan(baseline.atk);
      expect(recruited.def).toBeGreaterThan(baseline.def);
    });

    it('applies codex.globalBonusBp = 1000 + affixes + relic_dark_iron_bell on full-party 3/3 replace', () => {
      const fullCodex = buildFullCodex(CONTENT_PACK, 1000);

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
          return makeBattleStateForPact(base, {
            targetSpeciesId: 'corrode_abyss',
            floor: 3,
            codex: fullCodex,
            relics: darkIronBell,
          });
        },
        { type: 'attempt_pact', replaceSlotIndex: 2 },
      );

      expect(after.phase).toBe('explore');
      expect(after.party.members).toHaveLength(3);
      const recruited = after.party.members[2]!;
      expect(recruited.speciesId).toBe('corrode_abyss');
      expect(recruited.level).toBe(3);
      expect(recruited.affixes.length).toBeGreaterThanOrEqual(1);

      const expectedWith1000 = computeExpectedRecruitStats(
        'corrode_abyss',
        recruited.affixes,
        3,
        1000,
        CONTENT_PACK,
        [1800],
      );
      const expectedWithoutCodex = computeExpectedRecruitStats(
        'corrode_abyss',
        recruited.affixes,
        3,
        0,
        CONTENT_PACK,
        [1800],
      );

      expect(recruited.maxHp).toBe(expectedWith1000.maxHp);
      expect(recruited.atk).toBe(expectedWith1000.atk);
      expect(recruited.def).toBe(expectedWith1000.def);
      expect(recruited.spd).toBe(expectedWith1000.spd);
      expect(recruited.maxHp).toBeGreaterThan(expectedWithoutCodex.maxHp);
      expect(recruited.atk).toBeGreaterThan(expectedWithoutCodex.atk);
    });
  });

  describe('R22 Finding 6a [P2]: non-finite restart seeds return action_ignored invalid_seed without throwing', () => {
    it('returns deterministic action_ignored invalid_seed for NaN, +Infinity, and -Infinity without mutating state', () => {
      const initial = deepFreeze(
        createRun(202622, {
          starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
          content: CONTENT_PACK,
        }),
      );

      for (const badSeed of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        const next = step(initial, { type: 'restart', seed: badSeed }, CONTENT_PACK);
        expect(next.tick).toBe(initial.tick + 1);
        expect(next.lastEvents).toEqual([
          {
            type: 'action_ignored',
            inputType: 'restart',
            reason: 'invalid_seed',
          },
        ]);
        expect(next.seed).toBe(initial.seed);
        expect(next.rngState).toEqual(initial.rngState);
        expect(next.phase).toBe(initial.phase);
        expect(next.floor).toBe(initial.floor);
        expect(next.party).toEqual(initial.party);
        expect(next.dungeon).toEqual(initial.dungeon);
        expect(next.codex).toEqual(initial.codex);
        expect(next.stats).toEqual(initial.stats);
        expect(next.battle).toBeNull();
      }

      // Valid finite seed and omitted seed still restart cleanly
      const validRestart = step(initial, { type: 'restart', seed: 991234 }, CONTENT_PACK);
      expect(validRestart.seed).toBe(991234);
      expect(validRestart.lastEvents).toEqual([{ type: 'run_restarted', seed: 991234 }]);

      const autoSeedRestart = step(initial, { type: 'restart' }, CONTENT_PACK);
      expect(autoSeedRestart.lastEvents[0]?.type).toBe('run_restarted');
    });
  });

  describe('R22 Finding 6b [P2]: Turn-1 on_enter enemy wipe applies applyPostBattleRecovery', () => {
    it('heals living wounded party members 10% maxHp (min 1), clears battle statuses, leaves fainted at 0 HP, and emits heal_resolved before phase_changed', () => {
      const nukeOnEnter: SkillDef = {
        id: 'test_on_enter_wipe',
        name: 'Opening Wipe',
        description: 'on_enter wipe',
        element: 'fire',
        clan: 'ember',
        trigger: 'on_enter',
        target: 'enemy_all',
        effect: 'damage',
        power: 200,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 50 }],
      };
      const species: readonly SpeciesDef[] = [
        {
          id: 'enter_nuker',
          name: 'Enter Nuker',
          title: 'Nuker',
          description: 'Wipes weak enemies on enter',
          element: 'fire',
          clan: 'ember',
          rarity: 'common',
          preferredRow: 'front',
          baseStats: { maxHp: 100, atk: 40, def: 10, spd: 14 },
          skillIds: ['test_on_enter_wipe'],
          baseHostility: 0,
          visualSeed: 1,
          silhouetteId: 'ember_candle',
          accentToken: 'ember',
        },
        {
          id: 'wounded_ally',
          name: 'Wounded Ally',
          title: 'Ally',
          description: 'Bench ally',
          element: 'water',
          clan: 'echo',
          rarity: 'common',
          preferredRow: 'back',
          baseStats: { maxHp: 50, atk: 12, def: 10, spd: 10 },
          skillIds: [],
          baseHostility: 0,
          visualSeed: 2,
          silhouetteId: 'echo_eave',
          accentToken: 'echo',
        },
        {
          id: 'fainted_ally',
          name: 'Fainted Ally',
          title: 'Fainted',
          description: 'Bench fainted',
          element: 'wood',
          clan: 'corrode',
          rarity: 'common',
          preferredRow: 'back',
          baseStats: { maxHp: 60, atk: 12, def: 10, spd: 10 },
          skillIds: [],
          baseHostility: 0,
          visualSeed: 3,
          silhouetteId: 'corrode_moss',
          accentToken: 'corrode',
        },
        {
          id: 'glass_target',
          name: 'Glass Target',
          title: 'Glass',
          description: 'Very low HP enemy',
          element: 'wood',
          clan: 'corrode',
          rarity: 'common',
          preferredRow: 'front',
          baseStats: { maxHp: 10, atk: 6, def: 1, spd: 5 },
          skillIds: [],
          baseHostility: 0,
          visualSeed: 4,
          silhouetteId: 'corrode_moss',
          accentToken: 'corrode',
        },
      ];
      const wipePack: ContentPack = {
        version: 1,
        species,
        skills: [nukeOnEnter],
        affixes: [],
        relics: [],
        encounters: [
          { floorMin: 1, floorMax: 1, speciesId: 'glass_target', weight: 10, tier: 'common' },
        ],
      };

      const base = createRun(9701, {
        starterParty: [
          { speciesId: 'enter_nuker' },
          { speciesId: 'wounded_ally' },
          { speciesId: 'fainted_ally' },
        ],
        content: wipePack,
      });
      const targetEncounter = base.dungeon.encounters.find((e) => !e.resolved);
      expect(targetEncounter).toBeDefined();

      const woundedBeforeBattle: RunState = {
        ...base,
        party: {
          ...base.party,
          members: [
            {
              ...base.party.members[0]!,
              hp: 40,
              maxHp: 100,
              statuses: [
                { id: 'corrode', stacks: 2, duration: 2 },
                { id: 'vulnerable', stacks: 1, duration: 1 },
              ],
            },
            {
              ...base.party.members[1]!,
              hp: 25,
              maxHp: 50,
              statuses: [{ id: 'seal', stacks: 2, duration: 2 }],
            },
            {
              ...base.party.members[2]!,
              hp: 0,
              maxHp: 60,
              statuses: [{ id: 'corrode', stacks: 1, duration: 1 }],
            },
          ],
        },
      };

      const afterWipe = stepIntoEncounter(woundedBeforeBattle, targetEncounter!, wipePack);
      const afterWipeReplay = stepIntoEncounter(woundedBeforeBattle, targetEncounter!, wipePack);
      expect(stateHash(afterWipe)).toBe(stateHash(afterWipeReplay));

      expect(afterWipe.phase).toBe('explore');
      expect(afterWipe.battle).toBeNull();
      expect(afterWipe.stats.battlesWon).toBe(1);
      expect(
        afterWipe.dungeon.encounters.find((e) => e.id === targetEncounter!.id)?.resolved,
      ).toBe(true);

      // Post-battle recovery (+10% maxHp min 1) + battle statuses cleared; fainted member stays at 0 HP
      expect(afterWipe.party.members[0]?.hp).toBe(50);
      expect(afterWipe.party.members[0]?.statuses).toEqual([]);
      expect(afterWipe.party.members[1]?.hp).toBe(30);
      expect(afterWipe.party.members[1]?.statuses).toEqual([]);
      expect(afterWipe.party.members[2]?.hp).toBe(0);
      expect(afterWipe.party.members[2]?.statuses).toEqual([]);

      // heal_resolved events emitted for living wounded allies BEFORE phase_changed battle -> explore
      const m0Uid = woundedBeforeBattle.party.members[0]!.uid;
      const m1Uid = woundedBeforeBattle.party.members[1]!.uid;
      const healIndices = afterWipe.lastEvents
        .map((ev, idx) => ({ ev, idx }))
        .filter((x) => x.ev.type === 'heal_resolved');
      const phaseIdx = afterWipe.lastEvents.findIndex(
        (ev) => ev.type === 'phase_changed' && ev.from === 'battle' && ev.to === 'explore',
      );
      expect(phaseIdx).toBeGreaterThan(-1);
      expect(healIndices.map((x) => x.ev)).toEqual([
        { type: 'heal_resolved', actorUid: m0Uid, targetUid: m0Uid, amount: 10, resultingHp: 50 },
        { type: 'heal_resolved', actorUid: m1Uid, targetUid: m1Uid, amount: 5, resultingHp: 30 },
      ]);
      for (const h of healIndices) {
        expect(h.idx).toBeLessThan(phaseIdx);
      }
    });
  });

  describe('R23 [P2-3]: resolveEncounterEnemySlots falls back to common tier on boss floors without boss/elite entries', () => {
    it('spawns authored common enemySlots[] formation when boss floor has only common encounter entries', () => {
      const commonOnlyBossPack: ContentPack = {
        version: 1,
        species: [
          {
            id: 'hero_lead',
            name: 'Hero Lead',
            title: 'Lead',
            description: 'Hero',
            element: 'water',
            clan: 'echo',
            rarity: 'common',
            preferredRow: 'front',
            baseStats: { maxHp: 120, atk: 16, def: 10, spd: 12 },
            skillIds: [],
            baseHostility: 0,
            visualSeed: 10,
            silhouetteId: 'echo_eave',
            accentToken: 'echo',
          },
          {
            id: 'common_front_boss',
            name: 'Common Front',
            title: 'Front',
            description: 'Promoted common lead',
            element: 'earth',
            clan: 'seal',
            rarity: 'common',
            preferredRow: 'front',
            baseStats: { maxHp: 90, atk: 12, def: 9, spd: 10 },
            skillIds: [],
            baseHostility: 10,
            visualSeed: 11,
            silhouetteId: 'seal_stele',
            accentToken: 'seal',
          },
          {
            id: 'common_back_wing',
            name: 'Common Back Wing',
            title: 'Wing',
            description: 'Authored backline partner',
            element: 'wood',
            clan: 'corrode',
            rarity: 'common',
            preferredRow: 'back',
            baseStats: { maxHp: 70, atk: 11, def: 7, spd: 13 },
            skillIds: [],
            baseHostility: 10,
            visualSeed: 12,
            silhouetteId: 'corrode_moss',
            accentToken: 'corrode',
          },
        ],
        skills: [],
        affixes: [],
        relics: [],
        encounters: [
          {
            encounterId: 'enc_common_duo_f3',
            floorMin: 1,
            floorMax: 3,
            speciesId: 'common_front_boss',
            weight: 10,
            tier: 'common',
            enemySlots: [
              { speciesId: 'common_front_boss', row: 'front', levelScaleBp: 1000, extraShield: 4 },
              { speciesId: 'common_back_wing', row: 'back', levelScaleBp: 800, extraShield: 6 },
            ],
          },
        ],
      };

      let run = createRun(5503, {
        starterParty: [{ speciesId: 'hero_lead' }],
        content: commonOnlyBossPack,
        maxFloors: 3,
      });
      // Descend F1 -> F2 -> F3 (boss floor)
      for (const _ of [2, 3]) {
        run = step(
          deepFreeze({
            ...run,
            dungeon: { ...run.dungeon, playerPos: run.dungeon.stairsPos, stairsUnlocked: true },
          }),
          { type: 'descend' },
          commonOnlyBossPack,
        );
      }

      expect(run.floor).toBe(3);
      expect(run.dungeon.isBossFloor).toBe(true);
      const bossNode = run.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
      expect(bossNode).toBeDefined();
      expect(bossNode?.speciesId).toBe('common_front_boss');

      const bossBattle = stepIntoEncounter(run, bossNode!, commonOnlyBossPack);
      expect(bossBattle.phase).toBe('battle');
      expect(bossBattle.battle?.isBoss).toBe(true);
      expect(bossBattle.battle?.enemies).toHaveLength(2);
      expect(bossBattle.battle?.enemies[0]?.speciesId).toBe('common_front_boss');
      expect(bossBattle.battle?.enemies[0]?.row).toBe('front');
      expect(bossBattle.battle?.enemies[1]?.speciesId).toBe('common_back_wing');
      expect(bossBattle.battle?.enemies[1]?.row).toBe('back');
      expect(bossBattle.battle?.enemies[1]?.shield).toBeGreaterThanOrEqual(6);
    });
  });

  describe('R23 [P2-2]: Vault plunder skips boss encounters and gates behind-wall alerts by walkable BFS <= alertRadius + 4', () => {
    it('leaves nearby boss idle and behind-wall enemy (manhattan <= 9, walkDist > 13) idle while alerting reachable enemy', () => {
      // Build a 12x12 floor with a vertical wall dividing x=5 except a single opening at y=10:
      // Vault at (4, 1):
      // - boss_nearby at (2, 1): manhattan=2, walkDist=2 -> MUST stay 'idle' (boss skipped)
      // - reachable_common at (4, 5): manhattan=4, walkDist=4 -> MUST switch to 'chasing'
      // - behind_wall_common at (6, 1): manhattan=2 (<= 9), but must go down to y=10 and back up:
      //   (4,1)->(4,10)=9, (4,10)->(6,10)=2, (6,10)->(6,1)=9 => walkDist = 20 > 13 (9 + 4) -> MUST stay 'idle'!
      const width = 12;
      const height = 12;
      const tiles: TileKind[] = [];
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
          const isDividerWall = x === 5 && y >= 1 && y <= 9;
          tiles.push(isBorder || isDividerWall ? 'wall' : 'floor');
        }
      }
      const totalTiles = width * height;
      const base = createRun(7711, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        vaultMode: true,
      });

      const vaultPos = { x: 4, y: 1 };
      const vaultState: RunState = deepFreeze({
        ...base,
        phase: 'explore',
        pendingVaultId: 'vault_f1_0',
        dungeon: {
          ...base.dungeon,
          width,
          height,
          tiles,
          playerPos: vaultPos,
          stairsPos: { x: 10, y: 10 },
          shrines: [],
          vaults: [
            {
              id: 'vault_f1_0',
              pos: vaultPos,
              opened: false,
              alertRadius: 9,
            },
          ],
          encounters: [
            {
              id: 'enc_boss_near',
              speciesId: 'seal_stele',
              pos: { x: 2, y: 1 },
              tier: 'boss',
              aiState: 'idle',
              aggroRadius: 3,
              resolved: false,
            },
            {
              id: 'enc_behind_wall',
              speciesId: 'corrode_moss',
              pos: { x: 6, y: 1 },
              tier: 'common',
              aiState: 'idle',
              aggroRadius: 3,
              resolved: false,
            },
            {
              id: 'enc_reachable',
              speciesId: 'ember_candle',
              pos: { x: 4, y: 5 },
              tier: 'common',
              aiState: 'idle',
              aggroRadius: 3,
              resolved: false,
            },
          ],
          visible: new Array<boolean>(totalTiles).fill(true),
          explored: new Array<boolean>(totalTiles).fill(true),
        },
      });

      const afterPlunder = step(vaultState, { type: 'choose_vault', choice: 'plunder' }, CONTENT_PACK);
      const bossAfter = afterPlunder.dungeon.encounters.find((e) => e.id === 'enc_boss_near');
      const behindWallAfter = afterPlunder.dungeon.encounters.find(
        (e) => e.id === 'enc_behind_wall',
      );
      const reachableAfter = afterPlunder.dungeon.encounters.find((e) => e.id === 'enc_reachable');

      expect(bossAfter?.aiState).toBe('idle');
      expect(behindWallAfter?.aiState).toBe('idle');
      expect(reachableAfter?.aiState).toBe('chasing');

      const vaultEvent = afterPlunder.lastEvents.find((e) => e.type === 'vault_resolved');
      expect(vaultEvent).toBeDefined();
      if (vaultEvent?.type === 'vault_resolved') {
        expect(vaultEvent.choice).toBe('plunder');
        expect(vaultEvent.alertedEncounterIds).toEqual(['enc_reachable']);
      }
    });

    it('documents Vault plunder boss exclusion and walkable BFS distance <= alertRadius + 4 in docs/API.md', () => {
      const apiDoc = readFileSync(resolve(process.cwd(), 'docs/API.md'), 'utf8');
      expect(apiDoc).toMatch(/plunder[\s\S]{0,600}boss[\s\S]{0,200}alertRadius \+ 4/i);
      expect(apiDoc).toMatch(/choose_vault[\s\S]{0,600}boss[\s\S]{0,200}alertRadius \+ 4/i);
    });
  });
});
