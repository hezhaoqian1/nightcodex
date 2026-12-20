import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  getCachedAffixIds,
  getCachedPrimaryFoeStatusChips,
} from '../src/scenes/exploreSceneHelpers';
import {
  createRun,
  type Clan,
  type ContentPack,
  type Element,
  type RunState,
  type SpeciesDef,
} from '../src/sim/index';
import {
  projectRunStateToViewModel,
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
