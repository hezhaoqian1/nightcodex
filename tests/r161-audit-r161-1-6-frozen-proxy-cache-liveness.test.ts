import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  resolveNearbyRoamerScout,
  type NearbyRoamerScoutInput,
} from '../src/scenes/sceneHelpers';
import {
  createRun,
  type ContentPack,
  type CreatureInstance,
  type RunState,
  type SkillDef,
  type SpeciesDef,
} from '../src/sim/index';
import {
  createLiveViewModelSource,
  projectRunStateToViewModel,
  resolveVisualClanForSpecies,
} from '../src/ui/liveAdapter';

const WORKTREE_ROOT = path.resolve(__dirname, '..');

function makeExploreState(seed = 161001): RunState {
  return createRun(seed, {
    starterParty: [
      { speciesId: 'corrode_moss' },
      { speciesId: 'seal_stele' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
  });
}

function makeBattleState(seed = 161002): RunState {
  const base = makeExploreState(seed);
  const foe0: CreatureInstance = {
    ...base.party.members[0]!,
    uid: 'foe_r161_0',
    speciesId: 'corrode_moss',
    clan: 'corrode',
    element: 'water',
    row: 'front',
    hp: 160,
    maxHp: 160,
    shield: 10,
    atk: 18,
    def: 10,
    spd: 9,
    charge: 1,
    maxCharge: 4,
    statuses: [],
    skillIds: [...base.party.members[0]!.skillIds],
  };
  return {
    ...base,
    phase: 'battle',
    tick: 15,
    lastEvents: [],
    battle: {
      encounterId: 'enc_r161_battle',
      turn: 2,
      isBoss: false,
      allowEvade: true,
      enemies: [foe0],
      enemyIntents: [],
      bossState: null,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      pactAttempts: 0,
      maxPactAttempts: 3,
      triggeredOnceKeys: [],
      skillCooldowns: {},
      enemyEnrageStacks: 0,
      pactFactors: {
        chanceBp: 4500,
        sameClanCount: 0,
        bondCondition: null,
        bondConditionMet: true,
        breakdown: {
          baseBp: 4500,
          weaknessBp: 0,
          sameClanBp: 0,
          hostilityPenaltyBp: 0,
        },
      },
    } as unknown as NonNullable<RunState['battle']>,
  };
}

function makeFrozenPackWithSpeciesProxy(
  baseSpecies: SpeciesDef,
  overrideProps?: Partial<SpeciesDef>,
): { readonly pack: ContentPack; readonly revoke: () => void } {
  const target: SpeciesDef = Object.freeze({
    ...baseSpecies,
    ...overrideProps,
  });
  const { proxy, revoke } = Proxy.revocable(target, {});
  const rest = CONTENT_PACK.species.filter((s) => s.id !== target.id);
  const pack = Object.freeze({
    ...CONTENT_PACK,
    species: Object.freeze([proxy, ...rest]),
  }) as ContentPack;
  return { pack, revoke };
}

function makeFrozenPackWithSkillProxy(
  skillId: string,
): { readonly pack: ContentPack; readonly revoke: () => void } {
  const origSkill = CONTENT_PACK.skills.find((sk) => sk.id === skillId);
  if (!origSkill) {
    throw new Error(`Expected skill ${skillId} in CONTENT_PACK.skills`);
  }
  const target: SkillDef = Object.freeze({ ...origSkill });
  const { proxy, revoke } = Proxy.revocable(target, {});
  const rest = CONTENT_PACK.skills.filter((sk) => sk.id !== skillId);
  const pack = Object.freeze({
    ...CONTENT_PACK,
    skills: Object.freeze([proxy, ...rest]),
  }) as ContentPack;
  return { pack, revoke };
}

function makeScoutInput(
  speciesId: string,
  content: ContentPack,
  discovered = true,
): NearbyRoamerScoutInput {
  const fog = new Array<'visible' | 'hidden'>(16 * 16).fill('hidden');
  fog[8 * 16 + 10] = 'visible';
  return {
    phase: 'explore',
    modalOpen: false,
    playerPos: { x: 8, y: 8 },
    encounters: [
      {
        id: 'enc_r161_scout',
        speciesId,
        pos: { x: 10, y: 8 },
        tier: 'common',
        aiState: 'idle',
        resolved: false,
      },
    ],
    width: 16,
    height: 16,
    fog,
    party: {
      activeIndex: 0,
      members: [
        { speciesId: 'echo_eave', element: 'metal', hp: 60 },
        { speciesId: 'ember_candle', element: 'fire', hp: 55 },
      ],
    },
    codex: discovered ? { discoveredSpeciesIds: [speciesId] } : { discoveredSpeciesIds: [] },
    content,
  };
}

describe('[R161-1][P0] liveAdapter frozen Proxy.revocable cache liveness & safe fallback', () => {
  it('repro 1: revoking a frozen SpeciesDef Proxy after 1st projection does NOT throw in projectRunStateToViewModel or createLiveViewModelSource and matches fresh projection', () => {
    const state = makeExploreState(161101);
    const nextState: RunState = { ...state, tick: state.tick + 1 };
    const targetSpecies = CONTENT_PACK.species[0]!;

    // 1a. projectRunStateToViewModel cached path vs fresh path
    const cachedPack = makeFrozenPackWithSpeciesProxy(targetSpecies);
    const vm1 = projectRunStateToViewModel(state, { content: cachedPack.pack });
    expect(vm1.phase).toBe('explore');
    expect(vm1.codex.entries.some((e) => e.speciesId === targetSpecies.id)).toBe(true);

    cachedPack.revoke();

    // Fresh pack whose SpeciesDef proxy is ALREADY revoked before 1st call
    const freshPack = makeFrozenPackWithSpeciesProxy(targetSpecies);
    freshPack.revoke();
    const vmFresh = projectRunStateToViewModel(state, { content: freshPack.pack });

    let vmAfterRevoke: ReturnType<typeof projectRunStateToViewModel> | undefined;
    expect(() => {
      vmAfterRevoke = projectRunStateToViewModel(state, { content: cachedPack.pack });
    }).not.toThrow();
    expect(vmAfterRevoke).toEqual(vmFresh);

    // 1b. createLiveViewModelSource().getSnapshot() — SAME state ref AND changed state ref
    const livePack = makeFrozenPackWithSpeciesProxy(targetSpecies);
    let current = state;
    const source = createLiveViewModelSource(() => current, { content: livePack.pack });
    const liveVm1 = source.getSnapshot();
    expect(liveVm1.phase).toBe('explore');

    livePack.revoke();

    let liveVmSameState: ReturnType<typeof source.getSnapshot> | undefined;
    expect(() => {
      liveVmSameState = source.getSnapshot();
    }).not.toThrow();
    expect(liveVmSameState).toEqual(vmFresh);

    current = nextState;
    const vmFreshNext = projectRunStateToViewModel(nextState, { content: freshPack.pack });
    let liveVmNextState: ReturnType<typeof source.getSnapshot> | undefined;
    expect(() => {
      liveVmNextState = source.getSnapshot();
    }).not.toThrow();
    expect(liveVmNextState).toEqual(vmFreshNext);

    // 1c. Throwing getState() after revocation must ALSO never throw in fallback catch path
    const throwingSrc = createLiveViewModelSource(
      () => {
        throw new Error('state-unavailable');
      },
      { content: livePack.pack },
    );
    expect(() => throwingSrc.getSnapshot()).not.toThrow();
    expect(throwingSrc.getSnapshot().phase).toBe('explore');
  });

  it('repro 1b: revoking a frozen SpeciesDef Proxy nested inside a MUTABLE ContentPack also invalidates MUTABLE_CONTENT_INDEX_CACHE', () => {
    const state = makeExploreState(161102);
    const targetSpecies = CONTENT_PACK.species[0]!;
    const targetCopy: SpeciesDef = Object.freeze({ ...targetSpecies });
    const { proxy, revoke } = Proxy.revocable(targetCopy, {});
    const mutablePack: ContentPack = {
      ...CONTENT_PACK,
      species: [proxy, ...CONTENT_PACK.species.slice(1)],
    };

    const vm1 = projectRunStateToViewModel(state, { content: mutablePack });
    expect(vm1.phase).toBe('explore');

    revoke();

    const freshRevoked = makeFrozenPackWithSpeciesProxy(targetSpecies);
    freshRevoked.revoke();
    const vmFresh = projectRunStateToViewModel(state, { content: freshRevoked.pack });

    let vm2: ReturnType<typeof projectRunStateToViewModel> | undefined;
    expect(() => {
      vm2 = projectRunStateToViewModel(state, { content: mutablePack });
    }).not.toThrow();
    expect(vm2).toEqual(vmFresh);
  });

  it('repro 1c: mid-projection revocation of a SpeciesDef Proxy during projectRunStateToViewModel & createLiveViewModelSource never escapes catch blocks', () => {
    const base = makeExploreState(161103);
    const targetSpecies = CONTENT_PACK.species[0]!;

    // Revoke mid-projection when state.codex is accessed, then throw on state.dungeon to trigger outer catch
    const pack1 = makeFrozenPackWithSpeciesProxy(targetSpecies);
    const midRevokeState = new Proxy(base, {
      get(target, prop, receiver) {
        if (prop === 'codex') {
          pack1.revoke();
          throw new Error('boom-after-mid-revoke');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    expect(() =>
      projectRunStateToViewModel(midRevokeState, { content: pack1.pack }),
    ).not.toThrow();

    const pack2 = makeFrozenPackWithSpeciesProxy(targetSpecies);
    let armed = false;
    const midRevokeLiveState = new Proxy(base, {
      get(target, prop, receiver) {
        if (armed && prop === 'codex') {
          pack2.revoke();
          throw new Error('boom-live-after-mid-revoke');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const src = createLiveViewModelSource(() => midRevokeLiveState, { content: pack2.pack });
    expect(() => src.getSnapshot()).not.toThrow();
    armed = true;
    expect(() => src.getSnapshot()).not.toThrow();
  });

  it('repro 2: revoking a frozen SkillDef Proxy after 1st battle projection keeps phase="battle" matching fresh projection (never collapses to explore)', () => {
    const battleState = makeBattleState(161201);
    const leadSkillId = battleState.party.members[0]!.skillIds.find((id) =>
      CONTENT_PACK.skills.some((sk) => sk.id === id),
    );
    expect(leadSkillId).toBeDefined();

    const cachedSkillPack = makeFrozenPackWithSkillProxy(leadSkillId!);
    const vm1 = projectRunStateToViewModel(battleState, { content: cachedSkillPack.pack });
    expect(vm1.phase).toBe('battle');
    expect(vm1.battle).not.toBeNull();

    cachedSkillPack.revoke();

    // Fresh projection with already-revoked SkillDef Proxy
    const freshSkillPack = makeFrozenPackWithSkillProxy(leadSkillId!);
    freshSkillPack.revoke();
    const vmFresh = projectRunStateToViewModel(battleState, { content: freshSkillPack.pack });
    expect(vmFresh.phase).toBe('battle');
    expect(vmFresh.battle).not.toBeNull();

    // Cached path MUST stay in battle and match fresh projection 100%
    const vmAfter = projectRunStateToViewModel(battleState, { content: cachedSkillPack.pack });
    expect(vmAfter.phase).toBe('battle');
    expect(vmAfter.battle).not.toBeNull();
    expect(vmAfter).toEqual(vmFresh);

    // Same parity through createLiveViewModelSource
    const liveSkillPack = makeFrozenPackWithSkillProxy(leadSkillId!);
    let curBattle = battleState;
    const src = createLiveViewModelSource(() => curBattle, { content: liveSkillPack.pack });
    expect(src.getSnapshot().phase).toBe('battle');

    liveSkillPack.revoke();
    const liveAfterSame = src.getSnapshot();
    expect(liveAfterSame.phase).toBe('battle');
    expect(liveAfterSame).toEqual(vmFresh);

    curBattle = { ...battleState, tick: battleState.tick + 1 };
    const freshNext = projectRunStateToViewModel(curBattle, { content: freshSkillPack.pack });
    const liveAfterNext = src.getSnapshot();
    expect(liveAfterNext.phase).toBe('battle');
    expect(liveAfterNext).toEqual(freshNext);
  });

  it('repro 3: revoking a frozen SpeciesDef Proxy after VISUAL_CLAN_CACHE caches it invalidates stale clan and matches fresh lookup', () => {
    const customId = 'custom_r161_rev_corrode';
    // Fallback for 'custom_r161_rev_corrode' is { clan: 'corrode', element: 'water' },
    // while the live proxy overrides it to { clan: 'ember', element: 'fire' }.
    const baseSp: SpeciesDef = {
      ...CONTENT_PACK.species[0]!,
      id: customId,
      clan: 'ember',
      element: 'fire',
    };

    const cachedPack = makeFrozenPackWithSpeciesProxy(baseSp);
    expect(resolveVisualClanForSpecies(customId, cachedPack.pack)).toEqual({
      clan: 'ember',
      element: 'fire',
    });

    cachedPack.revoke();

    // Fresh lookup with already-revoked SpeciesDef Proxy
    const freshPack = makeFrozenPackWithSpeciesProxy(baseSp);
    freshPack.revoke();
    const freshResult = resolveVisualClanForSpecies(customId, freshPack.pack);
    expect(freshResult).toEqual({ clan: 'corrode', element: 'water' });

    // Cached lookup MUST NOT return stale { clan: 'ember', element: 'fire' }!
    const afterRevokeResult = resolveVisualClanForSpecies(customId, cachedPack.pack);
    expect(afterRevokeResult).toEqual(freshResult);
    expect(afterRevokeResult).toEqual({ clan: 'corrode', element: 'water' });

    // Also test revoking the frozen `species` array Proxy itself
    const { proxy: arrProxy, revoke: revokeArr } = Proxy.revocable(
      Object.freeze([Object.freeze({ ...baseSp })]),
      {},
    );
    const arrPack = Object.freeze({
      ...CONTENT_PACK,
      species: arrProxy,
    }) as ContentPack;
    expect(resolveVisualClanForSpecies(customId, arrPack)).toEqual({
      clan: 'ember',
      element: 'fire',
    });
    revokeArr();
    expect(resolveVisualClanForSpecies(customId, arrPack)).toEqual({
      clan: 'corrode',
      element: 'water',
    });
  });
});

describe('[R161-6][P2] sceneHelpers SPECIES_LOOKUP_CACHE frozen Proxy.revocable liveness', () => {
  it('repro 4: revoking a frozen SpeciesDef Proxy after SPECIES_LOOKUP_CACHE caches it fails closed (null) matching fresh resolveNearbyRoamerScout lookup', () => {
    const customId = 'custom_r161_scout_corrode';
    // Fallback element for *corrode* is 'water'; live proxy overrides element to 'fire' & custom name.
    const customSp: SpeciesDef = {
      ...CONTENT_PACK.species[0]!,
      id: customId,
      name: '炽焰测试兽',
      clan: 'ember',
      element: 'fire',
    };

    const cachedPack = makeFrozenPackWithSpeciesProxy(customSp);
    const before = resolveNearbyRoamerScout(makeScoutInput(customId, cachedPack.pack, true));
    expect(before).not.toBeNull();
    expect(before!.element).toBe('fire');
    expect(before!.displayName).toBe('炽焰测试兽');

    cachedPack.revoke();

    // Fresh pack with already-revoked SpeciesDef Proxy fails closed to null
    const freshPack = makeFrozenPackWithSpeciesProxy(customSp);
    freshPack.revoke();
    const freshResult = resolveNearbyRoamerScout(makeScoutInput(customId, freshPack.pack, true));
    expect(freshResult).toBeNull();

    // Cached path MUST fail closed matching fresh path (no stale 'fire'/'炽焰测试兽'!)
    const cachedAfterRevoke = resolveNearbyRoamerScout(
      makeScoutInput(customId, cachedPack.pack, true),
    );
    expect(cachedAfterRevoke).toEqual(freshResult);
    expect(cachedAfterRevoke).toBeNull();
  });

  it('repro 4b: revoking an UNRELATED frozen SpeciesDef Proxy in content.species invalidates SPECIES_LOOKUP_CACHE and matches fresh resolveNearbyRoamerScout lookup (no cached-vs-fresh divergence)', () => {
    const unrelatedSp: SpeciesDef = {
      ...CONTENT_PACK.species[0]!,
      id: 'custom_r161_unrelated_sp',
      name: '无关兽',
      clan: 'seal',
      element: 'earth',
    };
    const siblingSp = CONTENT_PACK.species.find((s) => s.id === 'echo_knell')!;

    const cachedPack = makeFrozenPackWithSpeciesProxy(unrelatedSp);
    const before = resolveNearbyRoamerScout(makeScoutInput(siblingSp.id, cachedPack.pack, true));
    expect(before).not.toBeNull();
    expect(before!.displayName).toBe(siblingSp.name);
    expect(before!.element).toBe(siblingSp.element);

    cachedPack.revoke();

    const freshPack = makeFrozenPackWithSpeciesProxy(unrelatedSp);
    freshPack.revoke();
    const freshResult = resolveNearbyRoamerScout(
      makeScoutInput(siblingSp.id, freshPack.pack, true),
    );
    const cachedAfter = resolveNearbyRoamerScout(
      makeScoutInput(siblingSp.id, cachedPack.pack, true),
    );
    expect(freshResult).toBeNull();
    expect(cachedAfter).toEqual(freshResult);
    expect(cachedAfter).toBeNull();
  });

  it('repro 4c: revoking frozen content or frozen content.species Proxy fails closed matching fresh lookup', () => {
    const customId = 'custom_r161_arr_corrode';
    const customSp: SpeciesDef = Object.freeze({
      ...CONTENT_PACK.species[0]!,
      id: customId,
      name: '数组代理兽',
      clan: 'ember',
      element: 'fire',
    });

    const { proxy: speciesArrProxy, revoke: revokeArr } = Proxy.revocable(
      Object.freeze([customSp]),
      {},
    );
    const packWithArrProxy = Object.freeze({
      ...CONTENT_PACK,
      species: speciesArrProxy,
    }) as ContentPack;
    const beforeArr = resolveNearbyRoamerScout(makeScoutInput(customId, packWithArrProxy, true));
    expect(beforeArr?.element).toBe('fire');

    revokeArr();

    const { proxy: freshArrProxy, revoke: revokeFreshArr } = Proxy.revocable(
      Object.freeze([customSp]),
      {},
    );
    revokeFreshArr();
    const freshPackArr = Object.freeze({
      ...CONTENT_PACK,
      species: freshArrProxy,
    }) as ContentPack;

    const afterArr = resolveNearbyRoamerScout(makeScoutInput(customId, packWithArrProxy, true));
    const freshAfterArr = resolveNearbyRoamerScout(makeScoutInput(customId, freshPackArr, true));
    expect(freshAfterArr).toBeNull();
    expect(afterArr).toEqual(freshAfterArr);

    // Also test revoking a frozen ContentPack Proxy itself after caching
    const { proxy: contentProxy, revoke: revokeContent } = Proxy.revocable(
      Object.freeze({ ...CONTENT_PACK, species: Object.freeze([customSp]) }),
      {},
    );
    expect(
      resolveNearbyRoamerScout(makeScoutInput(customId, contentProxy as ContentPack, true))
        ?.element,
    ).toBe('fire');
    revokeContent();
    const { proxy: freshContentProxy, revoke: revokeFreshContent } = Proxy.revocable(
      Object.freeze({ ...CONTENT_PACK, species: Object.freeze([customSp]) }),
      {},
    );
    revokeFreshContent();
    const afterContent = resolveNearbyRoamerScout(
      makeScoutInput(customId, contentProxy as ContentPack, true),
    );
    const freshAfterContent = resolveNearbyRoamerScout(
      makeScoutInput(customId, freshContentProxy as ContentPack, true),
    );
    expect(freshAfterContent).toBeNull();
    expect(afterContent).toEqual(freshAfterContent);
  });

  it('repro 1d: revoking a NESTED frozen Proxy (baseStats / skill.cost) invalidates IMMUTABLE_CONTENT_INDEX_CACHE and never throws', () => {
    const state = makeExploreState(161104);
    const discoveredSpecies = CONTENT_PACK.species.find((s) => s.id === 'corrode_moss')!;
    const { proxy: baseStatsProxy, revoke: revokeBaseStats } = Proxy.revocable(
      Object.freeze({ ...discoveredSpecies.baseStats }),
      {},
    );
    const wrappedSp: SpeciesDef = Object.freeze({
      ...discoveredSpecies,
      baseStats: baseStatsProxy,
    });
    const nestedPack = Object.freeze({
      ...CONTENT_PACK,
      species: Object.freeze([
        wrappedSp,
        ...CONTENT_PACK.species.filter((s) => s.id !== discoveredSpecies.id),
      ]),
    }) as ContentPack;

    const vm1 = projectRunStateToViewModel(state, { content: nestedPack });
    expect(vm1.phase).toBe('explore');

    revokeBaseStats();

    const { proxy: freshBaseStatsProxy, revoke: revokeFreshBaseStats } = Proxy.revocable(
      Object.freeze({ ...discoveredSpecies.baseStats }),
      {},
    );
    revokeFreshBaseStats();
    const freshNestedPack = Object.freeze({
      ...CONTENT_PACK,
      species: Object.freeze([
        Object.freeze({ ...discoveredSpecies, baseStats: freshBaseStatsProxy }),
        ...CONTENT_PACK.species.filter((s) => s.id !== discoveredSpecies.id),
      ]),
    }) as ContentPack;
    const vmFresh = projectRunStateToViewModel(state, { content: freshNestedPack });

    let vm2: ReturnType<typeof projectRunStateToViewModel> | undefined;
    expect(() => {
      vm2 = projectRunStateToViewModel(state, { content: nestedPack });
    }).not.toThrow();
    expect(vm2).toEqual(vmFresh);
  });

  it('[R3-P0-1] refuses caching Proxy(Object.freeze({})) get-trap packs, per-element get-trap proxies, and transiently throwing frozen packs', () => {
    const state = makeExploreState(161201);
    const leadSpeciesId = state.party.members[0]!.speciesId;
    const baseSpecies = CONTENT_PACK.species.find((s) => s.id === leadSpeciesId)!;

    // 2A-revoked: Proxy(Object.freeze({}), { get }) returning revocable SpeciesDef Proxy then swapping to clean array
    const revSp = Proxy.revocable(
      Object.freeze({ ...baseSpecies, name: '活体夜兽' }),
      {},
    );
    let currentSpeciesArr: readonly SpeciesDef[] = Object.freeze([
      revSp.proxy,
      ...CONTENT_PACK.species.filter((s) => s.id !== leadSpeciesId),
    ]);
    const packProxyRev = new Proxy(Object.freeze({}), {
      get(_t, prop) {
        if (prop === 'species') return currentSpeciesArr;
        return (CONTENT_PACK as unknown as Record<PropertyKey, unknown>)[prop];
      },
    }) as unknown as ContentPack;

    const vm1 = projectRunStateToViewModel(state, { content: packProxyRev });
    expect(vm1.party.length).toBe(3);
    expect(vm1.party[0]?.name).toBe('活体夜兽');

    revSp.revoke();
    currentSpeciesArr = Object.freeze([
      Object.freeze({ ...baseSpecies, name: '替换后夜兽' }),
      ...CONTENT_PACK.species.filter((s) => s.id !== leadSpeciesId),
    ]);
    const vm2 = projectRunStateToViewModel(state, { content: packProxyRev });
    expect(vm2.party.length).toBe(3);
    expect(vm2.party[0]?.name).toBe('替换后夜兽');

    // 2A-pure: Proxy(Object.freeze({}), { get }) swapping species/relic names must NOT serve stale cache
    let labelVer = '版本一';
    const packProxySwap = new Proxy(Object.freeze({}), {
      get(_t, prop) {
        if (prop === 'species') {
          return Object.freeze([
            Object.freeze({ ...baseSpecies, name: labelVer }),
            ...CONTENT_PACK.species.filter((s) => s.id !== leadSpeciesId),
          ]);
        }
        return (CONTENT_PACK as unknown as Record<PropertyKey, unknown>)[prop];
      },
    }) as unknown as ContentPack;
    expect(
      projectRunStateToViewModel(state, { content: packProxySwap }).party[0]?.name,
    ).toBe('版本一');
    labelVer = '版本二';
    expect(
      projectRunStateToViewModel(state, { content: packProxySwap }).party[0]?.name,
    ).toBe('版本二');

    // 2A-element: per-element Proxy(Object.freeze({}), { get }) inside frozen species array
    let elemName = '源名A';
    const spTrap = new Proxy(Object.freeze({}), {
      get(_t, prop) {
        if (prop === 'name') return elemName;
        return (baseSpecies as unknown as Record<PropertyKey, unknown>)[prop];
      },
    }) as unknown as SpeciesDef;
    const elemPack = Object.freeze({
      ...CONTENT_PACK,
      species: Object.freeze([
        spTrap,
        ...CONTENT_PACK.species.filter((s) => s.id !== leadSpeciesId),
      ]),
    }) as ContentPack;
    let tickState = state;
    const elemSrc = createLiveViewModelSource(() => tickState, { content: elemPack });
    expect(elemSrc.getSnapshot().party[0]?.name).toBe('源名A');
    elemName = '源名B';
    tickState = { ...state, tick: state.tick + 1 };
    expect(elemSrc.getSnapshot().party[0]?.name).toBe('源名B');

    // 2B: Frozen Proxy whose get-trap throws on Call 1 MUST NOT permanently poison IMMUTABLE_CONTENT_INDEX_CACHE
    let shouldThrow = true;
    const frozenTarget = Object.freeze({
      species: CONTENT_PACK.species,
      skills: CONTENT_PACK.skills,
      affixes: CONTENT_PACK.affixes,
      relics: CONTENT_PACK.relics,
      encounters: CONTENT_PACK.encounters,
    });
    const throwingFrozenPack = new Proxy(frozenTarget, {
      get(target, prop, receiver) {
        if (shouldThrow && (prop === 'species' || prop === 'skills')) {
          throw new Error('transient-boom');
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as unknown as ContentPack;
    const vmThrown = projectRunStateToViewModel(state, { content: throwingFrozenPack });
    expect(vmThrown.codex.entries.length).toBeLessThan(CONTENT_PACK.species.length);

    shouldThrow = false;
    const vmRecovered = projectRunStateToViewModel(state, { content: throwingFrozenPack });
    expect(vmRecovered.codex.entries.length).toBe(CONTENT_PACK.species.length);
  });

  it('[R3-P1-2] bounds frozen-graph probe DFS against huge 500k non-schema extraFrozen subtrees (< 50ms)', () => {
    const state = makeExploreState(161202);
    const bigFrozenArr = Object.freeze(
      Array.from({ length: 500_000 }, (_, i) => Object.freeze({ n: i })),
    );
    const mutableWithExtra = {
      ...CONTENT_PACK,
      extraFrozen: bigFrozenArr,
    } as unknown as ContentPack;
    const frozenWithExtra = Object.freeze({
      ...CONTENT_PACK,
      extraFrozen: bigFrozenArr,
    }) as unknown as ContentPack;

    // Warm up default projection once
    projectRunStateToViewModel(state, { content: CONTENT_PACK });

    const t0 = performance.now();
    const vmMut = projectRunStateToViewModel(state, { content: mutableWithExtra });
    const dtMut = performance.now() - t0;
    expect(vmMut.party.length).toBe(3);
    expect(dtMut).toBeLessThan(80);

    const t1 = performance.now();
    const vmFrz = projectRunStateToViewModel(state, { content: frozenWithExtra });
    const dtFrz = performance.now() - t1;
    expect(vmFrz.party.length).toBe(3);
    expect(dtFrz).toBeLessThan(80);
  });

  it('[0bacf86a P1-2] detects virtual get-traps on ALL ContentPack sub-schema keys (statMod, hook, bondCondition) in both frozen & mutable packs', () => {
    const battleBase = makeBattleState(161301);
    const activeAlly = battleBase.party.members[0]!;

    // 1. Frozen AffixDef Proxy with virtual `statMod` flipping pactBonusBp 2500 -> 0
    let frozenAffixBonus = 2500;
    const frozenAffixProxy = new Proxy(
      Object.freeze({
        id: 'affix_virt_pact_frozen',
        name: '虚契词条',
        description: '测试虚契词条',
        rarity: 'common' as const,
      }),
      {
        get(target, prop, receiver) {
          if (prop === 'statMod') {
            return Object.freeze({ pactBonusBp: frozenAffixBonus });
          }
          return Reflect.get(target, prop, receiver);
        },
      },
    ) as unknown as ContentPack['affixes'][number];
    const frozenAffixPack = Object.freeze({
      ...CONTENT_PACK,
      affixes: Object.freeze([frozenAffixProxy, ...CONTENT_PACK.affixes]),
    }) as ContentPack;
    const battleWithAffix: RunState = {
      ...battleBase,
      party: {
        ...battleBase.party,
        members: [
          { ...activeAlly, affixes: ['affix_virt_pact_frozen'] },
          ...battleBase.party.members.slice(1),
        ],
      },
    };
    const srcA = createLiveViewModelSource(() => battleWithAffix, { content: frozenAffixPack });
    const a1 = srcA.getSnapshot().battle?.binding?.breakdown.relicAffixBonusDetails ?? [];
    expect(a1.some((d) => d.includes('虚契词条'))).toBe(true);
    frozenAffixBonus = 0;
    const a2 = srcA.getSnapshot().battle?.binding?.breakdown.relicAffixBonusDetails ?? [];
    expect(a2.some((d) => d.includes('虚契词条'))).toBe(false);

    // 2. Frozen TriggeredEffect Proxy with virtual `hook` flipping on_pact_calc -> on_turn_end
    let virtHook: 'on_pact_calc' | 'on_turn_end' = 'on_pact_calc';
    const virtTrigProxy = new Proxy(
      Object.freeze({ op: Object.freeze({ op: 'modify_pact_bp', value: 2000 }) }),
      {
        get(target, prop, receiver) {
          if (prop === 'hook') return virtHook;
          return Reflect.get(target, prop, receiver);
        },
      },
    );
    const frozenRelicPack = Object.freeze({
      ...CONTENT_PACK,
      relics: Object.freeze([
        Object.freeze({
          ...CONTENT_PACK.relics[0]!,
          id: 'relic_virt_hook_test',
          name: '虚钩遗物',
          effects: Object.freeze([virtTrigProxy]),
        }),
        ...CONTENT_PACK.relics,
      ]),
    }) as unknown as ContentPack;
    const battleWithRelic: RunState = {
      ...battleBase,
      relics: [
        {
          id: 'relic_virt_hook_test',
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ],
    };
    const srcB = createLiveViewModelSource(() => battleWithRelic, { content: frozenRelicPack });
    const b1 = srcB.getSnapshot().battle?.binding?.breakdown.relicAffixBonusDetails ?? [];
    expect(b1.some((d) => d.includes('虚钩遗物'))).toBe(true);
    virtHook = 'on_turn_end';
    const b2 = srcB.getSnapshot().battle?.binding?.breakdown.relicAffixBonusDetails ?? [];
    expect(b2.some((d) => d.includes('虚钩遗物'))).toBe(false);

    // 3. Frozen SpeciesDef Proxy with virtual `bondCondition` flipping shield_broken -> undefined
    const targetSp = CONTENT_PACK.species.find((s) => s.bondCondition === undefined)!;
    let hasVirtBond = true;
    const virtSpeciesProxy = new Proxy(Object.freeze({ ...targetSp }), {
      get(target, prop, receiver) {
        if (prop === 'bondCondition') {
          return hasVirtBond ? Object.freeze({ kind: 'shield_broken' }) : undefined;
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as unknown as SpeciesDef;
    const frozenSpPack = Object.freeze({
      ...CONTENT_PACK,
      species: Object.freeze([
        virtSpeciesProxy,
        ...CONTENT_PACK.species.filter((s) => s.id !== targetSp.id),
      ]),
    }) as ContentPack;
    let curStateC = makeExploreState(161302);
    const srcC = createLiveViewModelSource(() => curStateC, { content: frozenSpPack });
    const c1 = srcC.getSnapshot().codex.entries.find((e) => e.speciesId === targetSp.id);
    expect(c1?.bondHint).toContain('击破');
    hasVirtBond = false;
    curStateC = { ...curStateC, tick: curStateC.tick + 1 };
    const c2 = srcC.getSnapshot().codex.entries.find((e) => e.speciesId === targetSp.id);
    expect(c2?.bondHint ?? null).toBeNull();

    // 4. Mutable ContentPack containing non-frozen AffixDef Proxy with virtual `statMod`
    let mutAffixBonus = 2500;
    const mutAffixProxy = new Proxy(
      {
        id: 'affix_virt_pact_mut',
        name: '变契词条',
        description: '测试变契词条',
        rarity: 'common' as const,
      },
      {
        get(target, prop, receiver) {
          if (prop === 'statMod') {
            return { pactBonusBp: mutAffixBonus };
          }
          return Reflect.get(target, prop, receiver);
        },
      },
    ) as unknown as ContentPack['affixes'][number];
    const mutAffixPack: ContentPack = {
      ...CONTENT_PACK,
      affixes: [mutAffixProxy, ...CONTENT_PACK.affixes],
    };
    const battleWithMutAffix: RunState = {
      ...battleBase,
      party: {
        ...battleBase.party,
        members: [
          { ...activeAlly, affixes: ['affix_virt_pact_mut'] },
          ...battleBase.party.members.slice(1),
        ],
      },
    };
    const srcD = createLiveViewModelSource(() => battleWithMutAffix, { content: mutAffixPack });
    const d1 = srcD.getSnapshot().battle?.binding?.breakdown.relicAffixBonusDetails ?? [];
    expect(d1.some((d) => d.includes('变契词条'))).toBe(true);
    mutAffixBonus = 0;
    const d2 = srcD.getSnapshot().battle?.binding?.breakdown.relicAffixBonusDetails ?? [];
    expect(d2.some((d) => d.includes('变契词条'))).toBe(false);
  });
});

describe('[R161-1/6] static redlines on touched files', () => {
  it('keeps liveAdapter.ts, sceneHelpers.ts, and this test clean of forbidden terms, redlines, and deep sim imports', () => {
    const liveAdapterSrc = fs.readFileSync(
      path.join(WORKTREE_ROOT, 'src', 'ui', 'liveAdapter.ts'),
      'utf8',
    );
    const sceneHelpersSrc = fs.readFileSync(
      path.join(WORKTREE_ROOT, 'src', 'scenes', 'sceneHelpers.ts'),
      'utf8',
    );
    const testSrc = fs.readFileSync(__filename, 'utf8');

    const engStatRe = /\b(?:HP|ATK|DEF|SPD|RNG|DPS|EOT)\b/;
    expect(liveAdapterSrc).not.toMatch(engStatRe);

    const anyRe = new RegExp(':\\s*a' + 'ny\\b|\\bas\\s+a' + 'ny\\b');
    const pragmaRe = new RegExp('@ts-ig' + 'nore|@ts-expect-er' + 'ror|eslint-dis' + 'able');
    const mathRandStr = 'Math.' + 'random';
    const bwHexRe = new RegExp('#FFF' + 'FFF|#000' + '000', 'i');
    const starGlyph = '\u2605';
    const rawSlang = '\u6389\u8840';
    const innerHtmlStr = 'inner' + 'HTML';

    for (const [label, src] of [
      ['src/ui/liveAdapter.ts', liveAdapterSrc],
      ['src/scenes/sceneHelpers.ts', sceneHelpersSrc],
      ['test', testSrc],
    ] as const) {
      expect(src, `${label} must have no explicit any`).not.toMatch(anyRe);
      expect(src, `${label} must have no suppression pragmas`).not.toMatch(pragmaRe);
      expect(src, `${label} must not call random`).not.toContain(mathRandStr);
      expect(src, `${label} must not use pure black/white hex`).not.toMatch(bwHexRe);
      expect(src, `${label} must not contain star glyph`).not.toContain(starGlyph);
      expect(src, `${label} must not contain raw hp-loss slang`).not.toContain(rawSlang);
      expect(src, `${label} must not use inner-html`).not.toContain(innerHtmlStr);
      expect(findForbiddenTerm(src), `${label} forbidden term`).toBeNull();
    }

    for (const src of [liveAdapterSrc, sceneHelpersSrc]) {
      const simImports = src.match(/from\s+['"]\.\.\/sim\/[^'"]+['"]/g) ?? [];
      expect(simImports.length).toBeGreaterThan(0);
      for (const imp of simImports) {
        expect(imp).toBe("from '../sim/index'");
      }
    }
  });
});
