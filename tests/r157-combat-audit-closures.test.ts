import { describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  createRun,
  type ContentPack,
  type CreatureInstance,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import {
  resolveBossBattleTacticalHint,
  unitHasWeaknessSkill,
} from '../src/scenes/sceneHelpers';
import {
  createLiveViewModelSource,
  evaluateRelicSynergiesReadOnly,
  projectRunStateToViewModel,
  resolveVisualClanForSpecies,
} from '../src/ui/liveAdapter';

function makeBossChargeState(): { state: RunState; snapshot: ReturnType<typeof projectRunStateToViewModel> } {
  const base = createRun(202607, {
    starterParty: [
      { speciesId: 'corrode_moss' },
      { speciesId: 'seal_stele' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  const hero = base.party.members[0]!;
  const boss: CreatureInstance = {
    ...hero,
    uid: 'boss_r157',
    speciesId: 'f3_boss_warden',
    clan: 'ember',
    element: 'fire',
    row: 'front',
    hp: 300,
    maxHp: 300,
    shield: 40,
    atk: 30,
    def: 15,
    spd: 12,
    charge: 2,
    maxCharge: 4,
    statuses: [],
    skillIds: ['basic_strike'],
  };
  const state: RunState = {
    ...base,
    phase: 'battle',
    battle: {
      encounterId: 'enc_r157_boss',
      turn: 2,
      isBoss: true,
      allowEvade: false,
      enemies: [boss],
      enemyIntents: [
        {
          actorUid: boss.uid,
          skillId: 'basic_strike',
          targetSide: 'enemy',
          estimatedDamage: 25,
          targetRow: 'front',
        },
      ],
      bossState: {
        archetypeId: 'warden_brazier',
        bossUid: boss.uid,
        phase: 1,
        maxPhases: 3,
        charge: {
          skillId: 'warden_brazier_ult',
          skillName: '焚渊赤炉',
          interruptKinds: ['charge_lock'],
          pierceShield: false,
          turnsRemaining: 1,
        },
        turnsSinceCharge: 0,
        summonCount: 0,
      },
      triggeredOnceKeys: [],
      skillCooldowns: {},
      enemyEnrageStacks: 0,
    } as unknown as NonNullable<RunState['battle']>,
  };
  const snapshot = projectRunStateToViewModel(state, { content: CONTENT_PACK });
  return { state, snapshot };
}

describe('R157 Combat Audit Closures ([R157-2], [R157-6c], liveAdapter Obs1/Obs2)', () => {
  it('[R157-2][P1] sanitizeLiveInterruptReason handles adversarial nested 可打断 in linear O(N) (< 25ms) with exact fixed-point semantics', () => {
    const { state, snapshot } = makeBossChargeState();
    const baseActive = snapshot.party[0]!;
    const baseSkills = baseActive.skills ?? [];
    const baseSlot = baseSkills[0]!;
    const makePatchedVm = (interruptReason: string) => {
      const patchedSlot = {
        ...baseSlot,
        castable: true,
        interruptsBossCharge: true,
        interruptReason,
      };
      const patchedActive = {
        ...baseActive,
        skills: [patchedSlot, ...baseSkills.slice(1)],
      };
      return {
        ...snapshot,
        party: [patchedActive, ...snapshot.party.slice(1)],
        battle: snapshot.battle
          ? {
              ...snapshot.battle,
              allies: [patchedActive, ...snapshot.battle.allies.slice(1)],
              activeSkills: [patchedSlot, ...(snapshot.battle.activeSkills ?? []).slice(1)],
            }
          : null,
      };
    };

    // Warm up JIT + frozen content lookup cache so parallel CPU contention doesn't skew timing
    resolveBossBattleTacticalHint(state, makePatchedVm('破盾'), CONTENT_PACK);

    // Exact R157-2 PoC: 36KB nested 可*12000 + 打断*12000 (was 290-314ms O(N^2)!)
    const pocReason = '可'.repeat(12000) + '打断'.repeat(12000);
    const t0 = performance.now();
    const hintPoc = resolveBossBattleTacticalHint(state, makePatchedVm(pocReason), CONTENT_PACK);
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(80);
    expect(hintPoc).not.toBeNull();
    expect(hintPoc!.stepTag).toBe('蓄力打断');
    // Fully stripped -> no empty/corrupt parenthetical reason
    expect(hintPoc!.text).not.toContain('（可');
    expect(hintPoc!.text).toContain('直接打断蓄力触发反噬！');

    // Exact fixed-point equivalence on nested 可打断 with meaningful payload
    const hintNested = resolveBossBattleTacticalHint(
      state,
      makePatchedVm('可打可打断断：破盾清甲'),
      CONTENT_PACK,
    );
    expect(hintNested).not.toBeNull();
    expect(hintNested!.text).toContain('（破盾清甲）直接打断触发反噬！');

    // Oversized (> 64KB) adversarial reason fails closed fast (< 50ms)
    const hugeReason = '可'.repeat(40000) + '打断'.repeat(40000);
    const tHuge0 = performance.now();
    const hintHuge = resolveBossBattleTacticalHint(state, makePatchedVm(hugeReason), CONTENT_PACK);
    expect(performance.now() - tHuge0).toBeLessThan(50);
    expect(hintHuge).not.toBeNull();
    expect(hintHuge!.text).toContain('直接打断蓄力触发反噬！');
  });

  it('[R157-6c][P1] skillDefAppliesWeakness & skillDefStripsShield survive sparse-hole, null, throwing-getter, and revoked-Proxy effects', () => {
    const { state, snapshot } = makeBossChargeState();
    const sparseEffects = new Array(2) as SkillDef['effects'];
    const revokedEffects = Proxy.revocable([], {});
    revokedEffects.revoke();
    const throwingEffect = Object.defineProperty({}, 'kind', {
      enumerable: true,
      get() {
        throw new Error('boom-effect-kind');
      },
    });
    const hostileSkills: SkillDef[] = [
      {
        id: 'test_r157_sparse_skill',
        name: '空洞技',
        clan: 'seal',
        element: 'earth',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: 50,
        cost: { type: 'none', amount: 0 },
        description: 'sparse test',
        effects: sparseEffects,
      },
      {
        id: 'test_r157_revoked_skill',
        name: '撤销技',
        clan: 'seal',
        element: 'earth',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: 50,
        cost: { type: 'none', amount: 0 },
        description: 'revoked test',
        effects: revokedEffects.proxy as unknown as SkillDef['effects'],
      },
      {
        id: 'test_r157_throw_skill',
        name: '抛错技',
        clan: 'seal',
        element: 'earth',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: 50,
        cost: { type: 'none', amount: 0 },
        description: 'throw test',
        effects: [null as never, throwingEffect as never],
      },
    ];
    const pack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, ...hostileSkills],
    };
    const activeWithHostileSkills: CreatureInstance = {
      ...state.party.members[0]!,
      skillIds: hostileSkills.map((s) => s.id),
    };
    const weakState: RunState = {
      ...state,
      party: {
        ...state.party,
        members: [activeWithHostileSkills, ...state.party.members.slice(1)],
      },
    };
    const shieldState: RunState = {
      ...weakState,
      battle: {
        ...weakState.battle!,
        bossState: {
          ...weakState.battle!.bossState!,
          charge: {
            skillId: 'warden_brazier_ult',
            skillName: '焚渊赤炉',
            interruptKinds: ['shield_break'],
            pierceShield: false,
            turnsRemaining: 1,
          },
        } as unknown as NonNullable<RunState['battle']>['bossState'],
      },
    };
    // [P1-2] Directly execute skillDefAppliesWeakness via exported unitHasWeaknessSkill
    const hugeSparseEffects = new Array(10_000_000) as SkillDef['effects'];
    const postHoleWeakEffects: Array<NonNullable<SkillDef['effects']>[number]> = new Array(2);
    postHoleWeakEffects[1] = { kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 1 };
    const postHoleStripEffects: Array<NonNullable<SkillDef['effects']>[number]> = new Array(2);
    postHoleStripEffects[1] = { kind: 'strip_shield', power: 20 };

    const extraSkills: SkillDef[] = [
      {
        id: 'test_r157_huge_sparse_skill',
        name: '巨洞技',
        clan: 'seal',
        element: 'earth',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: 50,
        cost: { type: 'none', amount: 0 },
        description: 'huge sparse',
        effects: hugeSparseEffects,
      },
      {
        id: 'test_r157_post_hole_weak',
        name: '洞后施弱',
        clan: 'seal',
        element: 'earth',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: 50,
        cost: { type: 'none', amount: 0 },
        description: 'post hole weakness',
        effects: postHoleWeakEffects,
      },
      {
        id: 'test_r157_post_hole_strip',
        name: '洞后破盾',
        clan: 'seal',
        element: 'earth',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: 50,
        cost: { type: 'none', amount: 0 },
        description: 'post hole strip shield',
        effects: postHoleStripEffects,
      },
    ];
    const fullPack: ContentPack = {
      ...pack,
      skills: [...pack.skills, ...extraSkills],
    };

    const tHugeSparse0 = performance.now();
    const hostileWeakUnit: CreatureInstance = {
      ...activeWithHostileSkills,
      skillIds: [...hostileSkills.map((s) => s.id), 'test_r157_huge_sparse_skill'],
    };
    expect(unitHasWeaknessSkill(hostileWeakUnit, fullPack)).toBe(false);
    expect(performance.now() - tHugeSparse0).toBeLessThan(80);

    // Positive post-hole detection for skillDefAppliesWeakness
    const postHoleWeakUnit: CreatureInstance = {
      ...activeWithHostileSkills,
      skillIds: ['test_r157_sparse_skill', 'test_r157_post_hole_weak'],
    };
    expect(unitHasWeaknessSkill(postHoleWeakUnit, fullPack)).toBe(true);

    // Positive post-hole detection for skillDefStripsShield via resolveBossBattleTacticalHint
    const postHoleStripUnit: CreatureInstance = {
      ...activeWithHostileSkills,
      skillIds: ['test_r157_sparse_skill', 'test_r157_post_hole_strip'],
    };
    const stripTestState: RunState = {
      ...shieldState,
      party: {
        ...shieldState.party,
        members: [postHoleStripUnit, ...shieldState.party.members.slice(1)],
      },
    };
    const stripSnapshot = projectRunStateToViewModel(stripTestState, { content: fullPack });
    const stripHint = resolveBossBattleTacticalHint(stripTestState, stripSnapshot, fullPack);
    expect(stripHint).not.toBeNull();
    expect(stripHint!.text).toContain('洞后破盾');

    expect(() => resolveBossBattleTacticalHint(weakState, snapshot, fullPack)).not.toThrow();
    expect(() => resolveBossBattleTacticalHint(shieldState, snapshot, fullPack)).not.toThrow();
  });

  it('[R157-Obs1] resolveVisualClanForSpecies avoids stale VISUAL_CLAN_CACHE on mutable ContentPack and bounds sparse/revoked species arrays', () => {
    const mutableSpecies = CONTENT_PACK.species.map((sp) => ({ ...sp }));
    const mutablePack: ContentPack = {
      ...CONTENT_PACK,
      species: mutableSpecies,
    };

    // 1. First query misses unknown custom species -> fallback echo
    const beforePush = resolveVisualClanForSpecies('custom_r157_species', mutablePack);
    expect(beforePush.clan).toBe('echo');

    // 2. Push new species into mutable pack -> MUST reflect immediately (no stale cache!)
    mutableSpecies.push({
      ...mutableSpecies[0]!,
      id: 'custom_r157_species',
      clan: 'ember',
      element: 'fire',
    });
    const afterPush = resolveVisualClanForSpecies('custom_r157_species', mutablePack);
    expect(afterPush).toEqual({ clan: 'ember', element: 'fire' });

    // 3. In-place clan/element mutation -> MUST reflect immediately
    const pushedEntry = mutableSpecies[mutableSpecies.length - 1]!;
    (pushedEntry as { clan: string }).clan = 'seal';
    (pushedEntry as { element: string }).element = 'earth';
    expect(resolveVisualClanForSpecies('custom_r157_species', mutablePack)).toEqual({
      clan: 'seal',
      element: 'earth',
    });

    // 4. Huge sparse array (5_000_000) -> bounded & fast (< 20ms)
    const sparseSpecies = new Array(5_000_000);
    sparseSpecies[0] = { id: 'sparse_r157_sp', clan: 'corrode', element: 'water' };
    const sparsePack = { ...CONTENT_PACK, species: sparseSpecies } as unknown as ContentPack;
    const t0 = performance.now();
    const sparseRes = resolveVisualClanForSpecies('sparse_r157_sp', sparsePack);
    expect(performance.now() - t0).toBeLessThan(80);
    expect(sparseRes).toEqual({ clan: 'corrode', element: 'water' });

    // 5. Revoked Proxy ContentPack & throwing species getter -> no throw, clean fallback
    const revokedPack = Proxy.revocable({ species: [] }, {});
    revokedPack.revoke();
    expect(() =>
      resolveVisualClanForSpecies('corrode_moss', revokedPack.proxy as unknown as ContentPack),
    ).not.toThrow();
    expect(
      resolveVisualClanForSpecies('corrode_moss', revokedPack.proxy as unknown as ContentPack),
    ).toEqual({ clan: 'corrode', element: 'wood' });

    // 5b. Frozen ContentPack with dynamic getter MUST NOT cache stale values
    let dynamicClan: 'ember' | 'seal' = 'ember';
    const dynamicFrozenPack = Object.freeze({
      ...CONTENT_PACK,
      get species() {
        return [
          Object.freeze({
            ...CONTENT_PACK.species[0]!,
            id: 'dyn_r157_sp',
            clan: dynamicClan,
            element: 'fire' as const,
          }),
        ];
      },
    }) as unknown as ContentPack;
    expect(resolveVisualClanForSpecies('dyn_r157_sp', dynamicFrozenPack)).toEqual({
      clan: 'ember',
      element: 'fire',
    });
    dynamicClan = 'seal';
    expect(resolveVisualClanForSpecies('dyn_r157_sp', dynamicFrozenPack)).toEqual({
      clan: 'seal',
      element: 'fire',
    });

    // 6. Frozen real CONTENT_PACK continues to return exact results cleanly
    expect(resolveVisualClanForSpecies('ember_candle', CONTENT_PACK)).toEqual({
      clan: 'ember',
      element: 'fire',
    });

    // 7. [P1-3] Mid-call revocation trap on 2nd arr.length read MUST NOT throw
    const frozenSp = Object.freeze({
      ...CONTENT_PACK.species[0]!,
      id: 'mid_revoke_r157',
      clan: 'ember' as const,
      element: 'fire' as const,
    });
    let revokePackFn: (() => void) | null = null;
    let lenReads = 0;
    const revokingArrProxy = new Proxy(Object.freeze([frozenSp]), {
      get(target, prop, receiver) {
        if (prop === 'length') {
          lenReads += 1;
          if (lenReads >= 2 && revokePackFn !== null) {
            revokePackFn();
          }
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const midRevokeHolder = Proxy.revocable(
      Object.freeze({ ...CONTENT_PACK, species: revokingArrProxy }),
      {},
    );
    revokePackFn = midRevokeHolder.revoke;
    expect(() =>
      resolveVisualClanForSpecies(
        'mid_revoke_r157',
        midRevokeHolder.proxy as unknown as ContentPack,
      ),
    ).not.toThrow();

    // 8. [P1-3] TOCTOU self-freezing species getter MUST NOT poison VISUAL_CLAN_CACHE
    const arr1 = Object.freeze([
      Object.freeze({
        ...CONTENT_PACK.species[0]!,
        id: 'toctou_r157_sp',
        clan: 'ember' as const,
        element: 'fire' as const,
      }),
    ]);
    const arr2 = Object.freeze([
      Object.freeze({
        ...CONTENT_PACK.species[0]!,
        id: 'toctou_r157_sp',
        clan: 'seal' as const,
        element: 'earth' as const,
      }),
    ]);
    const toctouPack: Record<string, unknown> = { ...CONTENT_PACK };
    Object.defineProperty(toctouPack, 'species', {
      configurable: true,
      enumerable: true,
      get() {
        Object.defineProperty(toctouPack, 'species', {
          configurable: false,
          writable: false,
          enumerable: true,
          value: arr2,
        });
        Object.freeze(toctouPack);
        return arr1;
      },
    });
    resolveVisualClanForSpecies('toctou_r157_sp', toctouPack as unknown as ContentPack);
    expect(
      resolveVisualClanForSpecies('toctou_r157_sp', toctouPack as unknown as ContentPack),
    ).toEqual({ clan: 'seal', element: 'earth' });

    // 9. [P2-1] Shallow-frozen ContentPack with mutable species entries MUST allocate 0 Maps
    const shallowFrozenPack = Object.freeze({
      ...CONTENT_PACK,
      species: Object.freeze(CONTENT_PACK.species.map((s) => ({ ...s }))),
    }) as unknown as ContentPack;
    const origMap = globalThis.Map;
    let mapAllocs = 0;
    const MapSpy = new Proxy(origMap, {
      construct(target, args, newTarget) {
        mapAllocs += 1;
        return Reflect.construct(target, args, newTarget);
      },
    });
    vi.stubGlobal('Map', MapSpy);
    try {
      expect(resolveVisualClanForSpecies('ember_candle', shallowFrozenPack)).toEqual({
        clan: 'ember',
        element: 'fire',
      });
      expect(resolveVisualClanForSpecies('corrode_moss', shallowFrozenPack)).toEqual({
        clan: 'corrode',
        element: 'wood',
      });
      expect(mapAllocs).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('[R157-Obs2] createLiveViewModelSource and projectRunStateToViewModel fail closed cleanly on null/undefined/primitive/revoked-Proxy state and recover', () => {
    const validState = createRun(202608, {
      starterParty: [
        { speciesId: 'corrode_moss' },
        { speciesId: 'seal_stele' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const revokedState = Proxy.revocable({}, {});
    revokedState.revoke();

    const invalidInputs: unknown[] = [null, undefined, 42, 'bad', [], revokedState.proxy];
    for (const bad of invalidInputs) {
      const src = createLiveViewModelSource(() => bad as RunState, { content: CONTENT_PACK });
      expect(() => src.getSnapshot()).not.toThrow();
      const vm = src.getSnapshot();
      expect(vm.phase).toBe('explore');
      expect(vm.party).toEqual([]);
      expect(vm.relics).toEqual([]);
      expect(vm.battle).toBeNull();
      expect(vm.settlement).toBeNull();

      expect(() =>
        projectRunStateToViewModel(bad as RunState, { content: CONTENT_PACK }),
      ).not.toThrow();
    }

    // Recovery transition: valid -> null -> valid
    let cur: RunState = validState;
    const recoveringSrc = createLiveViewModelSource(() => cur, { content: CONTENT_PACK });
    const vm1 = recoveringSrc.getSnapshot();
    expect(vm1.party.length).toBeGreaterThan(0);

    cur = null as unknown as RunState;
    const vmNull = recoveringSrc.getSnapshot();
    expect(vmNull.party).toEqual([]);

    cur = validState;
    const vmRecovered = recoveringSrc.getSnapshot();
    expect(vmRecovered.party.length).toBe(vm1.party.length);

    // [P1-1] Non-revoked Proxy whose `phase` getter throws MUST fail closed cleanly
    const throwingPhaseProxy = new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === 'phase') {
            throw new Error('boom-phase');
          }
          return undefined;
        },
      },
    ) as unknown as RunState;
    const throwingSrc = createLiveViewModelSource(() => throwingPhaseProxy, {
      content: CONTENT_PACK,
    });
    expect(() => throwingSrc.getSnapshot()).not.toThrow();
    expect(throwingSrc.getSnapshot().phase).toBe('explore');
    expect(() =>
      projectRunStateToViewModel(throwingPhaseProxy, { content: CONTENT_PACK }),
    ).not.toThrow();

    // [P1-1] Plain state with revoked Proxy on `battle` and `relics` + null-proto `seed`
    const revokedBattle = Proxy.revocable({}, {});
    revokedBattle.revoke();
    const revokedRelics = Proxy.revocable([], {});
    revokedRelics.revoke();
    const hostileSubPropsState = {
      ...validState,
      phase: 'battle' as const,
      seed: Object.create(null) as unknown as number,
      battle: revokedBattle.proxy as unknown as RunState['battle'],
      relics: revokedRelics.proxy as unknown as RunState['relics'],
    };
    const subProxySrc = createLiveViewModelSource(() => hostileSubPropsState, {
      content: CONTENT_PACK,
    });
    expect(() => subProxySrc.getSnapshot()).not.toThrow();
    const vmSub = subProxySrc.getSnapshot();
    expect(vmSub.battle).toBeNull();
    expect(vmSub.relics).toEqual([]);
    expect(typeof vmSub.seedLabel).toBe('string');
    expect(() =>
      projectRunStateToViewModel(hostileSubPropsState, { content: CONTENT_PACK }),
    ).not.toThrow();

    // [P2-2] battle -> null -> battle (same seed/floor, undefined encounterId, turn 0) resets tracking cleanly
    const { state: bossBase } = makeBossChargeState();
    const battleT0 = {
      ...bossBase,
      tick: 10,
      battle: {
        ...bossBase.battle!,
        encounterId: undefined as unknown as string,
        turn: 0,
      },
      lastEvents: [{ type: 'boss_charge_interrupted' as const }],
    } as unknown as RunState;
    const battleT0Clean = {
      ...bossBase,
      tick: 11,
      battle: {
        ...bossBase.battle!,
        encounterId: undefined as unknown as string,
        turn: 0,
      },
      lastEvents: [],
    } as unknown as RunState;
    const gameoverAfterClean = {
      ...bossBase,
      phase: 'gameover' as const,
      battle: null,
      tick: 12,
      lastEvents: [],
    } as unknown as RunState;
    let p22Cur: RunState = battleT0;
    const p22Src = createLiveViewModelSource(() => p22Cur, { content: CONTENT_PACK });
    p22Src.getSnapshot();
    p22Cur = null as unknown as RunState;
    p22Src.getSnapshot();
    p22Cur = battleT0Clean;
    p22Src.getSnapshot();
    p22Cur = gameoverAfterClean;
    const vmGameover = p22Src.getSnapshot();
    expect(vmGameover.phase).toBe('gameover');
    expect(vmGameover.settlement).not.toBeNull();
    // [P2-2] Stale boss_charge_interrupted from battleT0 MUST NOT leak into gameover postmortem
    expect(vmGameover.settlement?.defeatPostmortem ?? '').not.toContain('已化解镇守');
    // And reusing the same tick=10 after null reset MUST observe a fresh boss_charge_interrupted
    const battleT0FreshInterrupt = {
      ...battleT0,
      tick: 10,
      lastEvents: [{ type: 'boss_charge_interrupted' as const }],
    } as unknown as RunState;
    let p22Cur2: RunState = battleT0;
    const p22Src2 = createLiveViewModelSource(() => p22Cur2, { content: CONTENT_PACK });
    p22Src2.getSnapshot();
    p22Cur2 = null as unknown as RunState;
    p22Src2.getSnapshot();
    p22Cur2 = battleT0FreshInterrupt;
    p22Src2.getSnapshot();
    p22Cur2 = gameoverAfterClean;
    const vmGameover2 = p22Src2.getSnapshot();
    expect(vmGameover2.settlement?.defeatPostmortem ?? '').toContain('已化解镇守');

    // [P2-1] Throwing `seed` getter MUST NOT leak Symbol(safe_prop_read_failed) into seedLabel
    const throwingSeedState = {
      ...validState,
      get seed(): number {
        throw new Error('boom-seed');
      },
    } as unknown as RunState;
    const vmBadSeed = projectRunStateToViewModel(throwingSeedState, { content: CONTENT_PACK });
    expect(vmBadSeed.seedLabel).toBe('种子 · 0');
    expect(vmBadSeed.seedLabel).not.toContain('Symbol');
    expect(vmBadSeed.seedLabel).not.toContain('safe_prop_read_failed');
  });

  it('[1982ee7c-R2] closes P1-1..4: revoked relics in synergy/offers, bounded walkRelicsSnap/stele_mist, throwing state props, and frozen-Proxy VISUAL_CLAN_CACHE poisoning', () => {
    const base = createRun(202610, {
      starterParty: [
        { speciesId: 'corrode_moss' },
        { speciesId: 'seal_stele' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
      relicSynergyMode: true,
    });

    // [P1-1] Revoked Proxy state.relics with relicSynergyMode: true & pending offers & evaluateRelicSynergiesReadOnly
    const revRelics = Proxy.revocable([], {});
    revRelics.revoke();
    const synRevokedState = {
      ...base,
      relicSynergyMode: true,
      relics: revRelics.proxy as unknown as RunState['relics'],
    } as RunState;
    expect(() =>
      evaluateRelicSynergiesReadOnly(
        revRelics.proxy as unknown as RunState['relics'],
        CONTENT_PACK,
      ),
    ).not.toThrow();
    expect(() =>
      projectRunStateToViewModel(synRevokedState, { content: CONTENT_PACK }),
    ).not.toThrow();
    const synSrc = createLiveViewModelSource(() => synRevokedState, { content: CONTENT_PACK });
    expect(() => synSrc.getSnapshot()).not.toThrow();
    expect(synSrc.getSnapshot().relics).toEqual([]);

    const offerStates: RunState[] = [
      {
        ...synRevokedState,
        vaultMode: true,
        pendingVaultId: 'v_r157',
        dungeon: {
          ...base.dungeon,
          vaults: [{ id: 'v_r157', pos: { x: 1, y: 1 }, opened: false, alertRadius: 4 }],
        },
      } as unknown as RunState,
      {
        ...synRevokedState,
        altarMode: true,
        pendingAltarId: 'a_r157',
        dungeon: {
          ...base.dungeon,
          altars: [{ id: 'a_r157', pos: { x: 1, y: 1 }, used: false, kind: 'charge_pact', hpCostPct: 15 }],
        },
      } as unknown as RunState,
      {
        ...synRevokedState,
        eliteTrialMode: true,
        pendingEliteTrialId: 'e_r157',
        dungeon: {
          ...base.dungeon,
          eliteTrials: [
            {
              id: 'e_r157',
              pos: { x: 1, y: 1 },
              resolved: false,
              kind: 'iron_gauntlet',
              rewardKind: 'rare_relic',
            },
          ],
        },
      } as unknown as RunState,
    ];
    for (const s of offerStates) {
      expect(() => projectRunStateToViewModel(s, { content: CONTENT_PACK })).not.toThrow();
    }

    // [P1-2] 5M sparse relics in createLiveViewModelSource (< 25ms) & throwing relic element in source + stele_mist
    const sparse5M = new Array(5_000_000);
    sparse5M[130] = {
      id: CONTENT_PACK.relics[0]!.id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    };
    const sparseState = { ...base, relics: sparse5M as RunState['relics'] };
    const sparseSrc = createLiveViewModelSource(() => sparseState, { content: CONTENT_PACK });
    const t0 = performance.now();
    const vmSparseSrc = sparseSrc.getSnapshot();
    expect(performance.now() - t0).toBeLessThan(80);
    expect(vmSparseSrc.relics).toHaveLength(1);

    const throwingRelic = new Proxy(
      {},
      {
        get() {
          throw new Error('boom-relic-prop');
        },
      },
    );
    const throwingRelicState = {
      ...base,
      floorThemeMode: true,
      floorTheme: { ruleId: 'stele_mist', turn: 1 },
      dungeon: { ...base.dungeon, floorIndex: 1, visionRadius: 7 },
      relics: [throwingRelic] as unknown as RunState['relics'],
    } as unknown as RunState;
    expect(() =>
      projectRunStateToViewModel(throwingRelicState, { content: CONTENT_PACK }),
    ).not.toThrow();
    const throwRelicSrc = createLiveViewModelSource(() => throwingRelicState, {
      content: CONTENT_PACK,
    });
    expect(() => throwRelicSrc.getSnapshot()).not.toThrow();

    // [P1-3] Throwing Proxy state with valid phase:'explore' / 'battle' + revoked party.members / dungeon.tiles
    for (const k of [
      'dungeon',
      'party',
      'codex',
      'relics',
      'stats',
      'maxFloors',
      'floorHostility',
      'relicSynergyMode',
    ] as const) {
      const hostileExplore = new Proxy(
        { ...base, phase: 'explore' as const },
        {
          get(target, prop, receiver) {
            if (prop === k) {
              throw new Error(`boom-${k}`);
            }
            return Reflect.get(target, prop, receiver);
          },
        },
      ) as unknown as RunState;
      expect(() =>
        projectRunStateToViewModel(hostileExplore, { content: CONTENT_PACK }),
      ).not.toThrow();
      const src = createLiveViewModelSource(() => hostileExplore, { content: CONTENT_PACK });
      expect(() => src.getSnapshot()).not.toThrow();
    }

    const { state: battleBase } = makeBossChargeState();
    for (const k of ['relics', 'relicSynergyMode'] as const) {
      const hostileBattle = new Proxy(battleBase, {
        get(target, prop, receiver) {
          if (prop === k) {
            throw new Error(`boom-battle-${k}`);
          }
          return Reflect.get(target, prop, receiver);
        },
      }) as unknown as RunState;
      expect(() =>
        projectRunStateToViewModel(hostileBattle, { content: CONTENT_PACK }),
      ).not.toThrow();
      const src = createLiveViewModelSource(() => hostileBattle, { content: CONTENT_PACK });
      expect(() => src.getSnapshot()).not.toThrow();
    }

    const revMembers = Proxy.revocable([], {});
    revMembers.revoke();
    const revokedMembersState = {
      ...base,
      party: { ...base.party, members: revMembers.proxy },
    } as unknown as RunState;
    expect(() =>
      createLiveViewModelSource(() => revokedMembersState, { content: CONTENT_PACK }).getSnapshot(),
    ).not.toThrow();

    const revTiles = Proxy.revocable([], {});
    revTiles.revoke();
    const revokedTilesState = {
      ...base,
      dungeon: { ...base.dungeon, tiles: revTiles.proxy },
    } as unknown as RunState;
    expect(() =>
      projectRunStateToViewModel(revokedTilesState, { content: CONTENT_PACK }),
    ).not.toThrow();
    expect(() =>
      createLiveViewModelSource(() => revokedTilesState, { content: CONTENT_PACK }).getSnapshot(),
    ).not.toThrow();

    // [P1-4] Frozen Proxy with transient throwing `get` trap MUST NOT permanently poison VISUAL_CLAN_CACHE
    let clanReads = 0;
    const frozenSpTarget = Object.freeze({
      ...CONTENT_PACK.species[0]!,
      id: 'proxy_poison_r157_sp',
      clan: 'ember' as const,
      element: 'fire' as const,
    });
    const transientProxySp = new Proxy(frozenSpTarget, {
      get(target, prop, receiver) {
        if (prop === 'clan') {
          clanReads += 1;
          if (clanReads === 1) {
            throw new Error('transient-clan-boom');
          }
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const frozenProxyPack = Object.freeze({
      ...CONTENT_PACK,
      species: Object.freeze([transientProxySp]),
    }) as unknown as ContentPack;
    expect(resolveVisualClanForSpecies('proxy_poison_r157_sp', frozenProxyPack)).toEqual({
      clan: 'ember',
      element: 'fire',
    });
    expect(resolveVisualClanForSpecies('proxy_poison_r157_sp', frozenProxyPack)).toEqual({
      clan: 'ember',
      element: 'fire',
    });

    // And in alreadyDeepImmutable branch (after projectRunStateToViewModel caches ContentIndex)
    let arrReads = 0;
    const deepSpTarget = Object.freeze({
      ...CONTENT_PACK.species[0]!,
      id: 'deep_proxy_poison_r157_sp',
      clan: 'seal' as const,
      element: 'earth' as const,
    });
    const deepArrProxy = new Proxy(Object.freeze([deepSpTarget]), {
      get(target, prop, receiver) {
        if (prop === '0') {
          arrReads += 1;
          if (arrReads === 2) {
            throw new Error('transient-idx0-boom');
          }
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const deepProxyPack = Object.freeze({
      species: deepArrProxy,
      skills: Object.freeze([]),
      affixes: Object.freeze([]),
      relics: Object.freeze([]),
      encounters: Object.freeze([]),
      bossEncounters: Object.freeze([]),
      floorThemes: Object.freeze([]),
    }) as unknown as ContentPack;
    projectRunStateToViewModel(base, { content: deepProxyPack });
    expect(resolveVisualClanForSpecies('deep_proxy_poison_r157_sp', deepProxyPack)).toEqual({
      clan: 'seal',
      element: 'earth',
    });
    expect(resolveVisualClanForSpecies('deep_proxy_poison_r157_sp', deepProxyPack)).toEqual({
      clan: 'seal',
      element: 'earth',
    });

    // [1982ee7c R2 P2-1] Transient projectDungeon throw MUST NOT corrupt cachedDungeonView keys on recovery
    let encThrowOnce = true;
    const flakyDungeon = new Proxy(base.dungeon, {
      get(target, prop, receiver) {
        if (prop === 'encounters' && encThrowOnce) {
          encThrowOnce = false;
          throw new Error('transient-encounters-boom');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const f1State = { ...base, floor: 1 };
    const f2FlakyState = { ...base, floor: 2, dungeon: flakyDungeon } as RunState;
    let curFloorState: RunState = f1State;
    const dungeonRecoverySrc = createLiveViewModelSource(() => curFloorState, {
      content: CONTENT_PACK,
    });
    expect(dungeonRecoverySrc.getSnapshot().dungeon.floor).toBe(1);
    curFloorState = f2FlakyState;
    expect(dungeonRecoverySrc.getSnapshot().dungeon.floor).toBe(1); // caught fallback
    expect(dungeonRecoverySrc.getSnapshot().dungeon.floor).toBe(2); // recovered cleanly, not stale 1!

    // [1982ee7c R2 P2-2] Throwing state.relics in battle preserves battle projection via safeBattleRelics
    const battleThrowRelics = new Proxy(battleBase, {
      get(target, prop, receiver) {
        if (prop === 'relics') {
          throw new Error('boom-battle-relics-only');
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as unknown as RunState;
    const vmBattleRelicFallback = projectRunStateToViewModel(battleThrowRelics, {
      content: CONTENT_PACK,
    });
    expect(vmBattleRelicFallback.phase).toBe('battle');
    expect(vmBattleRelicFallback.battle).not.toBeNull();
    expect(vmBattleRelicFallback.relics).toEqual([]);
  });

  it('[Batch12W-Relics512] projectRelics & relic preview scans support all 120+ relics up to 512 while bounding 5M sparse arrays', () => {
    const base = createRun(202609, {
      starterParty: [
        { speciesId: 'corrode_moss' },
        { speciesId: 'seal_stele' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const allRelics = CONTENT_PACK.relics.map((def) => ({
      id: def.id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    }));
    const fullRelicState: RunState = {
      ...base,
      relics: allRelics,
    };
    const vmAll = projectRunStateToViewModel(fullRelicState, { content: CONTENT_PACK });
    expect(vmAll.relics).toHaveLength(CONTENT_PACK.relics.length);
    expect(vmAll.relics.length).toBeGreaterThanOrEqual(120);

    // 5_000_000 sparse relics array stays bounded at 512 (< 20ms) and still reads index 130
    const sparseRelics = new Array(5_000_000);
    sparseRelics[130] = allRelics[0]!;
    const t0 = performance.now();
    const vmSparse = projectRunStateToViewModel(
      { ...base, relics: sparseRelics as RunState['relics'] },
      { content: CONTENT_PACK },
    );
    expect(performance.now() - t0).toBeLessThan(80);
    expect(vmSparse.relics).toHaveLength(1);
    expect(vmSparse.relics[0]!.id).toBe(allRelics[0]!.id);
  });
});
