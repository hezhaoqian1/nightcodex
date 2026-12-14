import { describe, expect, it } from 'vitest';
import {
  advancePatrolLanterns,
  getPatrolLanternPosition,
  type PatrolLanternNode,
} from '../src/sim/dungeon/index';

function makeValidLantern(
  id = 'lantern_good',
  routeIndex = 0,
): PatrolLanternNode {
  return {
    id,
    route: [
      { x: 1, y: 1 },
      { x: 2, y: 1 },
      { x: 3, y: 1 },
    ],
    routeIndex,
    lightRadius: 3,
  };
}

function makeThrowingLengthArray<T>(items: readonly T[]): readonly T[] {
  return new Proxy(items.slice(), {
    get(target, prop, receiver) {
      if (prop === 'length') {
        throw new Error('hostile route.length');
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

function makeSparseOverCapRoute(length: number): {
  readonly proxy: readonly { readonly x: number; readonly y: number }[];
  readonly getIdxReads: () => number;
} {
  let idxReads = 0;
  const sparse = new Array<{ readonly x: number; readonly y: number }>(length);
  const proxy = new Proxy(sparse, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && /^(0|[1-9]\d*)$/.test(prop)) {
        idxReads += 1;
        throw new Error(`unexpected indexed read at ${prop}`);
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return { proxy, getIdxReads: () => idxReads };
}

describe('[WORLD-AUD-44.5][P2] advancePatrolLanterns fail-closed & non-finite routeIndex hardening', () => {
  it('1. fails closed (returns original lanterns reference, never advancing good siblings) on revoked Proxies, throwing getters, and over-cap routes in any element order', () => {
    const good = makeValidLantern('lantern_good', 0);

    const revokedElem = Proxy.revocable(makeValidLantern('lantern_revoked'), {});
    revokedElem.revoke();

    const revokedRoute = Proxy.revocable(
      [
        { x: 4, y: 4 },
        { x: 5, y: 4 },
      ],
      {},
    );
    revokedRoute.revoke();
    const withRevokedRoute: PatrolLanternNode = {
      ...makeValidLantern('lantern_revoked_route'),
      route: revokedRoute.proxy,
    };

    const withThrowingRouteLen: PatrolLanternNode = {
      ...makeValidLantern('lantern_throw_len'),
      route: makeThrowingLengthArray([
        { x: 4, y: 4 },
        { x: 5, y: 4 },
      ]),
    };

    const overCap = makeSparseOverCapRoute(100_000_000);
    const withOverCapRoute: PatrolLanternNode = {
      ...makeValidLantern('lantern_over_cap'),
      route: overCap.proxy,
    };

    const cases: Array<{ readonly label: string; readonly hostile: PatrolLanternNode }> = [
      { label: 'revoked element proxy', hostile: revokedElem.proxy },
      { label: 'revoked route proxy', hostile: withRevokedRoute },
      { label: 'throwing route.length', hostile: withThrowingRouteLen },
      { label: 'over-cap 1e8 sparse route', hostile: withOverCapRoute },
    ];

    for (const prop of ['route', 'routeIndex', 'id', 'lightRadius'] as const) {
      const broken: Record<string, unknown> = { ...makeValidLantern(`lantern_throw_${prop}`) };
      Object.defineProperty(broken, prop, {
        configurable: true,
        enumerable: true,
        get() {
          throw new Error(`hostile lantern.${prop}`);
        },
      });
      cases.push({
        label: `throwing lantern.${prop}`,
        hostile: broken as unknown as PatrolLanternNode,
      });
    }

    const emptyRouteThrowingId: Record<string, unknown> = {
      route: [],
      routeIndex: 0,
      lightRadius: 3,
    };
    Object.defineProperty(emptyRouteThrowingId, 'id', {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error('hostile empty-route id');
      },
    });
    cases.push({
      label: 'empty route with throwing lantern.id',
      hostile: emptyRouteThrowingId as unknown as PatrolLanternNode,
    });

    for (const { label, hostile } of cases) {
      const trailingHostile: readonly PatrolLanternNode[] = [good, hostile];
      const outTrailing = advancePatrolLanterns(trailingHostile, 1);
      expect(outTrailing === trailingHostile, `${label} (good, hostile) must fail closed`).toBe(
        true,
      );
      expect(outTrailing[0]?.routeIndex, `${label} must not advance good sibling`).toBe(0);

      const leadingHostile: readonly PatrolLanternNode[] = [hostile, good];
      const outLeading = advancePatrolLanterns(leadingHostile, 1);
      expect(outLeading === leadingHostile, `${label} (hostile, good) must fail closed`).toBe(true);
      expect(outLeading[1]?.routeIndex, `${label} must not advance trailing good sibling`).toBe(0);

      const soloHostile: readonly PatrolLanternNode[] = [hostile];
      const outSolo = advancePatrolLanterns(soloHostile, 1);
      expect(outSolo === soloHostile, `${label} solo must fail closed`).toBe(true);
      expect(outSolo[0] === hostile, `${label} solo element parity`).toBe(true);
    }

    expect(overCap.getIdxReads()).toBe(0);
  });

  it('2. never resurrects NaN, Infinity, -Infinity, or non-numeric routeIndex into an active moving lantern', () => {
    const good = makeValidLantern('lantern_good', 0);
    const invalidIndices: readonly unknown[] = [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      '1',
      null,
      undefined,
    ];

    for (const badIndex of invalidIndices) {
      const corrupted = {
        id: `lantern_bad_${String(badIndex)}`,
        route: [
          { x: 1, y: 1 },
          { x: 2, y: 1 },
        ],
        routeIndex: badIndex,
        lightRadius: 3,
      } as unknown as PatrolLanternNode;

      expect(getPatrolLanternPosition(corrupted)).toBeNull();

      const soloOut = advancePatrolLanterns([corrupted], 1);
      expect(soloOut[0], `solo badIndex=${String(badIndex)} preserved untouched`).toBe(corrupted);
      expect(
        getPatrolLanternPosition(soloOut[0] as PatrolLanternNode),
        `solo badIndex=${String(badIndex)} stays null after advance(1)`,
      ).toBeNull();

      const zeroStepOut = advancePatrolLanterns([corrupted], 0);
      expect(zeroStepOut[0], `steps=0 badIndex=${String(badIndex)} not coerced to 0`).toBe(corrupted);
      expect(getPatrolLanternPosition(zeroStepOut[0] as PatrolLanternNode)).toBeNull();

      const mixedOut = advancePatrolLanterns([good, corrupted], 1);
      expect(mixedOut[0]?.routeIndex, `good sibling still advances alongside ${String(badIndex)}`).toBe(1);
      expect(mixedOut[1], `corrupted sibling ${String(badIndex)} stays untouched`).toBe(corrupted);
      expect(getPatrolLanternPosition(mixedOut[1] as PatrolLanternNode)).toBeNull();
    }
  });

  it('3. preserves single-read TOCTOU discipline, empty-route/plain inert parity, and finite/negative/-0 routeIndex advancement', () => {
    const emptyLantern: PatrolLanternNode = {
      id: 'lantern_empty',
      route: [],
      routeIndex: 0,
      lightRadius: 3,
    };
    const negZeroLantern = makeValidLantern('lantern_neg_zero', -0);
    const negIndexLantern = makeValidLantern('lantern_neg', -1);

    const out = advancePatrolLanterns([negZeroLantern, emptyLantern, negIndexLantern], 1);
    expect(out[0]?.routeIndex).toBe(1);
    expect(Object.is(out[0]?.routeIndex, -0)).toBe(false);
    expect(out[1]).toBe(emptyLantern);
    expect(out[2]?.routeIndex).toBe(0);
    expect(Object.is(out[2]?.routeIndex, -0)).toBe(false);

    const reads = { route: 0, routeLen: 0, routeIndex: 0, id: 0, lightRadius: 0 };
    const trackedRoute = new Proxy(
      [
        { x: 1, y: 1 },
        { x: 2, y: 1 },
        { x: 3, y: 1 },
      ],
      {
        get(target, prop, receiver) {
          if (prop === 'length') {
            reads.routeLen += 1;
            if (reads.routeLen === 1) return target.length;
            throw new Error('TOCTOU route.length');
          }
          return Reflect.get(target, prop, receiver);
        },
      },
    );
    const trackedLantern: Record<string, unknown> = {};
    Object.defineProperties(trackedLantern, {
      route: {
        enumerable: true,
        get() {
          reads.route += 1;
          return reads.route === 1 ? trackedRoute : null;
        },
      },
      routeIndex: {
        enumerable: true,
        get() {
          reads.routeIndex += 1;
          if (reads.routeIndex === 1) return 1;
          throw new Error('TOCTOU routeIndex');
        },
      },
      id: {
        enumerable: true,
        get() {
          reads.id += 1;
          if (reads.id === 1) return 'lantern_once';
          throw new Error('TOCTOU id');
        },
      },
      lightRadius: {
        enumerable: true,
        get() {
          reads.lightRadius += 1;
          if (reads.lightRadius === 1) return 3;
          throw new Error('TOCTOU lightRadius');
        },
      },
    });

    const singleOut = advancePatrolLanterns([trackedLantern as unknown as PatrolLanternNode], 1);
    expect(reads).toEqual({ route: 1, routeLen: 1, routeIndex: 1, id: 1, lightRadius: 1 });
    expect(singleOut[0]?.routeIndex).toBe(2);
    expect(singleOut[0]?.id).toBe('lantern_once');
  });
});
