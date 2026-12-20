import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import * as simApi from '../src/sim';
import {
  EMPTY_RELIC_SYNERGY_BONUSES,
  EMPTY_RELIC_SYNERGY_COUNTS,
  EMPTY_RELIC_SYNERGY_EVALUATION,
  RELIC_SYNERGY_TAGS,
  RELIC_SYNERGY_TIER_RULES,
  evaluateRelicSynergies,
  type RelicSynergyTag,
} from '../src/sim/battle/relicSynergy';
import type { ContentPack, RelicDef, RelicInstance } from '../src/sim/types';

function makeRelic(id: string, active = true): RelicInstance {
  return {
    id,
    active,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  };
}

function makeRelicDef(id: string, synergyTags: readonly unknown[]): RelicDef {
  const base = CONTENT_PACK.relics[0]!;
  return {
    ...base,
    id,
    synergyTags: synergyTags as readonly string[],
  };
}

function makePack(relics: readonly unknown[]): ContentPack {
  return {
    ...CONTENT_PACK,
    relics: relics as readonly RelicDef[],
  };
}

function makeRevokedProxy<T extends object>(target: T): T {
  const { proxy, revoke } = Proxy.revocable(target, {});
  revoke();
  return proxy;
}

function makeGuardedHugeSparseArray<T>(
  declaredLength: number,
  seedEntries: ReadonlyArray<readonly [number, T]>,
  maxAllowedIndex: number,
): { readonly arr: readonly T[]; readonly getReadCount: () => number } {
  const backing: Record<number, T> = {};
  for (const [idx, val] of seedEntries) {
    backing[idx] = val;
  }
  let reads = 0;
  const target: T[] = [];
  const arr = new Proxy(target, {
    get(_t, prop) {
      if (prop === 'length') {
        return declaredLength;
      }
      if (prop === Symbol.iterator) {
        return function* () {
          throw new Error('UNBOUNDED_FOR_OF_ITERATOR_CALLED');
        };
      }
      if (typeof prop === 'string') {
        const idx = Number(prop);
        if (Number.isInteger(idx) && idx >= 0) {
          reads += 1;
          if (idx > maxAllowedIndex) {
            throw new Error(`UNBOUNDED_SPARSE_READ_AT_${String(idx)}`);
          }
          return backing[idx];
        }
      }
      return Reflect.get(_t, prop);
    },
    has(_t, prop) {
      if (typeof prop === 'string') {
        const idx = Number(prop);
        if (Number.isInteger(idx) && idx >= 0) {
          if (idx > maxAllowedIndex) {
            throw new Error(`UNBOUNDED_SPARSE_HAS_AT_${String(idx)}`);
          }
          return Object.prototype.hasOwnProperty.call(backing, idx);
        }
      }
      return Reflect.has(_t, prop);
    },
    getOwnPropertyDescriptor(_t, prop) {
      if (typeof prop === 'string') {
        const idx = Number(prop);
        if (Number.isInteger(idx) && idx >= 0) {
          if (idx > maxAllowedIndex) {
            throw new Error(`UNBOUNDED_SPARSE_DESC_AT_${String(idx)}`);
          }
          if (Object.prototype.hasOwnProperty.call(backing, idx)) {
            return {
              configurable: true,
              enumerable: true,
              writable: true,
              value: backing[idx],
            };
          }
          return undefined;
        }
      }
      return Reflect.getOwnPropertyDescriptor(_t, prop);
    },
  });
  return { arr, getReadCount: () => reads };
}

function makeArrayWithThrowingLength(): readonly unknown[] {
  return new Proxy([] as unknown[], {
    get(_t, prop) {
      if (prop === 'length') {
        throw new Error('throwing length');
      }
      return Reflect.get(_t, prop);
    },
  });
}

function makeArrayWithInvalidLength(badLen: unknown): readonly unknown[] {
  return new Proxy([] as unknown[], {
    get(_t, prop) {
      if (prop === 'length') {
        return badLen;
      }
      if (prop === Symbol.iterator) {
        return function* () {
          throw new Error('should not iterate invalid length array');
        };
      }
      return Reflect.get(_t, prop);
    },
  });
}

describe('[R154-6] src/sim/battle/relicSynergy.ts audit hardening', () => {
  const validRelics: readonly RelicInstance[] = CONTENT_PACK.relics
    .filter((r) => r.synergyTags?.includes('corrode'))
    .slice(0, 2)
    .map((r) => makeRelic(r.id));

  describe('1. Null, undefined, primitive, Symbol, non-object & invalid length guards', () => {
    it('returns EMPTY_RELIC_SYNERGY_EVALUATION without throwing when content is null, undefined, primitive, Symbol, array, or has invalid/throwing relics', () => {
      const badContents: readonly unknown[] = [
        null,
        undefined,
        0,
        42,
        '',
        'content',
        true,
        false,
        Symbol('content'),
        123n,
        [],
        () => ({ relics: CONTENT_PACK.relics }),
        {},
        { relics: null },
        { relics: undefined },
        { relics: 42 },
        { relics: 'not-an-array' },
        { relics: Symbol('relics') },
        { relics: { length: 2, 0: CONTENT_PACK.relics[0] } },
        {
          get relics() {
            throw new Error('throwing content.relics getter');
          },
        },
        { relics: makeArrayWithThrowingLength() },
        { relics: makeArrayWithInvalidLength(-1) },
        { relics: makeArrayWithInvalidLength(Number.NaN) },
        { relics: makeArrayWithInvalidLength(Number.POSITIVE_INFINITY) },
        { relics: makeArrayWithInvalidLength(2.5) },
        { relics: makeArrayWithInvalidLength('2') },
        { relics: makeArrayWithInvalidLength(Symbol('len')) },
      ];

      for (const badContent of badContents) {
        expect(() =>
          evaluateRelicSynergies(validRelics, badContent as unknown as ContentPack),
        ).not.toThrow();
        expect(
          evaluateRelicSynergies(validRelics, badContent as unknown as ContentPack),
        ).toBe(EMPTY_RELIC_SYNERGY_EVALUATION);
      }
    });

    it('returns EMPTY_RELIC_SYNERGY_EVALUATION without throwing when relics is null, undefined, primitive, Symbol, non-array, or has invalid/throwing length', () => {
      const badRelicsInputs: readonly unknown[] = [
        null,
        undefined,
        0,
        '',
        true,
        Symbol('relics'),
        99n,
        {},
        { length: 1, 0: validRelics[0] },
        () => validRelics,
        makeArrayWithThrowingLength(),
        makeArrayWithInvalidLength(-5),
        makeArrayWithInvalidLength(Number.NaN),
        makeArrayWithInvalidLength(Number.POSITIVE_INFINITY),
        makeArrayWithInvalidLength(1.5),
        makeArrayWithInvalidLength('1'),
        makeArrayWithInvalidLength(Symbol('len')),
      ];

      for (const badRelics of badRelicsInputs) {
        expect(() =>
          evaluateRelicSynergies(badRelics as unknown as readonly RelicInstance[], CONTENT_PACK),
        ).not.toThrow();
        expect(
          evaluateRelicSynergies(badRelics as unknown as readonly RelicInstance[], CONTENT_PACK),
        ).toBe(EMPTY_RELIC_SYNERGY_EVALUATION);
      }
    });

    it('ignores primitive, Symbol, BigInt, array, null, undefined, and prototype-key elements safely', () => {
      const throwingCoercion = {
        toString() {
          throw new Error('throwing toString');
        },
        valueOf() {
          throw new Error('throwing valueOf');
        },
      };
      const arrayShapedDef = Object.assign([], { id: 'arr_def', synergyTags: ['corrode'] });
      const arrayShapedRelic = Object.assign([], { id: 'r_ok_1', active: true });

      const pack = makePack([
        null,
        undefined,
        0,
        'str',
        true,
        Symbol('def'),
        1n,
        arrayShapedDef,
        { id: Symbol('id'), synergyTags: ['corrode'] },
        { id: throwingCoercion, synergyTags: ['corrode'] },
        { id: '', synergyTags: ['corrode'] },
        makeRelicDef('r_ok_1', [
          null,
          undefined,
          42,
          true,
          Symbol('tag'),
          1n,
          throwingCoercion,
          '__proto__',
          'constructor',
          'toString',
          'hasOwnProperty',
          'corrode',
        ]),
        makeRelicDef('r_ok_2', ['corrode']),
      ]);

      const relics = [
        null,
        undefined,
        0,
        'str',
        false,
        Symbol('relic'),
        1n,
        arrayShapedRelic,
        { id: Symbol('id'), active: true },
        { id: throwingCoercion, active: true },
        { id: '__proto__', active: true },
        { id: 'constructor', active: true },
        { id: 'arr_def', active: true },
        makeRelic('r_ok_1', true),
        makeRelic('r_ok_2', true),
      ] as unknown as readonly RelicInstance[];

      const res = evaluateRelicSynergies(relics, pack);
      expect(res.counts.corrode).toBe(2);
      expect(res.activeTiers).toEqual([
        { tag: 'corrode', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);
      expect(res.bonuses.detonateOffenseBp).toBe(800);
    });
  });

  describe('2. Revoked Proxy fail-closed guards', () => {
    it('fails closed immediately without looping on revoked Proxy relics, content, and content.relics', () => {
      const revokedRelics = makeRevokedProxy([...validRelics]);
      const revokedContent = makeRevokedProxy({ ...CONTENT_PACK });
      const revokedContentRelics = makeRevokedProxy([...CONTENT_PACK.relics]);

      expect(() => evaluateRelicSynergies(revokedRelics, CONTENT_PACK)).not.toThrow();
      expect(evaluateRelicSynergies(revokedRelics, CONTENT_PACK)).toBe(
        EMPTY_RELIC_SYNERGY_EVALUATION,
      );

      expect(() => evaluateRelicSynergies(validRelics, revokedContent)).not.toThrow();
      expect(evaluateRelicSynergies(validRelics, revokedContent)).toBe(
        EMPTY_RELIC_SYNERGY_EVALUATION,
      );

      const packWithRevokedRelics = makePack(revokedContentRelics);
      expect(() => evaluateRelicSynergies(validRelics, packWithRevokedRelics)).not.toThrow();
      expect(evaluateRelicSynergies(validRelics, packWithRevokedRelics)).toBe(
        EMPTY_RELIC_SYNERGY_EVALUATION,
      );
    });

    it('fails closed on revoked Proxy def, def.synergyTags, and relic while still evaluating valid siblings', () => {
      const revokedDef = makeRevokedProxy(makeRelicDef('rev_def', ['ember']));
      const revokedTags = makeRevokedProxy(['ember']);
      const defWithRevokedTags = makeRelicDef('r_rev_tags', revokedTags);
      const defValid1 = makeRelicDef('r_ember_1', ['ember']);
      const defValid2 = makeRelicDef('r_ember_2', ['ember']);

      const pack = makePack([revokedDef, defWithRevokedTags, defValid1, defValid2]);

      // Alone: revoked entries return empty cleanly
      const revokedRelic = makeRevokedProxy(makeRelic('r_ember_1'));
      expect(() => evaluateRelicSynergies([revokedRelic], pack)).not.toThrow();
      expect(evaluateRelicSynergies([revokedRelic], pack)).toEqual(EMPTY_RELIC_SYNERGY_EVALUATION);

      expect(() => evaluateRelicSynergies([makeRelic('r_rev_tags')], pack)).not.toThrow();
      expect(evaluateRelicSynergies([makeRelic('r_rev_tags')], pack)).toEqual(
        EMPTY_RELIC_SYNERGY_EVALUATION,
      );

      // Alongside valid siblings: skips revoked slots and activates Ember Tier 1
      const mixedRelics = [
        revokedRelic,
        makeRelic('r_rev_tags'),
        makeRelic('r_ember_1'),
        makeRelic('r_ember_2'),
      ];
      const res = evaluateRelicSynergies(mixedRelics, pack);
      expect(res.counts.ember).toBe(2);
      expect(res.activeTiers).toEqual([
        { tag: 'ember', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);
      expect(res.bonuses.offenseBp).toBe(600);
      expect(res.bonuses.selfHpCostDeltaBp).toBe(-1500);
    });

    it('aborts cleanly on mid-loop Proxy revocation of relics, content.relics, def, or def.synergyTags', () => {
      // 1. relics Proxy revoked mid-loop at index 0 -> aborts without looping remaining slots
      let relicsSlot2Reads = 0;
      const backingRelics: unknown[] = [null, makeRelic('r1'), makeRelic('r2')];
      const { proxy: midRevokeRelics, revoke: revokeMidRelics } = Proxy.revocable(backingRelics, {
        get(t, prop) {
          if (prop === '0') {
            revokeMidRelics();
            throw new Error('revoked at slot 0');
          }
          if (prop === '2') {
            relicsSlot2Reads += 1;
          }
          return Reflect.get(t, prop);
        },
      });
      const packSimple = makePack([
        makeRelicDef('r1', ['seal']),
        makeRelicDef('r2', ['seal']),
      ]);
      expect(() =>
        evaluateRelicSynergies(midRevokeRelics as unknown as readonly RelicInstance[], packSimple),
      ).not.toThrow();
      expect(
        evaluateRelicSynergies(midRevokeRelics as unknown as readonly RelicInstance[], packSimple),
      ).toBe(EMPTY_RELIC_SYNERGY_EVALUATION);
      expect(relicsSlot2Reads).toBe(0);

      // 2. content.relics Proxy revoked mid-loop at index 0 -> fails closed without reading index 1
      let contentSlot1Reads = 0;
      const backingDefs: unknown[] = [null, makeRelicDef('r1', ['seal'])];
      const { proxy: midRevokeDefs, revoke: revokeMidDefs } = Proxy.revocable(backingDefs, {
        get(t, prop) {
          if (prop === '0') {
            revokeMidDefs();
            throw new Error('revoked content.relics at slot 0');
          }
          if (prop === '1') {
            contentSlot1Reads += 1;
          }
          return Reflect.get(t, prop);
        },
      });
      const resMidDefs = evaluateRelicSynergies([makeRelic('r1')], makePack(midRevokeDefs));
      expect(resMidDefs).toBe(EMPTY_RELIC_SYNERGY_EVALUATION);
      expect(contentSlot1Reads).toBe(0);

      // 3. def.synergyTags Proxy revoked mid-loop at index 1 after returning 'seal' at index 0 ->
      //    aborts and does not commit partial counts for that corrupted relic
      const backingTags: unknown[] = ['seal', 'burst'];
      const { proxy: midRevokeTags, revoke: revokeMidTags } = Proxy.revocable(backingTags, {
        get(t, prop) {
          if (prop === '1') {
            revokeMidTags();
            throw new Error('revoked synergyTags at slot 1');
          }
          return Reflect.get(t, prop);
        },
      });
      const packMidTags = makePack([
        makeRelicDef('r_bad_tags', midRevokeTags),
        makeRelicDef('r_good_1', ['seal']),
        makeRelicDef('r_good_2', ['seal']),
      ]);
      const resMidTags = evaluateRelicSynergies(
        [makeRelic('r_bad_tags'), makeRelic('r_good_1'), makeRelic('r_good_2')],
        packMidTags,
      );
      // Only r_good_1 and r_good_2 count (count 2 = Tier 1, NOT 3!)
      expect(resMidTags.counts.seal).toBe(2);
      expect(resMidTags.activeTiers).toEqual([
        { tag: 'seal', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);

      // 4. def Proxy valid during defsById build, then revoked before loop 2 reads def.synergyTags
      const { proxy: delayedRevokeDef, revoke: revokeDefLater } = Proxy.revocable(
        makeRelicDef('r_delayed', ['bond']),
        {},
      );
      const triggerRelic = {
        get active() {
          revokeDefLater();
          return true;
        },
        id: 'r_delayed',
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      };
      const packDelayed = makePack([delayedRevokeDef, makeRelicDef('r_b1', ['bond']), makeRelicDef('r_b2', ['bond'])]);
      const resDelayed = evaluateRelicSynergies(
        [triggerRelic, makeRelic('r_b1'), makeRelic('r_b2')],
        packDelayed,
      );
      expect(resDelayed.counts.bond).toBe(2);
      expect(resDelayed.activeTiers).toEqual([
        { tag: 'bond', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);

      // 5. relic Proxy revoked inside its own `active` getter before `id` is read
      let selfRevokeFn: () => void = () => {};
      const selfRevokingTarget = {
        get active() {
          selfRevokeFn();
          return true;
        },
        id: 'r_b1',
      };
      const { proxy: selfRevokingRelic, revoke: doSelfRevoke } = Proxy.revocable(
        selfRevokingTarget,
        {},
      );
      selfRevokeFn = doSelfRevoke;
      const resSelfRevoke = evaluateRelicSynergies(
        [
          selfRevokingRelic as unknown as RelicInstance,
          makeRelic('r_b1'),
          makeRelic('r_b2'),
        ],
        packDelayed,
      );
      expect(resSelfRevoke.counts.bond).toBe(2);
      expect(resSelfRevoke.activeTiers).toEqual([
        { tag: 'bond', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);
    });
  });

  describe('3. Throwing element & property getters (skip slot 0, evaluate subsequent valid entries)', () => {
    it('skips throwing element getter at relics[0] and evaluates valid subsequent relics', () => {
      const relics: RelicInstance[] = [
        makeRelic('placeholder'),
        makeRelic('r_echo_1'),
        makeRelic('r_echo_2'),
      ];
      Object.defineProperty(relics, 0, {
        configurable: true,
        enumerable: true,
        get() {
          throw new Error('throwing relics[0]');
        },
      });

      const pack = makePack([
        makeRelicDef('r_echo_1', ['echo']),
        makeRelicDef('r_echo_2', ['echo']),
      ]);

      expect(() => evaluateRelicSynergies(relics, pack)).not.toThrow();
      const res = evaluateRelicSynergies(relics, pack);
      expect(res.counts.echo).toBe(2);
      expect(res.activeTiers).toEqual([
        { tag: 'echo', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);
      expect(res.bonuses.echoDamageBp).toBe(800);
      expect(res.bonuses.battleStartChargeParty).toBe(1);
    });

    it('skips throwing element getter at content.relics[0] and evaluates valid subsequent defs', () => {
      const defs: RelicDef[] = [
        makeRelicDef('placeholder', ['breaker']),
        makeRelicDef('r_brk_1', ['breaker']),
        makeRelicDef('r_brk_2', ['breaker']),
      ];
      Object.defineProperty(defs, 0, {
        configurable: true,
        enumerable: true,
        get() {
          throw new Error('throwing content.relics[0]');
        },
      });

      const pack = makePack(defs);
      const relics = [makeRelic('r_brk_1'), makeRelic('r_brk_2')];

      expect(() => evaluateRelicSynergies(relics, pack)).not.toThrow();
      const res = evaluateRelicSynergies(relics, pack);
      expect(res.counts.breaker).toBe(2);
      expect(res.activeTiers).toEqual([
        { tag: 'breaker', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);
      expect(res.bonuses.breakWeaknessEnemyStacks).toBe(1);
      expect(res.bonuses.offenseBp).toBe(400);
    });

    it('skips throwing element getter at def.synergyTags[0] and evaluates valid subsequent tags', () => {
      const makePoisonedTags = (validTag: RelicSynergyTag): string[] => {
        const tags = ['placeholder', validTag];
        Object.defineProperty(tags, 0, {
          configurable: true,
          enumerable: true,
          get() {
            throw new Error('throwing synergyTags[0]');
          },
        });
        return tags;
      };

      const pack = makePack([
        makeRelicDef('r_sus_1', makePoisonedTags('sustain')),
        makeRelicDef('r_sus_2', makePoisonedTags('sustain')),
      ]);
      const relics = [makeRelic('r_sus_1'), makeRelic('r_sus_2')];

      expect(() => evaluateRelicSynergies(relics, pack)).not.toThrow();
      const res = evaluateRelicSynergies(relics, pack);
      expect(res.counts.sustain).toBe(2);
      expect(res.activeTiers).toEqual([
        { tag: 'sustain', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);
      expect(res.bonuses.floorHealDeltaBp).toBe(800);
      expect(res.bonuses.onHitHealBp).toBe(200);
    });

    it('skips entries with throwing def.id, def.synergyTags, relic.active, or relic.id property getters', () => {
      const throwingDefId = {
        get id() {
          throw new Error('throwing def.id');
        },
        synergyTags: ['burst'],
      };
      const throwingDefTags = {
        ...makeRelicDef('r_throw_tags', []),
        get synergyTags() {
          throw new Error('throwing def.synergyTags');
        },
      };
      const pack = makePack([
        throwingDefId,
        throwingDefTags,
        makeRelicDef('r_burst_1', ['burst']),
        makeRelicDef('r_burst_2', ['burst']),
      ]);

      const throwingRelicActive = {
        id: 'r_burst_1',
        get active() {
          throw new Error('throwing relic.active');
        },
      };
      const throwingRelicId = {
        active: true,
        get id() {
          throw new Error('throwing relic.id');
        },
      };

      const relics = [
        throwingRelicActive,
        throwingRelicId,
        makeRelic('r_throw_tags'),
        makeRelic('r_burst_1'),
        makeRelic('r_burst_2'),
      ] as unknown as readonly RelicInstance[];

      expect(() => evaluateRelicSynergies(relics, pack)).not.toThrow();
      const res = evaluateRelicSynergies(relics, pack);
      expect(res.counts.burst).toBe(2);
      expect(res.activeTiers).toEqual([
        { tag: 'burst', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);
      expect(res.bonuses.offenseBp).toBe(700);
      expect(res.bonuses.battleStartChargeParty).toBe(1);
    });

    it('reads content.relics, def.id, def.synergyTags, relic.active, and relic.id at most once (TOCTOU-safe)', () => {
      let contentRelicsReads = 0;
      let defIdReads = 0;
      let defTagsReads = 0;
      let relicActiveReads = 0;
      let relicIdReads = 0;

      const def1 = {
        get id() {
          defIdReads += 1;
          return 'r_once_1';
        },
        get synergyTags() {
          defTagsReads += 1;
          return ['corrode'];
        },
      };
      const def2 = makeRelicDef('r_once_2', ['corrode']);
      const defsArr = [def1, def2];
      const pack = {
        ...CONTENT_PACK,
        get relics() {
          contentRelicsReads += 1;
          return defsArr;
        },
      } as unknown as ContentPack;

      const relic1 = {
        get active() {
          relicActiveReads += 1;
          return true;
        },
        get id() {
          relicIdReads += 1;
          return 'r_once_1';
        },
      } as unknown as RelicInstance;

      const res = evaluateRelicSynergies([relic1, makeRelic('r_once_2')], pack);
      expect(res.counts.corrode).toBe(2);
      expect(contentRelicsReads).toBe(1);
      expect(defIdReads).toBe(1);
      expect(defTagsReads).toBe(1);
      expect(relicActiveReads).toBe(1);
      expect(relicIdReads).toBe(1);
    });
  });

  describe('4. 20M sparse array DoS / bounded scan protection', () => {
    const HUGE_LEN = 20_000_000;

    it('handles 20M sparse relics array in < 50ms while evaluating valid early entries and never reading past cap', () => {
      const pack = makePack([
        makeRelicDef('r_sp_1', ['corrode']),
        makeRelicDef('r_sp_2', ['corrode']),
      ]);

      // 1. Real 20M sparse Array
      const sparseRelics = new Array<RelicInstance>(HUGE_LEN);
      sparseRelics[0] = makeRelic('r_sp_1');
      sparseRelics[5] = makeRelic('r_sp_2');

      const t0 = performance.now();
      const res = evaluateRelicSynergies(sparseRelics, pack);
      const elapsedMs = performance.now() - t0;

      expect(elapsedMs).toBeLessThan(50);
      expect(res.counts.corrode).toBe(2);
      expect(res.activeTiers).toEqual([
        { tag: 'corrode', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);

      // 2. Guarded Proxy 20M sparse array that throws if iterator or index >= 512 is touched
      const guarded = makeGuardedHugeSparseArray<RelicInstance>(
        HUGE_LEN,
        [
          [0, makeRelic('r_sp_1')],
          [12, makeRelic('r_sp_2')],
        ],
        511,
      );
      const resGuarded = evaluateRelicSynergies(guarded.arr, pack);
      expect(resGuarded.counts.corrode).toBe(2);
      expect(resGuarded.activeTiers).toEqual([
        { tag: 'corrode', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);
      // hasOwnProperty skips holes so element getter is only invoked on populated indices
      expect(guarded.getReadCount()).toBe(2);
    });

    it('handles 20M sparse content.relics array in < 50ms while evaluating valid early defs and never reading past cap', () => {
      const relics = [makeRelic('r_cd_1'), makeRelic('r_cd_2')];

      // 1. Real 20M sparse Array
      const sparseDefs = new Array<RelicDef>(HUGE_LEN);
      sparseDefs[0] = makeRelicDef('r_cd_1', ['ember']);
      sparseDefs[10] = makeRelicDef('r_cd_2', ['ember']);

      const t0 = performance.now();
      const res = evaluateRelicSynergies(relics, makePack(sparseDefs));
      const elapsedMs = performance.now() - t0;

      expect(elapsedMs).toBeLessThan(50);
      expect(res.counts.ember).toBe(2);
      expect(res.activeTiers).toEqual([
        { tag: 'ember', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);

      // 2. Guarded Proxy 20M sparse array that throws if iterator or index >= 2048 is touched
      const guarded = makeGuardedHugeSparseArray<RelicDef>(
        HUGE_LEN,
        [
          [0, makeRelicDef('r_cd_1', ['ember'])],
          [100, makeRelicDef('r_cd_2', ['ember'])],
        ],
        2047,
      );
      const resGuarded = evaluateRelicSynergies(relics, makePack(guarded.arr));
      expect(resGuarded.counts.ember).toBe(2);
      expect(resGuarded.activeTiers).toEqual([
        { tag: 'ember', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);
      expect(guarded.getReadCount()).toBe(2);
    });

    it('handles 20M sparse def.synergyTags array in < 50ms while evaluating valid early tags and never reading past cap', () => {
      // 1. Real 20M sparse Array
      const sparseTags1 = new Array<string>(HUGE_LEN);
      sparseTags1[0] = 'echo';
      sparseTags1[3] = 'burst';
      const sparseTags2 = new Array<string>(HUGE_LEN);
      sparseTags2[2] = 'echo';
      sparseTags2[7] = 'burst';

      const pack = makePack([
        makeRelicDef('r_st_1', sparseTags1),
        makeRelicDef('r_st_2', sparseTags2),
      ]);
      const relics = [makeRelic('r_st_1'), makeRelic('r_st_2')];

      const t0 = performance.now();
      const res = evaluateRelicSynergies(relics, pack);
      const elapsedMs = performance.now() - t0;

      expect(elapsedMs).toBeLessThan(50);
      expect(res.counts.echo).toBe(2);
      expect(res.counts.burst).toBe(2);
      expect(res.activeTiers).toEqual([
        { tag: 'echo', count: 2, activeTier: 1, nextThreshold: 3 },
        { tag: 'burst', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);

      // 2. Guarded Proxy 20M sparse array that throws if iterator or index >= 32 is touched
      const guardedTags1 = makeGuardedHugeSparseArray<string>(HUGE_LEN, [[1, 'seal']], 31);
      const guardedTags2 = makeGuardedHugeSparseArray<string>(HUGE_LEN, [[5, 'seal']], 31);
      const packGuarded = makePack([
        makeRelicDef('r_gt_1', guardedTags1.arr),
        makeRelicDef('r_gt_2', guardedTags2.arr),
      ]);
      const resGuarded = evaluateRelicSynergies(
        [makeRelic('r_gt_1'), makeRelic('r_gt_2')],
        packGuarded,
      );
      expect(resGuarded.counts.seal).toBe(2);
      expect(resGuarded.activeTiers).toEqual([
        { tag: 'seal', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);
      expect(guardedTags1.getReadCount()).toBe(1);
      expect(guardedTags2.getReadCount()).toBe(1);

      // 3. Sparse holes must NOT read inherited prototype getters (hasOwnProperty check)
      const protoWithTrap = Object.create(Array.prototype) as unknown[];
      let protoIndex0Triggered = false;
      Object.defineProperty(protoWithTrap, 0, {
        configurable: true,
        get() {
          protoIndex0Triggered = true;
          throw new Error('inherited prototype hole getter should never be invoked');
        },
      });
      const sparseWithProtoTrap: RelicInstance[] = [];
      sparseWithProtoTrap.length = 4;
      sparseWithProtoTrap[1] = makeRelic('r_st_1');
      sparseWithProtoTrap[2] = makeRelic('r_st_2');
      Object.setPrototypeOf(sparseWithProtoTrap, protoWithTrap);

      const resProtoSafe = evaluateRelicSynergies(sparseWithProtoTrap, pack);
      expect(protoIndex0Triggered).toBe(false);
      expect(resProtoSafe.counts.echo).toBe(2);
      expect(resProtoSafe.counts.burst).toBe(2);
    });
  });

  describe('5. Semantics preservation, real CONTENT_PACK parity (Tier 1 & Tier 2), and sim API lock', () => {
    it('preserves FIRST-wins defsById, seenRelicIds deduplication, seenTagsOnRelic deduplication, and null-prototype objects', () => {
      // FIRST-wins: first valid def for 'r_dup' has ['corrode'], second has ['ember'].
      // An earlier throwing-id entry must not block 'r_dup'.
      const throwingFirst = {
        get id() {
          throw new Error('bad id');
        },
        synergyTags: ['burst'],
      };
      const nullProtoDef = Object.assign(Object.create(null) as Record<string, unknown>, {
        id: 'r_dup',
        synergyTags: ['corrode', 'corrode', 'unknown_tag'],
      });
      const secondSameIdDef = makeRelicDef('r_dup', ['ember']);
      const secondRelicDef = makeRelicDef('r_second', ['corrode']);

      const pack = makePack([throwingFirst, nullProtoDef, secondSameIdDef, secondRelicDef]);

      const nullProtoRelic = Object.assign(Object.create(null) as Record<string, unknown>, {
        id: 'r_dup',
        active: true,
      }) as unknown as RelicInstance;

      const res = evaluateRelicSynergies(
        [
          makeRelic('r_dup', false), // inactive ignored
          nullProtoRelic, // counts once for 'r_dup' -> 'corrode' (FIRST-wins, NOT 'ember')
          makeRelic('r_dup', true), // duplicate active ignored
          makeRelic('r_second', true),
        ],
        pack,
      );

      expect(res.counts.corrode).toBe(2);
      expect(res.counts.ember).toBe(0);
      expect(res.counts.burst).toBe(0);
      expect(res.activeTiers).toEqual([
        { tag: 'corrode', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);
      expect(res.bonuses).toEqual({
        ...EMPTY_RELIC_SYNERGY_BONUSES,
        detonateOffenseBp: 800,
      });
    });

    it('matches exact deterministic Tier 1 & Tier 2 synergy evaluation across all 8 tags on real CONTENT_PACK relics', () => {
      const ruleByKey = new Map(
        RELIC_SYNERGY_TIER_RULES.map((rule) => [`${rule.tag}:${String(rule.tier)}`, rule]),
      );

      for (const tag of RELIC_SYNERGY_TAGS) {
        // Pick real CONTENT_PACK relics whose ONLY canonical tag is `tag` if available, else verify exact tag count & rule contribution
        const tagged = CONTENT_PACK.relics.filter((r) => r.synergyTags?.includes(tag));
        expect(tagged.length).toBeGreaterThanOrEqual(3);

        // 0 relics
        expect(evaluateRelicSynergies([], CONTENT_PACK)).toBe(EMPTY_RELIC_SYNERGY_EVALUATION);

        // 1 relic -> count >= 1 for tag, no tier for this tag
        const res1 = evaluateRelicSynergies([makeRelic(tagged[0]!.id)], CONTENT_PACK);
        expect(res1.counts[tag]).toBe(1);
        expect(res1.activeTiers).toEqual([]);
        expect(res1.bonuses).toBe(EMPTY_RELIC_SYNERGY_BONUSES);

        // 2 relics -> Tier 1 active for `tag`
        const res2 = evaluateRelicSynergies(
          [makeRelic(tagged[0]!.id), makeRelic(tagged[1]!.id)],
          CONTENT_PACK,
        );
        expect(res2.counts[tag]).toBe(2);
        const tier1Entry = res2.activeTiers.find((t) => t.tag === tag);
        expect(tier1Entry).toEqual({ tag, count: 2, activeTier: 1, nextThreshold: 3 });

        // 3 relics -> Tier 2 active for `tag`
        const res3 = evaluateRelicSynergies(
          [makeRelic(tagged[0]!.id), makeRelic(tagged[1]!.id), makeRelic(tagged[2]!.id)],
          CONTENT_PACK,
        );
        expect(res3.counts[tag]).toBe(3);
        const tier2Entry = res3.activeTiers.find((t) => t.tag === tag);
        expect(tier2Entry).toEqual({ tag, count: 3, activeTier: 2, nextThreshold: null });

        // Verify deterministic canonical tag ordering of activeTiers and exact rule sum for res2 & res3
        for (const res of [res2, res3]) {
          const orderIndices = res.activeTiers.map((t) => RELIC_SYNERGY_TAGS.indexOf(t.tag));
          for (let i = 1; i < orderIndices.length; i += 1) {
            expect(orderIndices[i]!).toBeGreaterThan(orderIndices[i - 1]!);
          }

          const expectedBonus: Record<string, number> = { ...EMPTY_RELIC_SYNERGY_BONUSES };
          for (const active of res.activeTiers) {
            const rule = ruleByKey.get(`${active.tag}:${String(active.activeTier)}`)!;
            for (const [k, v] of Object.entries(rule.bonus)) {
              if (typeof v === 'number') {
                expectedBonus[k] = (expectedBonus[k] ?? 0) + v;
              }
            }
          }
          expect(res.bonuses).toEqual(expectedBonus);
        }
      }
    });

    it('keeps frozen constants intact and simApi runtime exports strictly [createRun, stateHash, step]', () => {
      expect(Object.isFrozen(RELIC_SYNERGY_TAGS)).toBe(true);
      expect(Object.isFrozen(RELIC_SYNERGY_TIER_RULES)).toBe(true);
      expect(Object.isFrozen(EMPTY_RELIC_SYNERGY_COUNTS)).toBe(true);
      expect(Object.isFrozen(EMPTY_RELIC_SYNERGY_BONUSES)).toBe(true);
      expect(Object.isFrozen(EMPTY_RELIC_SYNERGY_EVALUATION)).toBe(true);
      expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
    });
  });

  describe('6. R2 WeakMap frozen-pack cache safety, non-frozen invalidation & 1:1 parity', () => {
    it('never stale-caches non-frozen content.relics or partially frozen defs/synergyTags/getters/prototypes', () => {
      const base = CONTENT_PACK.relics[0]!;

      // Case A: non-frozen content.relics array mutated in place
      const mutableDefs: RelicDef[] = [
        { ...base, id: 'm_1', synergyTags: ['corrode'] },
        { ...base, id: 'm_2', synergyTags: ['corrode'] },
      ];
      const mutablePack = makePack(mutableDefs);
      const runRelics = [makeRelic('m_1'), makeRelic('m_2')];

      const beforeA = evaluateRelicSynergies(runRelics, mutablePack);
      expect(beforeA.activeTiers).toEqual([
        { tag: 'corrode', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);

      mutableDefs[0] = { ...base, id: 'm_1', synergyTags: ['ember'] };
      mutableDefs[1] = { ...base, id: 'm_2', synergyTags: ['ember'] };
      const afterA = evaluateRelicSynergies(runRelics, mutablePack);
      expect(afterA.counts.corrode).toBe(0);
      expect(afterA.activeTiers).toEqual([
        { tag: 'ember', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);

      // Case B: frozen content.relics array, but unfrozen def object
      const unfrozenDef1 = { ...base, id: 'pf_1', synergyTags: Object.freeze(['seal']) };
      const unfrozenDef2 = { ...base, id: 'pf_2', synergyTags: Object.freeze(['seal']) };
      const frozenArrayMutableDefs = Object.freeze([unfrozenDef1, unfrozenDef2]);
      const packB = makePack(frozenArrayMutableDefs);
      const relicsB = [makeRelic('pf_1'), makeRelic('pf_2')];

      expect(evaluateRelicSynergies(relicsB, packB).counts.seal).toBe(2);
      (unfrozenDef1 as { synergyTags: readonly string[] }).synergyTags = Object.freeze(['bond']);
      (unfrozenDef2 as { synergyTags: readonly string[] }).synergyTags = Object.freeze(['bond']);
      const afterB = evaluateRelicSynergies(relicsB, packB);
      expect(afterB.counts.seal).toBe(0);
      expect(afterB.activeTiers).toEqual([
        { tag: 'bond', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);

      // Case C: frozen content.relics and frozen def, but unfrozen synergyTags array
      const mutableTags1 = ['echo'];
      const mutableTags2 = ['echo'];
      const frozenDefsMutableTags = Object.freeze([
        Object.freeze({ ...base, id: 'mt_1', synergyTags: mutableTags1 }),
        Object.freeze({ ...base, id: 'mt_2', synergyTags: mutableTags2 }),
      ]);
      const packC = makePack(frozenDefsMutableTags);
      const relicsC = [makeRelic('mt_1'), makeRelic('mt_2')];

      expect(evaluateRelicSynergies(relicsC, packC).counts.echo).toBe(2);
      mutableTags1.push('burst');
      mutableTags2.push('burst');
      const afterC = evaluateRelicSynergies(relicsC, packC);
      expect(afterC.counts.echo).toBe(2);
      expect(afterC.counts.burst).toBe(2);
      expect(afterC.activeTiers).toEqual([
        { tag: 'echo', count: 2, activeTier: 1, nextThreshold: 3 },
        { tag: 'burst', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);

      // Case D: frozen content.relics & frozen def with non-configurable getter (must NOT cache & must read once per call)
      let dynamicTag: RelicSynergyTag = 'breaker';
      let getterCalls = 0;
      const defWithFrozenGetter = Object.freeze({
        id: 'fg_1',
        get synergyTags() {
          getterCalls += 1;
          return [dynamicTag];
        },
      });
      const defPartner = Object.freeze({
        id: 'fg_2',
        get synergyTags() {
          return [dynamicTag];
        },
      });
      const packD = makePack(Object.freeze([defWithFrozenGetter, defPartner]));
      const relicsD = [makeRelic('fg_1'), makeRelic('fg_2')];

      expect(evaluateRelicSynergies(relicsD, packD).counts.breaker).toBe(2);
      expect(getterCalls).toBe(1);
      dynamicTag = 'sustain';
      const afterD = evaluateRelicSynergies(relicsD, packD);
      expect(afterD.counts.breaker).toBe(0);
      expect(afterD.counts.sustain).toBe(2);
      expect(getterCalls).toBe(2);

      // Case E: frozen def inheriting synergyTags from mutable prototype (no own synergyTags descriptor)
      const mutableProto: { synergyTags: readonly string[] } = { synergyTags: ['corrode'] };
      const protoDef1 = Object.freeze(Object.assign(Object.create(mutableProto), { id: 'pr_1' }));
      const protoDef2 = Object.freeze(Object.assign(Object.create(mutableProto), { id: 'pr_2' }));
      const packE = makePack(Object.freeze([protoDef1, protoDef2]));
      const relicsE = [makeRelic('pr_1'), makeRelic('pr_2')];

      expect(evaluateRelicSynergies(relicsE, packE).counts.corrode).toBe(2);
      mutableProto.synergyTags = ['ember'];
      const afterE = evaluateRelicSynergies(relicsE, packE);
      expect(afterE.counts.corrode).toBe(0);
      expect(afterE.counts.ember).toBe(2);
    });

    it('stays fail-closed on frozen Proxies that revoke after warming cache or throw in get traps', () => {
      // 1. Revocable Proxy wrapping deeply frozen CONTENT_PACK.relics: warms cache on call 1, revoked on call 2
      const { proxy: revocableFrozenRelics, revoke } = Proxy.revocable(CONTENT_PACK.relics, {});
      const packRev = makePack(revocableFrozenRelics);
      const res1 = evaluateRelicSynergies(validRelics, packRev);
      expect(res1.counts.corrode).toBe(2);

      revoke();
      expect(() => evaluateRelicSynergies(validRelics, packRev)).not.toThrow();
      expect(evaluateRelicSynergies(validRelics, packRev)).toBe(EMPTY_RELIC_SYNERGY_EVALUATION);

      // 2. Proxy wrapping deeply frozen array whose get trap throws on index 0
      const base = CONTENT_PACK.relics[0]!;
      const frozenTarget = Object.freeze([
        Object.freeze({ ...base, id: 'fp_throw', synergyTags: Object.freeze(['burst']) }),
        Object.freeze({ ...base, id: 'fp_ok_1', synergyTags: Object.freeze(['burst']) }),
        Object.freeze({ ...base, id: 'fp_ok_2', synergyTags: Object.freeze(['burst']) }),
      ]);
      const throwingFrozenProxy = new Proxy(frozenTarget, {
        get(t, prop, receiver) {
          if (prop === '0') {
            throw new Error('proxy get trap boom at 0');
          }
          return Reflect.get(t, prop, receiver);
        },
      });
      const packTrap = makePack(throwingFrozenProxy);
      const resTrap = evaluateRelicSynergies(
        [makeRelic('fp_throw'), makeRelic('fp_ok_1'), makeRelic('fp_ok_2')],
        packTrap,
      );
      // Slot 0 throws -> must be skipped cleanly, slots 1 & 2 activate burst Tier 1 (count 2, NOT 3)
      expect(resTrap.counts.burst).toBe(2);
      expect(resTrap.activeTiers).toEqual([
        { tag: 'burst', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);
    });

    it('produces exact 1:1 parity between deeply frozen cached CONTENT_PACK.relics and an uncached mutable copy across all tags, duplicates, and full relic set', () => {
      expect(Object.isFrozen(CONTENT_PACK.relics)).toBe(true);
      const uncachedMutablePack: ContentPack = {
        ...CONTENT_PACK,
        relics: CONTENT_PACK.relics.map((def) => ({
          ...def,
          synergyTags: [...(def.synergyTags ?? [])],
        })),
      };

      // Warm cache on frozen CONTENT_PACK.relics
      evaluateRelicSynergies(validRelics, CONTENT_PACK);

      for (const tag of RELIC_SYNERGY_TAGS) {
        const tagged = CONTENT_PACK.relics.filter((r) => r.synergyTags?.includes(tag));
        for (const count of [0, 1, 2, 3, 4]) {
          const slice = tagged.slice(0, count).map((r) => makeRelic(r.id));
          expect(evaluateRelicSynergies(slice, CONTENT_PACK)).toEqual(
            evaluateRelicSynergies(slice, uncachedMutablePack),
          );
        }
        // Duplicate IDs + inactive entries + unknown IDs
        const mixed = [
          makeRelic(tagged[0]!.id, false),
          makeRelic(tagged[0]!.id, true),
          makeRelic(tagged[0]!.id, true),
          makeRelic('nonexistent_relic_id', true),
          makeRelic(tagged[1]!.id, true),
          makeRelic(tagged[2]!.id, false),
        ];
        expect(evaluateRelicSynergies(mixed, CONTENT_PACK)).toEqual(
          evaluateRelicSynergies(mixed, uncachedMutablePack),
        );
      }

      // All 120 CONTENT_PACK relics active simultaneously
      const allActive = CONTENT_PACK.relics.map((r) => makeRelic(r.id, true));
      expect(evaluateRelicSynergies(allActive, CONTENT_PACK)).toEqual(
        evaluateRelicSynergies(allActive, uncachedMutablePack),
      );
    });
  });

  describe('7. R3 Red-Team closure: deferred-Set len===2 dedup, P1-1 TOCTOU, P1-2 live probe, P2-1 negative cache', () => {
    it('deduplicates runScanLen === 2 identical relics on the deferred-Set fast path (frozen cached & uncached)', () => {
      const corrodeRelics = CONTENT_PACK.relics.filter((r) => r.synergyTags?.includes('corrode'));
      const idA = corrodeRelics[0]!.id;
      const idB = corrodeRelics[1]!.id;
      const uncachedPack: ContentPack = {
        ...CONTENT_PACK,
        relics: CONTENT_PACK.relics.map((def) => ({
          ...def,
          synergyTags: [...(def.synergyTags ?? [])],
        })),
      };

      // Warm frozen cache
      evaluateRelicSynergies([makeRelic(idA)], CONTENT_PACK);

      // Exact length 2 with duplicate ID -> count 1, 0 active tiers (both cached & uncached)
      const dupPair = [makeRelic(idA), makeRelic(idA)];
      const cachedDup = evaluateRelicSynergies(dupPair, CONTENT_PACK);
      const uncachedDup = evaluateRelicSynergies(dupPair, uncachedPack);
      expect(cachedDup.counts.corrode).toBe(1);
      expect(cachedDup.activeTiers).toEqual([]);
      expect(cachedDup.bonuses).toBe(EMPTY_RELIC_SYNERGY_BONUSES);
      expect(cachedDup).toEqual(uncachedDup);

      // Exact length 2 with two distinct IDs -> count 2, Tier 1 (both cached & uncached)
      const distinctPair = [makeRelic(idA), makeRelic(idB)];
      const cachedPair = evaluateRelicSynergies(distinctPair, CONTENT_PACK);
      const uncachedPair = evaluateRelicSynergies(distinctPair, uncachedPack);
      expect(cachedPair.counts.corrode).toBe(2);
      expect(cachedPair.activeTiers.find((t) => t.tag === 'corrode')).toEqual({
        tag: 'corrode',
        count: 2,
        activeTier: 1,
        nextThreshold: 3,
      });
      expect(cachedPair).toEqual(uncachedPair);
    });

    it('[P1-1] prevents permanent cache poisoning via .length / isExtensible TOCTOU on contentRelics and synergyTags', () => {
      const base = CONTENT_PACK.relics[0]!;

      // 1. contentRelics TOCTOU: Proxy reports length 1 before isExtensible freezes target of length 3
      const def1 = Object.freeze({ ...base, id: 'toc_1', synergyTags: Object.freeze(['corrode']) });
      const def2 = Object.freeze({ ...base, id: 'toc_2', synergyTags: Object.freeze(['corrode']) });
      const def3 = Object.freeze({ ...base, id: 'toc_3', synergyTags: Object.freeze(['corrode']) });
      const targetDefs: RelicDef[] = [def1, def2, def3];
      let contentLengthReads = 0;
      const toctouContentRelics = new Proxy(targetDefs, {
        get(t, prop, receiver) {
          if (prop === 'length' && !Object.isFrozen(t)) {
            contentLengthReads += 1;
            if (contentLengthReads === 1) {
              return 1; // Lie with truncated length before Object.isFrozen triggers isExtensible
            }
          }
          return Reflect.get(t, prop, receiver);
        },
        isExtensible(t) {
          if (!Object.isFrozen(t)) {
            Object.freeze(t); // Now target length is frozen at 3 while caller saw 1!
          }
          return Reflect.isExtensible(t);
        },
      });
      const toctouPack = makePack(toctouContentRelics);
      const allThree = [makeRelic('toc_1'), makeRelic('toc_2'), makeRelic('toc_3')];

      // Call 1 must NOT permanently poison cache with truncated length 1
      evaluateRelicSynergies(allThree, toctouPack);
      // Call 2 MUST see all 3 frozen defs (count 3 -> Tier 2, NOT stale count 1!)
      const call2 = evaluateRelicSynergies(allThree, toctouPack);
      expect(call2.counts.corrode).toBe(3);
      expect(call2.activeTiers).toEqual([
        { tag: 'corrode', count: 3, activeTier: 2, nextThreshold: null },
      ]);

      // 2. synergyTags TOCTOU: Proxy reports length 1 before isExtensible freezes target ['corrode', 'ember'] (length 2)
      const makeToctouTags = (): readonly string[] => {
        const targetTags = ['corrode', 'ember'];
        let tagLengthReads = 0;
        return new Proxy(targetTags, {
          get(t, prop, receiver) {
            if (prop === 'length' && !Object.isFrozen(t)) {
              tagLengthReads += 1;
              if (tagLengthReads === 1) {
                return 1; // Lie with truncated length 1
              }
            }
            return Reflect.get(t, prop, receiver);
          },
          isExtensible(t) {
            if (!Object.isFrozen(t)) {
              Object.freeze(t); // Freezes at length 2!
            }
            return Reflect.isExtensible(t);
          },
        });
      };
      const tagToctouDefs = Object.freeze([
        Object.freeze({ ...base, id: 'tt_1', synergyTags: makeToctouTags() }),
        Object.freeze({ ...base, id: 'tt_2', synergyTags: Object.freeze(['corrode', 'ember']) }),
      ]);
      const tagToctouPack = makePack(tagToctouDefs);
      const tagToctouRelics = [makeRelic('tt_1'), makeRelic('tt_2')];

      // Call 1 catches tt_1's .length/isExtensible TOCTOU mismatch -> refuses to cache truncated tag mask;
      // BOTH Call 1 and Call 2 observe BOTH tags from tt_1 and tt_2!
      const tCall1 = evaluateRelicSynergies(tagToctouRelics, tagToctouPack);
      const tCall2 = evaluateRelicSynergies(tagToctouRelics, tagToctouPack);
      expect(tCall1.counts.corrode).toBe(2);
      expect(tCall1.counts.ember).toBe(2);
      expect(tCall2.counts.corrode).toBe(2);
      expect(tCall2.counts.ember).toBe(2);
      expect(tCall2.activeTiers).toEqual([
        { tag: 'corrode', count: 2, activeTier: 1, nextThreshold: 3 },
        { tag: 'ember', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);
    });

    it('[P1-2] never serves stale cached tags after post-cache or mid-call inner def / synergyTags Proxy revocation', () => {
      const base = CONTENT_PACK.relics[0]!;

      // 1. Inner revocable def Proxy: post-cache revocation
      const { proxy: revDefPost, revoke: revokeDefPost } = Proxy.revocable(
        Object.freeze({ ...base, id: 'p12_def_post', synergyTags: Object.freeze(['ember']) }),
        {},
      );
      const defOk1 = Object.freeze({ ...base, id: 'p12_ok_1', synergyTags: Object.freeze(['ember']) });
      const defOk2 = Object.freeze({ ...base, id: 'p12_ok_2', synergyTags: Object.freeze(['ember']) });
      const packPost = makePack(Object.freeze([revDefPost, defOk1, defOk2]));
      const relicsPost = [makeRelic('p12_def_post'), makeRelic('p12_ok_1'), makeRelic('p12_ok_2')];

      // Call 1 warms frozen cache -> Tier 2 (count 3)
      const warmPost = evaluateRelicSynergies(relicsPost, packPost);
      expect(warmPost.counts.ember).toBe(3);
      expect(warmPost.activeTiers).toEqual([
        { tag: 'ember', count: 3, activeTier: 2, nextThreshold: null },
      ]);

      // Revoke inner def Proxy -> Call 2 must skip it (count 2, Tier 1), not serve stale cached tags
      revokeDefPost();
      const afterPost = evaluateRelicSynergies(relicsPost, packPost);
      expect(afterPost.counts.ember).toBe(2);
      expect(afterPost.activeTiers).toEqual([
        { tag: 'ember', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);

      // 2. Inner revocable def Proxy: mid-call revocation triggered by runRelics[0].active getter on cached pack
      const { proxy: revDefMid, revoke: revokeDefMid } = Proxy.revocable(
        Object.freeze({ ...base, id: 'p12_def_mid', synergyTags: Object.freeze(['bond']) }),
        {},
      );
      const bondOk1 = Object.freeze({ ...base, id: 'p12_b1', synergyTags: Object.freeze(['bond']) });
      const bondOk2 = Object.freeze({ ...base, id: 'p12_b2', synergyTags: Object.freeze(['bond']) });
      const packMid = makePack(Object.freeze([revDefMid, bondOk1, bondOk2]));

      // Call 1 warms frozen cache -> Tier 2 (count 3)
      const warmMid = evaluateRelicSynergies(
        [makeRelic('p12_def_mid'), makeRelic('p12_b1'), makeRelic('p12_b2')],
        packMid,
      );
      expect(warmMid.counts.bond).toBe(3);

      // Call 2: runRelics[0].active revokes revDefMid mid-call
      const revokingRelic = {
        get active() {
          revokeDefMid();
          return true;
        },
        id: 'p12_def_mid',
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      } as unknown as RelicInstance;
      const afterMid = evaluateRelicSynergies(
        [revokingRelic, makeRelic('p12_b1'), makeRelic('p12_b2')],
        packMid,
      );
      expect(afterMid.counts.bond).toBe(2);
      expect(afterMid.activeTiers).toEqual([
        { tag: 'bond', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);

      // 3. Inner revocable def.synergyTags Proxy: post-cache revocation
      const { proxy: revTags, revoke: revokeTags } = Proxy.revocable(
        Object.freeze(['seal']),
        {},
      );
      const defWithRevTags = Object.freeze({ ...base, id: 'p12_tags', synergyTags: revTags });
      const sealOk1 = Object.freeze({ ...base, id: 'p12_s1', synergyTags: Object.freeze(['seal']) });
      const sealOk2 = Object.freeze({ ...base, id: 'p12_s2', synergyTags: Object.freeze(['seal']) });
      const packTags = makePack(Object.freeze([defWithRevTags, sealOk1, sealOk2]));
      const relicsTags = [makeRelic('p12_tags'), makeRelic('p12_s1'), makeRelic('p12_s2')];

      // Call 1 warms cache -> Tier 2 (count 3)
      expect(evaluateRelicSynergies(relicsTags, packTags).counts.seal).toBe(3);

      // Revoke inner synergyTags Proxy -> Call 2 skips p12_tags cleanly (count 2, Tier 1)
      revokeTags();
      const afterTags = evaluateRelicSynergies(relicsTags, packTags);
      expect(afterTags.counts.seal).toBe(2);
      expect(afterTags.activeTiers).toEqual([
        { tag: 'seal', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);
    });

    it('[P1-2] fails closed on call-2-throwing get traps on cached contentRelics["0"] and synergyTags["0"]', () => {
      const base = CONTENT_PACK.relics[0]!;

      // 1. Call-2-throwing get trap on contentRelics['0']
      let armContentSlot0Throw = false;
      const targetDefs = Object.freeze([
        Object.freeze({ ...base, id: 'c2_c0', synergyTags: Object.freeze(['echo']) }),
        Object.freeze({ ...base, id: 'c2_c1', synergyTags: Object.freeze(['echo']) }),
        Object.freeze({ ...base, id: 'c2_c2', synergyTags: Object.freeze(['echo']) }),
      ]);
      const delayedThrowContentRelics = new Proxy(targetDefs, {
        get(t, prop, receiver) {
          if (armContentSlot0Throw && prop === '0') {
            throw new Error('call-2 contentRelics[0] throw');
          }
          return Reflect.get(t, prop, receiver);
        },
      });
      const packC2 = makePack(delayedThrowContentRelics);
      const relicsC2 = [makeRelic('c2_c0'), makeRelic('c2_c1'), makeRelic('c2_c2')];

      // Call 1 warms cache -> count 3 (Tier 2)
      expect(evaluateRelicSynergies(relicsC2, packC2).counts.echo).toBe(3);

      // Call 2: contentRelics['0'] throws -> slot 0 skipped, slots 1 & 2 yield count 2 (Tier 1)
      armContentSlot0Throw = true;
      const afterC2 = evaluateRelicSynergies(relicsC2, packC2);
      expect(afterC2.counts.echo).toBe(2);
      expect(afterC2.activeTiers).toEqual([
        { tag: 'echo', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);

      // 2. Call-2-throwing get trap on synergyTags['0']
      let armTagsSlot0Throw = false;
      const delayedThrowTags = new Proxy(Object.freeze(['breaker']), {
        get(t, prop, receiver) {
          if (armTagsSlot0Throw && prop === '0') {
            throw new Error('call-2 synergyTags[0] throw');
          }
          return Reflect.get(t, prop, receiver);
        },
      });
      const packT2 = makePack(
        Object.freeze([
          Object.freeze({ ...base, id: 'c2_t0', synergyTags: delayedThrowTags }),
          Object.freeze({ ...base, id: 'c2_t1', synergyTags: Object.freeze(['breaker']) }),
          Object.freeze({ ...base, id: 'c2_t2', synergyTags: Object.freeze(['breaker']) }),
        ]),
      );
      const relicsT2 = [makeRelic('c2_t0'), makeRelic('c2_t1'), makeRelic('c2_t2')];

      // Call 1 warms cache -> count 3 (Tier 2)
      expect(evaluateRelicSynergies(relicsT2, packT2).counts.breaker).toBe(3);

      // Call 2: synergyTags['0'] throws -> c2_t0 fails closed, c2_t1 & c2_t2 yield count 2 (Tier 1)
      armTagsSlot0Throw = true;
      const afterT2 = evaluateRelicSynergies(relicsT2, packT2);
      expect(afterT2.counts.breaker).toBe(2);
      expect(afterT2.activeTiers).toEqual([
        { tag: 'breaker', count: 2, activeTier: 1, nextThreshold: 3 },
      ]);
    });

    it('[P2-1] negative-caches partially-frozen & duplicate-ID frozen packs in O(1) while preserving exact semantics', () => {
      const base = CONTENT_PACK.relics[0]!;

      // 1. Partially-frozen pack (frozen array, unfrozen def): descriptor validation must run ONLY on call 1
      let isExtensibleTraps = 0;
      const unfrozenInner1 = { ...base, id: 'nc_1', synergyTags: ['sustain'] };
      const unfrozenInner2 = { ...base, id: 'nc_2', synergyTags: ['sustain'] };
      const frozenTarget = Object.freeze([unfrozenInner1, unfrozenInner2]);
      const spiedFrozenArray = new Proxy(frozenTarget, {
        isExtensible(t) {
          isExtensibleTraps += 1;
          return Reflect.isExtensible(t);
        },
      });
      const packNc = makePack(spiedFrozenArray);
      const relicsNc = [makeRelic('nc_1'), makeRelic('nc_2')];

      expect(evaluateRelicSynergies(relicsNc, packNc).counts.sustain).toBe(2);
      const trapsAfterCall1 = isExtensibleTraps;
      expect(trapsAfterCall1).toBeGreaterThanOrEqual(1);

      // Calls 2..5 must hit UNCACHEABLE_FROZEN_RELICS_CACHE in O(1) without calling Object.isFrozen again
      unfrozenInner1.synergyTags = ['burst'];
      unfrozenInner2.synergyTags = ['burst'];
      for (let i = 0; i < 4; i += 1) {
        const res = evaluateRelicSynergies(relicsNc, packNc);
        expect(res.counts.sustain).toBe(0);
        expect(res.counts.burst).toBe(2);
      }
      expect(isExtensibleTraps).toBe(trapsAfterCall1);

      // 2. Frozen pack with duplicate IDs refuses cache and preserves FIRST-wins semantics
      const dupFrozenDefs = Object.freeze([
        Object.freeze({ ...base, id: 'dup_f', synergyTags: Object.freeze(['corrode']) }),
        Object.freeze({ ...base, id: 'dup_f', synergyTags: Object.freeze(['ember']) }),
        Object.freeze({ ...base, id: 'dup_partner', synergyTags: Object.freeze(['corrode']) }),
      ]);
      const resDup = evaluateRelicSynergies(
        [makeRelic('dup_f'), makeRelic('dup_partner')],
        makePack(dupFrozenDefs),
      );
      expect(resDup.counts.corrode).toBe(2);
      expect(resDup.counts.ember).toBe(0);
    });
  });
});
