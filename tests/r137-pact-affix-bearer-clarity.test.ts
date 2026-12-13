import { describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { computeRelicCombatProfile } from '../src/sim/battle/relics';
import {
  createRun,
  step,
  type AffixDef,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type RunState,
  type SpeciesDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

function enterFirstBattle(
  seed: number,
  starterSpecies: readonly string[] = ['ember_candle', 'corrode_moss'],
  content: ContentPack = CONTENT_PACK,
): RunState {
  let state = createRun(seed, {
    starterParty: starterSpecies.map((speciesId) => ({ speciesId })),
    content,
  });
  const d = state.dungeon;
  const enc = d.encounters.find((e) => !e.resolved);
  if (!enc) {
    throw new Error('No unresolved encounter found on floor 1');
  }
  const q: Array<{ x: number; y: number; path: Direction[] }> = [
    { x: d.playerPos.x, y: d.playerPos.y, path: [] },
  ];
  const seen = new Set<string>([`${d.playerPos.x},${d.playerPos.y}`]);
  const dirs: Array<{ dir: Direction; dx: number; dy: number }> = [
    { dir: 'up', dx: 0, dy: -1 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'right', dx: 1, dy: 0 },
  ];
  let pathDirs: Direction[] = [];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (cur.x === enc.pos.x && cur.y === enc.pos.y) {
      pathDirs = cur.path;
      break;
    }
    for (const entry of dirs) {
      const nx = cur.x + entry.dx;
      const ny = cur.y + entry.dy;
      const key = `${nx},${ny}`;
      if (
        nx >= 0 &&
        ny >= 0 &&
        nx < d.width &&
        ny < d.height &&
        d.tiles[ny * d.width + nx] !== 'wall' &&
        !seen.has(key)
      ) {
        seen.add(key);
        q.push({ x: nx, y: ny, path: [...cur.path, entry.dir] });
      }
    }
  }
  for (const dir of pathDirs) {
    const next = step(state, { type: 'move', dir }, content);
    if (next.phase === 'battle' && next.battle !== null) {
      return next;
    }
    state = next;
  }
  throw new Error('Failed to enter battle');
}

function makeUnit(
  base: CreatureInstance,
  overrides: Partial<CreatureInstance> = {},
): CreatureInstance {
  return {
    ...base,
    ...overrides,
  };
}

const NEG_PACT_AFFIX: AffixDef = {
  id: 'r137_neg_pact_affix',
  name: '裂契',
  rarity: 'rare',
  statMod: { pactBonusBp: -500 },
  description: '测试负面结契词条。',
};

const NEG_PREFIXED_PACT_AFFIX: AffixDef = {
  id: 'r137_neg_prefixed_pact_affix',
  name: '▼断契',
  rarity: 'rare',
  statMod: { pactBonusBp: -400 },
  description: '测试已带降标负面结契词条。',
};

const EMPTY_NAME_SPECIES: SpeciesDef = {
  ...CONTENT_PACK.species[0]!,
  id: 'r137_empty_name_species',
  name: '   ',
};

const GENERIC_FALLBACK_NAME_SPECIES: SpeciesDef = {
  ...CONTENT_PACK.species[0]!,
  id: 'r137_generic_bearer_species',
  name: '出战兽',
};

const UNKNOWN_LABEL_SPECIES: SpeciesDef = {
  ...CONTENT_PACK.species[0]!,
  id: 'r137_unknown_label_species',
  name: '未知异兽',
};

const TEST_PACK: ContentPack = {
  ...CONTENT_PACK,
  affixes: [...CONTENT_PACK.affixes, NEG_PACT_AFFIX, NEG_PREFIXED_PACT_AFFIX],
  species: [
    ...CONTENT_PACK.species,
    EMPTY_NAME_SPECIES,
    GENERIC_FALLBACK_NAME_SPECIES,
    UNKNOWN_LABEL_SPECIES,
  ],
};

describe('[R137-Play-1][P2] Active pact-bonus affix bearer clarity in relicAffixBonusDetails', () => {
  const baseBattle = enterFirstBattle(16780, ['ember_candle', 'corrode_moss']);

  it('(a) tags active living ally positive pact affix (符骨) with bearer species name + 出战', () => {
    const activeEmber = makeUnit(baseBattle.party.members[0]!, {
      speciesId: 'ember_candle',
      hp: 80,
      maxHp: 84,
      affixes: ['affix_seal_talisman'],
    });
    const benchMoss = makeUnit(baseBattle.party.members[1]!, {
      speciesId: 'corrode_moss',
      hp: 90,
      maxHp: 90,
      affixes: [],
    });
    const state: RunState = {
      ...baseBattle,
      relics: [],
      party: {
        ...baseBattle.party,
        activeIndex: 0,
        members: [activeEmber, benchMoss],
      },
    };

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const details = vm.battle?.binding?.breakdown.relicAffixBonusDetails;
    expect(details).toEqual(['词条「符骨」(烛烬兽出战)+5%']);
    for (const line of details!) {
      expect(findForbiddenTerm(line)).toBeNull();
    }

    // Fallback starter alias (`starter_ember`) also resolves to `烛烬兽出战`
    const starterAliasState: RunState = {
      ...state,
      party: {
        ...state.party,
        members: [makeUnit(activeEmber, { speciesId: 'starter_ember' }), benchMoss],
      },
    };
    const starterAliasVm = projectRunStateToViewModel(starterAliasState, {
      content: CONTENT_PACK,
    });
    expect(starterAliasVm.battle?.binding?.breakdown.relicAffixBonusDetails).toEqual([
      '词条「符骨」(烛烬兽出战)+5%',
    ]);
  });

  it('(b) tags active living ally negative pact affix with ▼ prefix, bearer name + 出战, and avoids double ▼▼', () => {
    const activeEmber = makeUnit(baseBattle.party.members[0]!, {
      speciesId: 'ember_candle',
      hp: 60,
      maxHp: 84,
      affixes: [NEG_PACT_AFFIX.id, NEG_PREFIXED_PACT_AFFIX.id],
    });
    const state: RunState = {
      ...baseBattle,
      relics: [],
      party: {
        ...baseBattle.party,
        activeIndex: 0,
        members: [activeEmber],
      },
    };

    const vm = projectRunStateToViewModel(state, { content: TEST_PACK });
    const details = vm.battle?.binding?.breakdown.relicAffixBonusDetails;
    expect(details).toEqual([
      '词条「▼裂契」(烛烬兽出战)-5%',
      '词条「▼断契」(烛烬兽出战)-4%',
    ]);
    for (const line of details!) {
      expect(line).not.toContain('▼▼');
      expect(findForbiddenTerm(line)).toBeNull();
    }
  });

  it('(c) omits affix detail when bearer faints (hp = 0) or is benched, and shows it once switched active (matching sim)', () => {
    const emberWithTalisman = makeUnit(baseBattle.party.members[0]!, {
      speciesId: 'ember_candle',
      hp: 84,
      maxHp: 84,
      affixes: ['affix_seal_talisman'],
    });
    const mossClean = makeUnit(baseBattle.party.members[1]!, {
      speciesId: 'corrode_moss',
      hp: 90,
      maxHp: 90,
      affixes: [],
    });

    // 1. Active bearer fainted (hp = 0) -> detail disappears, matching sim profile (0 bp)
    const faintedState: RunState = {
      ...baseBattle,
      relics: [],
      party: {
        ...baseBattle.party,
        activeIndex: 0,
        members: [makeUnit(emberWithTalisman, { hp: 0 }), mossClean],
      },
    };
    const faintedSim = computeRelicCombatProfile(
      faintedState.relics,
      faintedState.party,
      CONTENT_PACK,
      faintedState.relicSynergyMode,
    );
    expect(faintedSim.pactBonusBp).toBe(0);
    const faintedVm = projectRunStateToViewModel(faintedState, { content: CONTENT_PACK });
    expect(faintedVm.battle?.binding?.breakdown.relicAffixBonusDetails).toBeUndefined();

    // 2. Bearer benched (activeIndex = 1 is mossClean) -> detail MUST NOT show while benched
    const benchedState: RunState = {
      ...baseBattle,
      relics: [],
      party: {
        ...baseBattle.party,
        activeIndex: 1,
        members: [emberWithTalisman, mossClean],
      },
    };
    const benchedSim = computeRelicCombatProfile(
      benchedState.relics,
      benchedState.party,
      CONTENT_PACK,
      benchedState.relicSynergyMode,
    );
    expect(benchedSim.pactBonusBp).toBe(0);
    const benchedVm = projectRunStateToViewModel(benchedState, { content: CONTENT_PACK });
    expect(benchedVm.battle?.binding?.breakdown.relicAffixBonusDetails).toBeUndefined();

    // 3. Switch bearer back to active (activeIndex = 0) -> detail appears with bearer tag, matching sim (+500 bp)
    const switchedState: RunState = {
      ...benchedState,
      party: {
        ...benchedState.party,
        activeIndex: 0,
      },
    };
    const switchedSim = computeRelicCombatProfile(
      switchedState.relics,
      switchedState.party,
      CONTENT_PACK,
      switchedState.relicSynergyMode,
    );
    expect(switchedSim.pactBonusBp).toBe(500);
    const switchedVm = projectRunStateToViewModel(switchedState, { content: CONTENT_PACK });
    expect(switchedVm.battle?.binding?.breakdown.relicAffixBonusDetails).toEqual([
      '词条「符骨」(烛烬兽出战)+5%',
    ]);

    // 4. Coexisting with a pact relic: when bearer faints, only the relic detail remains
    const emberWick = CONTENT_PACK.relics.find((r) => r.id === 'relic_ember_wick')!;
    const withRelicActive: RunState = {
      ...switchedState,
      relics: [{ id: emberWick.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 }],
    };
    const withRelicActiveVm = projectRunStateToViewModel(withRelicActive, { content: CONTENT_PACK });
    expect(withRelicActiveVm.battle?.binding?.breakdown.relicAffixBonusDetails).toEqual([
      `遗物「${emberWick.name}」-24%`,
      '词条「符骨」(烛烬兽出战)+5%',
    ]);
    const withRelicFainted: RunState = {
      ...withRelicActive,
      party: {
        ...withRelicActive.party,
        members: [makeUnit(emberWithTalisman, { hp: 0 }), mossClean],
      },
    };
    const withRelicFaintedVm = projectRunStateToViewModel(withRelicFainted, {
      content: CONTENT_PACK,
    });
    expect(withRelicFaintedVm.battle?.binding?.breakdown.relicAffixBonusDetails).toEqual([
      `遗物「${emberWick.name}」-24%`,
    ]);
  });

  it('(d) falls back cleanly to (出战兽) for corrupted, unknown, empty, prototype-key, or generic species names without throwing', () => {
    const corruptedSpeciesIds: readonly unknown[] = [
      'corrupted_unknown_species_999',
      '',
      '   ',
      null,
      undefined,
      12345,
      '__proto__',
      'constructor',
      'toString',
      'undefined',
      'NaN',
      EMPTY_NAME_SPECIES.id,
      GENERIC_FALLBACK_NAME_SPECIES.id,
      UNKNOWN_LABEL_SPECIES.id,
    ];

    for (const rawSpeciesId of corruptedSpeciesIds) {
      const unit = makeUnit(baseBattle.party.members[0]!, {
        speciesId: rawSpeciesId as string,
        hp: 75,
        maxHp: 84,
        affixes: ['affix_seal_talisman'],
      });
      const state: RunState = {
        ...baseBattle,
        relics: [],
        party: {
          ...baseBattle.party,
          activeIndex: 0,
          members: [unit],
        },
      };

      expect(() => projectRunStateToViewModel(state, { content: TEST_PACK })).not.toThrow();
      const vm = projectRunStateToViewModel(state, { content: TEST_PACK });
      const details = vm.battle?.binding?.breakdown.relicAffixBonusDetails;
      expect(
        details,
        `rawSpeciesId=${String(rawSpeciesId)} must fall back to (出战兽)`,
      ).toEqual(['词条「符骨」(出战兽)+5%']);
      expect(details![0]).not.toContain('出战兽出战');
      expect(details![0]).not.toContain('未知异兽出战');
      expect(details![0]).not.toContain('corrupted_unknown_species_999');
      expect(findForbiddenTerm(details![0]!)).toBeNull();
    }
  });

  it('(e) never throws and never leaks affix details on corrupted activeIndex, expando array keys, or empty party', () => {
    const activeEmber = makeUnit(baseBattle.party.members[0]!, {
      speciesId: 'ember_candle',
      hp: 84,
      maxHp: 84,
      affixes: ['affix_seal_talisman'],
    });

    // Hostile array (length === 1) with non-index expando keys ('-1', '1.5', 'NaN', 'Infinity', '-Infinity')
    const sneakyMembers = [activeEmber] as unknown as CreatureInstance[] & Record<string, unknown>;
    sneakyMembers['-1'] = activeEmber;
    sneakyMembers['1.5'] = activeEmber;
    sneakyMembers['NaN'] = activeEmber;
    sneakyMembers['Infinity'] = activeEmber;
    sneakyMembers['-Infinity'] = activeEmber;
    expect(sneakyMembers.length).toBe(1);

    const badIndices: readonly unknown[] = [
      NaN,
      -1,
      1,
      1.5,
      99,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      '0',
      null,
      undefined,
    ];

    for (const badIdx of badIndices) {
      const state: RunState = {
        ...baseBattle,
        relics: [],
        party: {
          ...baseBattle.party,
          activeIndex: badIdx as number,
          members: sneakyMembers,
        },
      };
      expect(
        () => projectRunStateToViewModel(state, { content: CONTENT_PACK }),
        `activeIndex=${String(badIdx)} must not throw`,
      ).not.toThrow();
      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      const details = vm.battle?.binding?.breakdown.relicAffixBonusDetails ?? [];
      expect(
        details.filter((d) => d.includes('词条「')),
        `activeIndex=${String(badIdx)} must not emit affix details`,
      ).toEqual([]);
    }

    // Corrupted hp values (negative, NaN, Infinity, non-number) -> never emits affix details
    for (const badHp of [-5, 0, NaN, Number.POSITIVE_INFINITY, '80']) {
      const state: RunState = {
        ...baseBattle,
        relics: [],
        party: {
          ...baseBattle.party,
          activeIndex: 0,
          members: [makeUnit(activeEmber, { hp: badHp as number })],
        },
      };
      expect(() => projectRunStateToViewModel(state, { content: CONTENT_PACK })).not.toThrow();
      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      expect(vm.battle?.binding?.breakdown.relicAffixBonusDetails).toBeUndefined();
    }

    // Empty party
    const emptyPartyState: RunState = {
      ...baseBattle,
      relics: [],
      party: {
        ...baseBattle.party,
        activeIndex: 0,
        members: [],
      },
    };
    expect(() => projectRunStateToViewModel(emptyPartyState, { content: CONTENT_PACK })).not.toThrow();
    const emptyPartyVm = projectRunStateToViewModel(emptyPartyState, { content: CONTENT_PACK });
    expect(emptyPartyVm.battle?.binding?.breakdown.relicAffixBonusDetails).toBeUndefined();
  });
});
