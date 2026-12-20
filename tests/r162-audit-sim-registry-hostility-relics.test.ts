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

  describe('[R162 R2 Red-Team 54429c62] P1-1..P1-3 & P2-1..P2-3 hardening', () => {
    it('[P1-1] bounds applyPlayerOnHitRelicAndAffixHooks sparse arrays, non-iterable ops, throwing enemy.uid, and avoids TOCTOU event/onceKey leak on throwing attacker spread', () => {
      const attacker = makeTestCreature({ uid: 'p_att', hp: 40, maxHp: 100 });
      const enemy0 = makeTestCreature({ uid: 'e_0', hp: 50, maxHp: 50 });

      // 1. Sparse 1e7 partyMembers/enemies + sparse 5e6 hitTargetUids/onHitStatusOps
      const sparseParty = makeGuardedSparseArray<CreatureInstance>(10_000_000, 64, { 0: attacker });
      const sparseEnemies = makeGuardedSparseArray<CreatureInstance>(10_000_000, 64, { 0: enemy0 });
      const sparseHits = makeGuardedSparseArray<string>(5_000_000, 64, { 0: 'e_0' });
      const sparseOps = makeGuardedSparseArray<{
        readonly statusId: string;
        readonly stacks: number;
        readonly duration: number;
        readonly target: 'enemy' | 'self';
        readonly onceKey?: string;
      }>(5_000_000, 64, {
        0: { statusId: 'corrode', stacks: 1, duration: 2, target: 'enemy', onceKey: 'k_e0' },
      });

      const eventsSparse: SimEvent[] = [];
      const onceSparse = new Set<string>();
      const t0 = performance.now();
      const resSparse = applyPlayerOnHitRelicAndAffixHooks({
        partyMembers: sparseParty.arr,
        activeIndex: 0,
        enemies: sparseEnemies.arr,
        hitTargetUids: sparseHits.arr,
        attackerMod: {
          ...resolveAttackerRelicModifiers([], attacker, 'wood', CONTENT_PACK),
          onHitStatusOps: sparseOps.arr,
        },
        events: eventsSparse,
        triggeredOnceKeys: onceSparse,
      });
      expect(performance.now() - t0).toBeLessThan(15);
      expect(sparseParty.getOverCapReads()).toBe(0);
      expect(sparseEnemies.getOverCapReads()).toBe(0);
      expect(sparseHits.getOverCapReads()).toBe(0);
      expect(sparseOps.getOverCapReads()).toBe(0);
      expect(resSparse.enemies.length).toBeLessThanOrEqual(64);
      expect(onceSparse.has('k_e0')).toBe(true);
      expect(eventsSparse.some((e) => e.type === 'status_applied' && e.statusId === 'corrode')).toBe(true);

      // 2. Non-iterable onHitStatusOps & throwing enemy.uid
      const throwingUidEnemy = makeTestCreature({ uid: 'ignored', hp: 50, maxHp: 50 });
      Object.defineProperty(throwingUidEnemy, 'uid', {
        enumerable: true,
        get() {
          throw new Error('boom enemy.uid');
        },
      });
      expect(() =>
        applyPlayerOnHitRelicAndAffixHooks({
          partyMembers: [attacker],
          activeIndex: 0,
          enemies: [throwingUidEnemy, enemy0],
          hitTargetUids: ['e_0'],
          attackerMod: {
            ...resolveAttackerRelicModifiers([], attacker, 'wood', CONTENT_PACK),
            onHitStatusOps: { length: 1 } as unknown as readonly [],
          },
          events: [],
        }),
      ).not.toThrow();

      const eventsUid: SimEvent[] = [];
      expect(() =>
        applyPlayerOnHitRelicAndAffixHooks({
          partyMembers: [attacker],
          activeIndex: 0,
          enemies: [throwingUidEnemy, enemy0],
          hitTargetUids: ['e_0'],
          attackerMod: {
            ...resolveAttackerRelicModifiers([], attacker, 'wood', CONTENT_PACK),
            onHitStatusOps: [{ statusId: 'corrode', stacks: 1, duration: 2, target: 'enemy' }],
          },
          events: eventsUid,
        }),
      ).not.toThrow();
      expect(eventsUid.some((e) => e.type === 'status_applied' && e.targetUid === 'e_0')).toBe(true);

      // 3. Throwing attacker spread during heal & drain: zero phantom heal_resolved event, zero burned onceKey
      const trapAttacker = makeTestCreature({ uid: 'p_trap', hp: 40, maxHp: 100 });
      Object.defineProperty(trapAttacker, 'hostileTrap', {
        enumerable: true,
        get() {
          throw new Error('boom attacker spread');
        },
      });
      const eventsTrap: SimEvent[] = [];
      const onceTrap = new Set<string>();
      expect(() =>
        applyPlayerOnHitRelicAndAffixHooks({
          partyMembers: [trapAttacker],
          activeIndex: 0,
          enemies: [enemy0],
          hitTargetUids: ['e_0'],
          attackerMod: {
            ...resolveAttackerRelicModifiers([], attacker, 'wood', CONTENT_PACK),
            onHitHealBp: 1000,
            onHitDrainBp: 500,
            onHitHealOnceKeys: ['k_heal'],
            onHitDrainOnceKeys: ['k_drain'],
          },
          events: eventsTrap,
          triggeredOnceKeys: onceTrap,
        }),
      ).not.toThrow();
      expect(eventsTrap).toEqual([]);
      expect(onceTrap.has('k_heal')).toBe(false);
      expect(onceTrap.has('k_drain')).toBe(false);
    });

    it('[P1-2] snapshots and isolates throwing getters inside RelicDef.effects & downside across all 6 collectRelicEffects callers', () => {
      const baseRelic = CONTENT_PACK.relics[0]!;
      const hostileTrig1 = {
        get hook() {
          throw new Error('boom trig.hook');
        },
        op: { op: 'add_damage_bp', value: 1000 },
      };
      const hostileTrig2 = {
        hook: 'on_hit',
        op: {
          op: 'add_damage_bp',
          get value() {
            throw new Error('boom op.value');
          },
        },
      };
      const hostileTrig3 = {
        hook: 'on_battle_start',
        op: {
          get op() {
            throw new Error('boom op.op');
          },
        },
      };
      const hostileTrig4 = {
        hook: 'on_hit',
        triggerStatusId: 'corrode',
        op: {
          op: 'apply_status',
          statusId: 'corrode',
          stacks: 1,
          duration: 2,
          target: Symbol('sym_target'),
        },
      };
      const hostileDownside = {
        hook: 'on_floor_enter',
        op: {
          op: 'modify_max_hp_bp',
          get value() {
            throw new Error('boom downside value');
          },
        },
      };
      const validTrig = {
        hook: 'on_hit' as const,
        op: { op: 'add_damage_bp' as const, value: 1500 },
      };
      const hostileRelic = {
        ...baseRelic,
        id: 'relic_r162_hostile_effects',
        effects: [hostileTrig1, hostileTrig2, hostileTrig3, hostileTrig4, validTrig],
        downside: hostileDownside,
      } as unknown as ContentPack['relics'][number];
      const pack: ContentPack = { ...CONTENT_PACK, relics: [hostileRelic] };
      const activeRelics: readonly RelicInstance[] = [
        { id: hostileRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ];
      const unit = makeTestCreature({ uid: 'p1', hp: 50, maxHp: 80 });
      const party: PartyState = { activeIndex: 0, maxSize: 3, members: [unit] };

      expect(() => computeRelicCombatProfile(activeRelics, party, pack)).not.toThrow();
      expect(computeRelicCombatProfile(activeRelics, party, pack).offenseBp).toBe(11500);
      expect(() => resolveAttackerRelicModifiers(activeRelics, unit, 'wood', pack)).not.toThrow();
      expect(resolveAttackerRelicModifiers(activeRelics, unit, 'wood', pack).offenseBp).toBe(11500);
      expect(() => applyRelicPickupMaxHpMod(party, hostileRelic.id, pack)).not.toThrow();
      expect(() => applyActiveRelicMaxHpMods(100, activeRelics, pack)).not.toThrow();
      expect(() =>
        applyBattleStartRelicAndAffixHooks({
          party,
          enemies: [makeTestCreature({ uid: 'e1' })],
          relics: activeRelics,
          events: [],
          content: pack,
        }),
      ).not.toThrow();
      expect(() => computeFleeHostilityDelta(10, activeRelics, pack)).not.toThrow();
    });

    it('[P1-3] consumes onceKeys in consumeRelicStatusBonus only after loop completion and isolates per-entry throwing getters', () => {
      const order: string[] = [];
      const throwingEntry = {
        get stacks() {
          order.push('read_entry_1');
          throw new Error('boom entry stacks');
        },
      };
      const entry0 = {
        get stacks() {
          order.push('read_entry_0');
          return 2;
        },
        onceKey: 'k_first',
      };
      const entry2 = {
        get stacks() {
          order.push('read_entry_2');
          return 1;
        },
        onceKey: 'k_third',
      };
      const trackedSet = new Set<string>();
      const origAdd = trackedSet.add.bind(trackedSet);
      trackedSet.add = (k: string) => {
        order.push(`add_${k}`);
        return origAdd(k);
      };

      const bonus = consumeRelicStatusBonus(
        undefined,
        {
          'enemy:corrode': [entry0, throwingEntry, entry2] as unknown as readonly {
            stacks: number;
            onceKey?: string;
          }[],
        },
        'enemy',
        'corrode',
        trackedSet,
      );
      expect(bonus).toBe(3);
      expect(trackedSet.has('k_first')).toBe(true);
      expect(trackedSet.has('k_third')).toBe(true);
      // All entries read BEFORE any onceKey is committed!
      expect(order).toEqual([
        'read_entry_0',
        'read_entry_1',
        'read_entry_2',
        'add_k_first',
        'add_k_third',
      ]);
    });

    it('[P2-1] keeps applyEnemyHostilityDelta atomic: does not mutate reliefByUid when enemy spread throws', () => {
      const trapEnemy = makeTestCreature({ uid: 'e_atomic', hostility: 4 });
      Object.defineProperty(trapEnemy, 'hostileTrap', {
        enumerable: true,
        get() {
          throw new Error('boom enemy spread');
        },
      });

      // Negative delta: hostility 4 -> 0 spread throws -> reliefByUid MUST NOT gain excess credit
      const relNeg = new Map<string, number>();
      const afterNeg = applyEnemyHostilityDelta(trapEnemy, -10, relNeg);
      expect(afterNeg).toBe(trapEnemy);
      expect(relNeg.size).toBe(0);

      // Positive delta with pre-banked relief: hostility 4 + netGain 6 -> 10 spread throws -> relief MUST NOT be deleted
      const relPos = new Map<string, number>([['e_atomic', 4]]);
      const afterPos = applyEnemyHostilityDelta(trapEnemy, 10, relPos);
      expect(afterPos).toBe(trapEnemy);
      expect(relPos.get('e_atomic')).toBe(4);
    });

    it('[P2-2] emits zero phantom status/weakness events and burns zero onceKeys when setStatusStacks catches a throwing spread', () => {
      const makeTrapUnit = (uid: string): CreatureInstance => {
        const u = makeTestCreature({ uid, hp: 60, maxHp: 60, weakness: 0, statuses: [] });
        Object.defineProperty(u, 'hostileTrap', {
          enumerable: true,
          get() {
            throw new Error('boom status spread');
          },
        });
        return u;
      };

      const trapAttacker = makeTrapUnit('p_st_trap');
      const trapEnemy = makeTrapUnit('e_st_trap');

      // 1. applyPlayerOnHitRelicAndAffixHooks: both enemy and self ops fail spread -> 0 events, 0 onceKeys, 0 weaknessAttemptedUids
      const eventsOnHit: SimEvent[] = [];
      const onceOnHit = new Set<string>();
      const weakAttempted = new Set<string>();
      applyPlayerOnHitRelicAndAffixHooks({
        partyMembers: [trapAttacker],
        activeIndex: 0,
        enemies: [trapEnemy],
        hitTargetUids: ['e_st_trap'],
        attackerMod: {
          ...resolveAttackerRelicModifiers([], makeTestCreature(), 'wood', CONTENT_PACK),
          onHitStatusOps: [
            { statusId: 'corrode', stacks: 2, duration: 2, target: 'enemy', onceKey: 'k_e_corrode' },
            { statusId: 'weakness', stacks: 1, duration: 0, target: 'enemy', onceKey: 'k_e_weak' },
            { statusId: 'ember', stacks: 2, duration: 2, target: 'self', onceKey: 'k_s_ember' },
          ],
        },
        events: eventsOnHit,
        triggeredOnceKeys: onceOnHit,
        weaknessAttemptedUids: weakAttempted,
      });
      expect(eventsOnHit).toEqual([]);
      expect(onceOnHit.size).toBe(0);
      expect(weakAttempted.size).toBe(0);

      // 2. applyBattleStartRelicAndAffixHooks: self & enemy battle-start statuses fail spread -> 0 phantom events
      const baseRelic = CONTENT_PACK.relics[0]!;
      const statusStartRelic = {
        ...baseRelic,
        id: 'relic_r162_start_statuses',
        effects: [
          {
            hook: 'on_battle_start' as const,
            op: { op: 'apply_status' as const, statusId: 'corrode', stacks: 1, duration: 2, target: 'enemy' as const },
          },
          {
            hook: 'on_battle_start' as const,
            op: { op: 'apply_weakness' as const, stacks: 1, target: 'self' as const },
          },
        ],
      };
      const pack: ContentPack = { ...CONTENT_PACK, relics: [statusStartRelic] };
      const eventsStart: SimEvent[] = [];
      applyBattleStartRelicAndAffixHooks({
        party: { activeIndex: 0, maxSize: 3, members: [trapAttacker] },
        enemies: [trapEnemy],
        relics: [{ id: statusStartRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 }],
        events: eventsStart,
        content: pack,
      });
      expect(eventsStart).toEqual([]);
    });

    it('[P2-3] single-reads RelicInstance fields in collectActiveRelics and guards throwing/Symbol nextUint32 in rollDeterministicAffixes', () => {
      const targetId = CONTENT_PACK.relics[0]!.id;
      let idReads = 0;
      let chargeReads = 0;
      let maxChargeReads = 0;
      let trigReads = 0;
      const singleReadRelic = { active: true } as unknown as RelicInstance;
      Object.defineProperty(singleReadRelic, 'id', {
        enumerable: true,
        get() {
          idReads += 1;
          if (idReads > 1) throw new Error('TOCTOU double read id');
          return targetId;
        },
      });
      Object.defineProperty(singleReadRelic, 'charges', {
        enumerable: true,
        get() {
          chargeReads += 1;
          if (chargeReads > 1) throw new Error('TOCTOU double read charges');
          return 2;
        },
      });
      Object.defineProperty(singleReadRelic, 'maxCharges', {
        enumerable: true,
        get() {
          maxChargeReads += 1;
          if (maxChargeReads > 1) throw new Error('TOCTOU double read maxCharges');
          return 4;
        },
      });
      Object.defineProperty(singleReadRelic, 'triggeredCount', {
        enumerable: true,
        get() {
          trigReads += 1;
          if (trigReads > 1) throw new Error('TOCTOU double read triggeredCount');
          return 1;
        },
      });

      expect(() =>
        computeRelicCombatProfile([singleReadRelic], undefined, CONTENT_PACK),
      ).not.toThrow();
      expect(idReads).toBe(1);
      expect(chargeReads).toBe(1);
      expect(maxChargeReads).toBe(1);
      expect(trigReads).toBe(1);

      expect(() =>
        rollDeterministicAffixes(CONTENT_PACK, () => {
          throw new Error('boom rng');
        }),
      ).not.toThrow();
      expect(() =>
        rollDeterministicAffixes(CONTENT_PACK, () => Symbol('rng') as unknown as number),
      ).not.toThrow();
      expect(() =>
        rollDeterministicAffixes(CONTENT_PACK, () => Number.NaN),
      ).not.toThrow();
    });
  });
});
