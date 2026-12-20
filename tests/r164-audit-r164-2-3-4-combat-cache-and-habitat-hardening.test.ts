import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  getCachedAffixIds,
  getCachedPrimaryFoeStatusChips,
  hasNewRelicsSafe,
  resolveExploreClickAction,
} from '../src/scenes/exploreSceneHelpers';
import {
  createRun,
  type Clan,
  type ContentPack,
  type Element,
  type RunState,
  type SpeciesDef,
  type TileKind,
} from '../src/sim/index';
import {
  projectRunStateToViewModel,
  resolveSpeciesDisplayName,
  resolveVisualClanForSpecies,
} from '../src/ui/liveAdapter';
import type { AffixView, StatusEffectView } from '../src/ui/viewModel';

const WORKTREE_ROOT = path.resolve(__dirname, '..');

function makeExploreState(seed = 2026164): RunState {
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

describe('[R164-2][P1] liveAdapter buildContentIndex recordHabitat upper floor cap', () => {
  it('clamps adversarial floorMax (2_000_000 and 1e9) to <= 99 floors in < 20ms without DoS/OOM', () => {
    const state = makeExploreState(164201);
    const sampleEnc = CONTENT_PACK.encounters[0]!;
    const targetSpeciesId = sampleEnc.speciesId;

    // Warm up default CONTENT_PACK projection once
    projectRunStateToViewModel(state, { content: CONTENT_PACK });

    // 1. Medium-large adversarial floorMax (2_000_000): fails fast in BEFORE-RED (~330ms, 2M floors)
    const medPack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [
        {
          ...sampleEnc,
          floorMin: 1,
          floorMax: 2_000_000,
        },
      ],
    };
    const tMed0 = performance.now();
    const vmMed = projectRunStateToViewModel(state, { content: medPack });
    const dtMed = performance.now() - tMed0;
    const medCodex = vmMed.codex.entries.find((e) => e.speciesId === targetSpeciesId);
    expect(medCodex).toBeDefined();
    expect(medCodex!.floors?.length ?? 0).toBeLessThanOrEqual(99);
    expect(medCodex!.floors?.length ?? 0).toBeGreaterThan(0);
    expect(dtMed).toBeLessThan(20);

    // 2. Extreme adversarial floorMax (1e9 & MAX_SAFE_INTEGER) across main, partner, and enemySlots
    for (const hugeMax of [1e9, Number.MAX_SAFE_INTEGER]) {
      const hugePack: ContentPack = {
        ...CONTENT_PACK,
        encounters: [
          {
            ...sampleEnc,
            floorMin: 1,
            floorMax: hugeMax,
            partnerSpeciesId: 'seal_stele',
            enemySlots: [
              {
                speciesId: 'ember_candle',
                row: 'front',
                levelScaleBp: 10000,
              },
            ],
          },
        ],
      };
      const t0 = performance.now();
      const vmHuge = projectRunStateToViewModel(state, { content: hugePack });
      const dt = performance.now() - t0;
      expect(dt).toBeLessThan(20);

      for (const spId of [targetSpeciesId, 'seal_stele', 'ember_candle']) {
        const entry = vmHuge.codex.entries.find((e) => e.speciesId === spId);
        expect(entry).toBeDefined();
        expect(entry!.minFloor).toBe(1);
        expect(entry!.floors).toHaveLength(99);
        expect(entry!.floors![98]).toBe(99);
        expect(entry!.habitatLabel).toContain('1–99');
      }
    }

    // 3. Floor bounds edge cases: floorMin > cap, inverted range, negative range, non-finite values
    const edgePack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [
        {
          ...sampleEnc,
          speciesId: 'corrode_moss',
          partnerSpeciesId: undefined,
          enemySlots: undefined,
          floorMin: 1e9,
          floorMax: 1e9,
        },
        {
          ...sampleEnc,
          speciesId: 'seal_stele',
          partnerSpeciesId: undefined,
          enemySlots: undefined,
          floorMin: 50,
          floorMax: 10,
        },
        {
          ...sampleEnc,
          speciesId: 'ember_candle',
          partnerSpeciesId: undefined,
          enemySlots: undefined,
          floorMin: -10,
          floorMax: -2,
        },
        {
          ...sampleEnc,
          speciesId: 'echo_eave',
          partnerSpeciesId: undefined,
          enemySlots: undefined,
          floorMin: 1,
          floorMax: Number.POSITIVE_INFINITY,
        },
      ],
    };
    const tEdge0 = performance.now();
    const vmEdge = projectRunStateToViewModel(state, { content: edgePack });
    expect(performance.now() - tEdge0).toBeLessThan(20);

    const aboveCapEntry = vmEdge.codex.entries.find((e) => e.speciesId === 'corrode_moss');
    expect(aboveCapEntry?.floors).toEqual([99]);
    expect(aboveCapEntry?.minFloor).toBe(99);
    expect(aboveCapEntry?.habitatLabel).toBe('第 99 层');

    const invertedEntry = vmEdge.codex.entries.find((e) => e.speciesId === 'seal_stele');
    expect(invertedEntry?.floors).toEqual([50]);
    expect(invertedEntry?.minFloor).toBe(50);

    const negativeEntry = vmEdge.codex.entries.find((e) => e.speciesId === 'ember_candle');
    expect(negativeEntry?.floors).toEqual([1]);
    expect(negativeEntry?.minFloor).toBe(1);

    const nonFiniteEntry = vmEdge.codex.entries.find((e) => e.speciesId === 'echo_eave');
    expect(nonFiniteEntry?.floors).toBeUndefined();
  });

  it('preserves normal real-floor habitat metadata (F1..F5) identically', () => {
    const state = makeExploreState(164202);
    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const moss = vm.codex.entries.find((e) => e.speciesId === 'corrode_moss');
    expect(moss).toBeDefined();
    expect(moss!.minFloor).toBe(1);
    expect(moss!.floors?.length ?? 0).toBeGreaterThan(0);
    expect(moss!.floors!.every((f) => f >= 1 && f <= 99)).toBe(true);
    expect(moss!.habitatLabel).toMatch(/^第 \d/);
  });
});

describe('[R164-3][P1] liveAdapter FALLBACK_VISUAL_CLANS & resolveVisualClanForSpecies frozen outputs', () => {
  it('freezes VISUAL_CLAN_CACHE entries for CONTENT_PACK and custom frozen packs so caller mutation throws and never poisons lookups', () => {
    const cached = resolveVisualClanForSpecies('corrode_moss', CONTENT_PACK);
    expect(cached).toEqual({ clan: 'corrode', element: 'wood' });
    expect(Object.isFrozen(cached)).toBe(true);

    expect(() => {
      (cached as { clan: Clan }).clan = 'ember';
    }).toThrow(TypeError);
    expect(() => {
      (cached as { element: Element }).element = 'fire';
    }).toThrow(TypeError);

    // Subsequent lookup must remain uncorrupted
    const second = resolveVisualClanForSpecies('corrode_moss', CONTENT_PACK);
    expect(second).toBe(cached);
    expect(second).toEqual({ clan: 'corrode', element: 'wood' });

    // Custom deeply frozen ContentPack cached in VISUAL_CLAN_CACHE
    const customSp: SpeciesDef = Object.freeze({
      ...CONTENT_PACK.species[0]!,
      id: 'custom_r164_frozen_sp',
      clan: 'seal',
      element: 'earth',
    });
    const customFrozenPack = Object.freeze({
      ...CONTENT_PACK,
      species: Object.freeze([customSp]),
    }) as ContentPack;
    const customCached = resolveVisualClanForSpecies('custom_r164_frozen_sp', customFrozenPack);
    expect(customCached).toEqual({ clan: 'seal', element: 'earth' });
    expect(Object.isFrozen(customCached)).toBe(true);
    expect(() => {
      (customCached as { clan: Clan }).clan = 'ember';
    }).toThrow(TypeError);
    expect(resolveVisualClanForSpecies('custom_r164_frozen_sp', customFrozenPack)).toEqual({
      clan: 'seal',
      element: 'earth',
    });
  });

  it('freezes FALLBACK_VISUAL_CLANS entries, dataset fallback, and non-frozen reverse-scan outputs', () => {
    const fallbackCases: ReadonlyArray<{
      readonly id: string;
      readonly expected: { readonly clan: Clan; readonly element: Element };
    }> = [
      { id: 'unknown_corrode_r164', expected: { clan: 'corrode', element: 'water' } },
      { id: 'unknown_seal_r164', expected: { clan: 'seal', element: 'earth' } },
      { id: 'unknown_ember_r164', expected: { clan: 'ember', element: 'fire' } },
      { id: 'unknown_echo_r164', expected: { clan: 'echo', element: 'metal' } },
      { id: 'completely_unmatched_r164', expected: { clan: 'echo', element: 'metal' } },
      { id: '', expected: { clan: 'echo', element: 'metal' } },
    ];

    for (const tc of fallbackCases) {
      const first = resolveVisualClanForSpecies(tc.id, CONTENT_PACK);
      expect(first).toEqual(tc.expected);
      expect(Object.isFrozen(first)).toBe(true);
      expect(() => {
        (first as { clan: Clan }).clan = 'ember';
      }).toThrow(TypeError);
      expect(() => {
        (first as { element: Element }).element = 'wood';
      }).toThrow(TypeError);
      expect(resolveVisualClanForSpecies(tc.id, CONTENT_PACK)).toEqual(tc.expected);
    }

    // Dataset fallback (no content argument)
    const fromDataset = resolveVisualClanForSpecies('corrode_moss');
    expect(fromDataset).toEqual({ clan: 'corrode', element: 'wood' });
    expect(Object.isFrozen(fromDataset)).toBe(true);
    expect(() => {
      (fromDataset as { clan: Clan }).clan = 'ember';
    }).toThrow(TypeError);

    // Non-frozen custom ContentPack reverse-scan path
    const mutablePack: ContentPack = {
      ...CONTENT_PACK,
      species: [
        {
          ...CONTENT_PACK.species[0]!,
          id: 'custom_r164_mut_sp',
          clan: 'ember',
          element: 'fire',
        },
      ],
    };
    const fromMutable = resolveVisualClanForSpecies('custom_r164_mut_sp', mutablePack);
    expect(fromMutable).toEqual({ clan: 'ember', element: 'fire' });
    expect(Object.isFrozen(fromMutable)).toBe(true);
    expect(() => {
      (fromMutable as { clan: Clan }).clan = 'corrode';
    }).toThrow(TypeError);

    // Shallow-frozen ContentPack with mutable species element reverse-scan path
    const shallowFrozenPack = Object.freeze({
      ...CONTENT_PACK,
      species: Object.freeze([
        {
          ...CONTENT_PACK.species[0]!,
          id: 'custom_r164_shallow_sp',
          clan: 'seal' as const,
          element: 'earth' as const,
        },
      ]),
    }) as unknown as ContentPack;
    const fromShallow = resolveVisualClanForSpecies('custom_r164_shallow_sp', shallowFrozenPack);
    expect(fromShallow).toEqual({ clan: 'seal', element: 'earth' });
    expect(Object.isFrozen(fromShallow)).toBe(true);
    expect(() => {
      (fromShallow as { element: Element }).element = 'water';
    }).toThrow(TypeError);
  });
});

describe('[R164-4][P1] exploreSceneHelpers getCachedAffixIds & getCachedPrimaryFoeStatusChips mutation & getter guards', () => {
  it('invalidates getCachedAffixIds on in-place array push/pop/splice/delete and item id mutation while preserving unchanged ref reuse', () => {
    const item0 = {
      id: 'thorn_shell',
      name: '棘甲',
      summary: '反伤',
      polarity: 'positive' as const,
    };
    const affixes: AffixView[] = [item0];

    const first = getCachedAffixIds(affixes);
    expect(first).toEqual(['thorn_shell']);
    expect(Object.isFrozen(first)).toBe(true);
    // Unchanged mutable array preserves exact frozen ref reuse
    expect(getCachedAffixIds(affixes)).toBe(first);

    // 1. In-place .push() MUST NOT serve stale cache
    affixes.push({
      id: 'swift_step',
      name: '疾步',
      summary: '提速',
      polarity: 'positive',
    });
    const afterPush = getCachedAffixIds(affixes);
    expect(afterPush).toEqual(['thorn_shell', 'swift_step']);
    expect(getCachedAffixIds(affixes)).toBe(afterPush);

    // 2. In-place item.id mutation MUST NOT serve stale cache
    item0.id = 'ember_coat';
    const afterItemMut = getCachedAffixIds(affixes);
    expect(afterItemMut).toEqual(['ember_coat', 'swift_step']);
    expect(getCachedAffixIds(affixes)).toBe(afterItemMut);

    // 3. In-place index replacement & .pop()
    affixes[1] = {
      id: 'seal_ward',
      name: '印壁',
      summary: '护盾',
      polarity: 'positive',
    };
    expect(getCachedAffixIds(affixes)).toEqual(['ember_coat', 'seal_ward']);
    affixes.pop();
    expect(getCachedAffixIds(affixes)).toEqual(['ember_coat']);

    // 4. Deleting slot creates sparse hole -> invalidates cache
    delete (affixes as Array<AffixView | undefined>)[0];
    expect(getCachedAffixIds(affixes)).toEqual([]);
    // Refilling sparse hole -> invalidates cached []
    affixes[0] = {
      id: 'refilled_affix',
      name: '新印',
      summary: '新印',
      polarity: 'positive',
    };
    expect(getCachedAffixIds(affixes)).toEqual(['refilled_affix']);

    // 5. All-invalid array later mutated to valid item MUST NOT return stale []
    const invalidThenValid: Array<{ id: unknown }> = [{ id: 123 }];
    expect(getCachedAffixIds(invalidThenValid as unknown as AffixView[])).toEqual([]);
    invalidThenValid[0]!.id = 'now_valid';
    expect(getCachedAffixIds(invalidThenValid as unknown as AffixView[])).toEqual(['now_valid']);

    // 6. Redefining own data property into getter invalidates cache & tracks dynamic getter
    let dynamicId = 'dyn_a';
    Object.defineProperty(affixes[0], 'id', {
      configurable: true,
      enumerable: true,
      get: () => dynamicId,
    });
    expect(getCachedAffixIds(affixes)).toEqual(['dyn_a']);
    dynamicId = 'dyn_b';
    expect(getCachedAffixIds(affixes)).toEqual(['dyn_b']);
  });

  it('refuses caching transient throwing getters, dynamic getters, and virtual Proxy get-traps in getCachedAffixIds', () => {
    // 1. Transient throwing getter MUST NOT permanently poison cache with []
    let shouldThrow = true;
    const flakyAffixes = [
      {
        get id() {
          if (shouldThrow) throw new Error('transient-affix-boom');
          return 'recovered_affix';
        },
        name: '波动',
        summary: '波动',
        polarity: 'positive',
      },
    ] as unknown as AffixView[];
    expect(getCachedAffixIds(flakyAffixes)).toEqual([]);
    shouldThrow = false;
    expect(getCachedAffixIds(flakyAffixes)).toEqual(['recovered_affix']);

    // 2. Dynamic getter returning non-string then string MUST NOT cache []
    let rawId: unknown = null;
    const dynamicGetterAffixes = [
      {
        get id() {
          return rawId;
        },
        name: '动态',
        summary: '动态',
        polarity: 'positive',
      },
    ] as unknown as AffixView[];
    expect(getCachedAffixIds(dynamicGetterAffixes)).toEqual([]);
    rawId = 'active_affix';
    expect(getCachedAffixIds(dynamicGetterAffixes)).toEqual(['active_affix']);
    rawId = 'active_affix_v2';
    expect(getCachedAffixIds(dynamicGetterAffixes)).toEqual(['active_affix_v2']);

    // 3. Frozen Proxy with virtual `get` trap on Object.freeze({}) MUST NOT cache stale values
    let virtId = 'virt_1';
    const virtAffixProxy = new Proxy(Object.freeze({}), {
      get(_t, prop) {
        if (prop === 'id') return virtId;
        return undefined;
      },
    }) as unknown as AffixView;
    const frozenVirtArr = Object.freeze([virtAffixProxy]);
    expect(getCachedAffixIds(frozenVirtArr)).toEqual(['virt_1']);
    virtId = 'virt_2';
    expect(getCachedAffixIds(frozenVirtArr)).toEqual(['virt_2']);

    // 4. Mutable Proxy overriding own data property MUST NOT serve stale cache
    let trapId = 'backing_id';
    const mutProxyItem = new Proxy(
      { id: 'backing_id', name: '代理', summary: '代理', polarity: 'positive' as const },
      {
        get(target, prop, receiver) {
          if (prop === 'id') return trapId;
          return Reflect.get(target, prop, receiver);
        },
      },
    );
    const mutProxyArr: AffixView[] = [mutProxyItem];
    expect(getCachedAffixIds(mutProxyArr)).toEqual(['backing_id']);
    trapId = 'overridden_id';
    expect(getCachedAffixIds(mutProxyArr)).toEqual(['overridden_id']);

    // 5. Deeply frozen immutable fast path preserves ref reuse & detects Proxy revocation
    const frozenTarget = Object.freeze({
      id: 'frozen_afx',
      name: '冻甲',
      summary: '冻甲',
      polarity: 'positive' as const,
    });
    const revFrozen = Proxy.revocable(frozenTarget, {});
    const frozenArr = Object.freeze([revFrozen.proxy]);
    const f1 = getCachedAffixIds(frozenArr);
    expect(f1).toEqual(['frozen_afx']);
    expect(getCachedAffixIds(frozenArr)).toBe(f1);
    revFrozen.revoke();
    expect(getCachedAffixIds(frozenArr)).toEqual([]);
  });

  it('invalidates getCachedPrimaryFoeStatusChips on in-place array push/pop and item stacks/shortLabel/id/tone mutations while preserving unchanged ref reuse', () => {
    const st0 = {
      id: 'corrode',
      shortLabel: '蚀',
      stacks: 2,
      duration: 2,
      tone: 'corrode' as StatusEffectView['tone'],
    };
    const statuses: StatusEffectView[] = [st0];

    const first = getCachedPrimaryFoeStatusChips(statuses);
    expect(first.map((c) => c.text)).toEqual(['蚀2']);
    expect(Object.isFrozen(first)).toBe(true);
    expect(getCachedPrimaryFoeStatusChips(statuses)).toBe(first);

    // 1. In-place item.stacks mutation MUST NOT serve stale cache
    st0.stacks = 5;
    const afterStacks = getCachedPrimaryFoeStatusChips(statuses);
    expect(afterStacks.map((c) => c.text)).toEqual(['蚀5']);
    expect(getCachedPrimaryFoeStatusChips(statuses)).toBe(afterStacks);

    // 2. Mutating stacks -> 0 hides chip; mutating back to 3 restores chip
    st0.stacks = 0;
    expect(getCachedPrimaryFoeStatusChips(statuses)).toEqual([]);
    st0.id = 'seal';
    st0.shortLabel = '印';
    st0.stacks = 3;
    const afterSeal = getCachedPrimaryFoeStatusChips(statuses);
    expect(afterSeal.map((c) => c.text)).toEqual(['印3↓']);

    // 3. Mutating tone changes chip color immediately
    const colorBefore = afterSeal[0]!.color;
    st0.tone = 'ember';
    const afterTone = getCachedPrimaryFoeStatusChips(statuses);
    expect(afterTone[0]!.color).not.toBe(colorBefore);

    // 4. In-place .push() and .pop() MUST NOT serve stale cache
    statuses.push({
      id: 'echo',
      shortLabel: '鸣',
      stacks: 2,
      duration: 2,
      tone: 'echo',
    });
    expect(getCachedPrimaryFoeStatusChips(statuses).map((c) => c.text)).toEqual(['印3↓', '鸣2']);
    statuses.pop();
    expect(getCachedPrimaryFoeStatusChips(statuses).map((c) => c.text)).toEqual(['印3↓']);

    // 5. Redefining own data prop into getter invalidates cache & tracks live getter
    let liveStacks = 1;
    Object.defineProperty(st0, 'stacks', {
      configurable: true,
      enumerable: true,
      get: () => liveStacks,
    });
    expect(getCachedPrimaryFoeStatusChips(statuses).map((c) => c.text)).toEqual(['印1']);
    liveStacks = 4;
    expect(getCachedPrimaryFoeStatusChips(statuses).map((c) => c.text)).toEqual(['印4↓']);
  });

  it('refuses caching transient throwing getters, zero-then-positive getters, and virtual Proxy get-traps in getCachedPrimaryFoeStatusChips', () => {
    // 1. Transient throwing getter MUST NOT permanently cache []
    let throwShort = true;
    const flakyStatuses = [
      {
        id: 'seal',
        get shortLabel() {
          if (throwShort) throw new Error('transient-status-boom');
          return '印';
        },
        stacks: 3,
        duration: 2,
        tone: 'seal',
      },
    ] as unknown as StatusEffectView[];
    expect(getCachedPrimaryFoeStatusChips(flakyStatuses)).toEqual([]);
    throwShort = false;
    expect(getCachedPrimaryFoeStatusChips(flakyStatuses).map((c) => c.text)).toEqual(['印3↓']);

    // 2. Getter returning stacks=0 on call 1 (skipped -> []) and stacks=3 on call 2 MUST NOT stay []
    let dynStacks = 0;
    const zeroThenPosStatuses = [
      {
        id: 'seal',
        shortLabel: '印',
        get stacks() {
          return dynStacks;
        },
        duration: 2,
        tone: 'seal',
      },
    ] as unknown as StatusEffectView[];
    expect(getCachedPrimaryFoeStatusChips(zeroThenPosStatuses)).toEqual([]);
    dynStacks = 3;
    expect(getCachedPrimaryFoeStatusChips(zeroThenPosStatuses).map((c) => c.text)).toEqual([
      '印3↓',
    ]);

    // 3. Frozen Proxy with virtual `get` trap on Object.freeze({}) MUST NOT cache stale chips
    let virtStacks = 1;
    const virtStatusProxy = new Proxy(Object.freeze({}), {
      get(_t, prop) {
        if (prop === 'id') return 'corrode';
        if (prop === 'shortLabel') return '蚀';
        if (prop === 'stacks') return virtStacks;
        if (prop === 'tone') return 'corrode';
        return undefined;
      },
    }) as unknown as StatusEffectView;
    const frozenVirtStatuses = Object.freeze([virtStatusProxy]);
    expect(getCachedPrimaryFoeStatusChips(frozenVirtStatuses).map((c) => c.text)).toEqual(['蚀1']);
    virtStacks = 4;
    expect(getCachedPrimaryFoeStatusChips(frozenVirtStatuses).map((c) => c.text)).toEqual(['蚀4']);

    // 4. Deeply frozen immutable fast path preserves ref reuse & detects Proxy revocation
    const frozenStatusTarget = Object.freeze({
      id: 'ember',
      shortLabel: '烬',
      stacks: 2,
      duration: 2,
      tone: 'ember' as const,
    });
    const revFrozenStatus = Proxy.revocable(frozenStatusTarget, {});
    const frozenStatusArr = Object.freeze([revFrozenStatus.proxy]);
    const c1 = getCachedPrimaryFoeStatusChips(frozenStatusArr);
    expect(c1.map((c) => c.text)).toEqual(['烬2']);
    expect(getCachedPrimaryFoeStatusChips(frozenStatusArr)).toBe(c1);
    revFrozenStatus.revoke();
    expect(getCachedPrimaryFoeStatusChips(frozenStatusArr)).toEqual([]);
  });
});

describe('[8b2879f9 R1] Adversarial audit closures (P1-1..5 & P2-1..2)', () => {
  it('[P1-1 & P2-1] exploreSceneHelpers preserves valid affixes/status chips when Proxy ownKeys/gopd throw and invalidates frozen conditional-throw Proxy', () => {
    const affixTarget: AffixView = Object.freeze({
      id: 'thorn_shell',
      name: '棘甲',
      summary: '反伤',
      polarity: 'positive',
    });
    const statusTarget: StatusEffectView = Object.freeze({
      id: 'seal',
      shortLabel: '印',
      stacks: 3,
      duration: 2,
      tone: 'seal',
    });

    // P1-1a: ownKeys throwing must NOT drop items when outer array is frozen
    const pAffixOwnKeys = new Proxy(affixTarget, {
      ownKeys() {
        throw new Error('ownKeys_blocked');
      },
    });
    expect(getCachedAffixIds([pAffixOwnKeys])).toEqual(['thorn_shell']);
    expect(getCachedAffixIds(Object.freeze([pAffixOwnKeys]))).toEqual(['thorn_shell']);

    const pStatusOwnKeys = new Proxy(statusTarget, {
      ownKeys() {
        throw new Error('ownKeys_blocked');
      },
    });
    expect(getCachedPrimaryFoeStatusChips([pStatusOwnKeys]).map((c) => c.text)).toEqual(['印3↓']);
    expect(getCachedPrimaryFoeStatusChips(Object.freeze([pStatusOwnKeys])).map((c) => c.text)).toEqual([
      '印3↓',
    ]);

    // P1-1b: getOwnPropertyDescriptor throwing must NOT drop valid readable items
    const pAffixGopd = new Proxy(affixTarget, {
      getOwnPropertyDescriptor() {
        throw new Error('gopd_blocked');
      },
    });
    expect(getCachedAffixIds([pAffixGopd])).toEqual(['thorn_shell']);
    expect(getCachedAffixIds(Object.freeze([pAffixGopd]))).toEqual(['thorn_shell']);

    const pStatusGopd = new Proxy(statusTarget, {
      getOwnPropertyDescriptor() {
        throw new Error('gopd_blocked');
      },
    });
    expect(getCachedPrimaryFoeStatusChips([pStatusGopd]).map((c) => c.text)).toEqual(['印3↓']);
    expect(getCachedPrimaryFoeStatusChips(Object.freeze([pStatusGopd])).map((c) => c.text)).toEqual([
      '印3↓',
    ]);

    // P2-1: deeply frozen Proxy whose get trap starts throwing on Call 2 MUST invalidate cache
    let throwAffix = false;
    const pFrozenCondAffix = new Proxy(affixTarget, {
      get(target, prop, receiver) {
        if (throwAffix && prop === 'id') {
          throw new Error('cond_throw_affix');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const frozenCondAffixArr = Object.freeze([pFrozenCondAffix]);
    expect(getCachedAffixIds(frozenCondAffixArr)).toEqual(['thorn_shell']);
    throwAffix = true;
    expect(getCachedAffixIds(frozenCondAffixArr)).toEqual([]);

    let throwStatus = false;
    const pFrozenCondStatus = new Proxy(statusTarget, {
      get(target, prop, receiver) {
        if (throwStatus && prop === 'shortLabel') {
          throw new Error('cond_throw_status');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const frozenCondStatusArr = Object.freeze([pFrozenCondStatus]);
    expect(getCachedPrimaryFoeStatusChips(frozenCondStatusArr).map((c) => c.text)).toEqual(['印3↓']);
    throwStatus = true;
    expect(getCachedPrimaryFoeStatusChips(frozenCondStatusArr)).toEqual([]);
  });

  it('[P1-2] bounds detectFinalBattleAllowFlee content.encounters (< 40ms) and guards throwing getters in detectFinalBattleAllowFlee/detectFinalBattleTier without collapsing gameover', () => {
    const base = makeExploreState(164902);
    projectRunStateToViewModel(base, { content: CONTENT_PACK });

    const px = base.dungeon.playerPos.x;
    const py = base.dungeon.playerPos.y;
    const adjCommonEnc = {
      id: 'enc_adj_common',
      speciesId: 'corrode_moss',
      tier: 'common' as const,
      pos: { x: px, y: py },
      resolved: false,
      aiState: 'idle' as const,
      aggroRadius: 3,
    };
    const adjEliteEnc = {
      id: 'enc_adj_elite',
      speciesId: 'seal_inscribe',
      tier: 'elite' as const,
      pos: { x: px + 1, y: py },
      resolved: false,
      aiState: 'idle' as const,
      aggroRadius: 3,
    };
    const gameoverBase: RunState = {
      ...base,
      phase: 'gameover',
      battle: null,
      stats: { ...base.stats, deathCause: 'corrode_moss', deathFloor: 1 },
      dungeon: { ...base.dungeon, encounters: [adjCommonEnc] },
      lastEvents: [{ type: 'phase_changed', from: 'battle', to: 'gameover' }],
    };

    // 1a. 2e7 sparse content.encounters completes < 40ms
    const sparseEncounters = new Array<ContentPack['encounters'][number]>(20_000_000);
    sparseEncounters[0] = {
      ...CONTENT_PACK.encounters[0]!,
      speciesId: 'corrode_moss',
      tier: 'common',
      floorMin: 1,
      floorMax: 5,
      allowEvade: false,
    };
    const sparsePack: ContentPack = { ...CONTENT_PACK, encounters: sparseEncounters };
    const t0 = performance.now();
    const vmSparse = projectRunStateToViewModel(gameoverBase, { content: sparsePack });
    expect(performance.now() - t0).toBeLessThan(40);
    expect(vmSparse.phase).toBe('gameover');
    expect(vmSparse.settlement).not.toBeNull();

    // 1b. Throwing allowEvade getter on content.encounters[0] MUST NOT collapse gameover ViewModel
    const throwingAllowEvadeEntry = Object.defineProperty(
      {
        ...CONTENT_PACK.encounters[0]!,
        speciesId: 'corrode_moss',
        tier: 'common' as const,
        floorMin: 1,
        floorMax: 5,
      },
      'allowEvade',
      {
        enumerable: true,
        configurable: true,
        get(): boolean {
          throw new Error('BOOM_allowEvade');
        },
      },
    );
    const vmThrowAllow = projectRunStateToViewModel(gameoverBase, {
      content: {
        ...CONTENT_PACK,
        encounters: [throwingAllowEvadeEntry as unknown as ContentPack['encounters'][number]],
      },
    });
    expect(vmThrowAllow.phase).toBe('gameover');
    expect(vmThrowAllow.settlement).not.toBeNull();

    // 1c. Throwing speciesId getter on dungeon.encounters[0] MUST NOT collapse gameover ViewModel
    const throwingDungeonEnc = Object.defineProperty({ ...adjCommonEnc }, 'speciesId', {
      enumerable: true,
      configurable: true,
      get(): string {
        throw new Error('BOOM_dungeon_enc_speciesId');
      },
    });
    const vmThrowDungeon = projectRunStateToViewModel(
      {
        ...gameoverBase,
        dungeon: {
          ...gameoverBase.dungeon,
          encounters: [throwingDungeonEnc as unknown as RunState['dungeon']['encounters'][number]],
        },
      },
      { content: CONTENT_PACK },
    );
    expect(vmThrowDungeon.phase).toBe('gameover');
    expect(vmThrowDungeon.settlement).not.toBeNull();

    // 1d. Throwing floorMin getter on content.encounters[0] in detectFinalBattleTier MUST NOT collapse gameover
    const throwingFloorMinEntry = Object.defineProperty(
      {
        ...CONTENT_PACK.encounters[0]!,
        speciesId: 'corrode_moss',
        tier: 'common' as const,
        floorMax: 5,
      },
      'floorMin',
      {
        enumerable: true,
        configurable: true,
        get(): number {
          throw new Error('BOOM_floorMin');
        },
      },
    );
    const vmThrowTier = projectRunStateToViewModel(
      {
        ...gameoverBase,
        dungeon: {
          ...gameoverBase.dungeon,
          encounters: [
            { ...adjCommonEnc, pos: { x: px, y: py + 1 } },
            adjEliteEnc,
          ],
        },
      },
      {
        content: {
          ...CONTENT_PACK,
          encounters: [throwingFloorMinEntry as unknown as ContentPack['encounters'][number]],
        },
      },
    );
    expect(vmThrowTier.phase).toBe('gameover');
    expect(vmThrowTier.settlement).not.toBeNull();
  });

  it('[P1-3] hardens exported resolveSpeciesDisplayName against revoked content Proxy and 20M sparse content.species (< 20ms)', () => {
    const revPack = Proxy.revocable({ species: CONTENT_PACK.species }, {});
    revPack.revoke();
    expect(() =>
      resolveSpeciesDisplayName('corrode_moss', revPack.proxy as unknown as ContentPack),
    ).not.toThrow();
    expect(resolveSpeciesDisplayName('corrode_moss', revPack.proxy as unknown as ContentPack)).toBe(
      '苔蚀兽',
    );

    const sparseSpecies = new Array<SpeciesDef>(20_000_000);
    const t0 = performance.now();
    const res = resolveSpeciesDisplayName('unknown_xyz', {
      ...CONTENT_PACK,
      species: sparseSpecies,
    });
    expect(performance.now() - t0).toBeLessThan(20);
    expect(res).toBe('unknown_xyz');
  });

  it('[P1-4] hardens projectCodex against revoked and 20M sparse codex.entries[].discoveredAffixes (< 25ms, no ViewModel collapse)', () => {
    const base = makeExploreState(164904);
    projectRunStateToViewModel(base, { content: CONTENT_PACK });

    const revAffixes = Proxy.revocable<string[]>(['affix_sharp_fang'], {});
    revAffixes.revoke();
    const revokedCodexState: RunState = {
      ...base,
      floor: 3,
      seed: 99999,
      codex: {
        ...base.codex,
        entries: {
          ...base.codex.entries,
          corrode_moss: {
            speciesId: 'corrode_moss',
            seenCount: 2,
            pactedCount: 1,
            discoveredAffixes: revAffixes.proxy,
          },
        },
      },
    };
    const vmRev = projectRunStateToViewModel(revokedCodexState, { content: CONTENT_PACK });
    expect(vmRev.dungeon.floor).toBe(3);
    expect(vmRev.seedLabel).toContain('99999');

    const sparseAffixes = new Array<string>(20_000_000);
    sparseAffixes[0] = CONTENT_PACK.affixes[0]!.id;
    const sparseCodexState: RunState = {
      ...revokedCodexState,
      codex: {
        ...base.codex,
        entries: {
          ...base.codex.entries,
          corrode_moss: {
            speciesId: 'corrode_moss',
            seenCount: 2,
            pactedCount: 1,
            discoveredAffixes: sparseAffixes,
          },
        },
      },
    };
    const t0 = performance.now();
    const vmSparse = projectRunStateToViewModel(sparseCodexState, { content: CONTENT_PACK });
    expect(performance.now() - t0).toBeLessThan(25);
    expect(vmSparse.dungeon.floor).toBe(3);
  });

  it('[P1-5] hardens hasNewRelicsSafe & resolveExploreClickAction against revoked Proxies and 1e7 sparse arrays (< 20ms)', () => {
    const base = makeExploreState(164905);
    const revRelics = Proxy.revocable<RunState['relics']>([], {});
    revRelics.revoke();
    expect(() =>
      hasNewRelicsSafe(null, { ...base, relics: revRelics.proxy }),
    ).not.toThrow();
    expect(hasNewRelicsSafe(null, { ...base, relics: revRelics.proxy })).toBe(false);

    const sparseRelics = new Array<RunState['relics'][number]>(10_000_000);
    const tRel = performance.now();
    expect(hasNewRelicsSafe(null, { ...base, relics: sparseRelics })).toBe(false);
    expect(performance.now() - tRel).toBeLessThan(20);

    const revShrines = Proxy.revocable<RunState['dungeon']['shrines']>([], {});
    revShrines.revoke();
    const px = base.dungeon.playerPos.x;
    const py = base.dungeon.playerPos.y;
    expect(() =>
      resolveExploreClickAction({
        canAct: true,
        stageX: px * 32 + 16,
        stageY: py * 32 + 16,
        tileSize: 32,
        originX: 0,
        originY: 0,
        dungeon: { ...base.dungeon, shrines: revShrines.proxy },
      }),
    ).not.toThrow();

    const sparseShrines = new Array<RunState['dungeon']['shrines'][number]>(10_000_000);
    const tClick = performance.now();
    resolveExploreClickAction({
      canAct: true,
      stageX: px * 32 + 16,
      stageY: py * 32 + 16,
      tileSize: 32,
      originX: 0,
      originY: 0,
      dungeon: { ...base.dungeon, shrines: sparseShrines },
    });
    expect(performance.now() - tClick).toBeLessThan(20);
  });

  it('[P2-2] closes residual fail-open bypasses in resolveEncounterMoveWalkDist (60x60 boxArea > 2048 & wall-tile behind dividing wall)', () => {
    const base = makeExploreState(164906);

    // 5a: 60x60 dungeon split by solid wall x=25, player=(1,1), chaser=(50,50) -> boxArea = 2704 > 2048
    const tiles60 = new Array<TileKind>(60 * 60).fill('floor');
    for (let y = 0; y < 60; y += 1) {
      tiles60[y * 60 + 25] = 'wall';
    }
    const enc60 = {
      id: 'enc_far_wall',
      speciesId: 'corrode_moss',
      tier: 'common' as const,
      pos: { x: 50, y: 50 },
      resolved: false,
      aiState: 'chasing' as const,
      aggroRadius: 5,
    };
    const vm60 = projectRunStateToViewModel(
      {
        ...base,
        tick: 50,
        dungeon: {
          ...base.dungeon,
          width: 60,
          height: 60,
          tiles: tiles60,
          visible: new Array<boolean>(60 * 60).fill(true),
          explored: new Array<boolean>(60 * 60).fill(true),
          playerPos: { x: 1, y: 1 },
          encounters: [enc60],
        },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: enc60.id,
            from: { x: 51, y: 50 },
            to: { x: 50, y: 50 },
            aiState: 'chasing',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(vm60.latestEventLine).toBeNull();

    // 5b: 15x15 dungeon split by solid wall x=5, player=(2,3), encounter moved on opposite floor (8,3)
    const tiles15 = new Array<TileKind>(15 * 15).fill('floor');
    for (let y = 0; y < 15; y += 1) {
      tiles15[y * 15 + 5] = 'wall';
    }
    const encSeparatedFloor = {
      id: 'enc_separated_floor',
      speciesId: 'corrode_moss',
      tier: 'common' as const,
      pos: { x: 8, y: 3 },
      resolved: false,
      aiState: 'chasing' as const,
      aggroRadius: 5,
    };
    const vmSeparatedFloor = projectRunStateToViewModel(
      {
        ...base,
        tick: 51,
        dungeon: {
          ...base.dungeon,
          width: 15,
          height: 15,
          tiles: tiles15,
          visible: new Array<boolean>(15 * 15).fill(true),
          explored: new Array<boolean>(15 * 15).fill(true),
          playerPos: { x: 2, y: 3 },
          encounters: [encSeparatedFloor],
        },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: encSeparatedFloor.id,
            from: { x: 9, y: 3 },
            to: { x: 8, y: 3 },
            aiState: 'chasing',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(vmSeparatedFloor.latestEventLine).toBeNull();

    // Even a synthetic wall-endpoint target on an oversized 60x60 boxArea > 2048 fails closed
    tiles60[50 * 60 + 50] = 'wall';
    const vm60WallTarget = projectRunStateToViewModel(
      {
        ...base,
        tick: 52,
        dungeon: {
          ...base.dungeon,
          width: 60,
          height: 60,
          tiles: tiles60,
          visible: new Array<boolean>(60 * 60).fill(true),
          explored: new Array<boolean>(60 * 60).fill(true),
          playerPos: { x: 1, y: 1 },
          encounters: [enc60],
        },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: enc60.id,
            from: { x: 51, y: 50 },
            to: { x: 50, y: 50 },
            aiState: 'chasing',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(vm60WallTarget.latestEventLine).toBeNull();
  });

  it('[R2-P1-1] resolveExploreClickAction fails closed on revoked dungeon, dungeon.tiles, and dungeon.stairsPos Proxies', () => {
    const base = makeExploreState(164921);
    const revDungeon = Proxy.revocable<RunState['dungeon']>(base.dungeon, {});
    revDungeon.revoke();
    expect(() =>
      resolveExploreClickAction({
        stageX: 16,
        stageY: 16,
        tileSize: 32,
        originX: 0,
        originY: 0,
        canAct: true,
        dungeon: revDungeon.proxy,
      }),
    ).not.toThrow();
    expect(
      resolveExploreClickAction({
        stageX: 16,
        stageY: 16,
        tileSize: 32,
        originX: 0,
        originY: 0,
        canAct: true,
        dungeon: revDungeon.proxy,
      }),
    ).toBeNull();

    const revTiles = Proxy.revocable<RunState['dungeon']['tiles']>(base.dungeon.tiles, {});
    revTiles.revoke();
    expect(() =>
      resolveExploreClickAction({
        stageX: 16,
        stageY: 16,
        tileSize: 32,
        originX: 0,
        originY: 0,
        canAct: true,
        dungeon: { ...base.dungeon, tiles: revTiles.proxy },
      }),
    ).not.toThrow();
    expect(
      resolveExploreClickAction({
        stageX: 16,
        stageY: 16,
        tileSize: 32,
        originX: 0,
        originY: 0,
        canAct: true,
        dungeon: { ...base.dungeon, tiles: revTiles.proxy },
      }),
    ).toBeNull();

    const revStairs = Proxy.revocable<RunState['dungeon']['stairsPos']>(base.dungeon.stairsPos, {});
    revStairs.revoke();
    const clickPlayer = {
      stageX: base.dungeon.playerPos.x * 32 + 16,
      stageY: base.dungeon.playerPos.y * 32 + 16,
      tileSize: 32,
      originX: 0,
      originY: 0,
      canAct: true,
      dungeon: { ...base.dungeon, stairsUnlocked: true, stairsPos: revStairs.proxy },
    };
    expect(() => resolveExploreClickAction(clickPlayer)).not.toThrow();
    expect(resolveExploreClickAction(clickPlayer)).toBeNull();
  });

  it('[R2-P2-1] resolveEncounterMoveWalkDist fails closed on unknown/non-walkable tiles (void/WALL) at dist=1 and dist=2 while preserving legacy onboard/r111 wall-fixture contract', () => {
    const base = makeExploreState(164922);
    const tiles = new Array<string>(15 * 15).fill('floor');
    tiles[3 * 15 + 4] = 'void';
    const encUnknownDist2: RunState['dungeon']['encounters'][number] = {
      id: 'enc_r2_unknown_dist2',
      speciesId: 'corrode_moss',
      tier: 'common',
      pos: { x: 4, y: 3 },
      aiState: 'chasing',
      aggroRadius: 6,
      resolved: false,
    };
    const vmDist2 = projectRunStateToViewModel(
      {
        ...base,
        tick: 10,
        dungeon: {
          ...base.dungeon,
          width: 15,
          height: 15,
          tiles: tiles as unknown as RunState['dungeon']['tiles'],
          visible: new Array<boolean>(15 * 15).fill(true),
          explored: new Array<boolean>(15 * 15).fill(true),
          playerPos: { x: 2, y: 3 },
          encounters: [encUnknownDist2],
        },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: encUnknownDist2.id,
            from: { x: 5, y: 3 },
            to: { x: 4, y: 3 },
            aiState: 'chasing',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(vmDist2.latestEventLine).toBeNull();

    const tilesAdj = new Array<string>(15 * 15).fill('floor');
    tilesAdj[3 * 15 + 3] = 'WALL';
    const encUnknownAdj: RunState['dungeon']['encounters'][number] = {
      ...encUnknownDist2,
      id: 'enc_r2_unknown_adj',
      pos: { x: 3, y: 3 },
    };
    const vmDist1 = projectRunStateToViewModel(
      {
        ...base,
        tick: 11,
        dungeon: {
          ...base.dungeon,
          width: 15,
          height: 15,
          tiles: tilesAdj as unknown as RunState['dungeon']['tiles'],
          visible: new Array<boolean>(15 * 15).fill(true),
          explored: new Array<boolean>(15 * 15).fill(true),
          playerPos: { x: 2, y: 3 },
          encounters: [encUnknownAdj],
        },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: encUnknownAdj.id,
            from: { x: 4, y: 3 },
            to: { x: 3, y: 3 },
            aiState: 'chasing',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(vmDist1.latestEventLine).toBeNull();
  });

  it('[R2-P2-2] projectCodex resists throwing getters and hostile ownKeys on state.codex.entries without collapsing ViewModel', () => {
    const base = makeExploreState(164923);
    const hostileEntries: Record<string, RunState['codex']['entries'][string]> = {};
    Object.defineProperty(hostileEntries, 'corrode_moss', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('boom-codex-entry');
      },
    });
    Object.defineProperty(hostileEntries, 'custom_extra_throwing', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('boom-extra-codex-entry');
      },
    });
    const vmThrow = projectRunStateToViewModel(
      {
        ...base,
        floor: 3,
        seed: 88888,
        codex: {
          ...base.codex,
          entries: hostileEntries,
        },
      },
      { content: CONTENT_PACK },
    );
    expect(vmThrow.dungeon.floor).toBe(3);
    expect(vmThrow.seedLabel).toContain('88888');

    const ownKeysThrowProxy = new Proxy<RunState['codex']['entries']>(
      {},
      {
        ownKeys() {
          throw new Error('boom-ownKeys');
        },
      },
    );
    const vmOwnKeys = projectRunStateToViewModel(
      {
        ...base,
        floor: 4,
        seed: 77777,
        codex: {
          ...base.codex,
          entries: ownKeysThrowProxy,
        },
      },
      { content: CONTENT_PACK },
    );
    expect(vmOwnKeys.dungeon.floor).toBe(4);
    expect(vmOwnKeys.seedLabel).toContain('77777');
  });

  it('[771094e3 P2-3] hasNewRelicsSafe malformed-relics fallback matches hasNewRelics on __proto__ keys and whitespace-padded unlockedRelicIds', () => {
    const base = makeExploreState(164924);
    // __proto__ alongside a malformed slot must stay false (matching clean hasNewRelics)
    const mkRelic = (id: string) => ({
      id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    });
    const protoClean = hasNewRelicsSafe(
      { unlockedRelicIds: [] } as unknown as Parameters<typeof hasNewRelicsSafe>[0],
      {
        ...base,
        relics: [mkRelic('__proto__')],
      },
    );
    const protoMalformed = hasNewRelicsSafe(
      { unlockedRelicIds: [] } as unknown as Parameters<typeof hasNewRelicsSafe>[0],
      {
        ...base,
        relics: [mkRelic(''), mkRelic('__proto__')],
      },
    );
    expect(protoClean).toBe(false);
    expect(protoMalformed).toBe(false);

    // Whitespace-padded unlockedRelicIds must match trimmed relic id identically across clean vs malformed
    const wsClean = hasNewRelicsSafe(
      { unlockedRelicIds: ['  relic_a  '] } as unknown as Parameters<typeof hasNewRelicsSafe>[0],
      {
        ...base,
        relics: [mkRelic('relic_a')],
      },
    );
    const wsMalformed = hasNewRelicsSafe(
      { unlockedRelicIds: ['  relic_a  '] } as unknown as Parameters<typeof hasNewRelicsSafe>[0],
      {
        ...base,
        relics: [mkRelic(''), mkRelic('relic_a')],
      },
    );
    expect(wsClean).toBe(false);
    expect(wsMalformed).toBe(false);

    // [771094e3 R2-P2-2] Per-element try/catch on unlockedRelicIds so throwing index 0 does not abort index 1
    const throwingUnlocked: string[] = [];
    Object.defineProperty(throwingUnlocked, 0, {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('boom-unlocked-0');
      },
    });
    throwingUnlocked[1] = 'relic_a';
    const throwUnlockMalformed = hasNewRelicsSafe(
      { unlockedRelicIds: throwingUnlocked } as unknown as Parameters<typeof hasNewRelicsSafe>[0],
      {
        ...base,
        relics: [mkRelic(''), mkRelic('relic_a')],
      },
    );
    expect(throwUnlockMalformed).toBe(false);
  });
});

describe('[R164-2/3/4] static redlines & barrel import invariants', () => {
  it('keeps liveAdapter.ts, exploreSceneHelpers.ts, and this test clean of hard redlines', () => {
    const liveAdapterSrc = fs.readFileSync(
      path.join(WORKTREE_ROOT, 'src', 'ui', 'liveAdapter.ts'),
      'utf8',
    );
    const exploreHelpersSrc = fs.readFileSync(
      path.join(WORKTREE_ROOT, 'src', 'scenes', 'exploreSceneHelpers.ts'),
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
      ['src/scenes/exploreSceneHelpers.ts', exploreHelpersSrc],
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

    for (const src of [liveAdapterSrc, exploreHelpersSrc]) {
      const simImports = src.match(/from\s+['"]\.\.\/sim\/[^'"]+['"]/g) ?? [];
      for (const imp of simImports) {
        expect(imp).toBe("from '../sim/index'");
      }
    }
  });
});
