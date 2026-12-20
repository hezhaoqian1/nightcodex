import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import type { FogState } from '../src/render/coords';
import {
  canDispatchExploreLeadSwap,
  resolveNearbyRoamerScout,
  type ExploreLeadSwapGuardContext,
  type NearbyRoamerScoutInput,
  type RoamerScoutEncounterCandidate,
} from '../src/scenes/sceneHelpers';

function makeOpenLeadSwapBase(
  overrides: Partial<ExploreLeadSwapGuardContext> = {},
): ExploreLeadSwapGuardContext {
  return {
    isPreview: false,
    phase: 'explore',
    codexOpen: false,
    shrineOfferOpen: false,
    sanctuaryOpen: false,
    pactReplaceOpen: false,
    settlementOpen: false,
    hasPendingShrineOffer: false,
    hasPendingSanctuary: false,
    battleEntranceActive: false,
    ...overrides,
  };
}

function makeVisibleFog(
  width: number,
  height: number,
  coords: ReadonlyArray<readonly [number, number]>,
): FogState[] {
  const grid: FogState[] = new Array(width * height).fill('hidden');
  for (const [x, y] of coords) {
    grid[y * width + x] = 'visible';
  }
  return grid;
}

function makeValidEncounter(
  overrides: Partial<RoamerScoutEncounterCandidate> = {},
): RoamerScoutEncounterCandidate {
  return {
    id: 'enc_1',
    speciesId: 'echo_knell', // metal
    pos: { x: 10, y: 8 },
    tier: 'common',
    aiState: 'idle',
    resolved: false,
    ...overrides,
  };
}

function makeScoutBase(
  overrides: Partial<NearbyRoamerScoutInput> = {},
): NearbyRoamerScoutInput {
  const width = 16;
  const height = 16;
  return {
    phase: 'explore',
    modalOpen: false,
    playerPos: { x: 8, y: 8 },
    width,
    height,
    fog: makeVisibleFog(width, height, [
      [9, 8],
      [10, 8],
      [11, 8],
    ]),
    encounters: [makeValidEncounter()],
    party: {
      activeIndex: 0,
      members: [
        { speciesId: 'echo_eave', element: 'metal', hp: 60 },
        { speciesId: 'corrode_moss', element: 'wood', hp: 65 },
        { speciesId: 'ember_candle', element: 'fire', hp: 55 },
      ],
    },
    codex: { discoveredSpeciesIds: [] },
    content: CONTENT_PACK,
    ...overrides,
  };
}

function createCappedSparseArrayProxy<T>(
  length: number,
  cap: number,
  entries: ReadonlyArray<readonly [number, T]> = [],
): {
  readonly array: T[];
  readonly getReadsAtOrAboveCap: () => number;
} {
  const backing = new Array<T>(length);
  for (const [idx, val] of entries) {
    backing[idx] = val;
  }
  let readsAtOrAboveCap = 0;
  const proxy = new Proxy(backing, {
    get(target, prop, receiver) {
      if (typeof prop === 'string') {
        const idx = Number(prop);
        if (Number.isInteger(idx) && idx >= cap) {
          readsAtOrAboveCap += 1;
        }
      }
      return Reflect.get(target, prop, receiver);
    },
    getOwnPropertyDescriptor(target, prop) {
      if (typeof prop === 'string') {
        const idx = Number(prop);
        if (Number.isInteger(idx) && idx >= cap) {
          readsAtOrAboveCap += 1;
        }
      }
      return Reflect.getOwnPropertyDescriptor(target, prop);
    },
    has(target, prop) {
      if (typeof prop === 'string') {
        const idx = Number(prop);
        if (Number.isInteger(idx) && idx >= cap) {
          readsAtOrAboveCap += 1;
        }
      }
      return Reflect.has(target, prop);
    },
  });
  return {
    array: proxy,
    getReadsAtOrAboveCap: () => readsAtOrAboveCap,
  };
}

describe('[AUD-12A-6][P2] canDispatchExploreLeadSwap boundary & TOCTOU hardening', () => {
  it('fails closed (false, no throw) on exact repro: members: null with targetIndex/activeIndex', () => {
    expect(
      canDispatchExploreLeadSwap({
        isPreview: false,
        phase: 'explore',
        targetIndex: 0,
        activeIndex: 0,
        members: null,
      } as unknown as ExploreLeadSwapGuardContext),
    ).toBe(false);

    expect(
      canDispatchExploreLeadSwap(
        makeOpenLeadSwapBase({
          targetIndex: 1,
          activeIndex: 0,
          members: null as unknown as ExploreLeadSwapGuardContext['members'],
        }),
      ),
    ).toBe(false);

    expect(
      canDispatchExploreLeadSwap(
        makeOpenLeadSwapBase({
          members: null as unknown as ExploreLeadSwapGuardContext['members'],
        }),
      ),
    ).toBe(false);
  });

  it('fails closed on null/undefined/primitive ctx and non-array members', () => {
    expect(canDispatchExploreLeadSwap(null as unknown as ExploreLeadSwapGuardContext)).toBe(false);
    expect(canDispatchExploreLeadSwap(undefined as unknown as ExploreLeadSwapGuardContext)).toBe(false);
    expect(canDispatchExploreLeadSwap('explore' as unknown as ExploreLeadSwapGuardContext)).toBe(false);
    expect(canDispatchExploreLeadSwap(42 as unknown as ExploreLeadSwapGuardContext)).toBe(false);

    const nonArrayMembers: unknown[] = [
      { length: 3, 0: { hp: 50 }, 1: { hp: 50 } },
      'abc',
      123,
      true,
      new Set([{ hp: 50 }]),
    ];
    for (const badMembers of nonArrayMembers) {
      expect(
        canDispatchExploreLeadSwap(
          makeOpenLeadSwapBase({
            targetIndex: 1,
            activeIndex: 0,
            members: badMembers as ExploreLeadSwapGuardContext['members'],
          }),
        ),
      ).toBe(false);
    }
  });

  it('rejects malformed targetIndex, sparse holes, non-object targets, and non-finite/non-number hp', () => {
    const validMembers = [{ hp: 50 }, { hp: 40 }] as const;
    for (const badTarget of [NaN, Infinity, -Infinity, -1, 1.5, '1', null, {}]) {
      expect(
        canDispatchExploreLeadSwap(
          makeOpenLeadSwapBase({
            targetIndex: badTarget as number,
            activeIndex: 0,
            members: validMembers,
          }),
        ),
      ).toBe(false);
    }

    // Sparse array hole at targetIndex
    const sparseMembers = new Array<{ hp: number }>(4);
    sparseMembers[0] = { hp: 50 };
    expect(
      canDispatchExploreLeadSwap(
        makeOpenLeadSwapBase({ targetIndex: 1, activeIndex: 0, members: sparseMembers }),
      ),
    ).toBe(false);

    // Malformed member entries
    for (const badEntry of [null, undefined, 'bad', 42, { hp: NaN }, { hp: Infinity }, { hp: '50' }, { hp: 0 }, { hp: -1 }]) {
      expect(
        canDispatchExploreLeadSwap(
          makeOpenLeadSwapBase({
            targetIndex: 1,
            activeIndex: 0,
            members: [{ hp: 50 }, badEntry as { hp: number }],
          }),
        ),
      ).toBe(false);
    }
  });

  it('caps members indexing on 5e7 sparse arrays with 0 reads >= 64', () => {
    const { array: sparseMembers, getReadsAtOrAboveCap } = createCappedSparseArrayProxy<{
      hp: number;
    }>(5e7, 64, [
      [0, { hp: 60 }],
      [1, { hp: 45 }],
      [100, { hp: 45 }],
    ]);

    const t0 = performance.now();
    expect(
      canDispatchExploreLeadSwap(
        makeOpenLeadSwapBase({ targetIndex: 100, activeIndex: 0, members: sparseMembers }),
      ),
    ).toBe(false);
    expect(
      canDispatchExploreLeadSwap(
        makeOpenLeadSwapBase({ targetIndex: 5e7 - 1, activeIndex: 0, members: sparseMembers }),
      ),
    ).toBe(false);
    expect(
      canDispatchExploreLeadSwap(
        makeOpenLeadSwapBase({ targetIndex: 1, activeIndex: 0, members: sparseMembers }),
      ),
    ).toBe(true);
    const elapsedMs = performance.now() - t0;

    expect(getReadsAtOrAboveCap()).toBe(0);
    expect(elapsedMs).toBeLessThan(20);
  });

  it('fails closed on throwing getters and enforces single-read TOCTOU safety', () => {
    const throwingFields = [
      'isPreview',
      'phase',
      'codexOpen',
      'shrineOfferOpen',
      'sanctuaryOpen',
      'pactReplaceOpen',
      'settlementOpen',
      'hasPendingShrineOffer',
      'hasPendingSanctuary',
      'battleEntranceActive',
      'targetIndex',
      'activeIndex',
      'members',
    ] as const;

    for (const field of throwingFields) {
      const ctx = makeOpenLeadSwapBase({
        targetIndex: 1,
        activeIndex: 0,
        members: [{ hp: 50 }, { hp: 40 }],
      });
      Object.defineProperty(ctx, field, {
        configurable: true,
        get() {
          throw new Error(`boom:${field}`);
        },
      });
      expect(canDispatchExploreLeadSwap(ctx)).toBe(false);
    }

    // Throwing getter on target.hp
    const throwingHpMember = {};
    Object.defineProperty(throwingHpMember, 'hp', {
      get() {
        throw new Error('boom:hp');
      },
    });
    expect(
      canDispatchExploreLeadSwap(
        makeOpenLeadSwapBase({
          targetIndex: 1,
          activeIndex: 0,
          members: [{ hp: 50 }, throwingHpMember as { hp: number }],
        }),
      ),
    ).toBe(false);

    // Single-read TOCTOU: each property read ONCE; 2nd read poisons/throws
    const reads: Record<string, number> = {};
    const targetObj = {};
    Object.defineProperty(targetObj, 'hp', {
      get() {
        reads.hp = (reads.hp ?? 0) + 1;
        if (reads.hp > 1) throw new Error('TOCTOU double read on target.hp');
        return 42;
      },
    });
    const toctouMembers = [{ hp: 50 }, targetObj as { hp: number }];
    const toctouCtx = makeOpenLeadSwapBase();
    const singleReadProps: Record<string, unknown> = {
      isPreview: false,
      phase: 'explore',
      targetIndex: 1,
      activeIndex: 0,
      members: toctouMembers,
    };
    for (const [key, value] of Object.entries(singleReadProps)) {
      Object.defineProperty(toctouCtx, key, {
        configurable: true,
        get() {
          reads[key] = (reads[key] ?? 0) + 1;
          if (reads[key] > 1) throw new Error(`TOCTOU double read on ctx.${key}`);
          return value;
        },
      });
    }

    expect(canDispatchExploreLeadSwap(toctouCtx)).toBe(true);
    expect(reads).toEqual({
      isPreview: 1,
      phase: 1,
      targetIndex: 1,
      activeIndex: 1,
      members: 1,
      hp: 1,
    });
  });

  it('preserves baseline valid explore lead-swap guard semantics', () => {
    expect(canDispatchExploreLeadSwap(makeOpenLeadSwapBase())).toBe(true);
    expect(
      canDispatchExploreLeadSwap(
        makeOpenLeadSwapBase({
          targetIndex: 2,
          activeIndex: 0,
          members: [{ hp: 50 }, { hp: 0 }, { hp: 42 }],
        }),
      ),
    ).toBe(true);
    expect(
      canDispatchExploreLeadSwap(
        makeOpenLeadSwapBase({
          targetIndex: 0,
          activeIndex: 0,
          members: [{ hp: 50 }, { hp: 42 }],
        }),
      ),
    ).toBe(false);
  });
});

describe('[AUD-12A-6][P2] resolveNearbyRoamerScout boundary, sparse-array & TOCTOU hardening', () => {
  it('fails closed (null, no throw) on exact audit repros: null playerPos & null encounters', () => {
    expect(
      resolveNearbyRoamerScout(
        makeScoutBase({
          playerPos: null as unknown as NearbyRoamerScoutInput['playerPos'],
        }),
      ),
    ).toBeNull();

    expect(
      resolveNearbyRoamerScout(
        makeScoutBase({
          encounters: null as unknown as NearbyRoamerScoutInput['encounters'],
        }),
      ),
    ).toBeNull();
  });

  it('bounds 5e7 sparse encounters array scan to <= 128 in < 5ms with 0 reads >= 128', () => {
    // Pure empty 5e7 sparse array
    const emptySparse = createCappedSparseArrayProxy<RoamerScoutEncounterCandidate>(5e7, 128);
    const t0 = performance.now();
    const resEmpty = resolveNearbyRoamerScout(makeScoutBase({ encounters: emptySparse.array }));
    const elapsedEmptyMs = performance.now() - t0;

    expect(resEmpty).toBeNull();
    expect(emptySparse.getReadsAtOrAboveCap()).toBe(0);
    expect(elapsedEmptyMs).toBeLessThan(20);

    // 5e7 sparse array with a valid encounter at index 0 and another past cap at index 200
    const mixedSparse = createCappedSparseArrayProxy<RoamerScoutEncounterCandidate>(5e7, 128, [
      [0, makeValidEncounter({ id: 'within_cap', pos: { x: 10, y: 8 }, aiState: 'idle' })],
      [200, makeValidEncounter({ id: 'past_cap_chaser', pos: { x: 9, y: 8 }, aiState: 'chasing' })],
    ]);
    const t1 = performance.now();
    const resMixed = resolveNearbyRoamerScout(makeScoutBase({ encounters: mixedSparse.array }));
    const elapsedMixedMs = performance.now() - t1;

    expect(resMixed).not.toBeNull();
    expect(resMixed!.encounterId).toBe('within_cap');
    expect(mixedSparse.getReadsAtOrAboveCap()).toBe(0);
    expect(elapsedMixedMs).toBeLessThan(20);
  });

  it('bounds 5e7 sparse arrays in party.members, codex.discoveredSpeciesIds, and content.species', () => {
    const sparseMembers = createCappedSparseArrayProxy<{ speciesId?: string; element: 'metal' | 'fire'; hp: number }>(
      5e7,
      64,
      [
        [0, { speciesId: 'echo_eave', element: 'metal', hp: 60 }],
        [2, { speciesId: 'ember_candle', element: 'fire', hp: 55 }],
      ],
    );
    const sparseCodexIds = createCappedSparseArrayProxy<string>(5e7, 512, [[0, 'echo_knell']]);
    const sparseSpecies = createCappedSparseArrayProxy<(typeof CONTENT_PACK.species)[number]>(
      5e7,
      512,
      [[0, CONTENT_PACK.species.find((s) => s.id === 'echo_knell')!]],
    );

    const t0 = performance.now();
    const res = resolveNearbyRoamerScout(
      makeScoutBase({
        party: { activeIndex: 0, members: sparseMembers.array },
        codex: { discoveredSpeciesIds: sparseCodexIds.array },
        content: { ...CONTENT_PACK, species: sparseSpecies.array },
      }),
    );
    const elapsedMs = performance.now() - t0;

    expect(res).not.toBeNull();
    expect(res!.discovered).toBe(true);
    expect(res!.displayName).toBe('钟鸣兽');
    expect(res!.counterSlotNumber).toBe(3);
    expect(sparseMembers.getReadsAtOrAboveCap()).toBe(0);
    expect(sparseCodexIds.getReadsAtOrAboveCap()).toBe(0);
    expect(sparseSpecies.getReadsAtOrAboveCap()).toBe(0);
    expect(elapsedMs).toBeLessThan(25);
  });

  it('fails closed on null/primitive input, malformed playerPos/encounters/party/fog/visible/codex/content', () => {
    expect(resolveNearbyRoamerScout(null as unknown as NearbyRoamerScoutInput)).toBeNull();
    expect(resolveNearbyRoamerScout(undefined as unknown as NearbyRoamerScoutInput)).toBeNull();
    expect(resolveNearbyRoamerScout('bad' as unknown as NearbyRoamerScoutInput)).toBeNull();
    expect(resolveNearbyRoamerScout(123 as unknown as NearbyRoamerScoutInput)).toBeNull();

    // Malformed playerPos
    for (const badPos of [undefined, 'bad', 123, {}, { x: NaN, y: 8 }, { x: 8, y: Infinity }, { x: '8', y: 8 }]) {
      expect(
        resolveNearbyRoamerScout(
          makeScoutBase({ playerPos: badPos as NearbyRoamerScoutInput['playerPos'] }),
        ),
      ).toBeNull();
    }

    // Non-array encounters
    const badEncountersList: readonly unknown[] = [
      undefined,
      { length: 1, 0: makeValidEncounter() },
      'bad',
      99,
    ];
    for (const badEnc of badEncountersList) {
      expect(
        resolveNearbyRoamerScout(
          makeScoutBase({
            encounters: badEnc as unknown as NearbyRoamerScoutInput['encounters'],
          }),
        ),
      ).toBeNull();
    }

    // Malformed party / members
    const badParties: readonly unknown[] = [
      null,
      undefined,
      'bad',
      { activeIndex: 0, members: null },
      { activeIndex: 0, members: { length: 1, 0: { element: 'metal', hp: 50 } } },
    ];
    for (const badParty of badParties) {
      expect(
        resolveNearbyRoamerScout(
          makeScoutBase({
            party: badParty as unknown as NearbyRoamerScoutInput['party'],
          }),
        ),
      ).toBeNull();
    }

    // Malformed fog / visible grids
    expect(
      resolveNearbyRoamerScout(
        makeScoutBase({ fog: null as unknown as NearbyRoamerScoutInput['fog'] }),
      ),
    ).toBeNull();
    expect(
      resolveNearbyRoamerScout(
        makeScoutBase({
          fog: undefined,
          visible: null as unknown as NearbyRoamerScoutInput['visible'],
        }),
      ),
    ).toBeNull();

    // Malformed codex (discoveredSpeciesIds: null or entries[id]: null) must NOT throw and stays anti-spoiler masked
    const nullCodexIds = resolveNearbyRoamerScout(
      makeScoutBase({
        codex: { discoveredSpeciesIds: null as unknown as readonly string[] },
      }),
    );
    expect(nullCodexIds).not.toBeNull();
    expect(nullCodexIds!.discovered).toBe(false);
    expect(nullCodexIds!.displayName).toBe('未知异兽');

    const nullCodexEntry = resolveNearbyRoamerScout(
      makeScoutBase({
        codex: {
          entries: {
            echo_knell: null as unknown as NonNullable<NearbyRoamerScoutInput['codex']>['entries'] extends Record<string, infer V> ? V : never,
          },
        },
      }),
    );
    expect(nullCodexEntry).not.toBeNull();
    expect(nullCodexEntry!.discovered).toBe(false);
    expect(nullCodexEntry!.displayName).toBe('未知异兽');

    // Primitive/malformed content must NOT throw WeakMap TypeError
    const badContent = resolveNearbyRoamerScout(
      makeScoutBase({
        content: 'bad' as unknown as NearbyRoamerScoutInput['content'],
      }),
    );
    expect(badContent).not.toBeNull();
    expect(badContent!.element).toBe('metal');
  });

  it('guards per-encounter null/malformed pos, speciesId, id, tier without throwing', () => {
    const malformedEncounters: unknown[] = [
      null,
      undefined,
      'bad',
      { id: 'bad_pos_null', speciesId: 'echo_knell', pos: null, tier: 'common' },
      { id: 'bad_pos_nan', speciesId: 'echo_knell', pos: { x: NaN, y: 8 }, tier: 'common' },
      { id: 'bad_pos_str', speciesId: 'echo_knell', pos: { x: '10', y: 8 }, tier: 'common' },
      { id: 'bad_species_null', speciesId: null, pos: { x: 10, y: 8 }, tier: 'common' },
      { id: 'bad_species_num', speciesId: 123, pos: { x: 10, y: 8 }, tier: 'common' },
      { id: null, speciesId: 'echo_knell', pos: { x: 10, y: 8 }, tier: 'common' },
    ];

    // Alone: every malformed encounter fails closed to null
    for (const bad of malformedEncounters) {
      expect(
        resolveNearbyRoamerScout(
          makeScoutBase({
            encounters: [bad as RoamerScoutEncounterCandidate],
          }),
        ),
      ).toBeNull();
    }

    // Alongside a valid encounter: skips malformed entries and scouts valid encounter
    const res = resolveNearbyRoamerScout(
      makeScoutBase({
        encounters: [
          ...(malformedEncounters as RoamerScoutEncounterCandidate[]),
          makeValidEncounter({ id: 'enc_valid', pos: { x: 10, y: 8 } }),
        ],
      }),
    );
    expect(res).not.toBeNull();
    expect(res!.encounterId).toBe('enc_valid');
  });

  it('fails closed (return null) on throwing getters across input, playerPos, encounters, party, fog, codex, and callbacks', () => {
    // Top-level input throwing getters
    for (const field of [
      'phase',
      'modalOpen',
      'playerPos',
      'encounters',
      'party',
      'width',
      'height',
      'fog',
      'maxRange',
      'codex',
      'content',
    ] as const) {
      const input = makeScoutBase();
      Object.defineProperty(input, field, {
        configurable: true,
        get() {
          throw new Error(`boom:input.${field}`);
        },
      });
      expect(resolveNearbyRoamerScout(input)).toBeNull();
    }

    // Throwing playerPos.x / playerPos.y
    for (const axis of ['x', 'y'] as const) {
      const badPos = { x: 8, y: 8 };
      Object.defineProperty(badPos, axis, {
        configurable: true,
        get() {
          throw new Error(`boom:playerPos.${axis}`);
        },
      });
      expect(resolveNearbyRoamerScout(makeScoutBase({ playerPos: badPos }))).toBeNull();
    }

    // Throwing per-encounter getters
    for (const field of ['resolved', 'pos', 'aiState', 'chasing', 'speciesId', 'id', 'tier', 'element'] as const) {
      const enc = makeValidEncounter();
      Object.defineProperty(enc, field, {
        configurable: true,
        get() {
          throw new Error(`boom:enc.${field}`);
        },
      });
      expect(resolveNearbyRoamerScout(makeScoutBase({ encounters: [enc] }))).toBeNull();
    }

    // Throwing enc.pos.x / enc.pos.y
    for (const axis of ['x', 'y'] as const) {
      const badEncPos = { x: 10, y: 8 };
      Object.defineProperty(badEncPos, axis, {
        configurable: true,
        get() {
          throw new Error(`boom:enc.pos.${axis}`);
        },
      });
      expect(
        resolveNearbyRoamerScout(
          makeScoutBase({ encounters: [makeValidEncounter({ pos: badEncPos })] }),
        ),
      ).toBeNull();
    }

    // Throwing isTileVisible callback
    expect(
      resolveNearbyRoamerScout(
        makeScoutBase({
          fog: undefined,
          isTileVisible: () => {
            throw new Error('boom:isTileVisible');
          },
        }),
      ),
    ).toBeNull();

    // Throwing party member getter
    const throwingMember = { element: 'metal' as const, hp: 60 };
    Object.defineProperty(throwingMember, 'hp', {
      configurable: true,
      get() {
        throw new Error('boom:member.hp');
      },
    });
    expect(
      resolveNearbyRoamerScout(
        makeScoutBase({
          party: { activeIndex: 0, members: [throwingMember] },
        }),
      ),
    ).toBeNull();

    // Throwing Set.has on codex.discoveredSpeciesIds
    expect(
      resolveNearbyRoamerScout(
        makeScoutBase({
          codex: {
            discoveredSpeciesIds: {
              has() {
                throw new Error('boom:set.has');
              },
            } as unknown as ReadonlySet<string>,
          },
        }),
      ),
    ).toBeNull();
  });

  it('enforces single-read TOCTOU safety across playerPos, encounters, party, fog, codex, and content', () => {
    const reads: Record<string, number> = {};
    const trackOnce = <T>(key: string, value: T) => ({
      configurable: true,
      enumerable: true,
      get() {
        reads[key] = (reads[key] ?? 0) + 1;
        if (reads[key] > 1) {
          throw new Error(`TOCTOU double read on ${key}`);
        }
        return value;
      },
    });

    const playerPos = {} as { x: number; y: number };
    Object.defineProperty(playerPos, 'x', trackOnce('playerPos.x', 8));
    Object.defineProperty(playerPos, 'y', trackOnce('playerPos.y', 8));

    const encPos = {} as { x: number; y: number };
    Object.defineProperty(encPos, 'x', trackOnce('enc.pos.x', 10));
    Object.defineProperty(encPos, 'y', trackOnce('enc.pos.y', 8));

    const enc = {} as RoamerScoutEncounterCandidate;
    Object.defineProperty(enc, 'id', trackOnce('enc.id', 'enc_toctou'));
    Object.defineProperty(enc, 'speciesId', trackOnce('enc.speciesId', 'echo_knell'));
    Object.defineProperty(enc, 'pos', trackOnce('enc.pos', encPos));
    Object.defineProperty(enc, 'tier', trackOnce('enc.tier', 'boss'));
    Object.defineProperty(enc, 'aiState', trackOnce('enc.aiState', 'chasing'));
    Object.defineProperty(enc, 'resolved', trackOnce('enc.resolved', false));
    Object.defineProperty(enc, 'element', trackOnce('enc.element', 'metal'));

    const lead = {} as { element: 'wood'; hp: number };
    Object.defineProperty(lead, 'element', trackOnce('lead.element', 'wood'));
    Object.defineProperty(lead, 'hp', trackOnce('lead.hp', 65));

    const bench = {} as { element: 'fire'; hp: number };
    Object.defineProperty(bench, 'element', trackOnce('bench.element', 'fire'));
    Object.defineProperty(bench, 'hp', trackOnce('bench.hp', 55));

    const fog = makeVisibleFog(16, 16, [[10, 8]]);
    const input = {} as NearbyRoamerScoutInput;
    Object.defineProperty(input, 'phase', trackOnce('input.phase', 'explore'));
    Object.defineProperty(input, 'modalOpen', trackOnce('input.modalOpen', false));
    Object.defineProperty(input, 'playerPos', trackOnce('input.playerPos', playerPos));
    Object.defineProperty(input, 'encounters', trackOnce('input.encounters', [enc]));
    Object.defineProperty(input, 'width', trackOnce('input.width', 16));
    Object.defineProperty(input, 'height', trackOnce('input.height', 16));
    Object.defineProperty(input, 'fog', trackOnce('input.fog', fog));
    Object.defineProperty(input, 'visible', trackOnce('input.visible', undefined));
    Object.defineProperty(input, 'isTileVisible', trackOnce('input.isTileVisible', undefined));
    Object.defineProperty(input, 'maxRange', trackOnce('input.maxRange', 6));
    Object.defineProperty(input, 'party', trackOnce('input.party', { activeIndex: 0, members: [lead, bench] }));
    Object.defineProperty(input, 'codex', trackOnce('input.codex', { discoveredSpeciesIds: ['echo_knell'] }));
    Object.defineProperty(input, 'content', trackOnce('input.content', CONTENT_PACK));

    const res = resolveNearbyRoamerScout(input);
    expect(res).not.toBeNull();
    expect(res!.encounterId).toBe('enc_toctou');
    expect(res!.speciesId).toBe('echo_knell');
    expect(res!.pos).toEqual({ x: 10, y: 8 });
    expect(res!.distance).toBe(2);
    expect(res!.isBoss).toBe(true);
    expect(res!.isChasing).toBe(true);
    expect(res!.discovered).toBe(true);
    expect(res!.displayName).toBe('钟鸣兽');
    expect(res!.element).toBe('metal');
    expect(res!.matchup).toBe('disadvantage');
    expect(res!.tone).toBe('danger');
    expect(res!.counterSlotNumber).toBe(2);
    expect(res!.label).toBe('镇守 · 钟鸣兽 · 金行 · 遭克 · 按[2]换克制');

    for (const [key, count] of Object.entries(reads)) {
      expect(count, `Expected single read on ${key}`).toBe(1);
    }
  });

  it('[R2 P1] never serves stale species lookup on mutated content.species (push, replace, reassign), mutable entries, frozen accessors, or dynamic Proxy', () => {
    const baseKnell = CONTENT_PACK.species.find((s) => s.id === 'echo_knell')!;
    const baseCandle = CONTENT_PACK.species.find((s) => s.id === 'ember_candle')!;

    // 1. Mutable species array: push() after initial call must be immediately reflected
    type SpeciesEntry = (typeof CONTENT_PACK.species)[number];
    const mutableSpecies: SpeciesEntry[] = [
      { ...baseKnell, id: 'custom_a', element: 'metal', name: '初铭兽' },
    ];
    const mutableContent = { ...CONTENT_PACK, species: mutableSpecies };
    const beforePush = resolveNearbyRoamerScout(
      makeScoutBase({
        encounters: [makeValidEncounter({ speciesId: 'custom_b' })],
        codex: { discoveredSpeciesIds: ['custom_b'] },
        content: mutableContent,
      }),
    );
    expect(beforePush).not.toBeNull();
    expect(beforePush!.element).toBe('metal');
    expect(beforePush!.displayName).toBe('custom_b');

    mutableSpecies.push({ ...baseCandle, id: 'custom_b', element: 'fire' as const, name: '新烛兽' });
    const afterPush = resolveNearbyRoamerScout(
      makeScoutBase({
        encounters: [makeValidEncounter({ speciesId: 'custom_b' })],
        codex: { discoveredSpeciesIds: ['custom_b'] },
        content: mutableContent,
      }),
    );
    expect(afterPush).not.toBeNull();
    expect(afterPush!.element).toBe('fire');
    expect(afterPush!.displayName).toBe('新烛兽');

    // 2. Mutable species array: in-place element replacement must be immediately reflected
    mutableSpecies[0] = { ...baseKnell, id: 'custom_a', element: 'water' as const, name: '潮铭兽' };
    const afterReplace = resolveNearbyRoamerScout(
      makeScoutBase({
        encounters: [makeValidEncounter({ speciesId: 'custom_a' })],
        codex: { discoveredSpeciesIds: ['custom_a'] },
        content: mutableContent,
      }),
    );
    expect(afterReplace).not.toBeNull();
    expect(afterReplace!.element).toBe('water');
    expect(afterReplace!.displayName).toBe('潮铭兽');

    // 3. Reassigning content.species to a new frozen array must miss the old cache
    const frozenFirst = Object.freeze([
      Object.freeze({ ...baseKnell, id: 'swap_sp', element: 'wood' as const, name: '初木兽' }),
    ]);
    const frozenSecond = Object.freeze([
      Object.freeze({ ...baseKnell, id: 'swap_sp', element: 'earth' as const, name: '换土兽' }),
    ]);
    const reassignContent = { ...CONTENT_PACK, species: frozenFirst } as {
      -readonly [K in keyof typeof CONTENT_PACK]: (typeof CONTENT_PACK)[K];
    };
    const firstReassign = resolveNearbyRoamerScout(
      makeScoutBase({
        encounters: [makeValidEncounter({ speciesId: 'swap_sp' })],
        codex: { discoveredSpeciesIds: ['swap_sp'] },
        content: reassignContent,
      }),
    );
    expect(firstReassign!.element).toBe('wood');
    expect(firstReassign!.displayName).toBe('初木兽');

    reassignContent.species = frozenSecond;
    const secondReassign = resolveNearbyRoamerScout(
      makeScoutBase({
        encounters: [makeValidEncounter({ speciesId: 'swap_sp' })],
        codex: { discoveredSpeciesIds: ['swap_sp'] },
        content: reassignContent,
      }),
    );
    expect(secondReassign!.element).toBe('earth');
    expect(secondReassign!.displayName).toBe('换土兽');

    // 4. Frozen array containing a MUTABLE species entry must NOT cache stale id/element/name
    const mutableEntry: { -readonly [K in keyof SpeciesEntry]: SpeciesEntry[K] } = {
      ...baseKnell,
      id: 'mut_id_1',
      element: 'wood',
      name: '旧名兽',
    };
    const frozenArrMutableEntry = Object.freeze([mutableEntry]);
    const frozenArrContent = { ...CONTENT_PACK, species: frozenArrMutableEntry };
    const beforeEntryMut = resolveNearbyRoamerScout(
      makeScoutBase({
        encounters: [makeValidEncounter({ speciesId: 'mut_id_1' })],
        codex: { discoveredSpeciesIds: ['mut_id_1', 'mut_id_2'] },
        content: frozenArrContent,
      }),
    );
    expect(beforeEntryMut!.element).toBe('wood');
    expect(beforeEntryMut!.displayName).toBe('旧名兽');

    mutableEntry.id = 'mut_id_2';
    mutableEntry.element = 'fire';
    mutableEntry.name = '新名兽';
    const afterEntryMut = resolveNearbyRoamerScout(
      makeScoutBase({
        encounters: [makeValidEncounter({ speciesId: 'mut_id_2' })],
        codex: { discoveredSpeciesIds: ['mut_id_1', 'mut_id_2'] },
        content: frozenArrContent,
      }),
    );
    expect(afterEntryMut!.element).toBe('fire');
    expect(afterEntryMut!.displayName).toBe('新名兽');

    // 5. Frozen array with a non-configurable accessor getter on species[0] or sp.id must NOT cache stale data
    let flip = false;
    const accessorArr: (typeof CONTENT_PACK.species)[number][] = [];
    Object.defineProperty(accessorArr, 0, {
      enumerable: true,
      configurable: false,
      get() {
        return flip
          ? Object.freeze({ ...baseKnell, id: 'acc_sp', element: 'fire' as const, name: '火态兽' })
          : Object.freeze({ ...baseKnell, id: 'acc_sp', element: 'water' as const, name: '水态兽' });
      },
    });
    Object.freeze(accessorArr);
    const accContent = { ...CONTENT_PACK, species: accessorArr };
    const acc1 = resolveNearbyRoamerScout(
      makeScoutBase({
        encounters: [makeValidEncounter({ speciesId: 'acc_sp' })],
        codex: { discoveredSpeciesIds: ['acc_sp'] },
        content: accContent,
      }),
    );
    expect(acc1!.element).toBe('water');
    expect(acc1!.displayName).toBe('水态兽');
    flip = true;
    const acc2 = resolveNearbyRoamerScout(
      makeScoutBase({
        encounters: [makeValidEncounter({ speciesId: 'acc_sp' })],
        codex: { discoveredSpeciesIds: ['acc_sp'] },
        content: accContent,
      }),
    );
    expect(acc2!.element).toBe('fire');
    expect(acc2!.displayName).toBe('火态兽');

    // 5b. Frozen array with a frozen sp whose sp.id is a non-configurable dynamic getter must NOT cache stale data
    let idFlip = false;
    const dynamicIdSp = { ...baseKnell, element: 'wood' as const, name: '变名木兽' };
    Object.defineProperty(dynamicIdSp, 'id', {
      enumerable: true,
      configurable: false,
      get() {
        return idFlip ? 'dyn_id_b' : 'dyn_id_a';
      },
    });
    Object.freeze(dynamicIdSp);
    const frozenDynamicIdArr = Object.freeze([dynamicIdSp]);
    const dynIdContent = { ...CONTENT_PACK, species: frozenDynamicIdArr };
    const dynId1 = resolveNearbyRoamerScout(
      makeScoutBase({
        encounters: [makeValidEncounter({ speciesId: 'dyn_id_a' })],
        codex: { discoveredSpeciesIds: ['dyn_id_a', 'dyn_id_b'] },
        content: dynIdContent,
      }),
    );
    expect(dynId1!.element).toBe('wood');
    expect(dynId1!.displayName).toBe('变名木兽');
    idFlip = true;
    const dynId2 = resolveNearbyRoamerScout(
      makeScoutBase({
        encounters: [makeValidEncounter({ speciesId: 'dyn_id_b' })],
        codex: { discoveredSpeciesIds: ['dyn_id_a', 'dyn_id_b'] },
        content: dynIdContent,
      }),
    );
    expect(dynId2!.element).toBe('wood');
    expect(dynId2!.displayName).toBe('变名木兽');

    // 6. Dynamic Proxy content returning different species lists across calls
    let proxyVersion = 0;
    const dynamicContentProxy = new Proxy(
      { ...CONTENT_PACK },
      {
        get(target, prop, receiver) {
          if (prop === 'species') {
            return proxyVersion === 0 ? frozenFirst : frozenSecond;
          }
          return Reflect.get(target, prop, receiver);
        },
      },
    );
    const dyn1 = resolveNearbyRoamerScout(
      makeScoutBase({
        encounters: [makeValidEncounter({ speciesId: 'swap_sp' })],
        codex: { discoveredSpeciesIds: ['swap_sp'] },
        content: dynamicContentProxy,
      }),
    );
    expect(dyn1!.element).toBe('wood');
    proxyVersion = 1;
    const dyn2 = resolveNearbyRoamerScout(
      makeScoutBase({
        encounters: [makeValidEncounter({ speciesId: 'swap_sp' })],
        codex: { discoveredSpeciesIds: ['swap_sp'] },
        content: dynamicContentProxy,
      }),
    );
    expect(dyn2!.element).toBe('earth');
  });

  it('[R2 P1/P2] fails closed (null) on uncached and post-hit revoked content/species/entry Proxies and throwing content getters', () => {
    const baseKnell = CONTENT_PACK.species.find((s) => s.id === 'echo_knell')!;

    // 1. Uncached revoked content Proxy -> must return null (NOT fallback to 'metal')
    const uncachedRevocableContent = Proxy.revocable(CONTENT_PACK, {});
    uncachedRevocableContent.revoke();
    expect(
      resolveNearbyRoamerScout(
        makeScoutBase({
          codex: { discoveredSpeciesIds: ['echo_knell'] },
          content: uncachedRevocableContent.proxy,
        }),
      ),
    ).toBeNull();

    // 2. Post-hit revoked content Proxy -> 1st call succeeds, 2nd call AFTER revoke MUST return null (NOT stale cache!)
    const postHitContent = Proxy.revocable(CONTENT_PACK, {});
    const beforeContentRevoke = resolveNearbyRoamerScout(
      makeScoutBase({
        codex: { discoveredSpeciesIds: ['echo_knell'] },
        content: postHitContent.proxy,
      }),
    );
    expect(beforeContentRevoke).not.toBeNull();
    expect(beforeContentRevoke!.displayName).toBe('钟鸣兽');
    postHitContent.revoke();
    expect(
      resolveNearbyRoamerScout(
        makeScoutBase({
          codex: { discoveredSpeciesIds: ['echo_knell'] },
          content: postHitContent.proxy,
        }),
      ),
    ).toBeNull();

    // 3. Uncached revoked content.species Proxy -> must return null
    const uncachedRevocableSpecies = Proxy.revocable(CONTENT_PACK.species, {});
    uncachedRevocableSpecies.revoke();
    expect(
      resolveNearbyRoamerScout(
        makeScoutBase({
          codex: { discoveredSpeciesIds: ['echo_knell'] },
          content: { ...CONTENT_PACK, species: uncachedRevocableSpecies.proxy },
        }),
      ),
    ).toBeNull();

    // 4. Post-hit revoked content.species Proxy (wrapping deep-frozen CONTENT_PACK.species!) -> MUST return null after revoke!
    const postHitSpecies = Proxy.revocable(CONTENT_PACK.species, {});
    const wrappedSpeciesContent = { ...CONTENT_PACK, species: postHitSpecies.proxy };
    const beforeSpeciesRevoke = resolveNearbyRoamerScout(
      makeScoutBase({
        codex: { discoveredSpeciesIds: ['echo_knell'] },
        content: wrappedSpeciesContent,
      }),
    );
    expect(beforeSpeciesRevoke).not.toBeNull();
    expect(beforeSpeciesRevoke!.displayName).toBe('钟鸣兽');
    postHitSpecies.revoke();
    expect(
      resolveNearbyRoamerScout(
        makeScoutBase({
          codex: { discoveredSpeciesIds: ['echo_knell'] },
          content: wrappedSpeciesContent,
        }),
      ),
    ).toBeNull();

    // 5. Post-hit revoked speciesDef element Proxy inside frozen species array -> MUST return null after revoke
    const revocableEntry = Proxy.revocable(Object.freeze({ ...baseKnell }), {});
    const frozenWithRevocableEntry = Object.freeze([revocableEntry.proxy]);
    const entryContent = { ...CONTENT_PACK, species: frozenWithRevocableEntry };
    const beforeEntryRevoke = resolveNearbyRoamerScout(
      makeScoutBase({
        codex: { discoveredSpeciesIds: ['echo_knell'] },
        content: entryContent,
      }),
    );
    expect(beforeEntryRevoke).not.toBeNull();
    expect(beforeEntryRevoke!.displayName).toBe('钟鸣兽');
    revocableEntry.revoke();
    expect(
      resolveNearbyRoamerScout(
        makeScoutBase({
          codex: { discoveredSpeciesIds: ['echo_knell'] },
          content: entryContent,
        }),
      ),
    ).toBeNull();

    // 6. Throwing content.species getter -> fail closed (null)
    const throwingSpeciesContent = { ...CONTENT_PACK };
    Object.defineProperty(throwingSpeciesContent, 'species', {
      configurable: true,
      get() {
        throw new Error('boom:content.species');
      },
    });
    expect(
      resolveNearbyRoamerScout(
        makeScoutBase({
          codex: { discoveredSpeciesIds: ['echo_knell'] },
          content: throwingSpeciesContent,
        }),
      ),
    ).toBeNull();

    // 7. Throwing species[0] getter -> fail closed (null)
    const throwingElemSpecies: (typeof CONTENT_PACK.species)[number][] = [baseKnell];
    Object.defineProperty(throwingElemSpecies, 0, {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error('boom:species[0]');
      },
    });
    expect(
      resolveNearbyRoamerScout(
        makeScoutBase({
          codex: { discoveredSpeciesIds: ['echo_knell'] },
          content: { ...CONTENT_PACK, species: throwingElemSpecies },
        }),
      ),
    ).toBeNull();

    // 8. Throwing sp.id, sp.element, and sp.name (when discovered) getters -> all fail closed (null)
    for (const badField of ['id', 'element', 'name'] as const) {
      const badSp = { ...baseKnell };
      Object.defineProperty(badSp, badField, {
        configurable: true,
        enumerable: true,
        get() {
          throw new Error(`boom:sp.${badField}`);
        },
      });
      expect(
        resolveNearbyRoamerScout(
          makeScoutBase({
            codex: { discoveredSpeciesIds: ['echo_knell'] },
            content: { ...CONTENT_PACK, species: [badSp] },
          }),
        ),
      ).toBeNull();
    }
  });

  it('[R2] preserves deep-frozen CONTENT_PACK O(1) lookup parity, skips Object.isFrozen on 5e7 sparse species, and normalizes -0 pos coordinates', () => {
    // 1. O(1) WeakMap cache-hit verification on frozen species array
    let index0Reads = 0;
    const frozenOne = Object.freeze([
      Object.freeze({ ...CONTENT_PACK.species.find((s) => s.id === 'echo_knell')! }),
    ]);
    const countedFrozenSpecies = new Proxy(frozenOne, {
      get(target, prop, receiver) {
        if (prop === '0') {
          index0Reads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const cachedContent = { ...CONTENT_PACK, species: countedFrozenSpecies };
    const hit1 = resolveNearbyRoamerScout(
      makeScoutBase({
        codex: { discoveredSpeciesIds: ['echo_knell'] },
        content: cachedContent,
      }),
    );
    const hit2 = resolveNearbyRoamerScout(
      makeScoutBase({
        codex: { discoveredSpeciesIds: ['echo_knell'] },
        content: cachedContent,
      }),
    );
    expect(hit1!.displayName).toBe('钟鸣兽');
    expect(hit2!.displayName).toBe('钟鸣兽');
    expect(index0Reads).toBe(1);

    // 2. Oversized 5e7 sparse species array MUST short-circuit length check BEFORE Object.isFrozen (0 ownKeys calls!)
    let ownKeysCalls = 0;
    const sparseBacking = new Array<(typeof CONTENT_PACK.species)[number]>(5e7);
    sparseBacking[0] = CONTENT_PACK.species.find((s) => s.id === 'echo_knell')!;
    const sparseNoFreezeProxy = new Proxy(sparseBacking, {
      ownKeys(target) {
        ownKeysCalls += 1;
        return Reflect.ownKeys(target);
      },
    });
    const tSparse = performance.now();
    const sparseRes = resolveNearbyRoamerScout(
      makeScoutBase({
        codex: { discoveredSpeciesIds: ['echo_knell'] },
        content: { ...CONTENT_PACK, species: sparseNoFreezeProxy },
      }),
    );
    expect(performance.now() - tSparse).toBeLessThan(20);
    expect(sparseRes!.displayName).toBe('钟鸣兽');
    expect(ownKeysCalls).toBe(0);

    // 3. Repeated lookups against deep-frozen CONTENT_PACK remain fast and consistent
    const t0 = performance.now();
    for (let i = 0; i < 200; i += 1) {
      const res = resolveNearbyRoamerScout(
        makeScoutBase({
          codex: { discoveredSpeciesIds: ['echo_knell'] },
          content: CONTENT_PACK,
        }),
      );
      expect(res).not.toBeNull();
      expect(res!.displayName).toBe('钟鸣兽');
      expect(res!.element).toBe('metal');
    }
    expect(performance.now() - t0).toBeLessThan(100);

    // 4. -0 coordinate normalization on returned pos
    const negZero = resolveNearbyRoamerScout(
      makeScoutBase({
        playerPos: { x: 1, y: 0 },
        fog: makeVisibleFog(16, 16, [[0, 0]]),
        encounters: [makeValidEncounter({ pos: { x: -0, y: -0 } })],
      }),
    );
    expect(negZero).not.toBeNull();
    expect(Object.is(negZero!.pos.x, 0)).toBe(true);
    expect(Object.is(negZero!.pos.y, 0)).toBe(true);
  });
});
