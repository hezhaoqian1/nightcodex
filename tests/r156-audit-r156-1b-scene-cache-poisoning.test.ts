import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => null,
      };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = { off: () => {}, once: () => {} };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } },
  },
}));

import {
  ExploreScene,
  resolveBackRowSnipeKeys,
  resolveBattleUnits,
} from '../src/scenes/ExploreScene';
import {
  getCachedAffixIds,
  getCachedPrimaryFoeStatusChips,
  type PrimaryFoeStatusChip,
} from '../src/scenes/exploreSceneHelpers';
import type {
  AffixView,
  BattleView,
  EnemyIntentView,
  StatusEffectView,
  UnitView,
} from '../src/ui/viewModel';

interface IntentVisualAccess {
  resolveIntentVisual(
    intent: EnemyIntentView,
    isEnraged: boolean,
  ): {
    readonly fill: string;
    readonly border: string;
    readonly textColor: string;
    readonly plateText: string;
    readonly compactPlateText: string;
    readonly ultraCompactPlateText: string;
    readonly tacticalPlateText: string;
    readonly miniText: string;
  };
}

function makeUnit(
  instanceId: string,
  side: 'ally' | 'foe',
  row: 'front' | 'back',
  hp: number,
  isActive = row === 'front',
): UnitView {
  return {
    instanceId,
    speciesId: side === 'ally' ? 'echo_eave' : 'corrode_moss',
    name: instanceId,
    clan: side === 'ally' ? 'echo' : 'corrode',
    element: side === 'ally' ? 'metal' : 'wood',
    side,
    row,
    isActive,
    isBoss: false,
    hp,
    maxHp: 100,
    shield: 0,
    weakness: 0,
    hostility: 20,
    charge: 0,
    maxCharge: null,
    spd: 12,
    statuses: [],
    affixes: [],
  };
}

function makeBattleView(allies: UnitView[], foes: UnitView[]): BattleView {
  return {
    turn: 1,
    allies,
    foes,
    activeSkills: [],
    turnOrder: [],
    recentEvents: [],
    enemyIntents: [],
    canSwitch: true,
    canBind: false,
    canDisengage: true,
    binding: null,
  } as unknown as BattleView;
}

describe('[R156-1b][P1] Scene WeakMap cache poisoning & resolveBackRowSnipeKeys cacheResult bypass', () => {
  it('freezes getCachedAffixIds WeakMap entries so caller array mutations cannot poison cached affix IDs', () => {
    const affixes: AffixView[] = [
      { id: 'thorn_shell', name: '棘甲', summary: '受击反伤', polarity: 'positive' },
      { id: 'swift_step', name: '疾步', summary: '先手提速', polarity: 'positive' },
    ];

    const first = getCachedAffixIds(affixes);
    expect(first).toEqual(['thorn_shell', 'swift_step']);
    expect(Object.isFrozen(first)).toBe(true);

    // Caller mutations MUST throw in strict mode and MUST NOT poison AFFIX_IDS_CACHE
    expect(() => {
      (first as string[]).push('poison_affix');
    }).toThrow(TypeError);
    expect(() => {
      (first as string[]).pop();
    }).toThrow(TypeError);
    expect(() => {
      (first as string[]).splice(0, 1);
    }).toThrow(TypeError);
    expect(() => {
      (first as string[]).sort();
    }).toThrow(TypeError);
    expect(() => {
      (first as string[])[0] = 'corrupted';
    }).toThrow(TypeError);

    // Hot-path cache hit preserves exact frozen reference and uncorrupted values
    const second = getCachedAffixIds(affixes);
    expect(second).toBe(first);
    expect(second).toEqual(['thorn_shell', 'swift_step']);
  });

  it('returns frozen empty singleton from getCachedAffixIds for empty, nullish, and all-invalid affix arrays', () => {
    const emptyFromNull = getCachedAffixIds(null);
    const emptyFromUndef = getCachedAffixIds(undefined);
    const emptyFromArr = getCachedAffixIds([]);
    const invalidEntries = [null, undefined, { id: 123 }] as unknown as AffixView[];
    const emptyFromInvalid = getCachedAffixIds(invalidEntries);

    expect(emptyFromNull).toEqual([]);
    expect(emptyFromUndef).toBe(emptyFromNull);
    expect(emptyFromArr).toBe(emptyFromNull);
    expect(emptyFromInvalid).toBe(emptyFromNull);
    expect(Object.isFrozen(emptyFromNull)).toBe(true);
    expect(Object.isFrozen(emptyFromInvalid)).toBe(true);
    expect(() => {
      (emptyFromInvalid as string[]).push('evil');
    }).toThrow(TypeError);
    expect(getCachedAffixIds(invalidEntries)).toBe(emptyFromNull);
  });

  it('freezes getCachedPrimaryFoeStatusChips WeakMap array and chip objects so caller mutations cannot poison cache', () => {
    const statuses: StatusEffectView[] = [
      { id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 2, tone: 'corrode' },
      { id: 'seal', shortLabel: '印', stacks: 3, duration: 2, tone: 'seal' },
      { id: 'ember', shortLabel: '烬', stacks: 1, duration: 2, tone: 'ember' },
    ];

    const first = getCachedPrimaryFoeStatusChips(statuses);
    expect(first.map((c) => c.text)).toEqual(['蚀2', '印3↓', '烬1']);
    expect(Object.isFrozen(first)).toBe(true);
    for (const chip of first) {
      expect(Object.isFrozen(chip)).toBe(true);
    }

    const origText0 = first[0]!.text;
    const origColor0 = first[0]!.color;

    // Array-level mutations MUST throw and MUST NOT poison PRIMARY_FOE_STATUS_CHIPS_CACHE
    expect(() => {
      (first as PrimaryFoeStatusChip[]).push({ text: '毒99', color: '#ff00ff' });
    }).toThrow(TypeError);
    expect(() => {
      (first as PrimaryFoeStatusChip[]).pop();
    }).toThrow(TypeError);
    expect(() => {
      (first as PrimaryFoeStatusChip[]).splice(0, 1);
    }).toThrow(TypeError);
    expect(() => {
      (first as PrimaryFoeStatusChip[]).reverse();
    }).toThrow(TypeError);

    // Element-level mutations MUST also throw and MUST NOT poison cached chip objects
    expect(() => {
      (first[0] as { text: string; color: string }).text = 'POISONED';
    }).toThrow(TypeError);
    expect(() => {
      (first[0] as { text: string; color: string }).color = '#000000';
    }).toThrow(TypeError);

    // Hot-path hit preserves exact frozen reference and original chip data
    const second = getCachedPrimaryFoeStatusChips(statuses);
    expect(second).toBe(first);
    expect(second[0]!.text).toBe(origText0);
    expect(second[0]!.color).toBe(origColor0);
    expect(second.map((c) => c.text)).toEqual(['蚀2', '印3↓', '烬1']);
  });

  it('returns frozen empty singleton from getCachedPrimaryFoeStatusChips for empty, invalid, and non-array inputs', () => {
    const emptyUndef = getCachedPrimaryFoeStatusChips(undefined);
    const emptyNull = getCachedPrimaryFoeStatusChips(null as unknown as readonly StatusEffectView[]);
    const emptyArr = getCachedPrimaryFoeStatusChips([]);
    const filteredOut: StatusEffectView[] = [
      { id: 'corrode', shortLabel: '   ', stacks: 2, duration: 2, tone: 'corrode' },
      { id: 'seal', shortLabel: '印', stacks: 0, duration: 2, tone: 'seal' },
      { id: 'echo', shortLabel: '鸣', stacks: Number.NaN, duration: 2, tone: 'echo' },
      { id: 'broken', shortLabel: null as unknown as string, stacks: 2, duration: 2, tone: 'ember' },
    ];
    const emptyFiltered = getCachedPrimaryFoeStatusChips(filteredOut);

    expect(emptyUndef).toEqual([]);
    expect(emptyNull).toBe(emptyUndef);
    expect(emptyArr).toBe(emptyUndef);
    expect(emptyFiltered).toBe(emptyUndef);
    expect(Object.isFrozen(emptyUndef)).toBe(true);
    expect(() => {
      (emptyFiltered as PrimaryFoeStatusChip[]).push({ text: 'evil', color: '#fff' });
    }).toThrow(TypeError);
  });

  it('bypasses BOTH lastBackRowSnipeSkillsRef and BACK_ROW_SNIPE_KEYS_CACHE when resolveBackRowSnipeKeys is called with cacheResult=false', () => {
    // 1. Fast-path lastBackRowSnipeSkillsRef bypass under cacheResult=false
    const mutableSkillsA: Array<{ name: string; rowTarget?: 'front' | 'back'; keyHint?: string }> = [
      { name: '前锋斩', rowTarget: 'front', keyHint: 'J' },
    ];
    const cachedA0 = resolveBackRowSnipeKeys(mutableSkillsA, true);
    expect(cachedA0).toEqual([]);

    // Mutate array in-place while it is STILL held in lastBackRowSnipeSkillsRef
    mutableSkillsA.push({ name: '穿影·后', rowTarget: 'back', keyHint: 'K' });

    // cacheResult=false MUST NOT return stale cached [] from lastBackRowSnipeSkillsRef
    const uncachedAfterMutate = resolveBackRowSnipeKeys(mutableSkillsA, false);
    expect(uncachedAfterMutate).toEqual(['K']);
    expect(Object.isFrozen(uncachedAfterMutate)).toBe(true);

    // 2. WeakMap BACK_ROW_SNIPE_KEYS_CACHE bypass under cacheResult=false (when lastBackRowSnipeSkillsRef points elsewhere)
    const mutableSkillsB: Array<{ name: string; rowTarget?: 'front' | 'back'; keyHint?: string }> = [
      { name: '青竹截脉', rowTarget: 'back', keyHint: 'K' },
    ];
    const otherSkillsC: Array<{ name: string; rowTarget?: 'front' | 'back'; keyHint?: string }> = [
      { name: '檐铃震', rowTarget: 'back', keyHint: 'J' },
    ];

    const cachedB = resolveBackRowSnipeKeys(mutableSkillsB, true);
    expect(cachedB).toEqual(['K']);
    const cachedC = resolveBackRowSnipeKeys(otherSkillsC, true);
    expect(cachedC).toEqual(['J']);

    // Mutate mutableSkillsB (now evicted from lastBackRowSnipeSkillsRef, still in BACK_ROW_SNIPE_KEYS_CACHE)
    mutableSkillsB.push({ name: '穿影·后', rowTarget: 'back', keyHint: 'L' });

    // cacheResult=false MUST NOT return stale cached ['K'] from BACK_ROW_SNIPE_KEYS_CACHE
    const uncachedB = resolveBackRowSnipeKeys(mutableSkillsB, false);
    expect(uncachedB).toEqual(['K', 'L']);
    expect(Object.isFrozen(uncachedB)).toBe(true);

    // Calling with cacheResult=false MUST NOT clobber lastBackRowSnipeSkillsRef (otherSkillsC stays cached with same ref)
    expect(resolveBackRowSnipeKeys(otherSkillsC, true)).toBe(cachedC);

    // 3. Brand-new array evaluated with cacheResult=false MUST NOT populate BACK_ROW_SNIPE_KEYS_CACHE
    const uncachedFirst: Array<{ name: string; rowTarget?: 'front' | 'back'; keyHint?: string }> = [
      { name: '前锋斩', rowTarget: 'front', keyHint: 'J' },
    ];
    expect(resolveBackRowSnipeKeys(uncachedFirst, false)).toEqual([]);
    uncachedFirst.push({ name: '穿影·后', rowTarget: 'back', keyHint: 'L' });
    const cachedFresh = resolveBackRowSnipeKeys(uncachedFirst, true);
    expect(cachedFresh).toEqual(['L']);
    expect(Object.isFrozen(cachedFresh)).toBe(true);
    expect(() => {
      (cachedFresh as string[]).push('Z');
    }).toThrow(TypeError);
    // Subsequent cacheResult=true hit preserves zero-alloc reference identity
    expect(resolveBackRowSnipeKeys(uncachedFirst, true)).toBe(cachedFresh);
  });

  it('freezes INTENT_VISUAL_CACHE entries from resolveIntentVisual so caller mutations cannot poison intent visuals', () => {
    const resolveIntentVisual = (
      ExploreScene.prototype as unknown as IntentVisualAccess
    ).resolveIntentVisual;
    const intent: EnemyIntentView = {
      actorUid: 'foe_1',
      kind: 'snipe',
      targetRow: 'back',
      estimatedDamage: 18,
      label: '袭后排 · 预计 18 伤',
      shortLabel: '▲ 袭后 18伤',
    };

    const normal1 = resolveIntentVisual(intent, false);
    const enraged1 = resolveIntentVisual(intent, true);
    expect(Object.isFrozen(normal1)).toBe(true);
    expect(Object.isFrozen(enraged1)).toBe(true);

    const origPlateText = normal1.plateText;
    const origMiniText = enraged1.miniText;

    expect(() => {
      (normal1 as { plateText: string }).plateText = 'POISONED';
    }).toThrow(TypeError);
    expect(() => {
      (enraged1 as { miniText: string }).miniText = 'POISONED';
    }).toThrow(TypeError);

    expect(resolveIntentVisual(intent, false)).toBe(normal1);
    expect(resolveIntentVisual(intent, false).plateText).toBe(origPlateText);
    expect(resolveIntentVisual(intent, true)).toBe(enraged1);
    expect(resolveIntentVisual(intent, true).miniText).toBe(origMiniText);
  });

  it('exports resolveBattleUnits with frozen cached output and bypasses lastResolvedBattleUnits when cacheResult=false without clobbering cache', () => {
    const ally0 = makeUnit('a0', 'ally', 'front', 80, true);
    const ally1 = makeUnit('a1', 'ally', 'back', 70, false);
    const foe0 = makeUnit('f0', 'foe', 'front', 90, true);
    const foe1 = makeUnit('f1', 'foe', 'back', 60, false);

    const mutableAlliesA: UnitView[] = [ally0];
    const mutableFoesA: UnitView[] = [foe0, foe1];
    const battleA = makeBattleView(mutableAlliesA, mutableFoesA);

    const cachedA1 = resolveBattleUnits(battleA, true);
    expect(cachedA1.allies).toHaveLength(1);
    expect(cachedA1.foes).toHaveLength(2);
    expect(cachedA1.primaryFoe).toBe(foe0);
    expect(Object.isFrozen(cachedA1)).toBe(true);
    expect(Object.isFrozen(cachedA1.allies)).toBe(true);
    expect(Object.isFrozen(cachedA1.foes)).toBe(true);
    for (const entry of cachedA1.allies) {
      expect(Object.isFrozen(entry)).toBe(true);
    }
    for (const entry of cachedA1.foes) {
      expect(Object.isFrozen(entry)).toBe(true);
    }

    // Mutating cached result MUST throw and MUST NOT poison lastResolvedBattleUnits
    expect(() => {
      (cachedA1.allies as unknown[]).push(cachedA1.allies[0]);
    }).toThrow(TypeError);
    expect(() => {
      (cachedA1.foes as unknown[]).pop();
    }).toThrow(TypeError);
    expect(() => {
      (cachedA1.allies[0] as { isFront: boolean }).isFront = false;
    }).toThrow(TypeError);
    expect(() => {
      (cachedA1 as { primaryFoe: UnitView | null }).primaryFoe = null;
    }).toThrow(TypeError);

    // Hot-path cache hit preserves exact frozen reference
    expect(resolveBattleUnits(battleA, true)).toBe(cachedA1);

    // Mutate battleA in-place while it is STILL held in lastResolvedBattleRef
    mutableAlliesA.push(ally1);
    mutableFoesA[0] = makeUnit('f0_fainted', 'foe', 'front', 0, false);

    // cacheResult=false MUST bypass stale lastResolvedBattleUnits and recompute fresh units
    const uncachedA = resolveBattleUnits(battleA, false);
    expect(uncachedA).not.toBe(cachedA1);
    expect(uncachedA.allies).toHaveLength(2);
    expect(uncachedA.primaryFoe).toBe(foe1);
    expect(Object.isFrozen(uncachedA)).toBe(true);
    expect(Object.isFrozen(uncachedA.allies)).toBe(true);
    expect(Object.isFrozen(uncachedA.foes)).toBe(true);

    // Calling with cacheResult=false MUST NOT clobber cached lastResolvedBattleRef/lastResolvedBattleUnits
    const battleB = makeBattleView([ally1], [foe1]);
    const cachedB = resolveBattleUnits(battleB, true);
    expect(cachedB.primaryFoe).toBe(foe1);

    const uncachedAAgain = resolveBattleUnits(battleA, false);
    expect(uncachedAAgain.allies).toHaveLength(2);
    expect(resolveBattleUnits(battleB, true)).toBe(cachedB);
  });

  it('[P1-1] caps sparse-array DoS (new Array(1e7)) and skips sparse holes cleanly across all 3 cache helpers', () => {
    // 1. getCachedAffixIds
    const sparseAffixes = new Array<AffixView>(1e7);
    sparseAffixes[2] = { id: 'thorn_shell', name: '棘甲', summary: '反伤', polarity: 'positive' };
    sparseAffixes[9_999_999] = { id: 'beyond_cap', name: '越界', summary: '越界', polarity: 'positive' };
    const t0 = performance.now();
    const affixRes = getCachedAffixIds(sparseAffixes);
    expect(performance.now() - t0).toBeLessThan(25);
    expect(affixRes).toEqual(['thorn_shell']);
    expect(Object.isFrozen(affixRes)).toBe(true);

    // 2. getCachedPrimaryFoeStatusChips
    const sparseStatuses = new Array<StatusEffectView>(1e7);
    sparseStatuses[4] = { id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 2, tone: 'corrode' };
    sparseStatuses[9_999_999] = { id: 'ember', shortLabel: '烬', stacks: 9, duration: 2, tone: 'ember' };
    const t1 = performance.now();
    const chipRes = getCachedPrimaryFoeStatusChips(sparseStatuses);
    expect(performance.now() - t1).toBeLessThan(25);
    expect(chipRes.map((c) => c.text)).toEqual(['蚀2']);
    expect(Object.isFrozen(chipRes)).toBe(true);

    // 3. resolveBackRowSnipeKeys
    const sparseSkills = new Array<{ name: string; rowTarget?: 'front' | 'back'; keyHint?: string }>(1e7);
    sparseSkills[1] = { name: '穿影·后', rowTarget: 'back', keyHint: 'K' };
    sparseSkills[9_999_999] = { name: '越界·后', rowTarget: 'back', keyHint: 'Z' };
    const t2 = performance.now();
    const snipeRes = resolveBackRowSnipeKeys(sparseSkills, true);
    expect(performance.now() - t2).toBeLessThan(25);
    expect(snipeRes).toEqual(['K']);
    expect(Object.isFrozen(snipeRes)).toBe(true);

    // Completely empty 1e7 sparse array finishes fast and returns frozen empty array
    const emptyHuge = new Array(1e7);
    const t3 = performance.now();
    expect(getCachedAffixIds(emptyHuge)).toEqual([]);
    expect(getCachedPrimaryFoeStatusChips(emptyHuge)).toEqual([]);
    expect(resolveBackRowSnipeKeys(emptyHuge, false)).toEqual([]);
    expect(performance.now() - t3).toBeLessThan(25);
  });

  it('[P1-1] fails closed on pre-cache, post-cache, and mid-loop revoked array Proxies without caching partial results', () => {
    // --- A. getCachedAffixIds ---
    const preRevAffix = Proxy.revocable<AffixView[]>(
      [{ id: 'thorn_shell', name: '棘甲', summary: '反伤', polarity: 'positive' }],
      {},
    );
    preRevAffix.revoke();
    const preAffixRes = getCachedAffixIds(preRevAffix.proxy);
    expect(preAffixRes).toEqual([]);
    expect(Object.isFrozen(preAffixRes)).toBe(true);

    const postRevAffix = Proxy.revocable<AffixView[]>(
      [{ id: 'thorn_shell', name: '棘甲', summary: '反伤', polarity: 'positive' }],
      {},
    );
    expect(getCachedAffixIds(postRevAffix.proxy)).toEqual(['thorn_shell']);
    postRevAffix.revoke();
    // Revoked AFTER caching MUST fail closed to [] instead of returning stale cache
    expect(getCachedAffixIds(postRevAffix.proxy)).toEqual([]);

    // Mid-loop revocation (2-element and 1-element) fails closed without caching partial result
    let revokeMidAffix: (() => void) | null = null;
    const midRevAffixTarget: AffixView[] = [
      {
        get id() {
          revokeMidAffix?.();
          return 'partial_affix';
        },
        name: '中',
        summary: '中',
        polarity: 'positive',
      },
      { id: 'second_affix', name: '二', summary: '二', polarity: 'positive' },
    ];
    const midRevAffix = Proxy.revocable(midRevAffixTarget, {});
    revokeMidAffix = midRevAffix.revoke;
    expect(getCachedAffixIds(midRevAffix.proxy)).toEqual([]);
    expect(getCachedAffixIds(midRevAffix.proxy)).toEqual([]);

    let revokeLastAffix: (() => void) | null = null;
    const lastRevAffix = Proxy.revocable<AffixView[]>(
      [
        {
          get id() {
            revokeLastAffix?.();
            return 'last_partial';
          },
          name: '末',
          summary: '末',
          polarity: 'positive',
        },
      ],
      {},
    );
    revokeLastAffix = lastRevAffix.revoke;
    expect(getCachedAffixIds(lastRevAffix.proxy)).toEqual([]);

    // --- B. getCachedPrimaryFoeStatusChips ---
    const preRevStatus = Proxy.revocable<StatusEffectView[]>(
      [{ id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 2, tone: 'corrode' }],
      {},
    );
    preRevStatus.revoke();
    expect(getCachedPrimaryFoeStatusChips(preRevStatus.proxy)).toEqual([]);

    const postRevStatus = Proxy.revocable<StatusEffectView[]>(
      [{ id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 2, tone: 'corrode' }],
      {},
    );
    expect(getCachedPrimaryFoeStatusChips(postRevStatus.proxy).map((c) => c.text)).toEqual(['蚀2']);
    postRevStatus.revoke();
    expect(getCachedPrimaryFoeStatusChips(postRevStatus.proxy)).toEqual([]);

    let revokeMidStatus: (() => void) | null = null;
    const midRevStatus = Proxy.revocable<StatusEffectView[]>(
      [
        {
          id: 'corrode',
          get shortLabel() {
            revokeMidStatus?.();
            return '蚀';
          },
          stacks: 2,
          duration: 2,
          tone: 'corrode',
        },
        { id: 'ember', shortLabel: '烬', stacks: 1, duration: 2, tone: 'ember' },
      ],
      {},
    );
    revokeMidStatus = midRevStatus.revoke;
    expect(getCachedPrimaryFoeStatusChips(midRevStatus.proxy)).toEqual([]);

    // --- C. resolveBackRowSnipeKeys ---
    const preRevSnipe = Proxy.revocable<Array<{ name: string; rowTarget?: 'front' | 'back'; keyHint?: string }>>(
      [{ name: '穿影·后', rowTarget: 'back', keyHint: 'K' }],
      {},
    );
    preRevSnipe.revoke();
    expect(resolveBackRowSnipeKeys(preRevSnipe.proxy, true)).toEqual([]);

    // Post-cache revocation while held in lastBackRowSnipeSkillsRef
    const postRevSnipeFast = Proxy.revocable<Array<{ name: string; rowTarget?: 'front' | 'back'; keyHint?: string }>>(
      [{ name: '穿影·后', rowTarget: 'back', keyHint: 'K' }],
      {},
    );
    expect(resolveBackRowSnipeKeys(postRevSnipeFast.proxy, true)).toEqual(['K']);
    postRevSnipeFast.revoke();
    expect(resolveBackRowSnipeKeys(postRevSnipeFast.proxy, true)).toEqual([]);

    // Post-cache revocation while held in BACK_ROW_SNIPE_KEYS_CACHE (evicted from lastBackRowSnipeSkillsRef)
    const postRevSnipeWeak = Proxy.revocable<Array<{ name: string; rowTarget?: 'front' | 'back'; keyHint?: string }>>(
      [{ name: '穿影·后', rowTarget: 'back', keyHint: 'L' }],
      {},
    );
    expect(resolveBackRowSnipeKeys(postRevSnipeWeak.proxy, true)).toEqual(['L']);
    expect(resolveBackRowSnipeKeys([{ name: '其他·后', rowTarget: 'back', keyHint: 'J' }], true)).toEqual(['J']);
    postRevSnipeWeak.revoke();
    expect(resolveBackRowSnipeKeys(postRevSnipeWeak.proxy, true)).toEqual([]);

    // Mid-loop revocation fails closed without caching partial result
    let revokeMidSnipe: (() => void) | null = null;
    const midRevSnipe = Proxy.revocable<Array<{ name: string; rowTarget?: 'front' | 'back'; keyHint?: string }>>(
      [
        {
          name: '穿影·后',
          get rowTarget() {
            revokeMidSnipe?.();
            return 'back' as const;
          },
          keyHint: 'K',
        },
        { name: '疾风·后', rowTarget: 'back', keyHint: 'L' },
      ],
      {},
    );
    revokeMidSnipe = midRevSnipe.revoke;
    expect(resolveBackRowSnipeKeys(midRevSnipe.proxy, true)).toEqual([]);
  });

  it('[P1-1] skips revoked element Proxies, throwing element getters, and Symbol elements while preserving valid siblings', () => {
    const throwingLengthProxy = new Proxy([] as unknown[], {
      get(target, prop, receiver) {
        if (prop === 'length') throw new Error('length boom');
        return Reflect.get(target, prop, receiver);
      },
    });
    expect(getCachedAffixIds(throwingLengthProxy as unknown as AffixView[])).toEqual([]);
    expect(getCachedPrimaryFoeStatusChips(throwingLengthProxy as unknown as StatusEffectView[])).toEqual([]);
    expect(resolveBackRowSnipeKeys(throwingLengthProxy as unknown as Array<{ name: string }>, true)).toEqual([]);

    // 1. getCachedAffixIds
    const revokedElemAffix = Proxy.revocable({ id: 'dead' }, {});
    revokedElemAffix.revoke();
    const throwingElemAffix = {
      get id() {
        throw new Error('id boom');
      },
    };
    const mixedAffixes = [
      Symbol('sym'),
      revokedElemAffix.proxy,
      throwingElemAffix,
      { id: 'valid_affix', name: '好', summary: '好', polarity: 'positive' },
    ] as unknown as AffixView[];
    expect(getCachedAffixIds(mixedAffixes)).toEqual(['valid_affix']);

    // 2. getCachedPrimaryFoeStatusChips
    const revokedElemStatus = Proxy.revocable({ shortLabel: '蚀', stacks: 2 }, {});
    revokedElemStatus.revoke();
    const throwingElemStatus = {
      get shortLabel() {
        throw new Error('shortLabel boom');
      },
      stacks: 2,
    };
    const throwingToneStatus = {
      id: 'seal',
      shortLabel: '印',
      stacks: 3,
      get tone() {
        throw new Error('tone boom');
      },
    };
    const mixedStatuses = [
      Symbol('sym'),
      revokedElemStatus.proxy,
      throwingElemStatus,
      throwingToneStatus,
      { id: 'ember', shortLabel: '烬', stacks: 2, duration: 2, tone: 'ember' },
    ] as unknown as StatusEffectView[];
    expect(getCachedPrimaryFoeStatusChips(mixedStatuses).map((c) => c.text)).toEqual(['烬2']);

    // 3. resolveBackRowSnipeKeys
    const revokedElemSkill = Proxy.revocable({ name: '穿影·后', rowTarget: 'back', keyHint: 'K' }, {});
    revokedElemSkill.revoke();
    const throwingRowTargetSkill = {
      get rowTarget() {
        throw new Error('rowTarget boom');
      },
      name: '坏',
    };
    const throwingKeyHintSkill = {
      name: '穿影·后',
      rowTarget: 'back',
      get keyHint() {
        throw new Error('keyHint boom');
      },
    };
    const mixedSkills = [
      Symbol('sym'),
      revokedElemSkill.proxy,
      throwingRowTargetSkill,
      throwingKeyHintSkill,
      { name: '青竹截脉', rowTarget: 'back', keyHint: 'L' },
    ] as unknown as Array<{ name: string; rowTarget?: 'front' | 'back'; keyHint?: string }>;
    expect(resolveBackRowSnipeKeys(mixedSkills, true)).toEqual(['L']);
  });

  it('[P1-1] enforces strict single-read (TOCTOU immunity) on element fields across all 3 cache helpers', () => {
    // 1. getCachedAffixIds: a.id read strictly once
    let affixIdReads = 0;
    const toctouAffixes = [
      {
        get id() {
          affixIdReads += 1;
          return affixIdReads === 1 ? 'thorn_shell' : 'TOCTOU_MUTATED';
        },
        name: '棘甲',
        summary: '反伤',
        polarity: 'positive',
      },
    ] as unknown as AffixView[];
    expect(getCachedAffixIds(toctouAffixes)).toEqual(['thorn_shell']);
    expect(affixIdReads).toBe(1);

    // 2. getCachedPrimaryFoeStatusChips: shortLabel, stacks, id, tone each read strictly once
    let shortLabelReads = 0;
    let stacksReads = 0;
    let statusIdReads = 0;
    let toneReads = 0;
    const toctouStatuses = [
      {
        get shortLabel() {
          shortLabelReads += 1;
          return shortLabelReads === 1 ? '印' : 'MUTATED';
        },
        get stacks() {
          stacksReads += 1;
          return stacksReads === 1 ? 3 : 99;
        },
        get id() {
          statusIdReads += 1;
          return statusIdReads === 1 ? 'seal' : 'corrode';
        },
        get tone() {
          toneReads += 1;
          return toneReads === 1 ? 'seal' : 'ember';
        },
        duration: 2,
      },
    ] as unknown as StatusEffectView[];
    const chips = getCachedPrimaryFoeStatusChips(toctouStatuses);
    expect(chips.map((c) => c.text)).toEqual(['印3↓']);
    expect(shortLabelReads).toBe(1);
    expect(stacksReads).toBe(1);
    expect(statusIdReads).toBe(1);
    expect(toneReads).toBe(1);

    // 3. resolveBackRowSnipeKeys: rowTarget, name, keyHint, key each read at most once
    let rowTargetReadsA = 0;
    let keyHintReadsA = 0;
    let rowTargetReadsB = 0;
    let nameReadsB = 0;
    let keyHintReadsB = 0;
    let keyReadsB = 0;
    const toctouSkills = [
      {
        get rowTarget() {
          rowTargetReadsA += 1;
          return rowTargetReadsA === 1 ? ('back' as const) : ('front' as const);
        },
        name: '青竹截脉',
        get keyHint() {
          keyHintReadsA += 1;
          return keyHintReadsA === 1 ? 'K' : 'MUTATED';
        },
      },
      {
        get rowTarget() {
          rowTargetReadsB += 1;
          return rowTargetReadsB === 1 ? ('front' as const) : ('back' as const);
        },
        get name() {
          nameReadsB += 1;
          return nameReadsB === 1 ? '穿影·后' : 'MUTATED';
        },
        get keyHint() {
          keyHintReadsB += 1;
          return keyHintReadsB === 1 ? '   ' : 'MUTATED';
        },
        get key() {
          keyReadsB += 1;
          return keyReadsB === 1 ? 'L' : 'MUTATED';
        },
      },
    ];
    expect(resolveBackRowSnipeKeys(toctouSkills, false)).toEqual(['K', 'L']);
    expect(rowTargetReadsA).toBe(1);
    expect(keyHintReadsA).toBe(1);
    expect(rowTargetReadsB).toBe(1);
    expect(nameReadsB).toBe(1);
    expect(keyHintReadsB).toBe(1);
    expect(keyReadsB).toBe(1);
  });

  it('freezes EMPTY_PARTY_MEMBERS and preserves ExploreScene protected anchors', () => {
    const sceneSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const sceneLines = sceneSrc.split(/\r?\n/);

    expect(sceneSrc).toContain('const EMPTY_PARTY_MEMBERS: readonly never[] = Object.freeze([]);');

    // Protected anchor 1: ExploreScene.ts:1341 ±80 lines has DEFAULT_MAX_FLOORS = 5
    const anchorWindow = sceneLines.slice(1341 - 81, 1341 + 80).join('\n');
    expect(anchorWindow).toContain('DEFAULT_MAX_FLOORS = 5');

    // Protected anchor 2: private dispatch( -> this.boundOutroUnitIds.clear(); <= 470 chars
    const dispatchIdx = sceneSrc.indexOf('private dispatch(');
    expect(dispatchIdx).toBeGreaterThan(-1);
    const boundClearIdx = sceneSrc.indexOf('this.boundOutroUnitIds.clear();', dispatchIdx);
    expect(boundClearIdx).toBeGreaterThan(dispatchIdx);
    expect(boundClearIdx - dispatchIdx).toBeLessThanOrEqual(470);

    // Protected anchor 3: this.flushDeferredBattleTurnAction(); -> typeof this.shrineOfferModal?.isOpen === 'function' <= 700 chars
    const flushIdx = sceneSrc.indexOf('this.flushDeferredBattleTurnAction();');
    expect(flushIdx).toBeGreaterThan(-1);
    const shrineOpenIdx = sceneSrc.indexOf("typeof this.shrineOfferModal?.isOpen === 'function'", flushIdx);
    expect(shrineOpenIdx).toBeGreaterThan(flushIdx);
    expect(shrineOpenIdx - flushIdx).toBeLessThanOrEqual(700);
  });
});
