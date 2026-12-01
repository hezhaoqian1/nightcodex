import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type PactBreakdown,
  type RelicInstance,
  type RunState,
  type SkillDef,
} from '../src/sim/index';

function createMemoryStorage(): StorageLike {
  const store = new Map<string, string>();
  return {
    getItem(key: string): string | null {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      store.set(key, value);
    },
    removeItem(key: string): void {
      store.delete(key);
    },
  };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function clampBp(value: number): number {
  return Math.max(500, Math.min(9500, Math.floor(value)));
}

function stepIntoEncounter(
  state: RunState,
  targetEncounter: EncounterNode,
  content: ContentPack = CONTENT_PACK,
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
  const entered = step(positioned, { type: 'move', dir: spot.dir }, content);
  if (entered.phase !== 'battle' || entered.battle === null) {
    throw new Error(`Expected battle phase after stepping into ${targetEncounter.id}`);
  }
  return entered;
}

function enterFirstBattle(
  seed: number,
  opts: {
    readonly starterParty?: readonly { readonly speciesId: string; readonly affixes?: readonly string[] }[];
    readonly startingRelicIds?: readonly string[];
    readonly content?: ContentPack;
  } = {},
): RunState {
  const content = opts.content ?? CONTENT_PACK;
  const run = createRun(seed, {
    starterParty: opts.starterParty ?? [{ speciesId: 'echo_eave' }],
    ...(opts.startingRelicIds !== undefined ? { startingRelicIds: opts.startingRelicIds } : {}),
    content,
  });
  const enc = run.dungeon.encounters.find((e) => !e.resolved);
  if (enc === undefined) {
    throw new Error('Expected at least one unresolved encounter');
  }
  return stepIntoEncounter(run, enc, content);
}

function makeRelic(id: string): RelicInstance {
  return { id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 };
}

function buildCustomPactBattle(
  seed: number,
  opts: {
    readonly partySpecs: readonly {
      readonly speciesId: string;
      readonly affixes?: readonly string[];
      readonly hp?: number;
      readonly shield?: number;
      readonly charge?: number;
      readonly level?: number;
    }[];
    readonly targetSpeciesId: string;
    readonly targetAffixes?: readonly string[];
    readonly addSecondEnemy?: boolean;
    readonly relics?: readonly RelicInstance[];
  },
): RunState {
  const run = createRun(seed, {
    starterParty: opts.partySpecs.map((p) => ({
      speciesId: p.speciesId,
      ...(p.affixes !== undefined ? { affixes: p.affixes } : {}),
    })),
    content: CONTENT_PACK,
  });
  const enc = run.dungeon.encounters.find((e) => !e.resolved);
  if (enc === undefined) {
    throw new Error('Expected unresolved encounter');
  }
  const targetDef = CONTENT_PACK.species.find((s) => s.id === opts.targetSpeciesId);
  if (targetDef === undefined) {
    throw new Error(`Unknown species ${opts.targetSpeciesId}`);
  }
  const partnerDef = CONTENT_PACK.species.find((s) => s.id === 'corrode_moss')!;

  const members: CreatureInstance[] = run.party.members.map((member, idx) => {
    const spec = opts.partySpecs[idx];
    return {
      ...member,
      hp: spec?.hp !== undefined ? spec.hp : member.maxHp,
      shield: spec?.shield !== undefined ? spec.shield : 5 + idx * 3,
      charge: spec?.charge !== undefined ? spec.charge : 1 + idx,
      level: spec?.level !== undefined ? spec.level : 2 + idx,
      hostility: 0,
      spd: 40, // player always acts before slow enemy
    };
  });

  const targetEnemy: CreatureInstance = {
    uid: 'enemy_target_0',
    speciesId: targetDef.id,
    element: targetDef.element,
    clan: targetDef.clan,
    row: 'front',
    level: 1,
    hp: Math.max(1, Math.floor(targetDef.baseStats.maxHp / 4)),
    maxHp: targetDef.baseStats.maxHp,
    shield: 0,
    atk: targetDef.baseStats.atk,
    def: targetDef.baseStats.def,
    spd: 2,
    charge: 0,
    maxCharge: 4,
    weakness: 5,
    hostility: 0,
    skillIds: [...targetDef.skillIds],
    affixes: opts.targetAffixes ?? ['affix_steady_aura'],
    statuses: [],
  };

  const partnerEnemy: CreatureInstance = {
    uid: 'enemy_partner_1',
    speciesId: partnerDef.id,
    element: partnerDef.element,
    clan: partnerDef.clan,
    row: 'back',
    level: 1,
    hp: partnerDef.baseStats.maxHp,
    maxHp: partnerDef.baseStats.maxHp,
    shield: 0,
    atk: partnerDef.baseStats.atk,
    def: partnerDef.baseStats.def,
    spd: 1,
    charge: 0,
    maxCharge: 4,
    weakness: 0,
    hostility: 0,
    skillIds: ['echo_lullaby'], // zero-damage ally heal/buff so surviving enemy doesn't chip slot 0 HP
    affixes: [],
    statuses: [],
  };

  const enemies = opts.addSecondEnemy === true ? [targetEnemy, partnerEnemy] : [targetEnemy];

  return {
    ...run,
    floorHostility: 0,
    party: {
      ...run.party,
      members,
      activeIndex: 0,
    },
    relics: opts.relics ?? run.relics,
    phase: 'battle',
    battle: {
      turn: 1,
      encounterId: enc.id,
      enemies,
      enemyIntents: [],
      enemyEnrageStacks: 0,
      enemyShieldBroken: true,
      enemyAdvantageHits: 2,
      brokenEnemyUids: [targetEnemy.uid],
      enemyAdvantageHitsByUid: { [targetEnemy.uid]: 2 },
      skillCooldowns: {},
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactTargetUid: targetEnemy.uid,
      pactFactors: {
        weakness: 5,
        sameClanCount: members.filter((m) => m.hp > 0 && m.clan === targetEnemy.clan).length,
        hostility: 0,
        chanceBp: 9500,
        breakdown: {
          baseBp: targetDef.basePactBp ?? 2500,
          weaknessBp: 4000,
          sameClanBp: members.filter((m) => m.hp > 0 && m.clan === targetEnemy.clan).length * 800,
          hostilityPenaltyBp: 0,
        },
        bondCondition: targetDef.bondCondition ?? null,
        conditionMet: true,
      },
      awaitingAction: 'player',
      isBoss: enc.tier === 'boss',
    },
  };
}

function findSucceededPact(
  buildState: (seed: number) => RunState,
  input: { readonly type: 'attempt_pact'; readonly targetIndex?: number; readonly replaceSlotIndex?: number },
): { readonly before: RunState; readonly after: RunState; readonly seed: number } {
  for (let seed = 9101; seed < 9180; seed += 1) {
    const before = deepFreeze(buildState(seed));
    const after = step(before, input, CONTENT_PACK);
    const resolved = after.lastEvents.find((e) => e.type === 'pact_resolved');
    if (resolved !== undefined && resolved.type === 'pact_resolved' && resolved.succeeded) {
      return { before, after, seed };
    }
  }
  throw new Error('Expected at least one deterministic seed to succeed at attempt_pact');
}

function writeTamperedRunPayload(storage: StorageLike, tamperedState: RunState): void {
  const payload = {
    schemaVersion: SAVE_SCHEMA_VERSION,
    savedAt: 1700000000000,
    stateHash: stateHash(tamperedState),
    state: tamperedState,
  };
  storage.setItem(RUN_STORAGE_KEY, JSON.stringify(payload));
}

describe('Core Feature #2: Full-Party Codex-Only Pact (`replaceSlotIndex: -1`)', () => {
  it('binds a higher-rarity enemy into Codex while preserving all 3 squad members bit-for-bit, contrasting undefined and explicit 1/2 replacement', () => {
    const partySpecs = [
      { speciesId: 'echo_eave', affixes: ['affix_steady_aura'], hp: 42, shield: 9, charge: 2, level: 3 },
      { speciesId: 'corrode_moss', affixes: ['affix_spirit_calm'], hp: 31, shield: 6, charge: 1, level: 2 },
      { speciesId: 'ember_candle', affixes: ['affix_gentle_aura'], hp: 20, shield: 4, charge: 3, level: 2 },
    ] as const;

    // 1. Two-enemy battle: battle continues after binding enemy 0 so post-battle recovery does NOT run,
    //    proving all 3 squad members stay 100% bit-for-bit identical under replaceSlotIndex: -1.
    const codexOnlyDuo = findSucceededPact(
      (seed) =>
        buildCustomPactBattle(seed, {
          partySpecs,
          targetSpeciesId: 'seal_script', // rare species -> auto-replace WOULD replace weakest bench slot
          targetAffixes: ['affix_quiet_bell'],
          addSecondEnemy: true,
        }),
      { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: -1 },
    );

    expect(codexOnlyDuo.after.phase).toBe('battle');
    expect(codexOnlyDuo.after.party.members).toEqual(codexOnlyDuo.before.party.members);
    expect(codexOnlyDuo.after.party.activeIndex).toBe(codexOnlyDuo.before.party.activeIndex);
    expect(codexOnlyDuo.after.stats.pactsSucceeded).toBe(codexOnlyDuo.before.stats.pactsSucceeded + 1);
    expect(codexOnlyDuo.after.stats.newlyPactedSpeciesIds).toContain('seal_script');
    expect(codexOnlyDuo.after.codex.entries['seal_script']?.pactedCount).toBe(1);
    expect(codexOnlyDuo.after.codex.entries['seal_script']?.discoveredAffixes).toContain('affix_quiet_bell');
    expect(codexOnlyDuo.after.battle?.enemies[0]?.hp).toBe(0);

    // 2. Contrast on the EXACT same seed: replaceSlotIndex: undefined auto-replaces weakest bench slot (slot 2),
    //    replaceSlotIndex: 1 replaces slot 1, and replaceSlotIndex: 2 replaces slot 2.
    const autoReplace = step(
      codexOnlyDuo.before,
      { type: 'attempt_pact', targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(autoReplace.party.members[0]).toEqual(codexOnlyDuo.before.party.members[0]);
    expect(autoReplace.party.members[1]).toEqual(codexOnlyDuo.before.party.members[1]);
    expect(autoReplace.party.members[2]?.speciesId).toBe('seal_script');

    const replaceSlot1 = step(
      codexOnlyDuo.before,
      { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: 1 },
      CONTENT_PACK,
    );
    expect(replaceSlot1.party.members[0]).toEqual(codexOnlyDuo.before.party.members[0]);
    expect(replaceSlot1.party.members[1]?.speciesId).toBe('seal_script');
    expect(replaceSlot1.party.members[2]).toEqual(codexOnlyDuo.before.party.members[2]);

    const replaceSlot2 = step(
      codexOnlyDuo.before,
      { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: 2 },
      CONTENT_PACK,
    );
    expect(replaceSlot2.party.members[0]).toEqual(codexOnlyDuo.before.party.members[0]);
    expect(replaceSlot2.party.members[1]).toEqual(codexOnlyDuo.before.party.members[1]);
    expect(replaceSlot2.party.members[2]?.speciesId).toBe('seal_script');

    // 3. Sole-enemy victory with full-HP 3/3 squad (shield: 0 since post-battle victory clears battle shields):
    //    battle resolves to 'explore', encounter resolved, and all 3 party creatures remain intact bit-for-bit.
    const fullHpPartySpecs = [
      { speciesId: 'echo_eave', affixes: ['affix_steady_aura'], shield: 0, charge: 2, level: 3 },
      { speciesId: 'corrode_moss', affixes: ['affix_spirit_calm'], shield: 0, charge: 1, level: 2 },
      { speciesId: 'ember_candle', affixes: ['affix_gentle_aura'], shield: 0, charge: 3, level: 2 },
    ] as const;
    const codexOnlyWin = findSucceededPact(
      (seed) =>
        buildCustomPactBattle(seed, {
          partySpecs: fullHpPartySpecs,
          targetSpeciesId: 'seal_script',
          targetAffixes: ['affix_vermilion_seal'],
          addSecondEnemy: false,
        }),
      { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: -1 },
    );
    expect(codexOnlyWin.after.phase).toBe('explore');
    expect(codexOnlyWin.after.battle).toBeNull();
    expect(codexOnlyWin.after.party.members).toEqual(codexOnlyWin.before.party.members);
    expect(codexOnlyWin.after.stats.battlesWon).toBe(codexOnlyWin.before.stats.battlesWon + 1);
    expect(codexOnlyWin.after.stats.pactsSucceeded).toBe(codexOnlyWin.before.stats.pactsSucceeded + 1);
    expect(codexOnlyWin.after.stats.newlyPactedSpeciesIds).toContain('seal_script');
    expect(codexOnlyWin.after.codex.entries['seal_script']?.pactedCount).toBe(1);
    expect(codexOnlyWin.after.codex.entries['seal_script']?.discoveredAffixes).toContain('affix_vermilion_seal');
    expect(
      codexOnlyWin.after.lastEvents.some(
        (e) => e.type === 'pact_resolved' && e.succeeded && e.speciesId === 'seal_script',
      ),
    ).toBe(true);
    expect(
      codexOnlyWin.after.lastEvents.some(
        (e) => e.type === 'phase_changed' && e.from === 'battle' && e.to === 'explore',
      ),
    ).toBe(true);

    // 4. Determinism & save/load round-trip after Codex-only bind victory
    const codexStorage = createMemoryStorage();
    expect(saveRunState(codexOnlyWin.after, codexStorage).ok).toBe(true);
    const codexLoaded = loadRunSave(codexStorage);
    expect(codexLoaded.status).toBe('ok');
    if (codexLoaded.status === 'ok') {
      expect(codexLoaded.data.state.party.members).toEqual(codexOnlyWin.before.party.members);
      expect(codexLoaded.data.state.stats.newlyPactedSpeciesIds).toContain('seal_script');
      expect(stateHash(codexLoaded.data.state)).toBe(stateHash(codexOnlyWin.after));
    }
  });

  it('honors replaceSlotIndex: -1 even when a bench ally is fainted (unlike undefined which replaces the fainted slot)', () => {
    const partyWithFaintedBench = [
      { speciesId: 'echo_eave', hp: 40, shield: 5, charge: 2, level: 2 },
      { speciesId: 'corrode_moss', hp: 0, shield: 0, charge: 1, level: 2 },
      { speciesId: 'ember_candle', hp: 35, shield: 3, charge: 1, level: 2 },
    ] as const;

    const codexOnly = findSucceededPact(
      (seed) =>
        buildCustomPactBattle(seed, {
          partySpecs: partyWithFaintedBench,
          targetSpeciesId: 'seal_script',
          addSecondEnemy: true,
        }),
      { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: -1 },
    );

    expect(codexOnly.after.party.members).toEqual(codexOnly.before.party.members);
    expect(codexOnly.after.party.members[1]?.speciesId).toBe('corrode_moss');
    expect(codexOnly.after.party.members[1]?.hp).toBe(0);
    expect(codexOnly.after.stats.newlyPactedSpeciesIds).toContain('seal_script');

    // Contrast: undefined replaces the fainted bench slot (index 1)
    const autoReplace = step(
      codexOnly.before,
      { type: 'attempt_pact', targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(autoReplace.party.members[1]?.speciesId).toBe('seal_script');
    expect(autoReplace.party.members[1]?.hp).toBeGreaterThan(0);
  });
});

describe('Core Feature #2: Honest `PactBreakdown.bonusBp` & Save/Load Validation', () => {
  it('omits bonusBp when net modifier is 0, exposes positive/negative/affix/clamped bonusBp honestly, and preserves chanceBp arithmetic', () => {
    // 1. Zero pact modifiers -> bonusBp MUST be strictly omitted for zero stateHash drift
    const neutralBattle = enterFirstBattle(9201, {
      starterParty: [{ speciesId: 'echo_eave' }],
    });
    const neutralFactors = neutralBattle.battle!.pactFactors;
    expect('bonusBp' in neutralFactors.breakdown).toBe(false);
    expect(neutralFactors.breakdown.bonusBp).toBeUndefined();
    expect(neutralFactors.chanceBp).toBe(
      clampBp(
        neutralFactors.breakdown.baseBp +
          neutralFactors.breakdown.weaknessBp +
          neutralFactors.breakdown.sameClanBp -
          neutralFactors.breakdown.hostilityPenaltyBp,
      ),
    );
    // Hash invariance vs explicit 4-key legacy breakdown shape
    const legacyShapeBreakdown: PactBreakdown = {
      baseBp: neutralFactors.breakdown.baseBp,
      weaknessBp: neutralFactors.breakdown.weaknessBp,
      sameClanBp: neutralFactors.breakdown.sameClanBp,
      hostilityPenaltyBp: neutralFactors.breakdown.hostilityPenaltyBp,
    };
    expect(stateHash(neutralBattle)).toBe(
      stateHash({
        ...neutralBattle,
        battle: {
          ...neutralBattle.battle!,
          pactFactors: {
            ...neutralFactors,
            breakdown: legacyShapeBreakdown,
          },
        },
      }),
    );

    // 2. Positive relic modifier (relic_vermilion_cord: +1800 bp)
    const posRelicBattle = enterFirstBattle(9201, {
      starterParty: [{ speciesId: 'echo_eave' }],
      startingRelicIds: ['relic_vermilion_cord'],
    });
    const posFactors = posRelicBattle.battle!.pactFactors;
    expect(posFactors.breakdown.bonusBp).toBe(1800);
    expect(posFactors.chanceBp).toBe(
      clampBp(
        posFactors.breakdown.baseBp +
          posFactors.breakdown.weaknessBp +
          posFactors.breakdown.sameClanBp -
          posFactors.breakdown.hostilityPenaltyBp +
          (posFactors.breakdown.bonusBp ?? 0),
      ),
    );

    // 3. Negative relic modifier (relic_ember_wick: -2400 bp)
    const negRelicBattle = enterFirstBattle(9201, {
      starterParty: [{ speciesId: 'echo_eave' }],
      startingRelicIds: ['relic_ember_wick'],
    });
    const negFactors = negRelicBattle.battle!.pactFactors;
    expect(negFactors.breakdown.bonusBp).toBe(-2400);
    expect(negFactors.chanceBp).toBe(
      clampBp(
        negFactors.breakdown.baseBp +
          negFactors.breakdown.weaknessBp +
          negFactors.breakdown.sameClanBp -
          negFactors.breakdown.hostilityPenaltyBp +
          (negFactors.breakdown.bonusBp ?? 0),
      ),
    );

    // 4. Combined active affix (+500) + positive relic (+400) + negative relic (-100) = +800;
    //    switching active slot to an ally without pact affix drops bonusBp from +800 to +300!
    const comboBattle = enterFirstBattle(9201, {
      starterParty: [
        { speciesId: 'echo_eave', affixes: ['affix_spirit_calm'] },
        { speciesId: 'corrode_moss' },
      ],
      startingRelicIds: ['relic_oath_snare', 'relic_echo_bell'],
    });
    expect(comboBattle.battle!.pactFactors.breakdown.bonusBp).toBe(800);
    expect(comboBattle.battle!.pactFactors.chanceBp).toBe(
      clampBp(
        comboBattle.battle!.pactFactors.breakdown.baseBp +
          comboBattle.battle!.pactFactors.breakdown.weaknessBp +
          comboBattle.battle!.pactFactors.breakdown.sameClanBp -
          comboBattle.battle!.pactFactors.breakdown.hostilityPenaltyBp +
          (comboBattle.battle!.pactFactors.breakdown.bonusBp ?? 0),
      ),
    );

    const afterSwitch = step(comboBattle, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    if (afterSwitch.phase === 'battle' && afterSwitch.battle !== null) {
      expect(afterSwitch.battle.pactFactors.breakdown.bonusBp).toBe(300);
      expect(afterSwitch.battle.pactFactors.chanceBp).toBe(
        clampBp(
          afterSwitch.battle.pactFactors.breakdown.baseBp +
            afterSwitch.battle.pactFactors.breakdown.weaknessBp +
            afterSwitch.battle.pactFactors.breakdown.sameClanBp -
            afterSwitch.battle.pactFactors.breakdown.hostilityPenaltyBp +
            (afterSwitch.battle.pactFactors.breakdown.bonusBp ?? 0),
        ),
      );
    }

    // 5. Net cancellation to exact 0 (+400 - 100 - 300 = 0) MUST omit bonusBp
    const cancelledBattle = enterFirstBattle(9201, {
      starterParty: [{ speciesId: 'echo_eave' }],
      startingRelicIds: ['relic_oath_snare', 'relic_echo_bell', 'relic_shadow_compass'],
    });
    expect('bonusBp' in cancelledBattle.battle!.pactFactors.breakdown).toBe(false);
    expect(cancelledBattle.battle!.pactFactors.breakdown.bonusBp).toBeUndefined();

    // 6. Clamping at +5000 and -5000
    const clampedPosBattle = enterFirstBattle(9201, {
      starterParty: [{ speciesId: 'echo_eave' }],
      startingRelicIds: ['relic_vermilion_cord', 'relic_cinnabar_casket', 'relic_incense_censer'],
    });
    expect(clampedPosBattle.battle!.pactFactors.breakdown.bonusBp).toBe(5000);

    const clampedNegBattle = enterFirstBattle(9201, {
      starterParty: [{ speciesId: 'echo_eave' }],
      startingRelicIds: ['relic_breach_lock', 'relic_ember_wick', 'relic_beacon_brazier'],
    });
    expect(clampedNegBattle.battle!.pactFactors.breakdown.bonusBp).toBe(-5000);
  });

  it('round-trips positive & negative bonusBp, loads legacy undefined bonusBp saves, and rejects tampered bonusBp as invalid_run_fields', () => {
    // 1. Round-trip positive bonusBp (+2300 = relic_vermilion_cord +1800 + affix_spirit_calm +500)
    const posStorage = createMemoryStorage();
    const posBattle = enterFirstBattle(9211, {
      starterParty: [{ speciesId: 'echo_eave', affixes: ['affix_spirit_calm'] }],
      startingRelicIds: ['relic_vermilion_cord'],
    });
    expect(posBattle.battle!.pactFactors.breakdown.bonusBp).toBe(2300);
    expect(saveRunState(posBattle, posStorage).ok).toBe(true);
    const posLoaded = loadRunSave(posStorage);
    expect(posLoaded.status).toBe('ok');
    if (posLoaded.status === 'ok') {
      expect(posLoaded.data.state.battle?.pactFactors.breakdown.bonusBp).toBe(2300);
      expect(stateHash(posLoaded.data.state)).toBe(stateHash(posBattle));
    }

    // 2. Round-trip negative bonusBp (-100 = starting relic relic_echo_bell, and -2400 = shrine-acquired relic_ember_wick)
    const negStorage = createMemoryStorage();
    const negBattle = enterFirstBattle(9211, {
      starterParty: [{ speciesId: 'echo_eave' }],
      startingRelicIds: ['relic_echo_bell'],
    });
    expect(negBattle.battle!.pactFactors.breakdown.bonusBp).toBe(-100);
    expect(saveRunState(negBattle, negStorage).ok).toBe(true);
    const negLoaded = loadRunSave(negStorage);
    expect(negLoaded.status).toBe('ok');
    if (negLoaded.status === 'ok') {
      expect(negLoaded.data.state.battle?.pactFactors.breakdown.bonusBp).toBe(-100);
      expect(stateHash(negLoaded.data.state)).toBe(stateHash(negBattle));
    }

    // Also verify heavy negative bonusBp (-2400) via a shrine-acquired relic_ember_wick
    const baseForShrine = createRun(9211, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const shrineEnc = baseForShrine.dungeon.encounters.find((e) => !e.resolved)!;
    const withShrineRelic: RunState = {
      ...baseForShrine,
      dungeon: {
        ...baseForShrine.dungeon,
        shrines: baseForShrine.dungeon.shrines.map((sh, i) => (i === 0 ? { ...sh, claimed: true } : sh)),
      },
      relics: [makeRelic('relic_ember_wick')],
    };
    const heavyNegBattle = stepIntoEncounter(withShrineRelic, shrineEnc, CONTENT_PACK);
    expect(heavyNegBattle.battle!.pactFactors.breakdown.bonusBp).toBe(-2400);
    const heavyNegStorage = createMemoryStorage();
    expect(saveRunState(heavyNegBattle, heavyNegStorage).ok).toBe(true);
    const heavyNegLoaded = loadRunSave(heavyNegStorage);
    expect(heavyNegLoaded.status).toBe('ok');
    if (heavyNegLoaded.status === 'ok') {
      expect(heavyNegLoaded.data.state.battle?.pactFactors.breakdown.bonusBp).toBe(-2400);
      expect(stateHash(heavyNegLoaded.data.state)).toBe(stateHash(heavyNegBattle));
    }

    // 3. Backward compatibility: legacy mid-battle save with bonusBp omitted while expectedPactBonusBp !== 0
    const legacyStorage = createMemoryStorage();
    const { bonusBp: _omittedBonus, ...legacyBreakdown } = posBattle.battle!.pactFactors.breakdown;
    void _omittedBonus;
    const legacyState: RunState = {
      ...posBattle,
      battle: {
        ...posBattle.battle!,
        pactFactors: {
          ...posBattle.battle!.pactFactors,
          breakdown: legacyBreakdown,
        },
      },
    };
    writeTamperedRunPayload(legacyStorage, legacyState);
    const legacyLoaded = loadRunSave(legacyStorage);
    expect(legacyLoaded.status).toBe('ok');

    // 4. Anti-tamper rejections (every case carries a valid recomputed stateHash so invalid_run_fields is proven)
    const neutralBattle = enterFirstBattle(9211, {
      starterParty: [{ speciesId: 'echo_eave' }],
    });
    const invalidCases: readonly { readonly label: string; readonly base: RunState; readonly bonusBp: unknown }[] = [
      { label: 'explicit zero on neutral battle', base: neutralBattle, bonusBp: 0 },
      { label: 'explicit zero on bonus battle', base: posBattle, bonusBp: 0 },
      { label: 'out-of-range +9999', base: posBattle, bonusBp: 9999 },
      { label: 'out-of-range -5001', base: negBattle, bonusBp: -5001 },
      { label: 'non-integer float 1.5', base: posBattle, bonusBp: 1.5 },
      { label: 'string "2300"', base: posBattle, bonusBp: '2300' },
      { label: 'null bonusBp', base: posBattle, bonusBp: null },
      { label: 'mismatched non-zero on zero-bonus battle', base: neutralBattle, bonusBp: 500 },
      { label: 'mismatched value on positive-bonus battle', base: posBattle, bonusBp: 1800 },
      { label: 'mismatched sign on negative-bonus battle', base: negBattle, bonusBp: 100 },
    ];

    for (const tc of invalidCases) {
      const storage = createMemoryStorage();
      const tampered: RunState = {
        ...tc.base,
        battle: {
          ...tc.base.battle!,
          pactFactors: {
            ...tc.base.battle!.pactFactors,
            breakdown: {
              ...tc.base.battle!.pactFactors.breakdown,
              bonusBp: tc.bonusBp as number,
            },
          },
        },
      };
      writeTamperedRunPayload(storage, tampered);
      const res = loadRunSave(storage);
      expect(res, `Expected invalid_run_fields for case: ${tc.label}`).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    }
  });
});

describe('Core Feature #2: Explicit Mid-Turn Action Invalidation Events', () => {
  it('emits action_ignored (stacks_lost_mid_turn) without deducting cost when a faster enemy clears required stacks, and round-trips save/load', () => {
    // Build a battle using real CONTENT_PACK species/skill IDs, plus a test-pack variant where
    // `corrode_bloom` costs 2 self `corrode` stacks while faster enemy casts real `corrode_siphon`
    // (detonates `corrode` from target = player, consumeAll: true) before the player's speed slot.
    const corrodeBloomDef = CONTENT_PACK.skills.find((s) => s.id === 'corrode_bloom');
    const corrodeSiphonDef = CONTENT_PACK.skills.find((s) => s.id === 'corrode_siphon');
    expect(corrodeBloomDef).toBeDefined();
    expect(corrodeSiphonDef).toBeDefined();

    const selfStackBloom: SkillDef = {
      ...corrodeBloomDef!,
      cost: { type: 'stacks', amount: 2, statusId: 'corrode', from: 'self' },
      effects: [{ kind: 'damage', power: 20 }],
    };
    const testContent: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((s) => (s.id === 'corrode_bloom' ? selfStackBloom : s)),
    };

    const entered = enterFirstBattle(9301, {
      starterParty: [{ speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
    });
    const baseBattle = entered.battle!;
    const playerBase = entered.party.members[0]!;
    const enemyBase = baseBattle.enemies[0]!;
    const corrodeBloomIdx = playerBase.skillIds.indexOf('corrode_bloom');
    expect(corrodeBloomIdx).toBeGreaterThanOrEqual(0);

    // Give player 2 corrode stacks & low spd (3); give enemy corrode_siphon, charge=2, high spd (40),
    // and enough HP/shield to stay alive while casting corrode_siphon first.
    const slowPlayer: CreatureInstance = {
      ...playerBase,
      hp: playerBase.maxHp,
      shield: 40,
      spd: 3,
      charge: 2,
      statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
    };
    const fastEnemy: CreatureInstance = {
      ...enemyBase,
      speciesId: 'corrode_moss',
      element: 'wood',
      clan: 'corrode',
      hp: 60,
      maxHp: 60,
      shield: 0,
      spd: 40,
      charge: 2,
      skillIds: ['corrode_siphon'],
      statuses: [],
    };
    const expectedPactFactors = {
      ...baseBattle.pactFactors,
      weakness: 0,
      sameClanCount: 1,
      hostility: entered.floorHostility + fastEnemy.hostility,
      breakdown: {
        baseBp: CONTENT_PACK.species.find((s) => s.id === 'corrode_moss')!.basePactBp ?? 2500,
        weaknessBp: 0,
        sameClanBp: 800,
        hostilityPenaltyBp: (entered.floorHostility + fastEnemy.hostility) * 50,
      },
      chanceBp: clampBp(
        (CONTENT_PACK.species.find((s) => s.id === 'corrode_moss')!.basePactBp ?? 2500) +
          800 -
          (entered.floorHostility + fastEnemy.hostility) * 50,
      ),
      bondCondition: CONTENT_PACK.species.find((s) => s.id === 'corrode_moss')!.bondCondition ?? null,
      conditionMet: true,
    };

    const before: RunState = deepFreeze({
      ...entered,
      party: { ...entered.party, members: [slowPlayer], activeIndex: 0 },
      battle: {
        ...baseBattle,
        enemies: [fastEnemy],
        enemyIntents: [
          {
            actorUid: fastEnemy.uid,
            skillId: 'corrode_siphon',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 10,
          },
        ],
        pactTargetUid: fastEnemy.uid,
        pactFactors: expectedPactFactors,
      },
    });

    const after = step(
      before,
      { type: 'use_skill', skillIndex: corrodeBloomIdx, targetIndex: 0 },
      testContent,
    );

    expect(after.phase).toBe('battle');
    expect(after.battle).not.toBeNull();
    expect(after.lastEvents).toContainEqual({
      type: 'action_ignored',
      inputType: 'use_skill',
      reason: 'stacks_lost_mid_turn',
    });
    // Player never executed attack_resolved, never lost charge, never put skill on cooldown, never damaged enemy
    expect(
      after.lastEvents.some(
        (e) => e.type === 'attack_resolved' && e.actorUid === slowPlayer.uid,
      ),
    ).toBe(false);
    expect(after.party.members[0]?.charge).toBe(slowPlayer.charge);
    expect(after.battle?.enemies[0]?.hp).toBe(fastEnemy.hp);
    expect(Object.keys(after.battle?.skillCooldowns ?? {})).toEqual([]);

    // Save/load round-trip with the emitted mid-turn action_ignored event
    const storage = createMemoryStorage();
    expect(saveRunState(after, storage).ok).toBe(true);
    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(loaded.data.state.lastEvents).toContainEqual({
        type: 'action_ignored',
        inputType: 'use_skill',
        reason: 'stacks_lost_mid_turn',
      });
      expect(stateHash(loaded.data.state)).toBe(stateHash(after));
    }

    // Also verify `cost.from === 'target'` invalidation: faster enemy consumes its own `ember` stacks
    // via real `ember_pyre` before slower player's target-ember stack-cost skill executes.
    const targetEmberBloom: SkillDef = {
      ...corrodeBloomDef!,
      cost: { type: 'stacks', amount: 3, statusId: 'ember', from: 'target' },
      effects: [{ kind: 'damage', power: 20 }],
    };
    const targetTestContent: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((s) => (s.id === 'corrode_bloom' ? targetEmberBloom : s)),
    };
    const kilnDef = CONTENT_PACK.species.find((s) => s.id === 'ember_kiln')!;
    const fastSelfDetonatingEnemy: CreatureInstance = {
      ...enemyBase,
      speciesId: kilnDef.id,
      element: kilnDef.element,
      clan: kilnDef.clan,
      hp: 80,
      maxHp: 80,
      shield: 0,
      spd: 40,
      charge: 0,
      skillIds: ['ember_pyre'],
      statuses: [{ id: 'ember', stacks: 3, duration: 3 }],
    };
    const targetBefore: RunState = deepFreeze({
      ...entered,
      party: {
        ...entered.party,
        members: [{ ...playerBase, hp: playerBase.maxHp, shield: 80, spd: 3, charge: 2, statuses: [] }],
        activeIndex: 0,
      },
      battle: {
        ...baseBattle,
        enemies: [fastSelfDetonatingEnemy],
        enemyIntents: [
          {
            actorUid: fastSelfDetonatingEnemy.uid,
            skillId: 'ember_pyre',
            targetSide: 'player',
            targetRow: 'all',
            estimatedDamage: 20,
          },
        ],
        pactTargetUid: fastSelfDetonatingEnemy.uid,
        pactFactors: {
          ...baseBattle.pactFactors,
          weakness: 0,
          sameClanCount: 0,
          hostility: entered.floorHostility + fastSelfDetonatingEnemy.hostility,
          breakdown: {
            baseBp: kilnDef.basePactBp ?? 2500,
            weaknessBp: 0,
            sameClanBp: 0,
            hostilityPenaltyBp: (entered.floorHostility + fastSelfDetonatingEnemy.hostility) * 50,
          },
          chanceBp: clampBp(
            (kilnDef.basePactBp ?? 2500) - (entered.floorHostility + fastSelfDetonatingEnemy.hostility) * 50,
          ),
          bondCondition: kilnDef.bondCondition ?? null,
          conditionMet: false,
        },
      },
    });
    const targetAfter = step(
      targetBefore,
      { type: 'use_skill', skillIndex: corrodeBloomIdx, targetIndex: 0 },
      targetTestContent,
    );
    expect(targetAfter.lastEvents).toContainEqual({
      type: 'action_ignored',
      inputType: 'use_skill',
      reason: 'stacks_lost_mid_turn',
    });
    expect(
      targetAfter.lastEvents.some(
        (e) => e.type === 'attack_resolved' && e.actorUid === playerBase.uid,
      ),
    ).toBe(false);
    expect(targetAfter.battle?.enemies[0]?.hp).toBe(80);
  });

  it('emits action_ignored (pact_condition_invalidated_mid_turn) without rolling RNG or consuming pactAttempts when a faster enemy heals above hp_below_pct, and round-trips save/load', () => {
    // 100% unmodified CONTENT_PACK: ember_brazier has bondCondition { kind: 'hp_below_pct', value: 50 }
    // and skills [ember_kindle (cost: none, +8 self heal), ember_molten (cost: 2 charge), ember_stoke (on_turn_end)].
    // Use corrode_moss (no on_turn_end damage passive) so enemy stays at exact healed HP (46) at end of turn.
    const emberBrazierDef = CONTENT_PACK.species.find((s) => s.id === 'ember_brazier');
    expect(emberBrazierDef).toBeDefined();
    expect(emberBrazierDef?.bondCondition).toEqual({ kind: 'hp_below_pct', value: 50 });

    const entered = enterFirstBattle(9311, {
      starterParty: [{ speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
    });
    const baseBattle = entered.battle!;
    const playerBase = entered.party.members[0]!;
    const enemyBase = baseBattle.enemies[0]!;

    const slowPlayer: CreatureInstance = {
      ...playerBase,
      hp: playerBase.maxHp,
      shield: 40,
      spd: 2, // slower than ember_brazier
    };

    // maxHp = 80 -> threshold is hp < 40 (50%). Start at hp = 38 (conditionMet === true).
    // Faster ember_brazier (charge: 0) casts ember_kindle (+8 heal -> hp = 46 >= 40) before player's pact slot!
    const fastHealingBrazier: CreatureInstance = {
      ...enemyBase,
      speciesId: emberBrazierDef!.id,
      element: emberBrazierDef!.element,
      clan: emberBrazierDef!.clan,
      hp: 38,
      maxHp: 80,
      shield: 0,
      atk: emberBrazierDef!.baseStats.atk,
      def: emberBrazierDef!.baseStats.def,
      spd: 35,
      charge: 0, // ensures ember_kindle (cost: none) is the only legal active skill
      maxCharge: 4,
      weakness: 0,
      hostility: 0,
      skillIds: [...emberBrazierDef!.skillIds],
      affixes: [],
      statuses: [],
    };
    const brazierBaseBp = emberBrazierDef!.basePactBp ?? 2500;
    const brazierHostility = entered.floorHostility + fastHealingBrazier.hostility;

    const before: RunState = deepFreeze({
      ...entered,
      party: { ...entered.party, members: [slowPlayer], activeIndex: 0 },
      battle: {
        ...baseBattle,
        enemies: [fastHealingBrazier],
        enemyIntents: [
          {
            actorUid: fastHealingBrazier.uid,
            skillId: 'ember_kindle',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 12,
          },
        ],
        pactAttempts: 0,
        maxPactAttempts: 3,
        pactTargetUid: fastHealingBrazier.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: brazierHostility,
          chanceBp: clampBp(brazierBaseBp - brazierHostility * 50),
          breakdown: {
            baseBp: brazierBaseBp,
            weaknessBp: 0,
            sameClanBp: 0,
            hostilityPenaltyBp: brazierHostility * 50,
          },
          bondCondition: emberBrazierDef!.bondCondition!,
          conditionMet: true,
        },
      },
    });

    const after = step(before, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK);

    expect(after.phase).toBe('battle');
    expect(after.battle).not.toBeNull();
    // Enemy healed above 50% threshold (38 -> 42 >= 40 on maxHp 80)
    expect(after.battle!.enemies[0]!.hp).toBeGreaterThanOrEqual(40);
    expect(after.battle!.enemies[0]!.hp).toBe(42);
    expect(after.battle!.pactFactors.conditionMet).toBe(false);
    expect(
      after.lastEvents.some(
        (e) => e.type === 'heal_resolved' && e.targetUid === fastHealingBrazier.uid && e.resultingHp === 42,
      ),
    ).toBe(true);

    // Explicit mid-turn invalidation event emitted, NO pact roll / attempt / RNG consumed
    expect(after.lastEvents).toContainEqual({
      type: 'action_ignored',
      inputType: 'attempt_pact',
      reason: 'pact_condition_invalidated_mid_turn',
    });
    expect(after.lastEvents.some((e) => e.type === 'pact_attempted')).toBe(false);
    expect(after.lastEvents.some((e) => e.type === 'pact_resolved')).toBe(false);
    expect(after.battle!.pactAttempts).toBe(0);
    expect(after.stats.pactsAttempted).toBe(before.stats.pactsAttempted);
    expect(after.rngState).toEqual(before.rngState);

    // Save/load round-trip on 100% unmodified CONTENT_PACK state
    const storage = createMemoryStorage();
    expect(saveRunState(after, storage).ok).toBe(true);
    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(loaded.data.state.lastEvents).toContainEqual({
        type: 'action_ignored',
        inputType: 'attempt_pact',
        reason: 'pact_condition_invalidated_mid_turn',
      });
      expect(stateHash(loaded.data.state)).toBe(stateHash(after));
    }
  });
});

describe('Core Feature #2: Contract Guardrails (Runtime Exports, PARITY Line Lock, Originality)', () => {
  it('keeps src/sim/index.ts runtime exports locked to [createRun, stateHash, step]', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });

  it('maintains exact docs/PARITY.md function line numbers in src/sim/battle/combat.ts', () => {
    const parityDoc = readFileSync(resolve(process.cwd(), 'docs/PARITY.md'), 'utf8');
    const combatLines = readFileSync(resolve(process.cwd(), 'src/sim/battle/combat.ts'), 'utf8').split(
      /\r?\n/,
    );
    const lockedSymbols = [
      'scaleEnemyStat',
      'createEnemyCreatureFromSlot',
      'computePactFactors',
      'createInitialBattleState',
      'applyWeaknessToUnit',
      'resolveSpeedOrderedBattleTurn',
      'handleUseSkill',
      'handleAttemptPact',
    ] as const;
    for (const sym of lockedSymbols) {
      const actualLine = combatLines.findIndex((line) => new RegExp(`function\\s+${sym}\\b`).test(line)) + 1;
      expect(actualLine, `Missing function ${sym} in combat.ts`).toBeGreaterThan(0);
      expect(
        parityDoc.includes(`combat.ts:${String(actualLine)}`),
        `docs/PARITY.md must cite exact line combat.ts:${String(actualLine)} for ${sym}`,
      ).toBe(true);
    }
  });

  it('contains zero forbidden terms across all touched files', () => {
    const forbiddenTerms = [
      [0x91ce, 0x517d],
      [0x6536, 0x670d],
      [0x9a6f, 0x517d],
      [0x6355, 0x517d],
      [0x7cbe, 0x7075],
      [0x6355, 0x83b7],
      [0x6355, 0x6349],
      [0x6293, 0x6355],
      [0x56fe, 0x9274],
      [0x9053, 0x9986],
      [0x8bad, 0x7ec3, 0x5bb6],
      [0x8bad, 0x7ec3, 0x5e08],
    ].map((codes) => String.fromCharCode(...codes));

    const files = [
      'src/sim/types.ts',
      'src/sim/battle/combat.ts',
      'src/save/storage.ts',
      'docs/API.md',
      'tests/pact-codex-bind-and-clarity.test.ts',
    ];
    for (const rel of files) {
      const src = readFileSync(resolve(process.cwd(), rel), 'utf8');
      for (const term of forbiddenTerms) {
        expect(src.includes(term), `Forbidden term found in ${rel}`).toBe(false);
      }
    }
  });
});
