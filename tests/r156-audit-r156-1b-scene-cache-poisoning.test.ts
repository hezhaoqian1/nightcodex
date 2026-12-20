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

import { ExploreScene, resolveBackRowSnipeKeys } from '../src/scenes/ExploreScene';
import {
  getCachedAffixIds,
  getCachedPrimaryFoeStatusChips,
  type PrimaryFoeStatusChip,
} from '../src/scenes/exploreSceneHelpers';
import type { AffixView, EnemyIntentView, StatusEffectView } from '../src/ui/viewModel';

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

  it('guards resolveBattleUnits cacheResult read, freezes EMPTY_PARTY_MEMBERS, and preserves ExploreScene protected anchors', () => {
    const sceneSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const sceneLines = sceneSrc.split(/\r?\n/);

    // Sibling cacheResult guard in resolveBattleUnits & frozen empty party constant
    expect(sceneSrc).toContain(
      'if (cacheResult && lastResolvedBattleRef === battle && lastResolvedBattleUnits !== null)',
    );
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
