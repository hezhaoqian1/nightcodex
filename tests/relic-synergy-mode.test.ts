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
  computeRelicCombatProfile,
  resolveAttackerRelicModifiers,
} from '../src/sim/battle/relics';
import { triggerUnitPassives } from '../src/sim/battle/passives';
import {
  EMPTY_RELIC_SYNERGY_BONUSES,
  EMPTY_RELIC_SYNERGY_EVALUATION,
  RELIC_SYNERGY_TAGS,
  RELIC_SYNERGY_TIER_RULES,
  evaluateRelicSynergies,
  type RelicSynergyTag,
} from '../src/sim/battle/relicSynergy';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type RelicDef,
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

function makeRelicInstance(id: string, active = true): RelicInstance {
  return {
    id,
    active,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  };
}

function makePassiveTagRelicDef(id: string, synergyTags: readonly string[]): RelicDef {
  return {
    id,
    name: id,
    description: `Synthetic tag relic ${id}`,
    category: 'combat',
    rarity: 'common',
    synergyTags,
    upsideSummary: 'Tag resonance carrier',
    downsideSummary: 'None',
    effects: [],
  };
}

function buildTagOnlyContentPack(tag: RelicSynergyTag): {
  readonly content: ContentPack;
  readonly relicIds: readonly [string, string, string, string];
} {
  const ids = [
    `syn_${tag}_1`,
    `syn_${tag}_2`,
    `syn_${tag}_3`,
    `syn_${tag}_4`,
  ] as const;
  const extraRelics = ids.map((id) => makePassiveTagRelicDef(id, [tag]));
  return {
    content: {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, ...extraRelics],
    },
    relicIds: ids,
  };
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
    throw new Error(`No adjacent walkable tile for encounter ${targetEncounter.id}`);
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

function enterBattleWithRelics(
  seed: number,
  opts: {
    readonly starterSpeciesIds?: readonly string[];
    readonly relics?: readonly RelicInstance[];
    readonly startingRelicIds?: readonly string[];
    readonly relicSynergyMode?: boolean;
    readonly content?: ContentPack;
  },
): RunState {
  const content = opts.content ?? CONTENT_PACK;
  const run = createRun(seed, {
    starterParty: (opts.starterSpeciesIds ?? ['echo_eave']).map((speciesId) => ({ speciesId })),
    ...(opts.startingRelicIds !== undefined ? { startingRelicIds: opts.startingRelicIds } : {}),
    ...(opts.relicSynergyMode !== undefined ? { relicSynergyMode: opts.relicSynergyMode } : {}),
    content,
  });
  const enc = run.dungeon.encounters.find((e) => !e.resolved);
  if (enc === undefined) {
    throw new Error('Expected at least one unresolved encounter');
  }
  const withRelics: RunState =
    opts.relics !== undefined ? { ...run, relics: opts.relics } : run;
  return stepIntoEncounter(withRelics, enc, content);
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

describe('Relic Synergy Evaluation Engine (`evaluateRelicSynergies`)', () => {
  it('evaluates 0/1/2/3/4 unique relics accurately across all 8 canonical synergy tags', () => {
    expect(RELIC_SYNERGY_TAGS).toEqual([
      'corrode',
      'ember',
      'echo',
      'seal',
      'bond',
      'breaker',
      'sustain',
      'burst',
    ]);
    expect(RELIC_SYNERGY_TIER_RULES).toHaveLength(16);

    const expectedByTag: Readonly<
      Record<
        RelicSynergyTag,
        {
          readonly tier1: Partial<typeof EMPTY_RELIC_SYNERGY_BONUSES>;
          readonly tier2: Partial<typeof EMPTY_RELIC_SYNERGY_BONUSES>;
        }
      >
    > = {
      corrode: {
        tier1: { detonateOffenseBp: 800 },
        tier2: { detonateOffenseBp: 1500, offenseBp: 400 },
      },
      ember: {
        tier1: { offenseBp: 600, selfHpCostDeltaBp: -1500 },
        tier2: { offenseBp: 1200, selfHpCostDeltaBp: -2500 },
      },
      echo: {
        tier1: { echoDamageBp: 800, battleStartChargeParty: 1 },
        tier2: { echoDamageBp: 1500, echoRatioDeltaBp: 1500, battleStartChargeParty: 1 },
      },
      seal: {
        tier1: { battleStartShieldActive: 5, defenseBp: -500 },
        tier2: { battleStartShieldActive: 10, defenseBp: -1000 },
      },
      bond: {
        tier1: { pactBonusBp: 700 },
        tier2: { pactBonusBp: 1400, battleStartHostilityDelta: -8 },
      },
      breaker: {
        tier1: { breakWeaknessEnemyStacks: 1, offenseBp: 400 },
        tier2: { breakWeaknessEnemyStacks: 2, offenseBp: 900 },
      },
      sustain: {
        tier1: { floorHealDeltaBp: 800, onHitHealBp: 200 },
        tier2: { floorHealDeltaBp: 1500, onHitHealBp: 400 },
      },
      burst: {
        tier1: { offenseBp: 700, battleStartChargeParty: 1 },
        tier2: { offenseBp: 1300, battleStartChargeParty: 1, detonateOffenseBp: 500 },
      },
    };

    for (const tag of RELIC_SYNERGY_TAGS) {
      const { content, relicIds } = buildTagOnlyContentPack(tag);

      const eval0 = evaluateRelicSynergies([], content);
      expect(eval0).toEqual(EMPTY_RELIC_SYNERGY_EVALUATION);

      const eval1 = evaluateRelicSynergies([makeRelicInstance(relicIds[0])], content);
      expect(eval1.counts[tag]).toBe(1);
      expect(eval1.activeTiers).toEqual([]);
      expect(eval1.bonuses).toEqual(EMPTY_RELIC_SYNERGY_BONUSES);

      const eval2 = evaluateRelicSynergies(
        [makeRelicInstance(relicIds[0]), makeRelicInstance(relicIds[1])],
        content,
      );
      expect(eval2.counts[tag]).toBe(2);
      expect(eval2.activeTiers).toEqual([
        { tag, count: 2, activeTier: 1, nextThreshold: 3 },
      ]);
      expect(eval2.bonuses).toEqual({
        ...EMPTY_RELIC_SYNERGY_BONUSES,
        ...expectedByTag[tag].tier1,
      });

      const eval3 = evaluateRelicSynergies(
        [
          makeRelicInstance(relicIds[0]),
          makeRelicInstance(relicIds[1]),
          makeRelicInstance(relicIds[2]),
        ],
        content,
      );
      expect(eval3.counts[tag]).toBe(3);
      expect(eval3.activeTiers).toEqual([
        { tag, count: 3, activeTier: 2, nextThreshold: null },
      ]);
      expect(eval3.bonuses).toEqual({
        ...EMPTY_RELIC_SYNERGY_BONUSES,
        ...expectedByTag[tag].tier2,
      });

      // 4 unique relics stays at tier 2 without stacking beyond 3pc bonus
      const eval4 = evaluateRelicSynergies(
        relicIds.map((id) => makeRelicInstance(id)),
        content,
      );
      expect(eval4.counts[tag]).toBe(4);
      expect(eval4.activeTiers).toEqual([
        { tag, count: 4, activeTier: 2, nextThreshold: null },
      ]);
      expect(eval4.bonuses).toEqual(eval3.bonuses);
    }
  });

  it('deduplicates duplicate relic IDs, ignores inactive relics, handles multi-tag relics, fails closed on missing data, and sorts deterministically', () => {
    const customRelics: readonly RelicDef[] = [
      makePassiveTagRelicDef('rel_multi_a', ['burst', 'corrode', 'corrode', 'unknown_tag']),
      makePassiveTagRelicDef('rel_multi_b', ['burst', 'seal', 'corrode']),
      makePassiveTagRelicDef('rel_multi_c', ['seal', 'burst', 'bond']),
      makePassiveTagRelicDef('rel_multi_d', ['bond', 'echo', 'seal']),
    ];
    const customContent: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, ...customRelics],
    };

    // 1. Duplicate relic IDs must NEVER inflate tier count (3x same ID -> count 1, 0 active tiers)
    const dupEval = evaluateRelicSynergies(
      [
        makeRelicInstance('rel_multi_a'),
        makeRelicInstance('rel_multi_a'),
        makeRelicInstance('rel_multi_a'),
      ],
      customContent,
    );
    expect(dupEval.counts.corrode).toBe(1);
    expect(dupEval.counts.burst).toBe(1);
    expect(dupEval.activeTiers).toEqual([]);
    expect(dupEval.bonuses).toEqual(EMPTY_RELIC_SYNERGY_BONUSES);

    // 2. Inactive relics ignored; an active copy after an inactive copy still counts once
    const inactiveEval = evaluateRelicSynergies(
      [
        makeRelicInstance('rel_multi_a', false),
        makeRelicInstance('rel_multi_b', true),
        makeRelicInstance('rel_multi_a', true),
        makeRelicInstance('rel_multi_c', false),
      ],
      customContent,
    );
    expect(inactiveEval.counts.corrode).toBe(2);
    expect(inactiveEval.counts.burst).toBe(2);
    expect(inactiveEval.counts.seal).toBe(1);
    expect(inactiveEval.activeTiers).toEqual([
      { tag: 'corrode', count: 2, activeTier: 1, nextThreshold: 3 },
      { tag: 'burst', count: 2, activeTier: 1, nextThreshold: 3 },
    ]);

    // 3. Multi-tag relics contributing to multiple synergies + deterministic canonical ordering regardless of input order
    const forwardRelics = [
      makeRelicInstance('rel_multi_a'),
      makeRelicInstance('rel_multi_b'),
      makeRelicInstance('rel_multi_c'),
      makeRelicInstance('rel_multi_d'),
    ];
    const reversedRelics = [...forwardRelics].reverse();
    const reversedContent: ContentPack = {
      ...customContent,
      relics: [...customContent.relics].reverse(),
    };

    const forwardEval = evaluateRelicSynergies(forwardRelics, customContent);
    const reversedEval = evaluateRelicSynergies(reversedRelics, reversedContent);
    expect(forwardEval).toEqual(reversedEval);
    expect(forwardEval.activeTiers).toEqual([
      { tag: 'corrode', count: 2, activeTier: 1, nextThreshold: 3 },
      { tag: 'seal', count: 3, activeTier: 2, nextThreshold: null },
      { tag: 'bond', count: 2, activeTier: 1, nextThreshold: 3 },
      { tag: 'burst', count: 3, activeTier: 2, nextThreshold: null },
    ]);
    expect(forwardEval.bonuses).toEqual({
      ...EMPTY_RELIC_SYNERGY_BONUSES,
      offenseBp: 1300, // burst 3pc
      detonateOffenseBp: 1300, // corrode 2pc (+800) + burst 3pc (+500)
      defenseBp: -1000, // seal 3pc
      pactBonusBp: 700, // bond 2pc
      battleStartShieldActive: 10, // seal 3pc
      battleStartChargeParty: 1, // burst 3pc
    });

    // 4. Missing content / unknown relic IDs fail closed gracefully
    expect(evaluateRelicSynergies(forwardRelics, undefined)).toEqual(EMPTY_RELIC_SYNERGY_EVALUATION);
    expect(
      evaluateRelicSynergies(
        [makeRelicInstance('nonexistent_relic_x'), makeRelicInstance('nonexistent_relic_y')],
        CONTENT_PACK,
      ),
    ).toEqual(EMPTY_RELIC_SYNERGY_EVALUATION);
  });
});

describe('Zero-Drift Determinism & Contract Guardrails (`relicSynergyMode` off/omitted)', () => {
  it('keeps src/sim/index.ts runtime exports strictly locked to [createRun, stateHash, step]', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });

  it('produces bit-identical stateHash when relicSynergyMode is omitted or false across battle, descend, and restart, and preserves flag when true', () => {
    const starterRelicIds = ['relic_vermilion_cord', 'relic_bronze_ruler', 'relic_obsidian_jade'];
    const baseRun = createRun(4201, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      startingRelicIds: starterRelicIds,
      content: CONTENT_PACK,
    });
    const falseRun = createRun(4201, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      startingRelicIds: starterRelicIds,
      relicSynergyMode: false,
      content: CONTENT_PACK,
    });
    const synergyRun = createRun(4201, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      startingRelicIds: starterRelicIds,
      relicSynergyMode: true,
      content: CONTENT_PACK,
    });

    expect('relicSynergyMode' in baseRun).toBe(false);
    expect('relicSynergyMode' in falseRun).toBe(false);
    expect(synergyRun.relicSynergyMode).toBe(true);
    expect(stateHash(falseRun)).toBe(stateHash(baseRun));
    // Zero extra RNG consumed on createRun when relicSynergyMode is true
    expect(synergyRun.rngState).toEqual(baseRun.rngState);

    // Multi-turn battle: omitted vs explicit false stay 100% bit-identical
    const enc = baseRun.dungeon.encounters.find((e) => !e.resolved)!;
    let bDefault = stepIntoEncounter(baseRun, enc, CONTENT_PACK);
    let bFalse = stepIntoEncounter(falseRun, enc, CONTENT_PACK);
    expect(stateHash(bFalse)).toBe(stateHash(bDefault));
    for (let turn = 0; turn < 3 && bDefault.phase === 'battle'; turn += 1) {
      bDefault = step(bDefault, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
      bFalse = step(bFalse, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
      expect(stateHash(bFalse)).toBe(stateHash(bDefault));
    }

    // Descend: omitted vs explicit false stay 100% bit-identical; true preserves flag
    const onStairsDefault: RunState = {
      ...baseRun,
      dungeon: { ...baseRun.dungeon, playerPos: baseRun.dungeon.stairsPos, stairsUnlocked: true },
    };
    const onStairsFalse: RunState = {
      ...falseRun,
      dungeon: { ...falseRun.dungeon, playerPos: falseRun.dungeon.stairsPos, stairsUnlocked: true },
    };
    const onStairsSynergy: RunState = {
      ...synergyRun,
      dungeon: {
        ...synergyRun.dungeon,
        playerPos: synergyRun.dungeon.stairsPos,
        stairsUnlocked: true,
      },
    };
    const descDefault = step(onStairsDefault, { type: 'descend' }, CONTENT_PACK);
    const descFalse = step(onStairsFalse, { type: 'descend' }, CONTENT_PACK);
    const descSynergy = step(onStairsSynergy, { type: 'descend' }, CONTENT_PACK);
    expect(stateHash(descFalse)).toBe(stateHash(descDefault));
    expect('relicSynergyMode' in descDefault).toBe(false);
    expect(descSynergy.relicSynergyMode).toBe(true);
    expect(descSynergy.rngState).toEqual(descDefault.rngState);

    // Restart preserves relicSynergyMode: true and keeps omitted omitted
    const restartDefault = step(descDefault, { type: 'restart', seed: 4202 }, CONTENT_PACK);
    const restartSynergy = step(descSynergy, { type: 'restart', seed: 4202 }, CONTENT_PACK);
    expect('relicSynergyMode' in restartDefault).toBe(false);
    expect(restartSynergy.relicSynergyMode).toBe(true);

    // Stale explicit false flag is stripped on transitions
    const staleFalse: RunState = { ...onStairsDefault, relicSynergyMode: false };
    const afterStaleDescend = step(staleFalse, { type: 'descend' }, CONTENT_PACK);
    expect('relicSynergyMode' in afterStaleDescend).toBe(false);

    // Profile helpers have ZERO effect when relicSynergyMode is omitted/false
    const profOff = computeRelicCombatProfile(baseRun.relics, baseRun.party, CONTENT_PACK);
    const profFalse = computeRelicCombatProfile(baseRun.relics, baseRun.party, CONTENT_PACK, false);
    const profOn = computeRelicCombatProfile(baseRun.relics, baseRun.party, CONTENT_PACK, true);
    expect(profFalse).toEqual(profOff);
    // seal 3pc (+10 shield, -1000 defenseBp) + corrode 2pc (+800 detonateOffenseBp)
    expect(profOn.battleStartShieldActive).toBe(profOff.battleStartShieldActive + 10);
    expect(profOn.defenseBp).toBe(profOff.defenseBp - 1000);
    expect(profOn.detonateOffenseBp).toBe(profOff.detonateOffenseBp + 800);
  });
});

describe('Live Combat & Floor Progression Impact (`relicSynergyMode: true`)', () => {
  it('seal 2pc & 3pc grant battle-start shield (+5/+10) and reduce incoming damage (defenseBp -500/-1000)', () => {
    const { content, relicIds } = buildTagOnlyContentPack('seal');
    const rel2 = [makeRelicInstance(relicIds[0]), makeRelicInstance(relicIds[1])];
    const rel3 = [...rel2, makeRelicInstance(relicIds[2])];

    const battleOff = enterBattleWithRelics(5101, {
      starterSpeciesIds: ['corrode_moss'],
      relics: rel3,
      relicSynergyMode: false,
      content,
    });
    const battle2pc = enterBattleWithRelics(5101, {
      starterSpeciesIds: ['corrode_moss'],
      relics: rel2,
      relicSynergyMode: true,
      content,
    });
    const battle3pc = enterBattleWithRelics(5101, {
      starterSpeciesIds: ['corrode_moss'],
      relics: rel3,
      relicSynergyMode: true,
      content,
    });

    const baseShield = battleOff.party.members[0]!.shield;
    expect(battle2pc.party.members[0]!.shield).toBe(baseShield + 5);
    expect(battle3pc.party.members[0]!.shield).toBe(baseShield + 10);

    // Strip shield to isolate pure defenseBp damage reduction during an enemy attack
    const prepEnemyHit = (b: RunState): RunState => {
      const hero = b.party.members[0]!;
      const enemy = b.battle!.enemies[0]!;
      return deepFreeze({
        ...b,
        party: {
          ...b.party,
          members: [{ ...hero, hp: 120, maxHp: 120, shield: 0, def: 4, spd: 1 }],
        },
        battle: {
          ...b.battle!,
          enemies: [
            {
              ...enemy,
              hp: 120,
              maxHp: 120,
              shield: 0,
              atk: 30,
              spd: 40,
              charge: 0,
              skillIds: ['basic_strike'],
            },
          ],
        },
      });
    };

    const afterOff = step(prepEnemyHit(battleOff), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    const after2pc = step(prepEnemyHit(battle2pc), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    const after3pc = step(prepEnemyHit(battle3pc), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);

    const takenOff = 120 - afterOff.party.members[0]!.hp;
    const taken2pc = 120 - after2pc.party.members[0]!.hp;
    const taken3pc = 120 - after3pc.party.members[0]!.hp;
    expect(takenOff).toBeGreaterThan(taken2pc);
    expect(taken2pc).toBeGreaterThan(taken3pc);
  });

  it('echo 2pc & 3pc grant +1 battle-start party charge, 3pc boosts echoRatioDeltaBp, and both boost echo discharge damage', () => {
    const { content, relicIds } = buildTagOnlyContentPack('echo');
    const rel2 = [makeRelicInstance(relicIds[0]), makeRelicInstance(relicIds[1])];
    const rel3 = [...rel2, makeRelicInstance(relicIds[2])];

    const battleOff = enterBattleWithRelics(5201, {
      starterSpeciesIds: ['echo_eave', 'corrode_moss'],
      relics: rel3,
      relicSynergyMode: false,
      content,
    });
    const battle2pc = enterBattleWithRelics(5201, {
      starterSpeciesIds: ['echo_eave', 'corrode_moss'],
      relics: rel2,
      relicSynergyMode: true,
      content,
    });
    const battle3pc = enterBattleWithRelics(5201, {
      starterSpeciesIds: ['echo_eave', 'corrode_moss'],
      relics: rel3,
      relicSynergyMode: true,
      content,
    });

    // Both party members gain +1 starting charge at 2pc & 3pc (not +2 at 3pc)
    expect(battle2pc.party.members[0]!.charge).toBe(battleOff.party.members[0]!.charge + 1);
    expect(battle2pc.party.members[1]!.charge).toBe(battleOff.party.members[1]!.charge + 1);
    expect(battle3pc.party.members[0]!.charge).toBe(battleOff.party.members[0]!.charge + 1);

    // Build an echo-ratio skill to verify both echoRatioDeltaBp (3pc) and echoDamageBp (2pc & 3pc) on switch discharge
    const echoStrikeSkill: SkillDef = {
      id: 'test_echo_wave',
      name: 'Test Echo Wave',
      description: 'Deals damage and banks pending echo',
      element: 'water',
      clan: 'echo',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 24,
      basePower: 24,
      chargeGain: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 24, echoRatioBp: 5000 }],
    };
    const echoContent: ContentPack = {
      ...content,
      skills: [...content.skills, echoStrikeSkill],
    };

    const prepEchoBattle = (b: RunState): RunState => {
      const hero = b.party.members[0]!;
      const bench = b.party.members[1]!;
      const enemy = b.battle!.enemies[0]!;
      return deepFreeze({
        ...b,
        party: {
          ...b.party,
          members: [
            { ...hero, hp: 120, maxHp: 120, shield: 40, atk: 24, spd: 40, skillIds: ['test_echo_wave'] },
            { ...bench, hp: 120, maxHp: 120, shield: 40, spd: 10 },
          ],
        },
        battle: {
          ...b.battle!,
          enemies: [
            {
              ...enemy,
              hp: 200,
              maxHp: 200,
              shield: 0,
              def: 6,
              spd: 2,
              skillIds: ['echo_lullaby'],
            },
          ],
        },
      });
    };

    const afterOff = step(prepEchoBattle(battleOff), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, echoContent);
    const after2pc = step(prepEchoBattle(battle2pc), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, echoContent);
    const after3pc = step(prepEchoBattle(battle3pc), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, echoContent);

    // End-of-turn echo discharge already fires on the same turn!
    const dmgOff = 200 - afterOff.battle!.enemies[0]!.hp;
    const dmg2pc = 200 - after2pc.battle!.enemies[0]!.hp;
    const dmg3pc = 200 - after3pc.battle!.enemies[0]!.hp;
    expect(dmg2pc).toBeGreaterThan(dmgOff);
    expect(dmg3pc).toBeGreaterThan(dmg2pc);

    // Also verify attacker modifiers directly
    const mod3 = resolveAttackerRelicModifiers(rel3, battle3pc.party.members[0]!, 'water', content, undefined, true);
    expect(mod3.echoDamageBp).toBe(11500);
    expect(mod3.echoRatioDeltaBp).toBe(1500);
  });

  it('bond 2pc & 3pc raise pactFactors.breakdown.bonusBp (+700/+1400) & chanceBp, and 3pc lowers enemy hostility by 8', () => {
    const { content, relicIds } = buildTagOnlyContentPack('bond');
    const rel2 = [makeRelicInstance(relicIds[0]), makeRelicInstance(relicIds[1])];
    const rel3 = [...rel2, makeRelicInstance(relicIds[2])];

    const battleOff = enterBattleWithRelics(5301, {
      starterSpeciesIds: ['echo_eave'],
      relics: rel3,
      relicSynergyMode: false,
      content,
    });
    const battle2pc = enterBattleWithRelics(5301, {
      starterSpeciesIds: ['echo_eave'],
      relics: rel2,
      relicSynergyMode: true,
      content,
    });
    const battle3pc = enterBattleWithRelics(5301, {
      starterSpeciesIds: ['echo_eave'],
      relics: rel3,
      relicSynergyMode: true,
      content,
    });

    const fOff = battleOff.battle!.pactFactors;
    const f2 = battle2pc.battle!.pactFactors;
    const f3 = battle3pc.battle!.pactFactors;

    expect(fOff.breakdown.bonusBp).toBeUndefined();
    expect(f2.breakdown.bonusBp).toBe(700);
    expect(f3.breakdown.bonusBp).toBe(1400);
    expect(f2.chanceBp).toBeGreaterThan(fOff.chanceBp);
    expect(f3.chanceBp).toBeGreaterThan(f2.chanceBp);

    const enemyHostilityOff = battleOff.battle!.enemies[0]!.hostility;
    const enemyHostility3pc = battle3pc.battle!.enemies[0]!.hostility;
    expect(enemyHostility3pc).toBe(Math.max(0, enemyHostilityOff - 8));
  });

  it('breaker 2pc & 3pc inflict +1/+2 extra weakness stacks on shield break and boost direct offense (+400/+900)', () => {
    const { content, relicIds } = buildTagOnlyContentPack('breaker');
    const rel2 = [makeRelicInstance(relicIds[0]), makeRelicInstance(relicIds[1])];
    const rel3 = [...rel2, makeRelicInstance(relicIds[2])];

    const battleOff = enterBattleWithRelics(5401, {
      starterSpeciesIds: ['corrode_moss'],
      relics: rel3,
      relicSynergyMode: false,
      content,
    });
    const battle2pc = enterBattleWithRelics(5401, {
      starterSpeciesIds: ['corrode_moss'],
      relics: rel2,
      relicSynergyMode: true,
      content,
    });
    const battle3pc = enterBattleWithRelics(5401, {
      starterSpeciesIds: ['corrode_moss'],
      relics: rel3,
      relicSynergyMode: true,
      content,
    });

    const prepBreak = (b: RunState): RunState => {
      const hero = b.party.members[0]!;
      const enemy = b.battle!.enemies[0]!;
      return deepFreeze({
        ...b,
        party: {
          ...b.party,
          members: [{ ...hero, hp: 120, maxHp: 120, shield: 40, atk: 24, spd: 40, skillIds: ['basic_strike'] }],
        },
        battle: {
          ...b.battle!,
          enemies: [
            {
              ...enemy,
              hp: 150,
              maxHp: 150,
              shield: 5,
              def: 5,
              weakness: 0,
              spd: 2,
              skillIds: ['echo_lullaby'],
            },
          ],
        },
      });
    };

    const afterOff = step(prepBreak(battleOff), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    const after2pc = step(prepBreak(battle2pc), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    const after3pc = step(prepBreak(battle3pc), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);

    // Option B baseline has 0 free break weakness; breaker 2pc -> +1, breaker 3pc -> +2
    expect(afterOff.battle!.enemies[0]!.weakness).toBe(0);
    expect(after2pc.battle!.enemies[0]!.weakness).toBe(1);
    expect(after3pc.battle!.enemies[0]!.weakness).toBe(2);

    const dmgOff = 150 - afterOff.battle!.enemies[0]!.hp;
    const dmg2pc = 150 - after2pc.battle!.enemies[0]!.hp;
    const dmg3pc = 150 - after3pc.battle!.enemies[0]!.hp;
    expect(dmg2pc).toBeGreaterThan(dmgOff);
    expect(dmg3pc).toBeGreaterThan(dmg2pc);
  });

  it('sustain 2pc & 3pc boost floor descend healing (+800/+1500 bp) and on-hit self-heal (+200/+400 bp)', () => {
    const { content, relicIds } = buildTagOnlyContentPack('sustain');
    const rel2 = [makeRelicInstance(relicIds[0]), makeRelicInstance(relicIds[1])];
    const rel3 = [...rel2, makeRelicInstance(relicIds[2])];

    // 1. Floor descend healing
    const makeInjuredAtStairs = (relics: readonly RelicInstance[], relicSynergyMode: boolean): RunState => {
      const base = createRun(5501, {
        starterParty: [{ speciesId: 'seal_stele' }],
        relicSynergyMode,
        content,
      });
      const hero = base.party.members[0]!;
      return deepFreeze({
        ...base,
        relics,
        party: {
          ...base.party,
          members: [{ ...hero, maxHp: 100, hp: 30 }],
        },
        dungeon: {
          ...base.dungeon,
          playerPos: base.dungeon.stairsPos,
          stairsUnlocked: true,
        },
      });
    };

    const descOff = step(makeInjuredAtStairs(rel3, false), { type: 'descend' }, content);
    const desc2pc = step(makeInjuredAtStairs(rel2, true), { type: 'descend' }, content);
    const desc3pc = step(makeInjuredAtStairs(rel3, true), { type: 'descend' }, content);

    expect(desc2pc.party.members[0]!.hp).toBeGreaterThan(descOff.party.members[0]!.hp);
    expect(desc3pc.party.members[0]!.hp).toBeGreaterThan(desc2pc.party.members[0]!.hp);

    // 2. On-hit heal in live battle
    const battleOff = enterBattleWithRelics(5502, {
      starterSpeciesIds: ['seal_stele'],
      relics: rel3,
      relicSynergyMode: false,
      content,
    });
    const battle2pc = enterBattleWithRelics(5502, {
      starterSpeciesIds: ['seal_stele'],
      relics: rel2,
      relicSynergyMode: true,
      content,
    });
    const battle3pc = enterBattleWithRelics(5502, {
      starterSpeciesIds: ['seal_stele'],
      relics: rel3,
      relicSynergyMode: true,
      content,
    });

    const prepInjuredHit = (b: RunState): RunState => {
      const hero = b.party.members[0]!;
      const enemy = b.battle!.enemies[0]!;
      return deepFreeze({
        ...b,
        party: {
          ...b.party,
          members: [{ ...hero, hp: 50, maxHp: 100, shield: 40, atk: 20, spd: 40, skillIds: ['basic_strike'] }],
        },
        battle: {
          ...b.battle!,
          enemies: [
            { ...enemy, hp: 120, maxHp: 120, shield: 0, spd: 2, skillIds: ['echo_lullaby'] },
          ],
        },
      });
    };

    const hitOff = step(prepInjuredHit(battleOff), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    const hit2pc = step(prepInjuredHit(battle2pc), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    const hit3pc = step(prepInjuredHit(battle3pc), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);

    expect(hitOff.party.members[0]!.hp).toBe(50);
    expect(hit2pc.party.members[0]!.hp).toBe(52); // +2% of 100 maxHp
    expect(hit3pc.party.members[0]!.hp).toBe(54); // +4% of 100 maxHp
  });

  it('corrode 2pc/3pc, ember 2pc/3pc, and burst 2pc/3pc boost detonate damage, direct offense, recoil reduction, and starting charge in live combat', () => {
    // 1. CORRODE: detonateOffenseBp (+800/+1500) + 3pc offenseBp (+400)
    const { content: corrContent, relicIds: corrIds } = buildTagOnlyContentPack('corrode');
    const corr2 = [makeRelicInstance(corrIds[0]), makeRelicInstance(corrIds[1])];
    const corr3 = [...corr2, makeRelicInstance(corrIds[2])];

    const prepDetonate = (relics: readonly RelicInstance[], relicSynergyMode: boolean): RunState => {
      const b = enterBattleWithRelics(5601, {
        starterSpeciesIds: ['corrode_moss'],
        relics,
        relicSynergyMode,
        content: corrContent,
      });
      const hero = b.party.members[0]!;
      const enemy = b.battle!.enemies[0]!;
      return deepFreeze({
        ...b,
        party: {
          ...b.party,
          members: [
            {
              ...hero,
              hp: 120,
              maxHp: 120,
              shield: 40,
              atk: 26,
              charge: 3,
              spd: 40,
              skillIds: ['corrode_bloom', 'basic_strike'],
            },
          ],
        },
        battle: {
          ...b.battle!,
          enemies: [
            {
              ...enemy,
              hp: 240,
              maxHp: 240,
              shield: 0,
              def: 6,
              spd: 2,
              statuses: [{ id: 'corrode', stacks: 4, duration: 3 }],
              skillIds: ['echo_lullaby'],
            },
          ],
        },
      });
    };

    const detOff = step(prepDetonate(corr3, false), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, corrContent);
    const det2 = step(prepDetonate(corr2, true), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, corrContent);
    const det3 = step(prepDetonate(corr3, true), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, corrContent);

    const detDmgOff = 240 - detOff.battle!.enemies[0]!.hp;
    const detDmg2 = 240 - det2.battle!.enemies[0]!.hp;
    const detDmg3 = 240 - det3.battle!.enemies[0]!.hp;
    expect(detDmg2).toBeGreaterThan(detDmgOff);
    expect(detDmg3).toBeGreaterThan(detDmg2);

    // Corrode 3pc also boosts direct strike (+400 bp)
    const dirOff = step(prepDetonate(corr3, false), { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, corrContent);
    const dir3 = step(prepDetonate(corr3, true), { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, corrContent);
    expect(240 - dir3.battle!.enemies[0]!.hp).toBeGreaterThan(240 - dirOff.battle!.enemies[0]!.hp);

    // 2. EMBER: offenseBp (+600/+1200) and selfHpCostDeltaBp (-1500/-2500)
    const { content: emberContent, relicIds: emberIds } = buildTagOnlyContentPack('ember');
    const ember2 = [makeRelicInstance(emberIds[0]), makeRelicInstance(emberIds[1])];
    const ember3 = [...ember2, makeRelicInstance(emberIds[2])];

    const hpPctSkill: SkillDef = {
      id: 'test_ember_recoil_strike',
      name: 'Test Ember Recoil',
      description: 'Costs 20% max HP to strike hard',
      element: 'fire',
      clan: 'ember',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 28,
      basePower: 28,
      chargeGain: 0,
      cost: { type: 'hp_pct', amount: 2000 },
      effects: [{ kind: 'damage', power: 28 }],
    };
    const emberTestPack: ContentPack = {
      ...emberContent,
      skills: [...emberContent.skills, hpPctSkill],
    };

    const prepEmber = (relics: readonly RelicInstance[], relicSynergyMode: boolean): RunState => {
      const b = enterBattleWithRelics(5602, {
        starterSpeciesIds: ['ember_candle'],
        relics,
        relicSynergyMode,
        content: emberTestPack,
      });
      const hero = b.party.members[0]!;
      const enemy = b.battle!.enemies[0]!;
      return deepFreeze({
        ...b,
        party: {
          ...b.party,
          members: [
            {
              ...hero,
              hp: 100,
              maxHp: 100,
              shield: 40,
              atk: 26,
              spd: 40,
              skillIds: ['test_ember_recoil_strike'],
            },
          ],
        },
        battle: {
          ...b.battle!,
          enemies: [
            { ...enemy, hp: 200, maxHp: 200, shield: 0, def: 6, spd: 2, skillIds: ['echo_lullaby'] },
          ],
        },
      });
    };

    const embOff = step(prepEmber(ember3, false), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, emberTestPack);
    const emb2 = step(prepEmber(ember2, true), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, emberTestPack);
    const emb3 = step(prepEmber(ember3, true), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, emberTestPack);

    // Base HP cost = 20; ember 2pc (-15%) = 17; ember 3pc (-25%) = 15
    expect(100 - embOff.party.members[0]!.hp).toBe(20);
    expect(100 - emb2.party.members[0]!.hp).toBe(17);
    expect(100 - emb3.party.members[0]!.hp).toBe(15);
    expect(200 - emb2.battle!.enemies[0]!.hp).toBeGreaterThan(200 - embOff.battle!.enemies[0]!.hp);
    expect(200 - emb3.battle!.enemies[0]!.hp).toBeGreaterThan(200 - emb2.battle!.enemies[0]!.hp);

    // 3. BURST: offenseBp (+700/+1300) + battleStartChargeParty (+1) + 3pc detonateOffenseBp (+500)
    const { content: burstContent, relicIds: burstIds } = buildTagOnlyContentPack('burst');
    const burst2 = [makeRelicInstance(burstIds[0]), makeRelicInstance(burstIds[1])];
    const burst3 = [...burst2, makeRelicInstance(burstIds[2])];

    const bOff = enterBattleWithRelics(5603, {
      starterSpeciesIds: ['corrode_moss'],
      relics: burst3,
      relicSynergyMode: false,
      content: burstContent,
    });
    const b2 = enterBattleWithRelics(5603, {
      starterSpeciesIds: ['corrode_moss'],
      relics: burst2,
      relicSynergyMode: true,
      content: burstContent,
    });
    const b3 = enterBattleWithRelics(5603, {
      starterSpeciesIds: ['corrode_moss'],
      relics: burst3,
      relicSynergyMode: true,
      content: burstContent,
    });
    expect(b2.party.members[0]!.charge).toBe(bOff.party.members[0]!.charge + 1);
    expect(b3.party.members[0]!.charge).toBe(bOff.party.members[0]!.charge + 1);

    const prepBurst = (b: RunState): RunState => {
      const hero = b.party.members[0]!;
      const enemy = b.battle!.enemies[0]!;
      return deepFreeze({
        ...b,
        party: {
          ...b.party,
          members: [
            {
              ...hero,
              hp: 120,
              maxHp: 120,
              shield: 40,
              atk: 26,
              spd: 40,
              skillIds: ['basic_strike', 'corrode_bloom'],
            },
          ],
        },
        battle: {
          ...b.battle!,
          enemies: [
            {
              ...enemy,
              hp: 240,
              maxHp: 240,
              shield: 0,
              def: 6,
              spd: 2,
              statuses: [{ id: 'corrode', stacks: 4, duration: 3 }],
              skillIds: ['echo_lullaby'],
            },
          ],
        },
      });
    };
    const burstDirOff = step(prepBurst(bOff), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, burstContent);
    const burstDir2 = step(prepBurst(b2), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, burstContent);
    const burstDir3 = step(prepBurst(b3), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, burstContent);
    expect(240 - burstDir2.battle!.enemies[0]!.hp).toBeGreaterThan(240 - burstDirOff.battle!.enemies[0]!.hp);
    expect(240 - burstDir3.battle!.enemies[0]!.hp).toBeGreaterThan(240 - burstDir2.battle!.enemies[0]!.hp);

    const burstDetOff = step(prepBurst(bOff), { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, burstContent);
    const burstDet3 = step(prepBurst(b3), { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, burstContent);
    expect(240 - burstDet3.battle!.enemies[0]!.hp).toBeGreaterThan(240 - burstDetOff.battle!.enemies[0]!.hp);

    const burstMod3 = resolveAttackerRelicModifiers(
      burst3,
      b3.party.members[0]!,
      'wood',
      burstContent,
      undefined,
      true,
    );
    expect(burstMod3.offenseBp).toBe(11300);
    expect(burstMod3.detonateOffenseBp).toBe(10500);
  });
});

describe('Save/Load Roundtrip & Anti-Tamper Validation (`relicSynergyMode`)', () => {
  it('roundtrips mid-explore and mid-battle saves with active 2pc/3pc synergies (including bond pact bonus) and omitted mode cleanly', () => {
    // 1. Mid-explore with relicSynergyMode: true + real startingRelicIds (seal 3pc + corrode 2pc)
    const exploreSynergy = createRun(6101, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      startingRelicIds: ['relic_vermilion_cord', 'relic_bronze_ruler', 'relic_obsidian_jade'],
      relicSynergyMode: true,
      content: CONTENT_PACK,
    });
    const exploreStorage = createMemoryStorage();
    expect(saveRunState(exploreSynergy, exploreStorage)).toEqual({ ok: true });
    const loadedExplore = loadRunSave(exploreStorage);
    expect(loadedExplore.status).toBe('ok');
    if (loadedExplore.status === 'ok') {
      expect(loadedExplore.data.state.relicSynergyMode).toBe(true);
      expect(stateHash(loadedExplore.data.state)).toBe(stateHash(exploreSynergy));
    }

    // 2. Mid-explore with relicSynergyMode omitted
    const exploreDefault = createRun(6101, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const defaultStorage = createMemoryStorage();
    expect(saveRunState(exploreDefault, defaultStorage)).toEqual({ ok: true });
    const loadedDefault = loadRunSave(defaultStorage);
    expect(loadedDefault.status).toBe('ok');
    if (loadedDefault.status === 'ok') {
      expect('relicSynergyMode' in loadedDefault.data.state).toBe(false);
      expect(stateHash(loadedDefault.data.state)).toBe(stateHash(exploreDefault));
    }

    // 3. Mid-battle with seal 3pc + corrode 2pc via startingRelicIds
    const enc = exploreSynergy.dungeon.encounters.find((e) => !e.resolved)!;
    const midBattleSeal = stepIntoEncounter(exploreSynergy, enc, CONTENT_PACK);
    const sealBattleStorage = createMemoryStorage();
    expect(saveRunState(midBattleSeal, sealBattleStorage)).toEqual({ ok: true });
    const loadedSealBattle = loadRunSave(sealBattleStorage);
    expect(loadedSealBattle.status).toBe('ok');
    if (loadedSealBattle.status === 'ok') {
      expect(loadedSealBattle.data.state.relicSynergyMode).toBe(true);
      expect(stateHash(loadedSealBattle.data.state)).toBe(stateHash(midBattleSeal));
    }

    // 4. Mid-battle with real CONTENT_PACK bond 2pc & 3pc relics (verifying pactFactors.breakdown.bonusBp sync in storage.ts!)
    const bond2Battle = enterBattleWithRelics(6102, {
      starterSpeciesIds: ['echo_eave'],
      relics: [makeRelicInstance('relic_vermilion_cord'), makeRelicInstance('relic_seal_tablet')],
      relicSynergyMode: true,
      content: CONTENT_PACK,
    });
    const bond2Off = enterBattleWithRelics(6102, {
      starterSpeciesIds: ['echo_eave'],
      relics: [makeRelicInstance('relic_vermilion_cord'), makeRelicInstance('relic_seal_tablet')],
      relicSynergyMode: false,
      content: CONTENT_PACK,
    });
    expect(bond2Battle.battle!.pactFactors.breakdown.bonusBp).toBe(
      (bond2Off.battle!.pactFactors.breakdown.bonusBp ?? 0) + 700,
    );
    const bond2Storage = createMemoryStorage();
    expect(saveRunState(bond2Battle, bond2Storage)).toEqual({ ok: true });
    const loadedBond2 = loadRunSave(bond2Storage);
    expect(loadedBond2.status).toBe('ok');
    if (loadedBond2.status === 'ok') {
      expect(stateHash(loadedBond2.data.state)).toBe(stateHash(bond2Battle));
    }

    const bond3Battle = enterBattleWithRelics(6103, {
      starterSpeciesIds: ['echo_eave'],
      relics: [
        makeRelicInstance('relic_vermilion_cord'),
        makeRelicInstance('relic_seal_tablet'),
        makeRelicInstance('relic_well_chime'),
      ],
      relicSynergyMode: true,
      content: CONTENT_PACK,
    });
    const bond3Off = enterBattleWithRelics(6103, {
      starterSpeciesIds: ['echo_eave'],
      relics: [
        makeRelicInstance('relic_vermilion_cord'),
        makeRelicInstance('relic_seal_tablet'),
        makeRelicInstance('relic_well_chime'),
      ],
      relicSynergyMode: false,
      content: CONTENT_PACK,
    });
    expect(bond3Battle.battle!.pactFactors.breakdown.bonusBp).toBe(
      (bond3Off.battle!.pactFactors.breakdown.bonusBp ?? 0) + 1400,
    );
    const bond3Storage = createMemoryStorage();
    expect(saveRunState(bond3Battle, bond3Storage)).toEqual({ ok: true });
    const loadedBond3 = loadRunSave(bond3Storage);
    expect(loadedBond3.status).toBe('ok');
    if (loadedBond3.status === 'ok') {
      expect(stateHash(loadedBond3.data.state)).toBe(stateHash(bond3Battle));
    }
  });

  it('rejects tampered non-boolean/false relicSynergyMode values and forged pact bonusBp under relicSynergyMode', () => {
    const baseRun = createRun(6201, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });

    const badValues: readonly { readonly label: string; readonly value: unknown }[] = [
      { label: 'number 1', value: 1 },
      { label: 'string "true"', value: 'true' },
      { label: 'null', value: null },
      { label: 'explicit false', value: false },
    ];

    for (const tc of badValues) {
      const storage = createMemoryStorage();
      const forged = {
        ...baseRun,
        relicSynergyMode: tc.value,
      } as unknown as RunState;
      expect(saveRunState(forged, storage), `saveRunState should reject ${tc.label}`).toEqual({
        ok: false,
        reason: 'invalid_run_fields',
      });
      writeTamperedRunPayload(storage, forged);
      expect(loadRunSave(storage), `loadRunSave should reject ${tc.label}`).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    }

    // Forged mid-battle bond synergy save where bonusBp omits the +700 synergy bonus must be rejected
    const bond2Battle = enterBattleWithRelics(6202, {
      starterSpeciesIds: ['echo_eave'],
      relics: [makeRelicInstance('relic_vermilion_cord'), makeRelicInstance('relic_seal_tablet')],
      relicSynergyMode: true,
      content: CONTENT_PACK,
    });
    const forgedBonusBp = (bond2Battle.battle!.pactFactors.breakdown.bonusBp ?? 0) - 700;
    const forgedBattleState: RunState = {
      ...bond2Battle,
      battle: {
        ...bond2Battle.battle!,
        pactFactors: {
          ...bond2Battle.battle!.pactFactors,
          breakdown: {
            ...bond2Battle.battle!.pactFactors.breakdown,
            bonusBp: forgedBonusBp,
          },
        },
      },
    };
    const tamperStorage = createMemoryStorage();
    writeTamperedRunPayload(tamperStorage, forgedBattleState);
    expect(loadRunSave(tamperStorage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
  });

  it('[R35-P1] propagates relicSynergyMode through passive skills (breaker on_enter break, burst on_enter damage, and seal defense vs enemy passive)', () => {
    // 1. breaker 3pc (+2 breakWeaknessEnemyStacks) on ember_forge on_enter shield break
    const breakerRelics = [
      makeRelicInstance('relic_cold_iron_awl'),
      makeRelicInstance('relic_splinter_halberd'),
      makeRelicInstance('relic_ruin_pestle'),
    ];
    const breakerOff = enterBattleWithRelics(3, {
      starterSpeciesIds: ['ember_forge', 'corrode_rust', 'seal_stele'],
      relics: breakerRelics,
      relicSynergyMode: false,
      content: CONTENT_PACK,
    });
    const breakerOn = enterBattleWithRelics(3, {
      starterSpeciesIds: ['ember_forge', 'corrode_rust', 'seal_stele'],
      relics: breakerRelics,
      relicSynergyMode: true,
      content: CONTENT_PACK,
    });
    const brokenOff = breakerOff.battle!.enemies.find((e) => e.speciesId === 'seal_lacquer');
    const brokenOn = breakerOn.battle!.enemies.find((e) => e.speciesId === 'seal_lacquer');
    expect(brokenOff).toBeDefined();
    expect(brokenOn).toBeDefined();
    expect(brokenOn!.weakness).toBeGreaterThanOrEqual((brokenOff!.weakness ?? 0) + 2);

    // 2. burst 3pc (+1300 offenseBp) on echo_chime on_enter echo_toll damage
    const burstRelics = [
      makeRelicInstance('relic_ember_wick'),
      makeRelicInstance('relic_scorched_tallies'),
      makeRelicInstance('relic_blood_wick_bowl'),
    ];
    const burstOff = enterBattleWithRelics(77, {
      starterSpeciesIds: ['echo_chime', 'corrode_rust', 'seal_stele'],
      relics: burstRelics,
      relicSynergyMode: false,
      content: CONTENT_PACK,
    });
    const burstOn = enterBattleWithRelics(77, {
      starterSpeciesIds: ['echo_chime', 'corrode_rust', 'seal_stele'],
      relics: burstRelics,
      relicSynergyMode: true,
      content: CONTENT_PACK,
    });
    const sumPassiveDmg = (run: RunState): number =>
      run.lastEvents
        .filter((ev) => ev.type === 'attack_resolved' && ev.skillId === 'echo_toll')
        .reduce((acc, ev) => acc + (ev.type === 'attack_resolved' ? ev.damage : 0), 0);
    expect(sumPassiveDmg(burstOn)).toBeGreaterThan(sumPassiveDmg(burstOff));

    // 3. seal 3pc (defenseBp = 9000) reduces enemy passive attack damage
    const sealRelics = [
      makeRelicInstance('relic_seal_tablet'),
      makeRelicInstance('relic_vermilion_cord'),
      makeRelicInstance('relic_fracture_mirror'),
    ];
    const defender: CreatureInstance = {
      uid: 'p-def',
      speciesId: 'seal_stele',
      element: 'earth',
      clan: 'seal',
      row: 'front',
      level: 1,
      hp: 100,
      maxHp: 100,
      atk: 20,
      def: 10,
      spd: 10,
      shield: 0,
      charge: 0,
      maxCharge: 4,
      weakness: 0,
      hostility: 0,
      skillIds: ['seal_ward'],
      statuses: [],
      affixes: [],
    };
    const enemyChime: CreatureInstance = {
      uid: 'e-chime',
      speciesId: 'echo_chime',
      element: 'metal',
      clan: 'echo',
      row: 'front',
      level: 1,
      hp: 80,
      maxHp: 80,
      atk: 50,
      def: 10,
      spd: 12,
      shield: 0,
      charge: 0,
      maxCharge: 4,
      weakness: 0,
      hostility: 30,
      skillIds: ['echo_toll'],
      statuses: [],
      affixes: [],
    };
    const runEnemyPassive = (synergyOn: boolean): number => {
      const res = triggerUnitPassives({
        state: {
          partyMembers: [defender],
          activeIndex: 0,
          enemies: [enemyChime],
          enemyShieldBroken: false,
          enemyAdvantageHits: 0,
          damageDealt: 0,
          damageTaken: 0,
          creaturesLost: 0,
          activeFainted: false,
          events: [],
          onHitTriggeredUids: new Set<string>(),
          relics: sealRelics,
          battleTurn: 1,
          ...(synergyOn ? { relicSynergyMode: true } : {}),
        },
        ownerSide: 'enemy',
        ownerIndex: 0,
        trigger: 'on_enter',
        depth: 0,
        content: CONTENT_PACK,
      });
      return res.damageTaken;
    };
    expect(runEnemyPassive(true)).toBeLessThan(runEnemyPassive(false));
  });
});
