import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { createDefaultMetaProgress } from '../src/save/progression';
import * as exploreSceneHelpers from '../src/scenes/exploreSceneHelpers';
import {
  ACTIVE_BACK_SNIPE_SKILL_IDS,
  DASH_ALTAR_SPENT,
  DASH_CORRODE_RING,
  DASH_EMPTY,
  DASH_ENCOUNTER_DISENGAGED,
  DASH_RETICLE_WIDE,
  DASH_SANCTUARY_SPENT,
  DASH_SEAL_SLOW,
  DASH_STAIRS_LOCKED,
  DASH_VAULT_OPENED,
  DASH_WARMUP,
  DIR_VECTOR,
  NON_ACTIVE_SKILL_IDS,
  ON_TURN_END_PRE_DMG_VULN_COUNT_BY_SKILL_ID,
  ON_TURN_END_SKILL_IDS,
  PIERCE_HIT_COUNT_BY_SKILL_ID,
  PLAYER_REJECTED_ACTION_REASONS,
  RELIC_DEF_BY_ID,
  SCRATCH_EXPLORE_CLICK_PARAMS,
  SCRATCH_EXPLORE_HOVER_PARAMS,
  SKILL_DEF_BY_ID,
  SKILL_DETONATE_HIGHLIGHT_META_BY_ID,
  SPECIES_NAME_BY_ID,
  UNSAFE_CODEX_KEYS,
  buildPreRunSettlementBaseline,
  projectFallbackBattleRewardOffer,
  resolveExploreLatestEventLine,
  safeSetLineDash,
} from '../src/scenes/exploreSceneHelpers';
import type { Direction, RunState } from '../src/sim/index';

const INTENTIONAL_MUTABLE_SCRATCH_EXPORTS = new Set<string>([
  'SCRATCH_EXPLORE_CLICK_PARAMS',
  'SCRATCH_EXPLORE_HOVER_PARAMS',
]);

describe('[R165-4b][P2] exploreSceneHelpers exported singletons runtime immutability', () => {
  const EXPORTED_MAPS: ReadonlyArray<readonly [string, ReadonlyMap<string, unknown>, boolean]> = [
    ['SKILL_DEF_BY_ID', SKILL_DEF_BY_ID, true],
    ['SKILL_DETONATE_HIGHLIGHT_META_BY_ID', SKILL_DETONATE_HIGHLIGHT_META_BY_ID, true],
    ['ON_TURN_END_PRE_DMG_VULN_COUNT_BY_SKILL_ID', ON_TURN_END_PRE_DMG_VULN_COUNT_BY_SKILL_ID, false],
    ['PIERCE_HIT_COUNT_BY_SKILL_ID', PIERCE_HIT_COUNT_BY_SKILL_ID, true],
    ['RELIC_DEF_BY_ID', RELIC_DEF_BY_ID, true],
    ['SPECIES_NAME_BY_ID', SPECIES_NAME_BY_ID, true],
  ];

  const EXPORTED_SETS: ReadonlyArray<readonly [string, ReadonlySet<string>]> = [
    ['ACTIVE_BACK_SNIPE_SKILL_IDS', ACTIVE_BACK_SNIPE_SKILL_IDS],
    ['ON_TURN_END_SKILL_IDS', ON_TURN_END_SKILL_IDS],
    ['NON_ACTIVE_SKILL_IDS', NON_ACTIVE_SKILL_IDS],
    ['PLAYER_REJECTED_ACTION_REASONS', PLAYER_REJECTED_ACTION_REASONS],
    ['UNSAFE_CODEX_KEYS', UNSAFE_CODEX_KEYS],
  ];

  const EXPORTED_DASH_ARRAYS: ReadonlyArray<readonly [string, readonly number[], readonly number[]]> = [
    ['DASH_CORRODE_RING', DASH_CORRODE_RING, [7, 5]],
    ['DASH_SEAL_SLOW', DASH_SEAL_SLOW, [4, 4]],
    ['DASH_RETICLE_WIDE', DASH_RETICLE_WIDE, [6, 4]],
    ['DASH_STAIRS_LOCKED', DASH_STAIRS_LOCKED, [5, 3]],
    ['DASH_SANCTUARY_SPENT', DASH_SANCTUARY_SPENT, [4, 3]],
    ['DASH_VAULT_OPENED', DASH_VAULT_OPENED, [3, 3]],
    ['DASH_ALTAR_SPENT', DASH_ALTAR_SPENT, [4, 3]],
    ['DASH_ENCOUNTER_DISENGAGED', DASH_ENCOUNTER_DISENGAGED, [4, 3]],
    ['DASH_WARMUP', DASH_WARMUP, [5, 4]],
    ['DASH_EMPTY', DASH_EMPTY, []],
  ];

  it('freezes all 6 exported ReadonlyMaps, rejects .set/.delete/.clear/.getOrInsert/.getOrInsertComputed and Map.prototype.* attacks', () => {
    const mapProtoExt = Map.prototype as unknown as {
      getOrInsert?: (this: Map<unknown, unknown>, k: unknown, v: unknown) => unknown;
      getOrInsertComputed?: (this: Map<unknown, unknown>, k: unknown, cb: (k: unknown) => unknown) => unknown;
    };

    for (const [name, mapObj, requireNonEmpty] of EXPORTED_MAPS) {
      const baseline = [...mapObj.entries()];
      if (requireNonEmpty) {
        expect(baseline.length, `${name} baseline must be non-empty`).toBeGreaterThan(0);
      }
      expect(mapObj instanceof Map, `${name} instanceof Map`).toBe(true);
      expect(Object.prototype.toString.call(mapObj), `${name} toStringTag`).toBe('[object Map]');
      expect(Object.isFrozen(mapObj), `${name} must be frozen`).toBe(true);

      const sizeDesc = Object.getOwnPropertyDescriptor(mapObj, 'size');
      expect(sizeDesc?.configurable, `${name}.size must be non-configurable`).toBe(false);
      expect(sizeDesc?.enumerable, `${name}.size must be non-enumerable`).toBe(false);
      for (const propName of ['get', 'set', 'delete', 'clear', 'getOrInsert', 'getOrInsertComputed'] as const) {
        const desc = Object.getOwnPropertyDescriptor(mapObj, propName);
        expect(desc?.writable, `${name}.${propName} must be non-writable`).toBe(false);
        expect(desc?.configurable, `${name}.${propName} must be non-configurable`).toBe(false);
      }

      const sampleKey = baseline[0]?.[0] ?? '__missing_key__';
      const sampleVal = baseline[0]?.[1] ?? 1;
      const mutable = mapObj as Map<string, unknown> & {
        getOrInsert: (k: string, v: unknown) => unknown;
        getOrInsertComputed: (k: string, cb: (k: string) => unknown) => unknown;
      };

      expect(() => mutable.set('__evil_key__', sampleVal), `${name}.set must throw`).toThrow(TypeError);
      expect(() => mutable.delete(sampleKey), `${name}.delete must throw`).toThrow(TypeError);
      expect(() => mutable.clear(), `${name}.clear must throw`).toThrow(TypeError);
      expect(() => mutable.getOrInsert('__evil_key__', sampleVal), `${name}.getOrInsert must throw`).toThrow(
        TypeError,
      );
      let computedInvoked = false;
      expect(
        () =>
          mutable.getOrInsertComputed('__evil_key__', () => {
            computedInvoked = true;
            return sampleVal;
          }),
        `${name}.getOrInsertComputed must throw`,
      ).toThrow(TypeError);
      expect(computedInvoked, `${name}.getOrInsertComputed must reject before invoking callback`).toBe(false);

      expect(() => {
        (mapObj as unknown as Record<string, unknown>)['get'] = () => undefined;
      }, `${name} own-property overwrite must throw`).toThrow(TypeError);
      expect(() => {
        (mapObj as unknown as Record<string, unknown>)['__injected__'] = 1;
      }, `${name} own-property addition must throw`).toThrow(TypeError);

      // Slotless prototype-level attacks MUST throw TypeError and leave backing 100% intact
      expect(() => Map.prototype.clear.call(mapObj), `${name} rejects Map.prototype.clear.call`).toThrow(
        TypeError,
      );
      expect(
        () => Map.prototype.set.call(mapObj, '__proto_injected__', 'poison'),
        `${name} rejects Map.prototype.set.call`,
      ).toThrow(TypeError);
      expect(
        () => Map.prototype.delete.call(mapObj, sampleKey),
        `${name} rejects Map.prototype.delete.call`,
      ).toThrow(TypeError);
      if (typeof mapProtoExt.getOrInsert === 'function') {
        expect(
          () => mapProtoExt.getOrInsert!.call(mapObj as unknown as Map<unknown, unknown>, '__proto_injected__', 'poison'),
          `${name} rejects Map.prototype.getOrInsert.call`,
        ).toThrow(TypeError);
      }
      if (typeof mapProtoExt.getOrInsertComputed === 'function') {
        expect(
          () =>
            mapProtoExt.getOrInsertComputed!.call(
              mapObj as unknown as Map<unknown, unknown>,
              '__proto_injected__',
              () => 'poison',
            ),
          `${name} rejects Map.prototype.getOrInsertComputed.call`,
        ).toThrow(TypeError);
      }

      expect(mapObj.size, `${name}.size intact after rejected prototype attacks`).toBe(baseline.length);
      if (baseline.length > 0) {
        expect(mapObj.has(sampleKey), `${name}.has intact`).toBe(true);
        expect(mapObj.get(sampleKey), `${name}.get intact`).toBe(sampleVal);
      }
      expect(mapObj.has('__evil_key__'), `${name} has no __evil_key__`).toBe(false);
      expect(mapObj.has('__proto_injected__'), `${name} has no __proto_injected__`).toBe(false);
      expect(mapObj.get('__proto_injected__'), `${name}.get ignores rejected set`).toBeUndefined();
      expect([...mapObj], `${name} iteration intact`).toEqual(baseline);
      expect([...mapObj.keys()], `${name}.keys() intact`).toEqual(baseline.map(([k]) => k));
      expect([...mapObj.values()], `${name}.values() intact`).toEqual(baseline.map(([, v]) => v));
      expect([...mapObj.entries()], `${name}.entries() intact`).toEqual(baseline);

      // forEach passes exposed frozen Map (never private backing) and preserves thisArg
      const thisMarker = { tag: name };
      const collected: Array<[string, unknown]> = [];
      mapObj.forEach(function (this: unknown, v, k, self) {
        expect(this).toBe(thisMarker);
        expect(self).toBe(mapObj);
        if (collected.length === 0) {
          expect(() => (self as Map<string, unknown>).clear()).toThrow(TypeError);
        }
        collected.push([k, v]);
      }, thisMarker);
      expect(collected).toEqual(baseline);
    }
  });

  it('deep-freezes all object values stored inside SKILL_DETONATE_HIGHLIGHT_META_BY_ID, SKILL_DEF_BY_ID, and RELIC_DEF_BY_ID', () => {
    let checkedOffensiveDetonate = 0;
    let checkedDetonateConsume = 0;

    for (const [skillId, meta] of SKILL_DETONATE_HIGHLIGHT_META_BY_ID) {
      expect(Object.isFrozen(meta), `meta for ${skillId} must be frozen`).toBe(true);
      if (meta.offensiveDetonate !== null) {
        checkedOffensiveDetonate += 1;
        expect(
          Object.isFrozen(meta.offensiveDetonate),
          `offensiveDetonate for ${skillId} must be frozen`,
        ).toBe(true);
      }
      if (meta.detonateConsume !== null) {
        checkedDetonateConsume += 1;
        expect(
          Object.isFrozen(meta.detonateConsume),
          `detonateConsume for ${skillId} must be frozen`,
        ).toBe(true);
      }
    }
    expect(checkedOffensiveDetonate).toBeGreaterThan(0);
    expect(checkedDetonateConsume).toBeGreaterThan(0);

    const detEntry = [...SKILL_DETONATE_HIGHLIGHT_META_BY_ID.entries()].find(
      ([, m]) => m.offensiveDetonate !== null && m.detonateConsume !== null,
    );
    expect(detEntry).toBeDefined();
    if (detEntry !== undefined) {
      const [, meta] = detEntry;
      const origAoe = meta.isAoe;
      const origConsumeAll = meta.offensiveDetonate!.consumeAll;
      const origOffensive = meta.detonateConsume!.isOffensive;
      try {
        expect(() => {
          (meta as { isAoe: boolean }).isAoe = !origAoe;
        }).toThrow(TypeError);
        expect(() => {
          (meta.offensiveDetonate as { consumeAll: boolean }).consumeAll = !origConsumeAll;
        }).toThrow(TypeError);
        expect(() => {
          (meta.detonateConsume as { isOffensive: boolean }).isOffensive = !origOffensive;
        }).toThrow(TypeError);
      } finally {
        if (!Object.isFrozen(meta)) {
          (meta as { isAoe: boolean }).isAoe = origAoe;
        }
        if (!Object.isFrozen(meta.offensiveDetonate!)) {
          (meta.offensiveDetonate as { consumeAll: boolean }).consumeAll = origConsumeAll;
        }
        if (!Object.isFrozen(meta.detonateConsume!)) {
          (meta.detonateConsume as { isOffensive: boolean }).isOffensive = origOffensive;
        }
      }
    }

    const firstSkill = SKILL_DEF_BY_ID.get(CONTENT_PACK.skills[0]!.id)!;
    expect(Object.isFrozen(firstSkill)).toBe(true);
    expect(() => {
      (firstSkill as { name: string }).name = 'hacked';
    }).toThrow(TypeError);

    const firstRelic = RELIC_DEF_BY_ID.get(CONTENT_PACK.relics[0]!.id)!;
    expect(Object.isFrozen(firstRelic)).toBe(true);
    expect(() => {
      (firstRelic as { name: string }).name = 'hacked';
    }).toThrow(TypeError);
  });

  it('freezes all 5 exported ReadonlySets, rejects .add/.delete/.clear & Set.prototype.* attacks, and keeps ES2025 Set algebra intact', () => {
    type SetWithAlgebra = ReadonlySet<string> & {
      union?: (other: ReadonlySet<string>) => Set<string>;
      intersection?: (other: ReadonlySet<string>) => Set<string>;
      difference?: (other: ReadonlySet<string>) => Set<string>;
      symmetricDifference?: (other: ReadonlySet<string>) => Set<string>;
      isSubsetOf?: (other: ReadonlySet<string>) => boolean;
      isSupersetOf?: (other: ReadonlySet<string>) => boolean;
      isDisjointFrom?: (other: ReadonlySet<string>) => boolean;
    };

    const assertSetAlgebraIntact = (
      name: string,
      setObj: SetWithAlgebra,
      baseline: readonly string[],
      firstItem: string,
    ): void => {
      const other = new Set<string>([firstItem, '__r165_extra__']);
      const disjoint = new Set<string>(['__r165_disjoint__']);
      const superset = new Set<string>([...baseline, '__r165_super__']);
      const subset = new Set<string>([firstItem]);

      const setProtoUnion = (Set.prototype as unknown as SetWithAlgebra).union;
      if (typeof setProtoUnion === 'function') {
        expect(
          () => setProtoUnion.call(setObj, other),
          `${name} rejects direct Set.prototype.union.call (slotless)`,
        ).toThrow(TypeError);

        const unionRes = setObj.union!(other);
        expect([...unionRes], `${name}.union intact`).toEqual([...baseline, '__r165_extra__']);
        // Mutating fresh algebra result must never mutate backing
        unionRes.clear();
        expect(setObj.size, `${name} unaffected by clearing union result`).toBe(baseline.length);

        const interRes = setObj.intersection!(other);
        expect([...interRes], `${name}.intersection intact`).toEqual([firstItem]);

        const diffRes = setObj.difference!(other);
        expect([...diffRes], `${name}.difference intact`).toEqual(baseline.slice(1));

        const symRes = setObj.symmetricDifference!(other);
        expect([...symRes], `${name}.symmetricDifference intact`).toEqual([
          ...baseline.slice(1),
          '__r165_extra__',
        ]);

        expect(setObj.isSubsetOf!(superset), `${name}.isSubsetOf(superset)`).toBe(true);
        expect(setObj.isSubsetOf!(disjoint), `${name}.isSubsetOf(disjoint)`).toBe(false);
        expect(setObj.isSupersetOf!(subset), `${name}.isSupersetOf(subset)`).toBe(true);
        expect(setObj.isSupersetOf!(superset), `${name}.isSupersetOf(superset)`).toBe(false);
        expect(setObj.isDisjointFrom!(disjoint), `${name}.isDisjointFrom(disjoint)`).toBe(true);
        expect(setObj.isDisjointFrom!(other), `${name}.isDisjointFrom(other)`).toBe(false);

        // Frozen ReadonlySet works as both receiver and `other` SetRecord argument
        expect(setObj.isSubsetOf!(setObj), `${name}.isSubsetOf(self)`).toBe(true);
        expect(setObj.isSupersetOf!(setObj), `${name}.isSupersetOf(self)`).toBe(true);
        expect(
          [...(other as unknown as SetWithAlgebra).intersection!(setObj)],
          `native.intersection(${name})`,
        ).toEqual([firstItem]);
      }
    };

    for (const [name, setObj] of EXPORTED_SETS) {
      const baseline = [...setObj];
      expect(baseline.length, `${name} baseline must be non-empty`).toBeGreaterThan(0);
      expect(setObj instanceof Set, `${name} instanceof Set`).toBe(true);
      expect(Object.prototype.toString.call(setObj), `${name} toStringTag`).toBe('[object Set]');
      expect(Object.isFrozen(setObj), `${name} must be frozen`).toBe(true);

      const sizeDesc = Object.getOwnPropertyDescriptor(setObj, 'size');
      expect(sizeDesc?.configurable, `${name}.size must be non-configurable`).toBe(false);
      expect(sizeDesc?.enumerable, `${name}.size must be non-enumerable`).toBe(false);
      for (const propName of ['has', 'add', 'delete', 'clear'] as const) {
        const desc = Object.getOwnPropertyDescriptor(setObj, propName);
        expect(desc?.writable, `${name}.${propName} must be non-writable`).toBe(false);
        expect(desc?.configurable, `${name}.${propName} must be non-configurable`).toBe(false);
      }
      for (const algebraName of [
        'union',
        'intersection',
        'difference',
        'symmetricDifference',
        'isSubsetOf',
        'isSupersetOf',
        'isDisjointFrom',
      ] as const) {
        if (typeof (Set.prototype as unknown as Record<string, unknown>)[algebraName] === 'function') {
          const desc = Object.getOwnPropertyDescriptor(setObj, algebraName);
          expect(desc?.writable, `${name}.${algebraName} must be non-writable`).toBe(false);
          expect(desc?.configurable, `${name}.${algebraName} must be non-configurable`).toBe(false);
        }
      }

      const firstItem = baseline[0]!;
      const mutable = setObj as Set<string>;

      // Direct ES2025 Set algebra works before prototype attacks
      assertSetAlgebraIntact(name, setObj as SetWithAlgebra, baseline, firstItem);

      expect(() => mutable.add('__evil_item__'), `${name}.add must throw`).toThrow(TypeError);
      expect(() => mutable.delete(firstItem), `${name}.delete must throw`).toThrow(TypeError);
      expect(() => mutable.clear(), `${name}.clear must throw`).toThrow(TypeError);
      expect(() => {
        (setObj as unknown as Record<string, unknown>)['has'] = () => false;
      }, `${name} own-property overwrite must throw`).toThrow(TypeError);
      expect(() => {
        (setObj as unknown as Record<string, unknown>)['__injected__'] = 1;
      }, `${name} own-property addition must throw`).toThrow(TypeError);

      // Slotless prototype-level attacks MUST throw TypeError and leave backing & algebra 100% intact
      expect(() => Set.prototype.clear.call(setObj), `${name} rejects Set.prototype.clear.call`).toThrow(
        TypeError,
      );
      expect(
        () => Set.prototype.add.call(setObj, '__proto_injected__'),
        `${name} rejects Set.prototype.add.call`,
      ).toThrow(TypeError);
      expect(
        () => Set.prototype.delete.call(setObj, firstItem),
        `${name} rejects Set.prototype.delete.call`,
      ).toThrow(TypeError);

      expect(setObj.size, `${name}.size intact after rejected prototype attacks`).toBe(baseline.length);
      expect(setObj.has(firstItem), `${name}.has intact`).toBe(true);
      expect(setObj.has('__evil_item__'), `${name} has no __evil_item__`).toBe(false);
      expect(setObj.has('__proto_injected__'), `${name} has no __proto_injected__`).toBe(false);
      expect([...setObj], `${name} iteration intact`).toEqual(baseline);
      expect([...setObj.keys()], `${name}.keys() intact`).toEqual(baseline);
      expect([...setObj.values()], `${name}.values() intact`).toEqual(baseline);
      expect([...setObj.entries()], `${name}.entries() intact`).toEqual(baseline.map((v) => [v, v]));

      // Direct ES2025 Set algebra remains 100% intact after rejected prototype attacks
      assertSetAlgebraIntact(name, setObj as SetWithAlgebra, baseline, firstItem);

      // forEach passes exposed frozen Set (never private backing) and preserves thisArg
      const thisMarker = { tag: name };
      const collected: string[] = [];
      setObj.forEach(function (this: unknown, v, v2, self) {
        expect(this).toBe(thisMarker);
        expect(v2).toBe(v);
        expect(self).toBe(setObj);
        if (collected.length === 0) {
          expect(() => (self as Set<string>).clear()).toThrow(TypeError);
        }
        collected.push(v);
      }, thisMarker);
      expect(collected).toEqual(baseline);
    }
  });

  it('deep-freezes DIR_VECTOR including every nested { dx, dy } entry', () => {
    expect(Object.isFrozen(DIR_VECTOR)).toBe(true);
    const expected: Record<Direction, { dx: number; dy: number }> = {
      up: { dx: 0, dy: -1 },
      down: { dx: 0, dy: 1 },
      left: { dx: -1, dy: 0 },
      right: { dx: 1, dy: 0 },
    };

    try {
      expect(() => {
        (DIR_VECTOR as unknown as Record<string, unknown>)['up'] = { dx: 9, dy: 9 };
      }).toThrow(TypeError);
      expect(() => {
        (DIR_VECTOR as unknown as Record<string, unknown>)['diag'] = { dx: 1, dy: 1 };
      }).toThrow(TypeError);

      for (const dir of ['up', 'down', 'left', 'right'] as const) {
        const vec = DIR_VECTOR[dir];
        expect(Object.isFrozen(vec), `DIR_VECTOR.${dir} must be frozen`).toBe(true);
        expect(vec).toEqual(expected[dir]);
        expect(() => {
          (vec as { dx: number }).dx = 999;
        }, `DIR_VECTOR.${dir}.dx write must throw`).toThrow(TypeError);
        expect(() => {
          (vec as { dy: number }).dy = 999;
        }, `DIR_VECTOR.${dir}.dy write must throw`).toThrow(TypeError);
        expect(vec).toEqual(expected[dir]);
      }
    } finally {
      for (const dir of ['up', 'down', 'left', 'right'] as const) {
        if (!Object.isFrozen(DIR_VECTOR[dir])) {
          (DIR_VECTOR[dir] as { dx: number; dy: number }).dx = expected[dir].dx;
          (DIR_VECTOR[dir] as { dx: number; dy: number }).dy = expected[dir].dy;
        }
      }
    }
  });

  it('freezes all 10 exported DASH_* arrays and remains compatible with safeSetLineDash', () => {
    const recordedCalls: Array<readonly number[]> = [];
    const mockCtx = {
      setLineDash(segments: number[]) {
        recordedCalls.push([...segments]);
      },
    } as unknown as CanvasRenderingContext2D;

    for (const [name, dashArr, expected] of EXPORTED_DASH_ARRAYS) {
      expect(Object.isFrozen(dashArr), `${name} must be frozen`).toBe(true);
      expect([...dashArr]).toEqual(expected);

      try {
        expect(() => {
          (dashArr as number[]).push(999);
        }, `${name}.push must throw`).toThrow(TypeError);
        expect(() => {
          (dashArr as number[])[0] = 999;
        }, `${name}[0] = 999 must throw`).toThrow(TypeError);
        if (expected.length > 0) {
          expect(() => {
            (dashArr as number[]).pop();
          }, `${name}.pop must throw`).toThrow(TypeError);
        }
        expect([...dashArr]).toEqual(expected);

        safeSetLineDash(mockCtx, dashArr);
      } finally {
        if (!Object.isFrozen(dashArr)) {
          (dashArr as number[]).length = 0;
          (dashArr as number[]).push(...expected);
        }
      }
    }

    expect(recordedCalls).toEqual(EXPORTED_DASH_ARRAYS.map(([, , expected]) => [...expected]));
  });

  it('keeps internal exploreSceneHelpers consumers intact after rejected Map/Set prototype clear attacks', () => {
    const firstRelic = CONTENT_PACK.relics[0]!;
    const firstSpecies = CONTENT_PACK.species[0]!;

    expect(() => Map.prototype.clear.call(RELIC_DEF_BY_ID)).toThrow(TypeError);
    expect(() => Map.prototype.clear.call(SPECIES_NAME_BY_ID)).toThrow(TypeError);
    expect(() => Set.prototype.clear.call(UNSAFE_CODEX_KEYS)).toThrow(TypeError);

    // 1. projectFallbackBattleRewardOffer still resolves real relic metadata from RELIC_DEF_BY_ID
    const offer = projectFallbackBattleRewardOffer({
      phase: 'explore',
      battleRewardMode: true,
      pendingBattleReward: {
        encounterId: 'enc_r165',
        source: 'elite',
        relicIds: [firstRelic.id],
      },
    } as unknown as RunState);
    expect(offer).not.toBeNull();
    expect(offer!.options[0]!.name).toBe(firstRelic.name);
    expect(offer!.options[0]!.upside).toBe(firstRelic.upsideSummary);

    // 2. resolveExploreLatestEventLine still resolves real species name from SPECIES_NAME_BY_ID
    const line = resolveExploreLatestEventLine(
      {
        phase: 'explore',
        battle: null,
        tick: 7,
        lastEvents: [
          {
            type: 'pact_resolved',
            tick: 7,
            speciesId: firstSpecies.id,
            succeeded: true,
            chanceBp: 7500,
          },
          { type: 'phase_changed', tick: 7, from: 'battle', to: 'explore' },
        ],
      } as unknown as RunState,
      '护盾碎裂',
    );
    expect(typeof line).toBe('string');
    expect(line).toContain(firstSpecies.name);

    // 3. buildPreRunSettlementBaseline still filters __proto__/constructor/prototype via UNSAFE_CODEX_KEYS
    const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
    const poisonedEntries: Record<string, (typeof baseMeta.codex.entries)[string]> = Object.create(null);
    poisonedEntries[firstSpecies.id] = {
      speciesId: firstSpecies.id,
      seenCount: 1,
      pactedCount: 1,
      discoveredAffixes: [],
    };
    poisonedEntries['__proto__'] = {
      speciesId: '__proto__',
      seenCount: 1,
      pactedCount: 1,
      discoveredAffixes: [],
    };
    poisonedEntries['constructor'] = {
      speciesId: 'constructor',
      seenCount: 1,
      pactedCount: 1,
      discoveredAffixes: [],
    };
    poisonedEntries['prototype'] = {
      speciesId: 'prototype',
      seenCount: 1,
      pactedCount: 1,
      discoveredAffixes: [],
    };

    const metaWithPoison = {
      ...baseMeta,
      codex: {
        ...baseMeta.codex,
        entries: poisonedEntries,
        pactedSpeciesCount: 1,
      },
    };
    const terminalState = {
      floor: 1,
      relics: [],
      codex: metaWithPoison.codex,
      stats: {
        newlyPactedSpeciesIds: [firstSpecies.id, '__proto__', 'constructor', 'prototype'],
        maxFloorReached: 1,
      },
    } as unknown as RunState;

    const baseline = buildPreRunSettlementBaseline(metaWithPoison, terminalState);
    expect(baseline).not.toBeNull();
    expect(Object.prototype.hasOwnProperty.call(baseline!.codex.entries, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(baseline!.codex.entries, 'constructor')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(baseline!.codex.entries, 'prototype')).toBe(false);
    expect(baseline!.codex.entries[firstSpecies.id]?.pactedCount).toBe(0);
  });

  it('freezes every non-primitive export in exploreSceneHelpers except explicit mutable scratch structs', () => {
    const unfrozenExports: string[] = [];
    for (const [exportName, exportVal] of Object.entries(exploreSceneHelpers)) {
      if (INTENTIONAL_MUTABLE_SCRATCH_EXPORTS.has(exportName)) {
        continue;
      }
      if (exportVal !== null && typeof exportVal === 'object' && !Object.isFrozen(exportVal)) {
        unfrozenExports.push(exportName);
      }
    }
    expect(unfrozenExports).toEqual([]);

    // Confirm intentional scratch structs remain mutable for ExploreScene zero-GC hot paths
    expect(Object.isFrozen(SCRATCH_EXPLORE_CLICK_PARAMS)).toBe(false);
    expect(Object.isFrozen(SCRATCH_EXPLORE_HOVER_PARAMS)).toBe(false);
  });

  it('maintains zero forbidden terms, zero stray star symbols, and zero globalThis/window leaks', () => {
    const globalsBefore = new Set(Object.getOwnPropertyNames(globalThis));

    // Exercise reads across singletons
    expect(SKILL_DEF_BY_ID.size).toBe(CONTENT_PACK.skills.length);
    expect(RELIC_DEF_BY_ID.size).toBe(CONTENT_PACK.relics.length);
    expect(SPECIES_NAME_BY_ID.size).toBe(CONTENT_PACK.species.length);
    expect(UNSAFE_CODEX_KEYS.has('__proto__')).toBe(true);
    expect(PLAYER_REJECTED_ACTION_REASONS.has('insufficient_charge')).toBe(true);
    expect(DIR_VECTOR.up.dy).toBe(-1);

    const globalsAfter = Object.getOwnPropertyNames(globalThis);
    const leakedGlobals = globalsAfter.filter((key) => !globalsBefore.has(key));
    expect(leakedGlobals).toEqual([]);

    const repoRoot = path.resolve(import.meta.dirname, '..');
    const files = [
      'src/scenes/exploreSceneHelpers.ts',
      'tests/r165-audit-scene-helpers-immutable-singletons.test.ts',
    ];
    for (const rel of files) {
      const content = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      expect(findForbiddenTerm(content), `Forbidden term in ${rel}`).toBeNull();
      expect(content.includes('\u2605'), `Stray star symbol in ${rel}`).toBe(false);
    }
  });
});
