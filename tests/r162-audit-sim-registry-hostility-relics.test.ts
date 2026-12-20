import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  applyEnemyHostilityDelta,
  compareCanonicalObjectKeys,
  initHostilityReliefByUid,
  serializeHostilityReliefByUid,
} from '../src/sim/battle/hostilityRelief';
import {
  applyActiveRelicMaxHpMods,
  applyBattleStartRelicAndAffixHooks,
  applyPlayerOnHitRelicAndAffixHooks,
  applyRelicPickupMaxHpMod,
  collectCreatureAffixOnHitOps,
  computeFleeHostilityDelta,
  computeRelicCombatProfile,
  consumeRelicStatusBonus,
  markOnceKeysConsumed,
  resolveAttackerRelicModifiers,
  resolveLiveOffenseBpForOnceEntries,
  rollDeterministicAffixes,
  serializeTriggeredOnceKeys,
} from '../src/sim/battle/relics';
import {
  BOSS_ARCHETYPE_REGISTRY,
  getBossArchetypeSpec,
  resolveBossArchetype,
} from '../src/sim/boss/registry';
import type { BossArchetypeId } from '../src/sim/boss/types';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  type ContentPack,
  type CreatureInstance,
  type PartyState,
  type RelicInstance,
  type SimEvent,
} from '../src/sim/index';

function makeRevokedProxy<T extends object>(target: T): T {
  const { proxy, revoke } = Proxy.revocable(target, {});
  revoke();
  return proxy;
}

function makeGuardedSparseArray<T>(
  declaredLength: number,
  maxAllowedIndex: number,
  seeded: Readonly<Record<number, T>> = {},
): { readonly arr: readonly T[]; readonly getOverCapReads: () => number } {
  const backing: Record<number, T> = { ...seeded };
  let overCapReads = 0;
  const arr = new Proxy([] as T[], {
    get(_t, prop) {
      if (prop === 'length') return declaredLength;
      if (prop === Symbol.iterator) {
        return function* () {
          for (let i = 0; i < declaredLength; i += 1) {
            if (i >= maxAllowedIndex) {
              overCapReads += 1;
              throw new Error(`UNBOUNDED_ITERATOR_AT_${String(i)}`);
            }
            yield backing[i] as T;
          }
        };
      }
      if (typeof prop === 'string') {
        const idx = Number(prop);
        if (Number.isInteger(idx) && idx >= 0) {
          if (idx >= maxAllowedIndex) {
            overCapReads += 1;
            throw new Error(`UNBOUNDED_GET_AT_${String(idx)}`);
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
          if (idx >= maxAllowedIndex) {
            overCapReads += 1;
            throw new Error(`UNBOUNDED_HAS_AT_${String(idx)}`);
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
          if (idx >= maxAllowedIndex) {
            overCapReads += 1;
            throw new Error(`UNBOUNDED_DESC_AT_${String(idx)}`);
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
  return { arr, getOverCapReads: () => overCapReads };
}

function makeTestCreature(overrides: Partial<CreatureInstance> = {}): CreatureInstance {
  return {
    uid: 'unit_r162_1',
    speciesId: 'corrode_moss',
    element: 'wood',
    clan: 'corrode',
    row: 'front',
    level: 2,
    hp: 60,
    maxHp: 80,
    shield: 0,
    atk: 16,
    def: 8,
    spd: 12,
    charge: 1,
    maxCharge: 4,
    weakness: 0,
    hostility: 20,
    skillIds: ['corrode_spores'],
    affixes: [],
    statuses: [],
    ...overrides,
  };
}

function assertDeeplyFrozen(value: unknown, path = 'root'): void {
  if (value === null || typeof value !== 'object') {
    return;
  }
  expect(Object.isFrozen(value), `${path} must be frozen`).toBe(true);
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    assertDeeplyFrozen(v, `${path}.${k}`);
  }
}

describe('[R162-2a/4a/4b/8] Core Sim Registry, HostilityRelief & Relics Audit Hardening', () => {
  it('preserves strict simApi public exports', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });

  describe('[R162-2a][P1] src/sim/boss/registry.ts deep-freeze & hostile key guards', () => {
    it('deep-freezes BOSS_ARCHETYPE_REGISTRY and all 5 BossArchetypeSpec trees so mutation throws and stateHash stays invariant', () => {
      assertDeeplyFrozen(BOSS_ARCHETYPE_REGISTRY, 'BOSS_ARCHETYPE_REGISTRY');

      const allIds: readonly BossArchetypeId[] = [
        'f3_abyss',
        'f3_kiln',
        'f3_fume',
        'f5_warden_brazier',
        'f5_abyss_fume',
      ];
      for (const id of allIds) {
        const spec = getBossArchetypeSpec(id);
        expect(spec).toBeDefined();
        assertDeeplyFrozen(spec, `spec(${id})`);
      }

      const starterParty = [
        { speciesId: 'corrode_moss' },
        { speciesId: 'echo_eave' },
        { speciesId: 'ember_candle' },
      ] as const;
      const baselineRun = createRun(16201, { starterParty, content: CONTENT_PACK });
      const baselineHash = stateHash(baselineRun);

      const abyss = getBossArchetypeSpec('f3_abyss')!;
      const origShieldGain = abyss.phaseCharges[1]!.chargeShieldGain;
      expect(() => {
        (abyss.phaseCharges[1] as { chargeShieldGain: number }).chargeShieldGain = 999;
      }).toThrow(TypeError);
      expect(abyss.phaseCharges[1]!.chargeShieldGain).toBe(origShieldGain);

      expect(() => {
        (BOSS_ARCHETYPE_REGISTRY as Record<string, unknown>)['f3_abyss'] = undefined;
      }).toThrow(TypeError);
      expect(() => {
        (abyss.leadSpeciesIds as string[]).push('forged_species');
      }).toThrow(TypeError);
      expect(() => {
        (abyss.phaseTransitions[0]!.summon as { scaleRatioBp: number }).scaleRatioBp = 1;
      }).toThrow(TypeError);

      const afterRun = createRun(16201, { starterParty, content: CONTENT_PACK });
      expect(stateHash(afterRun)).toBe(baselineHash);
    });

    it('guards getBossArchetypeSpec & resolveBossArchetype against throwing toString(), Symbol, revoked Proxy, and non-string probes', () => {
      const hostileToString = {
        toString() {
          throw new Error('boom toString');
        },
      };
      const hostileToPrimitive = {
        [Symbol.toPrimitive]() {
          throw new Error('boom toPrimitive');
        },
      };
      const rev = makeRevokedProxy({});

      const badKeys: readonly unknown[] = [
        hostileToString,
        hostileToPrimitive,
        Symbol('boss_key'),
        rev,
        null,
        undefined,
        123,
        true,
        [],
        {},
        '__proto__',
        'constructor',
        'toString',
        'hasOwnProperty',
        'unknown_boss',
      ];
      for (const bad of badKeys) {
        expect(() => getBossArchetypeSpec(bad as unknown as BossArchetypeId)).not.toThrow();
        expect(getBossArchetypeSpec(bad as unknown as BossArchetypeId)).toBeUndefined();
      }

      expect(() =>
        resolveBossArchetype(
          hostileToPrimitive as unknown as number,
          hostileToString as unknown as string,
          Symbol('s') as unknown as string,
        ),
      ).not.toThrow();
      expect(
        resolveBossArchetype(rev as unknown as number, rev as unknown as string, rev as unknown as string),
      ).toBeUndefined();

      // Valid lookup remains exact
      expect(getBossArchetypeSpec('f3_abyss')?.archetypeId).toBe('f3_abyss');
      expect(resolveBossArchetype(3, 'enc_f3_boss_abyss', 'corrode_abyss')?.archetypeId).toBe(
        'f3_abyss',
      );
    });
  });

  describe('[R162-4a][P1] & [R162-8][P2] src/sim/battle/hostilityRelief.ts sparse 1e7 DoS & revoked Proxy hardening', () => {
    it('bounds serializeHostilityReliefByUid on sparse 1e7 enemies in < 15ms with 0 over-cap reads', () => {
      const livingZero = makeTestCreature({ uid: 'enemy_live', hp: 50, hostility: 0 });
      const deadEnemy = makeTestCreature({ uid: 'enemy_dead', hp: 0, hostility: 0 });
      const reliefMap = new Map<string, number>([
        ['enemy_live', 18],
        ['enemy_dead', 12],
        ['enemy_ghost', 9],
      ]);

      // 1. Raw sparse 1e7 array
      const rawSparse = new Array<CreatureInstance>(10_000_000);
      rawSparse[0] = livingZero;
      rawSparse[1] = deadEnemy;
      const t0 = performance.now();
      const resRaw = serializeHostilityReliefByUid(reliefMap, rawSparse);
      const elapsedRaw = performance.now() - t0;
      expect(elapsedRaw).toBeLessThan(15);
      expect(resRaw).toEqual({ enemy_live: 18 });

      // 2. Proxy-guarded sparse 1e7 array that throws on any read >= 64
      const guarded = makeGuardedSparseArray<CreatureInstance>(10_000_000, 64, {
        0: livingZero,
        1: deadEnemy,
      });
      const t1 = performance.now();
      const resGuarded = serializeHostilityReliefByUid(reliefMap, guarded.arr);
      const elapsedGuarded = performance.now() - t1;
      expect(elapsedGuarded).toBeLessThan(15);
      expect(guarded.getOverCapReads()).toBe(0);
      expect(resGuarded).toEqual({ enemy_live: 18 });
    });

    it('handles revoked Proxies, null, Symbol, and throwing getters across initHostilityReliefByUid, applyEnemyHostilityDelta, serializeHostilityReliefByUid, and compareCanonicalObjectKeys', () => {
      const revObj = makeRevokedProxy<Record<string, number>>({ enemy_1: 10 });
      const revArr = makeRevokedProxy<CreatureInstance[]>([]);
      const revEnemy = makeRevokedProxy(makeTestCreature());
      const revMap = makeRevokedProxy(new Map<string, number>([['enemy_1', 10]]));

      // initHostilityReliefByUid
      expect(() => initHostilityReliefByUid(revObj)).not.toThrow();
      expect(initHostilityReliefByUid(revObj).size).toBe(0);
      expect(initHostilityReliefByUid(null as unknown as Record<string, number>).size).toBe(0);
      expect(initHostilityReliefByUid(Symbol('s') as unknown as Record<string, number>).size).toBe(0);

      const throwingRecord: Record<string, number> = { good_uid: 15 };
      Object.defineProperty(throwingRecord, 'bad_uid', {
        enumerable: true,
        get() {
          throw new Error('boom getter');
        },
      });
      const hydrated = initHostilityReliefByUid(throwingRecord);
      expect(hydrated.get('good_uid')).toBe(15);
      expect(hydrated.has('bad_uid')).toBe(false);

      // applyEnemyHostilityDelta
      const relMap = new Map<string, number>();
      expect(() => applyEnemyHostilityDelta(revEnemy, -5, relMap)).not.toThrow();
      expect(applyEnemyHostilityDelta(revEnemy, -5, relMap)).toBe(revEnemy);

      const validEnemy = makeTestCreature({ uid: 'e1', hostility: 4 });
      expect(() => applyEnemyHostilityDelta(validEnemy, -10, revMap)).not.toThrow();
      expect(applyEnemyHostilityDelta(validEnemy, -10, revMap).hostility).toBe(0);

      expect(() =>
        applyEnemyHostilityDelta(validEnemy, Symbol('s') as unknown as number, relMap),
      ).not.toThrow();
      expect(() =>
        applyEnemyHostilityDelta(validEnemy, -5, relMap, Symbol('s') as unknown as number),
      ).not.toThrow();

      const throwingEnumEnemy = makeTestCreature({ uid: 'e_throw_enum', hostility: 10 });
      Object.defineProperty(throwingEnumEnemy, 'trap', {
        enumerable: true,
        get() {
          throw new Error('boom enum');
        },
      });
      expect(() => applyEnemyHostilityDelta(throwingEnumEnemy, -5, relMap)).not.toThrow();

      const throwingHostilityEnemy = makeTestCreature({ uid: 'e_throw_h' });
      Object.defineProperty(throwingHostilityEnemy, 'hostility', {
        enumerable: true,
        get() {
          throw new Error('boom hostility');
        },
      });
      expect(() => applyEnemyHostilityDelta(throwingHostilityEnemy, -5, relMap)).not.toThrow();

      // serializeHostilityReliefByUid
      const goodMap = new Map<string, number>([['e1', 7]]);
      expect(() => serializeHostilityReliefByUid(revMap)).not.toThrow();
      expect(serializeHostilityReliefByUid(revMap)).toBeUndefined();
      expect(() =>
        serializeHostilityReliefByUid(null as unknown as Map<string, number>),
      ).not.toThrow();
      expect(
        serializeHostilityReliefByUid(null as unknown as Map<string, number>),
      ).toBeUndefined();
      expect(() => serializeHostilityReliefByUid(goodMap, revArr)).not.toThrow();
      expect(serializeHostilityReliefByUid(goodMap, revArr)).toBeUndefined();
      expect(() =>
        serializeHostilityReliefByUid(goodMap, [
          revEnemy,
          makeTestCreature({ uid: 'e1', hp: 20, hostility: 0 }),
        ]),
      ).not.toThrow();
      expect(
        serializeHostilityReliefByUid(goodMap, [
          revEnemy,
          makeTestCreature({ uid: 'e1', hp: 20, hostility: 0 }),
        ]),
      ).toEqual({ e1: 7 });

      // compareCanonicalObjectKeys
      expect(() =>
        compareCanonicalObjectKeys(Symbol('a') as unknown as string, revObj as unknown as string),
      ).not.toThrow();
      expect(() =>
        compareCanonicalObjectKeys(null as unknown as string, '2'),
      ).not.toThrow();
    });

    it('preserves R90-2 ECMA-262 key ordering and R75-1 -0 hostility normalization', () => {
      const boundaryMap = new Map<string, number>([
        ['enemy_1', 1],
        ['4294967295', 2],
        ['!bang', 3],
        ['01', 4],
        ['10', 5],
        ['4294967294', 6],
        ['2', 7],
        ['0', 8],
      ]);
      const serialized = serializeHostilityReliefByUid(boundaryMap);
      expect(serialized).toBeDefined();
      expect(Object.keys(serialized!)).toEqual([
        '0',
        '2',
        '10',
        '4294967294',
        '!bang',
        '01',
        '4294967295',
        'enemy_1',
      ]);

      const negZeroEnemy = makeTestCreature({ uid: 'e_nz', hostility: -0 });
      expect(Object.is(negZeroEnemy.hostility, -0)).toBe(true);
      const relMap = new Map<string, number>();
      const afterNeg = applyEnemyHostilityDelta(negZeroEnemy, -6, relMap);
      expect(afterNeg.hostility).toBe(0);
      expect(Object.is(afterNeg.hostility, -0)).toBe(false);
      expect(relMap.get('e_nz')).toBe(6);

      const afterAbsorbed = applyEnemyHostilityDelta(negZeroEnemy, 3, relMap);
      expect(afterAbsorbed.hostility).toBe(0);
      expect(Object.is(afterAbsorbed.hostility, -0)).toBe(false);
      expect(relMap.get('e_nz')).toBe(3);
    });
  });

  describe('[R162-4b][P1] & [R162-8][P2] src/sim/battle/relics.ts sparse 5e6 DoS & boundary crash hardening', () => {
    it('bounds collectCreatureAffixOnHitOps on sparse 5e6 unit.affixes in < 15ms with 0 over-cap reads and preserves valid ops', () => {
      const m0 = makeTestCreature({ uid: 'ally_m0' });

      // 1. Raw sparse 5e6 affixes against live CONTENT_PACK (exact R162-4b repro!)
      const rawSparse = new Array<string>(5_000_000);
      const t0 = performance.now();
      const opsRaw = collectCreatureAffixOnHitOps({ ...m0, affixes: rawSparse }, CONTENT_PACK);
      const elapsedRaw = performance.now() - t0;
      expect(elapsedRaw).toBeLessThan(15);
      expect(opsRaw).toEqual([]);

      // 2. Proxy-guarded sparse 5e6 affixes with valid unscoped on_hit affix at index 0 (throws on index >= 64)
      const customOnHitAffix = {
        ...CONTENT_PACK.affixes[0]!,
        id: 'affix_r162_on_hit_corrode',
        effects: [
          {
            hook: 'on_hit' as const,
            op: {
              op: 'apply_status' as const,
              statusId: 'corrode',
              stacks: 1,
              duration: 2,
              target: 'enemy' as const,
            },
          },
        ],
      };
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        affixes: [customOnHitAffix, ...CONTENT_PACK.affixes],
      };
      const guarded = makeGuardedSparseArray<string>(5_000_000, 64, { 0: customOnHitAffix.id });
      const t1 = performance.now();
      const opsGuarded = collectCreatureAffixOnHitOps(
        { ...m0, affixes: guarded.arr },
        customPack,
      );
      const elapsedGuarded = performance.now() - t1;
      expect(elapsedGuarded).toBeLessThan(15);
      expect(guarded.getOverCapReads()).toBe(0);
      expect(opsGuarded).toEqual([
        { statusId: 'corrode', stacks: 1, duration: 2, target: 'enemy' },
      ]);

      // 3. Revoked Proxies & throwing getters on unit / content / triggeredOnceKeys
      const revUnit = makeRevokedProxy(m0);
      const revContent = makeRevokedProxy(customPack);
      const revAffixes = makeRevokedProxy<string[]>([customOnHitAffix.id]);
      const revSet = makeRevokedProxy(new Set<string>());

      expect(() => collectCreatureAffixOnHitOps(revUnit, customPack)).not.toThrow();
      expect(collectCreatureAffixOnHitOps(revUnit, customPack)).toEqual([]);
      expect(() => collectCreatureAffixOnHitOps(m0, revContent)).not.toThrow();
      expect(collectCreatureAffixOnHitOps(m0, revContent)).toEqual([]);
      expect(() =>
        collectCreatureAffixOnHitOps({ ...m0, affixes: revAffixes }, customPack),
      ).not.toThrow();
      expect(() =>
        collectCreatureAffixOnHitOps(
          { ...m0, uid: Symbol('u') as unknown as string, affixes: [customOnHitAffix.id] },
          customPack,
          revSet,
        ),
      ).not.toThrow();
    });

    it('guards consumeRelicStatusBonus against Symbol, null, revoked Proxy, and sparse entries', () => {
      const revObj = makeRevokedProxy<Record<string, unknown>>({});
      const revSet = makeRevokedProxy(new Set<string>(['once_1']));
      const sym = Symbol('s');

      expect(() =>
        consumeRelicStatusBonus(
          {} as Readonly<Record<string, number>>,
          undefined,
          sym as unknown as 'enemy',
          'corrode',
          undefined,
        ),
      ).not.toThrow();
      expect(() =>
        consumeRelicStatusBonus(
          {} as Readonly<Record<string, number>>,
          undefined,
          'enemy',
          sym as unknown as string,
          undefined,
        ),
      ).not.toThrow();
      expect(() =>
        (consumeRelicStatusBonus as unknown as (a: unknown) => number)(sym),
      ).not.toThrow();
      expect(
        consumeRelicStatusBonus(
          revObj as unknown as Readonly<Record<string, number>>,
          revObj as unknown as Readonly<
            Record<string, readonly { stacks: number; onceKey?: string }[]>
          >,
          'enemy',
          'corrode',
          revSet,
        ),
      ).toBe(0);
      expect(
        consumeRelicStatusBonus(
          null as unknown as Readonly<Record<string, number>>,
          null as unknown as Readonly<
            Record<string, readonly { stacks: number; onceKey?: string }[]>
          >,
          null as unknown as 'enemy',
          null as unknown as string,
          null as unknown as Set<string>,
        ),
      ).toBe(0);

      const sparseEntries = makeGuardedSparseArray<{ stacks: number; onceKey?: string }>(
        5_000_000,
        256,
        { 0: { stacks: 2, onceKey: 'k1' } },
      );
      const consumedSet = new Set<string>();
      const t0 = performance.now();
      const bonus = consumeRelicStatusBonus(
        undefined,
        { 'enemy:corrode': sparseEntries.arr },
        'enemy',
        'corrode',
        consumedSet,
      );
      expect(performance.now() - t0).toBeLessThan(15);
      expect(sparseEntries.getOverCapReads()).toBe(0);
      expect(bonus).toBe(2);
      expect(consumedSet.has('k1')).toBe(true);
    });

    it('guards markOnceKeysConsumed and serializeTriggeredOnceKeys against null, Symbol, revoked Proxy, and sparse arrays', () => {
      const revArr = makeRevokedProxy<unknown[]>([]);
      const revSet = makeRevokedProxy(new Set<string>(['once_1']));
      const sym = Symbol('s');

      const liveSet = new Set<string>();
      expect(() =>
        markOnceKeysConsumed(null as unknown as readonly string[], liveSet),
      ).not.toThrow();
      expect(() =>
        (markOnceKeysConsumed as unknown as (a: unknown) => void)(null),
      ).not.toThrow();
      expect(() =>
        markOnceKeysConsumed(['valid_key'], null as unknown as Set<string>),
      ).not.toThrow();
      expect(() =>
        markOnceKeysConsumed(revArr as unknown as readonly string[], liveSet),
      ).not.toThrow();
      expect(() => markOnceKeysConsumed(['valid_key'], revSet)).not.toThrow();
      expect(() =>
        markOnceKeysConsumed(
          [null, undefined, sym, '', '__proto__', 'good_once_key'] as unknown as readonly string[],
          liveSet,
        ),
      ).not.toThrow();
      expect(liveSet.has('good_once_key')).toBe(true);
      expect(liveSet.size).toBe(1);

      const sparseKeys = makeGuardedSparseArray<string>(5_000_000, 256, { 0: 'k_sparse' });
      const tKeys = performance.now();
      markOnceKeysConsumed(sparseKeys.arr, liveSet);
      expect(performance.now() - tKeys).toBeLessThan(15);
      expect(sparseKeys.getOverCapReads()).toBe(0);
      expect(liveSet.has('k_sparse')).toBe(true);

      expect(() =>
        serializeTriggeredOnceKeys(null as unknown as ReadonlySet<string>),
      ).not.toThrow();
      expect(serializeTriggeredOnceKeys(null as unknown as ReadonlySet<string>)).toBeUndefined();
      expect(serializeTriggeredOnceKeys(revSet)).toBeUndefined();
      expect(
        serializeTriggeredOnceKeys({ size: 5 } as unknown as ReadonlySet<string>),
      ).toBeUndefined();
      expect(serializeTriggeredOnceKeys(sym as unknown as ReadonlySet<string>)).toBeUndefined();
      expect(serializeTriggeredOnceKeys(new Set(['b_key', 'a_key']))).toEqual(['a_key', 'b_key']);
    });

    it('guards applyBattleStartRelicAndAffixHooks against revoked Proxy, null, and sparse 1e7/5e6 arrays', () => {
      const revObj = makeRevokedProxy<Record<string, unknown>>({});
      const revArr = makeRevokedProxy<unknown[]>([]);
      const revMap = makeRevokedProxy(new Map<string, number>([['e1', 5]]));
      const revContent = makeRevokedProxy(CONTENT_PACK);

      expect(() =>
        applyBattleStartRelicAndAffixHooks(
          revObj as unknown as Parameters<typeof applyBattleStartRelicAndAffixHooks>[0],
        ),
      ).not.toThrow();
      expect(
        applyBattleStartRelicAndAffixHooks(
          revObj as unknown as Parameters<typeof applyBattleStartRelicAndAffixHooks>[0],
        ),
      ).toEqual({
        party: { activeIndex: 0, maxSize: 3, members: [] },
        enemies: [],
      });

      const sparseMembers = makeGuardedSparseArray<CreatureInstance>(10_000_000, 64, {
        0: makeTestCreature({
          uid: 'p0',
          affixes: makeGuardedSparseArray<string>(5_000_000, 64).arr,
        }),
      });
      const sparseEnemies = makeGuardedSparseArray<CreatureInstance>(10_000_000, 64, {
        0: makeTestCreature({ uid: 'e0', hostility: 20 }),
      });
      const tStart = performance.now();
      expect(() =>
        applyBattleStartRelicAndAffixHooks({
          party: { activeIndex: 0, maxSize: 3, members: sparseMembers.arr },
          enemies: sparseEnemies.arr,
          relics: [
            {
              id: 'relic_soothe_chime',
              active: true,
              charges: 0,
              maxCharges: null,
              triggeredCount: 0,
            },
          ],
          events: [],
          content: CONTENT_PACK,
        }),
      ).not.toThrow();
      expect(performance.now() - tStart).toBeLessThan(15);
      expect(sparseMembers.getOverCapReads()).toBe(0);
      expect(sparseEnemies.getOverCapReads()).toBe(0);

      expect(() =>
        applyBattleStartRelicAndAffixHooks({
          party: revObj as unknown as PartyState,
          enemies: revArr as unknown as readonly CreatureInstance[],
          relics: revArr as unknown as readonly RelicInstance[],
          events: revArr as unknown as SimEvent[],
          content: revContent,
          hostilityReliefByUid: revMap,
        }),
      ).not.toThrow();
    });

    it('guards remaining relics.ts exports against revoked Proxy & sparse 5e6 affixes', () => {
      const revObj = makeRevokedProxy<Record<string, unknown>>({});
      const revArr = makeRevokedProxy<unknown[]>([]);
      const revContent = makeRevokedProxy(CONTENT_PACK);
      const revSet = makeRevokedProxy(new Set<string>());
      const sparseAffixes = makeGuardedSparseArray<string>(5_000_000, 64);

      expect(() =>
        computeRelicCombatProfile(
          revArr as unknown as readonly RelicInstance[],
          revObj as unknown as PartyState,
          revContent,
        ),
      ).not.toThrow();
      const tProf = performance.now();
      expect(() =>
        computeRelicCombatProfile(
          [],
          {
            activeIndex: 0,
            maxSize: 3,
            members: [makeTestCreature({ affixes: sparseAffixes.arr })],
          },
          CONTENT_PACK,
        ),
      ).not.toThrow();
      expect(performance.now() - tProf).toBeLessThan(15);
      expect(sparseAffixes.getOverCapReads()).toBe(0);

      const tMod = performance.now();
      expect(() =>
        resolveAttackerRelicModifiers(
          revArr as unknown as readonly RelicInstance[],
          makeTestCreature({ affixes: sparseAffixes.arr }),
          'wood',
          CONTENT_PACK,
          revSet,
        ),
      ).not.toThrow();
      expect(performance.now() - tMod).toBeLessThan(15);
      expect(sparseAffixes.getOverCapReads()).toBe(0);

      expect(() =>
        resolveAttackerRelicModifiers([], revObj as unknown as CreatureInstance, 'wood', revContent),
      ).not.toThrow();
      expect(() =>
        resolveLiveOffenseBpForOnceEntries(
          0,
          revArr as unknown as readonly { key: string; deltaBp: number }[],
          revSet,
        ),
      ).not.toThrow();
      expect(() =>
        applyPlayerOnHitRelicAndAffixHooks(
          revObj as unknown as Parameters<typeof applyPlayerOnHitRelicAndAffixHooks>[0],
        ),
      ).not.toThrow();
      expect(() =>
        computeFleeHostilityDelta(10, revArr as unknown as readonly RelicInstance[], revContent),
      ).not.toThrow();
      expect(() =>
        applyRelicPickupMaxHpMod(revObj as unknown as PartyState, 'relic_1', revContent),
      ).not.toThrow();
      expect(() => rollDeterministicAffixes(revContent, () => 1)).not.toThrow();
      expect(() =>
        applyActiveRelicMaxHpMods(100, revArr as unknown as readonly RelicInstance[], revContent),
      ).not.toThrow();
    });
  });
});
