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
  type RelicDef,
  type RelicInstance,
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
      expect(line).not.toContain('\u2605');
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
      expect(line).not.toContain('\u2605');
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
      expect(details![0]).not.toContain('\u2605');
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

  it('(f) [R2 P2-3] preserves legitimate custom/ASCII/id===name species, falls back via SPECIES_BY_ID when content.species omits built-ins, and rejects corrupted SpeciesDef.name values', () => {
    const asciiSpecies: SpeciesDef = {
      ...CONTENT_PACK.species[0]!,
      id: 'r137_ascii_species',
      name: 'CinderFox',
    };
    const sameIdNameSpecies: SpeciesDef = {
      ...CONTENT_PACK.species[0]!,
      id: '青焰狐',
      name: '青焰狐',
    };
    const corruptedNameCases: ReadonlyArray<{ id: string; rawName: unknown }> = [
      { id: 'r137_bad_name_null', rawName: null },
      { id: 'r137_bad_name_num', rawName: 123 },
      { id: 'r137_bad_name_proto', rawName: '__proto__' },
      { id: 'r137_bad_name_tostring', rawName: 'toString' },
      { id: 'r137_bad_name_undef', rawName: 'undefined' },
      { id: 'r137_bad_name_nan', rawName: 'NaN' },
    ];
    const corruptedSpeciesDefs: SpeciesDef[] = corruptedNameCases.map(({ id, rawName }) => ({
      ...CONTENT_PACK.species[0]!,
      id,
      name: rawName as string,
    }));

    const customPack: ContentPack = {
      ...CONTENT_PACK,
      species: [...CONTENT_PACK.species, asciiSpecies, sameIdNameSpecies, ...corruptedSpeciesDefs],
    };

    const activeBase = makeUnit(baseBattle.party.members[0]!, {
      hp: 80,
      maxHp: 84,
      affixes: ['affix_seal_talisman'],
    });

    // 1. Custom species in index.speciesById with legitimate ASCII/English name & id === name
    for (const [speciesId, expectedTag] of [
      [asciiSpecies.id, '(CinderFox出战)'],
      [sameIdNameSpecies.id, '(青焰狐出战)'],
    ] as const) {
      const state: RunState = {
        ...baseBattle,
        relics: [],
        party: {
          ...baseBattle.party,
          activeIndex: 0,
          members: [makeUnit(activeBase, { speciesId })],
        },
      };
      const vm = projectRunStateToViewModel(state, { content: customPack });
      const details = vm.battle?.binding?.breakdown.relicAffixBonusDetails;
      expect(details).toEqual([`词条「符骨」${expectedTag}+5%`]);
      expect(details![0]).not.toContain('\u2605');
      expect(findForbiddenTerm(details![0]!)).toBeNull();
    }

    // 2. SPECIES_BY_ID fallback when content.species omits a built-in species (`species: []`)
    const omittedSpeciesPack: ContentPack = {
      ...CONTENT_PACK,
      species: [],
    };
    const omittedState: RunState = {
      ...baseBattle,
      relics: [],
      party: {
        ...baseBattle.party,
        activeIndex: 0,
        members: [makeUnit(activeBase, { speciesId: 'ember_candle' })],
      },
    };
    const omittedVm = projectRunStateToViewModel(omittedState, { content: omittedSpeciesPack });
    const omittedDetails = omittedVm.battle?.binding?.breakdown.relicAffixBonusDetails;
    expect(omittedDetails).toEqual(['词条「符骨」(烛烬兽出战)+5%']);
    expect(omittedDetails![0]).not.toContain('\u2605');
    expect(findForbiddenTerm(omittedDetails![0]!)).toBeNull();

    // 3. Corrupted SpeciesDef.name values in index.speciesById fall back cleanly to (出战兽)
    for (const { id, rawName } of corruptedNameCases) {
      const state: RunState = {
        ...baseBattle,
        relics: [],
        party: {
          ...baseBattle.party,
          activeIndex: 0,
          members: [makeUnit(activeBase, { speciesId: id })],
        },
      };
      expect(
        () => projectRunStateToViewModel(state, { content: customPack }),
        `SpeciesDef.name=${String(rawName)} must not throw`,
      ).not.toThrow();
      const vm = projectRunStateToViewModel(state, { content: customPack });
      const details = vm.battle?.binding?.breakdown.relicAffixBonusDetails;
      expect(
        details,
        `SpeciesDef.name=${String(rawName)} must fall back to (出战兽)`,
      ).toEqual(['词条「符骨」(出战兽)+5%']);
      expect(details![0]).not.toContain('\u2605');
      expect(findForbiddenTerm(details![0]!)).toBeNull();
    }
  });

  it('(g) [R2 P2-2] enforces strict relic.active === true parity against computeRelicCombatProfile (truthy active: 1 ignored)', () => {
    const emberWick = CONTENT_PACK.relics.find((r) => r.id === 'relic_ember_wick')!;
    const activeEmber = makeUnit(baseBattle.party.members[0]!, {
      speciesId: 'ember_candle',
      hp: 84,
      maxHp: 84,
      affixes: [],
    });

    const truthyRelicState: RunState = {
      ...baseBattle,
      relics: [
        {
          id: emberWick.id,
          active: 1 as unknown as boolean,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ],
      party: {
        ...baseBattle.party,
        activeIndex: 0,
        members: [activeEmber],
      },
    };
    const truthySim = computeRelicCombatProfile(
      truthyRelicState.relics,
      truthyRelicState.party,
      CONTENT_PACK,
      truthyRelicState.relicSynergyMode,
    );
    expect(truthySim.pactBonusBp).toBe(0);
    const truthyVm = projectRunStateToViewModel(truthyRelicState, { content: CONTENT_PACK });
    expect(truthyVm.battle?.binding?.breakdown.relicAffixBonusDetails).toBeUndefined();
  });

  it('(h) [R2 P2-2] enforces single-read TOCTOU snapshots on state.relics, relic.id, def.name, and trig.op', () => {
    const emberWick = CONTENT_PACK.relics.find((r) => r.id === 'relic_ember_wick')!;
    const activeEmber = makeUnit(baseBattle.party.members[0]!, {
      speciesId: 'ember_candle',
      hp: 84,
      maxHp: 84,
      affixes: [],
    });
    const inDetailsHelper = (): boolean =>
      new Error().stack?.includes('collectRelicAndAffixPactBonusDetailsView') === true;

    // 1. Hostile flipping getter on `state.relics`
    const validRelicInst: RelicInstance = {
      id: emberWick.id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    };
    let relicsDetailsReads = 0;
    const toctouRelicsState: RunState = {
      ...baseBattle,
      party: { ...baseBattle.party, activeIndex: 0, members: [activeEmber] },
    };
    Object.defineProperty(toctouRelicsState, 'relics', {
      enumerable: true,
      configurable: true,
      get() {
        if (inDetailsHelper()) {
          relicsDetailsReads += 1;
          if (relicsDetailsReads >= 2) {
            return null;
          }
        }
        return [validRelicInst];
      },
    });
    const toctouRelicsVm = projectRunStateToViewModel(toctouRelicsState, { content: CONTENT_PACK });
    expect(toctouRelicsVm.battle?.binding?.breakdown.relicAffixBonusDetails).toEqual([
      `遗物「${emberWick.name}」-24%`,
    ]);
    expect(relicsDetailsReads).toBe(1);

    // 2. Hostile flipping getter on `relic.id`
    let relicIdDetailsReads = 0;
    const toctouRelicInst = {
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    } as RelicInstance;
    Object.defineProperty(toctouRelicInst, 'id', {
      enumerable: true,
      configurable: true,
      get() {
        if (inDetailsHelper()) {
          relicIdDetailsReads += 1;
          if (relicIdDetailsReads >= 2) {
            return 'r137_nonexistent_relic_id';
          }
        }
        return emberWick.id;
      },
    });
    const toctouRelicIdState: RunState = {
      ...baseBattle,
      relics: [toctouRelicInst],
      party: { ...baseBattle.party, activeIndex: 0, members: [activeEmber] },
    };
    const toctouRelicIdVm = projectRunStateToViewModel(toctouRelicIdState, { content: CONTENT_PACK });
    expect(toctouRelicIdVm.battle?.binding?.breakdown.relicAffixBonusDetails).toEqual([
      `遗物「${emberWick.name}」-24%`,
    ]);
    expect(relicIdDetailsReads).toBe(1);

    // 3. Hostile flipping getters on `def.name` and `trig.op`
    let defNameDetailsReads = 0;
    let trigOpDetailsReads = 0;
    const baseTrigger = emberWick.downside!;
    const baseTriggerOp = baseTrigger.op;
    const toctouTrig = { ...baseTrigger };
    Object.defineProperty(toctouTrig, 'op', {
      enumerable: true,
      configurable: true,
      get() {
        if (inDetailsHelper()) {
          trigOpDetailsReads += 1;
          if (trigOpDetailsReads >= 2) {
            return null;
          }
        }
        return baseTriggerOp;
      },
    });
    const toctouRelicDef: RelicDef = {
      ...emberWick,
      id: 'r137_toctou_relic',
      effects: [toctouTrig],
      downside: undefined,
    };
    Object.defineProperty(toctouRelicDef, 'name', {
      enumerable: true,
      configurable: true,
      get() {
        if (inDetailsHelper()) {
          defNameDetailsReads += 1;
          if (defNameDetailsReads >= 2) {
            return null;
          }
        }
        return '灼灯残芯';
      },
    });
    const toctouRelicPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, toctouRelicDef],
    };
    const toctouDefState: RunState = {
      ...baseBattle,
      relics: [
        {
          id: toctouRelicDef.id,
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ],
      party: { ...baseBattle.party, activeIndex: 0, members: [activeEmber] },
    };
    const toctouDefVm = projectRunStateToViewModel(toctouDefState, { content: toctouRelicPack });
    const toctouDefDetails = toctouDefVm.battle?.binding?.breakdown.relicAffixBonusDetails;
    expect(toctouDefDetails).toEqual(['遗物「灼灯残芯」-24%']);
    expect(toctouDefDetails![0]).not.toContain('\u2605');
    expect(findForbiddenTerm(toctouDefDetails![0]!)).toBeNull();
    expect(defNameDetailsReads).toBe(1);
    expect(trigOpDetailsReads).toBe(1);
  });

  it('(i) [R2 P2-1] enforces single-read TOCTOU snapshots on party.members and affixDef.statMod', () => {
    const activeEmber = makeUnit(baseBattle.party.members[0]!, {
      speciesId: 'ember_candle',
      hp: 84,
      maxHp: 84,
      affixes: ['affix_seal_talisman'],
    });
    const inDetailsHelper = (): boolean =>
      new Error().stack?.includes('collectRelicAndAffixPactBonusDetailsView') === true;

    // 1. Hostile flipping getter on `party.members`
    let partyMembersDetailsReads = 0;
    const toctouParty = { ...baseBattle.party, activeIndex: 0 };
    Object.defineProperty(toctouParty, 'members', {
      enumerable: true,
      configurable: true,
      get() {
        if (inDetailsHelper()) {
          partyMembersDetailsReads += 1;
          if (partyMembersDetailsReads >= 2) {
            return null;
          }
        }
        return [activeEmber];
      },
    });
    const toctouPartyState: RunState = {
      ...baseBattle,
      relics: [],
      party: toctouParty,
    };
    const toctouPartyVm = projectRunStateToViewModel(toctouPartyState, { content: CONTENT_PACK });
    expect(toctouPartyVm.battle?.binding?.breakdown.relicAffixBonusDetails).toEqual([
      '词条「符骨」(烛烬兽出战)+5%',
    ]);
    expect(partyMembersDetailsReads).toBe(1);

    // 2. Hostile flipping getter on `affixDef.statMod`
    let statModDetailsReads = 0;
    const toctouAffixDef: AffixDef = {
      id: 'r137_toctou_statmod_affix',
      name: '灵符',
      rarity: 'uncommon',
      description: '单次快照测试词条。',
      statMod: { pactBonusBp: 500 },
    };
    Object.defineProperty(toctouAffixDef, 'statMod', {
      enumerable: true,
      configurable: true,
      get() {
        if (inDetailsHelper()) {
          statModDetailsReads += 1;
          if (statModDetailsReads >= 2) {
            return null;
          }
        }
        return { pactBonusBp: 500 };
      },
    });
    const toctouAffixPack: ContentPack = {
      ...CONTENT_PACK,
      affixes: [...CONTENT_PACK.affixes, toctouAffixDef],
    };
    const toctouAffixState: RunState = {
      ...baseBattle,
      relics: [],
      party: {
        ...baseBattle.party,
        activeIndex: 0,
        members: [makeUnit(activeEmber, { affixes: [toctouAffixDef.id] })],
      },
    };
    const toctouAffixVm = projectRunStateToViewModel(toctouAffixState, {
      content: toctouAffixPack,
    });
    const toctouAffixDetails = toctouAffixVm.battle?.binding?.breakdown.relicAffixBonusDetails;
    expect(toctouAffixDetails).toEqual(['词条「灵符」(烛烬兽出战)+5%']);
    expect(toctouAffixDetails![0]).not.toContain('\u2605');
    expect(findForbiddenTerm(toctouAffixDetails![0]!)).toBeNull();
    expect(statModDetailsReads).toBe(1);
  });
});
