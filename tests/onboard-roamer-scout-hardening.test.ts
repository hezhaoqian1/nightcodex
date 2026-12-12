/**
 * W15 Verification Suite: Explore Roamer Threat Scout Hardening
 * (`resolveNearbyRoamerScout` & `computeRoamerScoutPillRect` in `src/scenes/sceneHelpers.ts`)
 *
 * Strict RED -> GREEN coverage:
 * - [W15-1] Unreachable hotkey cap: `counterSlotNumber` strictly bounded to `[1]/[2]/[3]`
 * - [W15-2] Null / non-plain / malformed inputs & non-finite geometry crash immunity
 * - [W15-3] Sparse `1e7` DoS bounds (< 200ms) & `Array.prototype` pollution isolation
 * - [W15-4] `Object.create(proto)` prototype isolation & `Object.create(null)` compatibility
 * - [W15-5] `displayName` control-char sanitization & dangerous-key blocking -> `'未知异兽'`
 * - [W15-6] `CONTENT_PACK` & `SPECIES_LOOKUP_CACHE` WeakMap parity + static redline audit
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import type { FogState } from '../src/render/coords';
import type { ContentPack, SpeciesDef } from '../src/sim/index';
import {
  computeRoamerScoutPillRect,
  resolveNearbyRoamerScout,
  type NearbyRoamerScoutInput,
  type NearbyRoamerScoutView,
  type RoamerScoutPillRectInput,
  type StageBoxRect,
} from '../src/scenes/sceneHelpers';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/;

function makeFogGrid(
  width: number,
  height: number,
  visibleCoords: ReadonlyArray<readonly [number, number]>,
): FogState[] {
  const grid = new Array<FogState>(width * height).fill('hidden');
  for (const [x, y] of visibleCoords) {
    grid[y * width + x] = 'visible';
  }
  return grid;
}

function makeBaseScoutInput(
  overrides: Partial<NearbyRoamerScoutInput> = {},
): NearbyRoamerScoutInput {
  return {
    phase: 'explore',
    modalOpen: false,
    playerPos: { x: 8, y: 8 },
    width: 16,
    height: 16,
    fog: makeFogGrid(16, 16, [[10, 8]]),
    encounters: [
      {
        id: 'enc_1',
        speciesId: 'echo_knell', // metal (`钟鸣兽`)
        pos: { x: 10, y: 8 },
        tier: 'common',
        aiState: 'idle',
        resolved: false,
      },
    ],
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

function makeSparseArray<T>(
  length: number,
  entries: readonly (readonly [number, T])[] = [],
): T[] {
  const arr: T[] = [];
  arr.length = length;
  for (const [idx, val] of entries) {
    arr[idx] = val;
  }
  return arr;
}

function makeNullProto<T extends Record<string, unknown>>(entries: T): T {
  const obj = Object.create(null) as T;
  for (const [k, v] of Object.entries(entries)) {
    (obj as Record<string, unknown>)[k] = v;
  }
  return obj;
}

function assertValidScoutView(view: NearbyRoamerScoutView, label: string): void {
  expect(typeof view.encounterId, `${label}.encounterId`).toBe('string');
  expect(typeof view.speciesId, `${label}.speciesId`).toBe('string');
  expect(typeof view.displayName, `${label}.displayName`).toBe('string');
  expect(view.displayName.length, `${label}.displayName non-empty`).toBeGreaterThan(0);
  expect(view.displayName, `${label}.displayName control chars`).not.toMatch(CONTROL_CHAR_RE);
  expect(view.label, `${label}.label control chars`).not.toMatch(CONTROL_CHAR_RE);
  expect(view.encounterId, `${label}.encounterId control chars`).not.toMatch(CONTROL_CHAR_RE);
  expect(view.speciesId, `${label}.speciesId control chars`).not.toMatch(CONTROL_CHAR_RE);
  expect(Number.isFinite(view.distance), `${label}.distance finite`).toBe(true);
  expect(Object.is(view.distance, -0), `${label}.distance not -0`).toBe(false);
  expect(Number.isFinite(view.pos.x), `${label}.pos.x finite`).toBe(true);
  expect(Number.isFinite(view.pos.y), `${label}.pos.y finite`).toBe(true);
  expect(Object.is(view.pos.x, -0), `${label}.pos.x not -0`).toBe(false);
  expect(Object.is(view.pos.y, -0), `${label}.pos.y not -0`).toBe(false);
  expect(['metal', 'wood', 'water', 'fire', 'earth']).toContain(view.element);
  expect(['common', 'elite', 'boss']).toContain(view.tier);
  expect(view.elementLabel).toMatch(/^[金木水火土]行$/);
  expect([null, 1, 2, 3], `${label}.counterSlotNumber`).toContain(view.counterSlotNumber);
  expect(view.label).not.toContain('undefined');
  expect(view.label).not.toContain('NaN');
  expect(view.label).not.toContain('Symbol(');
}

function assertFiniteRect(rect: StageBoxRect, label: string): void {
  expect(Number.isFinite(rect.x), `${label}.x finite`).toBe(true);
  expect(Number.isFinite(rect.y), `${label}.y finite`).toBe(true);
  expect(Number.isFinite(rect.width), `${label}.width finite`).toBe(true);
  expect(Number.isFinite(rect.height), `${label}.height finite`).toBe(true);
  expect(Object.is(rect.x, -0), `${label}.x not -0`).toBe(false);
  expect(Object.is(rect.y, -0), `${label}.y not -0`).toBe(false);
  expect(rect.width, `${label}.width >= 120`).toBeGreaterThanOrEqual(120);
  expect(rect.height, `${label}.height >= 22`).toBeGreaterThanOrEqual(22);
}

// =============================================================================
// [W15-1] Unreachable hotkey cap (`[1]/[2]/[3]` only)
// =============================================================================

describe('[W15-1] Unreachable hotkey cap (counterSlotNumber strictly bounded to 1..3)', () => {
  it('never suggests unreachable [4] counter hotkey when lead is countered or neutral and counter is at index >= 3', () => {
    // Disadvantage case: wood lead vs metal foe, only living fire counter is at slot 4 (index 3)
    const dangerRes = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        party: {
          activeIndex: 0,
          members: [
            { speciesId: 'corrode_moss', element: 'wood', hp: 65 },
            { speciesId: 'echo_eave', element: 'metal', hp: 60 },
            { speciesId: 'seal_stele', element: 'earth', hp: 60 },
            { speciesId: 'ember_candle', element: 'fire', hp: 55 }, // slot 4 (unreachable!)
          ],
        },
      }),
    );
    expect(dangerRes).not.toBeNull();
    expect(dangerRes!.matchup).toBe('disadvantage');
    expect(dangerRes!.tone).toBe('danger');
    expect(dangerRes!.counterSlotNumber).toBeNull();
    expect(dangerRes!.matchupTag).toBe('领队遭克 ▼');
    expect(dangerRes!.label).not.toContain('[4]');
    assertValidScoutView(dangerRes!, 'danger slot 4 unreachable');

    // Neutral case: metal lead vs metal foe, fainted counter at slot 2, living counter at slot 4 (index 3)
    const neutralRes = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        party: {
          activeIndex: 0,
          members: [
            { speciesId: 'echo_eave', element: 'metal', hp: 60 },
            { speciesId: 'ember_candle', element: 'fire', hp: 0 }, // fainted at slot 2
            { speciesId: 'seal_stele', element: 'earth', hp: 60 },
            { speciesId: 'ember_wick', element: 'fire', hp: 50 }, // slot 4 (unreachable!)
            { speciesId: 'ember_candle', element: 'fire', hp: 50 }, // slot 5 (unreachable!)
          ],
        },
      }),
    );
    expect(neutralRes).not.toBeNull();
    expect(neutralRes!.matchup).toBe('neutral');
    expect(neutralRes!.tone).toBe('neutral');
    expect(neutralRes!.counterSlotNumber).toBeNull();
    expect(neutralRes!.matchupTag).toBe('五行平势');
    expect(neutralRes!.label).not.toContain('[4]');
    expect(neutralRes!.label).not.toContain('[5]');
    assertValidScoutView(neutralRes!, 'neutral slot 4/5 unreachable');

    // Still suggests reachable slot [3] even when party has > 3 members
    const reachableSlot3 = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        party: {
          activeIndex: 0,
          members: [
            { speciesId: 'corrode_moss', element: 'wood', hp: 65 },
            { speciesId: 'seal_stele', element: 'earth', hp: 60 },
            { speciesId: 'ember_candle', element: 'fire', hp: 55 }, // reachable slot 3
            { speciesId: 'ember_wick', element: 'fire', hp: 55 }, // slot 4
          ],
        },
      }),
    );
    expect(reachableSlot3).not.toBeNull();
    expect(reachableSlot3!.counterSlotNumber).toBe(3);
    expect(reachableSlot3!.matchupTag).toBe('遭克 · 按[3]换克制');
    assertValidScoutView(reachableSlot3!, 'reachable slot 3 with 4 members');
  });

  it('ignores sparse out-of-range counter slots and malformed activeIndex values safely', () => {
    const sparseMembers = makeSparseArray<{ speciesId?: string; element: 'metal' | 'wood' | 'fire'; hp: number }>(
      10,
      [
        [0, { speciesId: 'corrode_moss', element: 'wood', hp: 65 }],
        [7, { speciesId: 'ember_candle', element: 'fire', hp: 55 }],
      ],
    );
    const sparseRes = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        party: {
          activeIndex: 0,
          members: sparseMembers,
        },
      }),
    );
    expect(sparseRes).not.toBeNull();
    expect(sparseRes!.counterSlotNumber).toBeNull();
    expect(sparseRes!.matchupTag).toBe('领队遭克 ▼');
    assertValidScoutView(sparseRes!, 'sparse slot 8 unreachable');

    for (const badActiveIndex of [-1, 1.5, NaN, Infinity, 99, '0', Symbol('idx')] as unknown[]) {
      const res = resolveNearbyRoamerScout(
        makeBaseScoutInput({
          party: {
            activeIndex: badActiveIndex as number,
            members: [
              // wood is countered by metal echo_knell; if '0' were accepted, matchup would be 'disadvantage' ('遭克 · 按[2]换克制')!
              { speciesId: 'corrode_moss', element: 'wood', hp: 60 },
              { speciesId: 'ember_candle', element: 'fire', hp: 55 },
              { speciesId: 'seal_stele', element: 'earth', hp: 60 },
              { speciesId: 'ember_wick', element: 'fire', hp: 55 },
            ],
          },
        }),
      );
      expect(res).not.toBeNull();
      expect(res!.matchup).toBe('neutral');
      expect(res!.counterSlotNumber).toBe(2);
      expect(res!.matchupTag).toBe('可按[2]切克制首发');
      assertValidScoutView(res!, `bad activeIndex ${String(badActiveIndex)}`);
    }
  });
});

// =============================================================================
// [W15-2] Null / non-plain / malformed inputs & non-finite geometry immunity
// =============================================================================

describe('[W15-2] Null, non-plain, Symbol & non-finite input crash immunity', () => {
  it('resolveNearbyRoamerScout returns null without throwing on null, primitives, arrays, built-ins, or missing sub-objects', () => {
    const malformedInputs: readonly unknown[] = [
      null,
      undefined,
      0,
      42,
      'explore',
      true,
      [],
      Symbol('input'),
      new Date(),
      new Map(),
      new Set(),
      {},
      { phase: 'explore', playerPos: null, encounters: [], party: { activeIndex: 0, members: [{ element: 'metal', hp: 50 }] } },
      { phase: 'explore', playerPos: undefined, encounters: [], party: { activeIndex: 0, members: [{ element: 'metal', hp: 50 }] } },
      { phase: 'explore', playerPos: { x: NaN, y: 8 }, encounters: [], party: { activeIndex: 0, members: [{ element: 'metal', hp: 50 }] } },
      { phase: 'explore', playerPos: { x: Infinity, y: 8 }, encounters: [], party: { activeIndex: 0, members: [{ element: 'metal', hp: 50 }] } },
      { phase: 'explore', playerPos: { x: Symbol('x'), y: 8 }, encounters: [], party: { activeIndex: 0, members: [{ element: 'metal', hp: 50 }] } },
      makeBaseScoutInput({ encounters: null as unknown as NearbyRoamerScoutInput['encounters'] }),
      makeBaseScoutInput({ encounters: undefined as unknown as NearbyRoamerScoutInput['encounters'] }),
      makeBaseScoutInput({ encounters: {} as unknown as NearbyRoamerScoutInput['encounters'] }),
      makeBaseScoutInput({ encounters: Symbol('enc') as unknown as NearbyRoamerScoutInput['encounters'] }),
      makeBaseScoutInput({ party: null as unknown as NearbyRoamerScoutInput['party'] }),
      makeBaseScoutInput({ party: { activeIndex: 0, members: null as unknown as [] } }),
      makeBaseScoutInput({ party: { activeIndex: 0, members: {} as unknown as [] } }),
    ];

    for (const raw of malformedInputs) {
      expect(() => resolveNearbyRoamerScout(raw as NearbyRoamerScoutInput)).not.toThrow();
      expect(resolveNearbyRoamerScout(raw as NearbyRoamerScoutInput)).toBeNull();
    }
  });

  it('survives enc.pos == null, codex.entries[speciesId] == null, Symbol speciesId/id/tier/element, and throwing isTileVisible', () => {
    // 1. enc.pos == null / malformed encounters skipped cleanly without crashing
    const skipNullPos = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        encounters: [
          null as unknown as NearbyRoamerScoutInput['encounters'][0],
          { id: 'bad_null_pos', speciesId: 'echo_knell', pos: null as unknown as { x: number; y: number }, tier: 'common', resolved: false },
          { id: 'bad_nan_pos', speciesId: 'echo_knell', pos: { x: NaN, y: 8 }, tier: 'common', resolved: false },
          { id: 'bad_sym_pos', speciesId: 'echo_knell', pos: { x: Symbol('x') as unknown as number, y: 8 }, tier: 'common', resolved: false },
          { id: 'good_enc', speciesId: 'echo_knell', pos: { x: 10, y: 8 }, tier: 'common', resolved: false },
        ],
      }),
    );
    expect(skipNullPos).not.toBeNull();
    expect(skipNullPos!.encounterId).toBe('good_enc');
    assertValidScoutView(skipNullPos!, 'skip null pos');

    // 2. codex.entries[speciesId] = null / primitive / Symbol counts MUST NOT throw TypeError
    for (const badEntry of [
      null,
      undefined,
      'bad',
      123,
      [],
      Symbol('entry'),
      { seenCount: Symbol('seen'), pactedCount: Symbol('pacted') },
      { seenCount: NaN, pactedCount: Infinity },
    ] as unknown[]) {
      const res = resolveNearbyRoamerScout(
        makeBaseScoutInput({
          codex: {
            entries: {
              echo_knell: badEntry as NonNullable<NearbyRoamerScoutInput['codex']>['entries'] extends
                | Record<string, infer V>
                | undefined
                ? V
                : never,
            },
          },
        }),
      );
      expect(res).not.toBeNull();
      expect(res!.discovered).toBe(false);
      expect(res!.displayName).toBe('未知异兽');
      assertValidScoutView(res!, 'bad codex entry');
    }

    // 3. Symbol / non-string bestEnc.speciesId, id, tier, element, malformed content
    for (const badSpeciesId of [Symbol('sp'), null, undefined, 42, {}] as unknown[]) {
      const res = resolveNearbyRoamerScout(
        makeBaseScoutInput({
          content: Symbol('content') as unknown as ContentPack,
          encounters: [
            {
              id: Symbol('id') as unknown as string,
              speciesId: badSpeciesId as string,
              element: Symbol('el') as unknown as 'metal',
              tier: Symbol('tier') as unknown as 'common',
              pos: { x: 10, y: 8 },
              resolved: false,
            },
          ],
        }),
      );
      expect(res).not.toBeNull();
      expect(res!.encounterId).toBe('');
      expect(res!.speciesId).toBe('');
      expect(res!.tier).toBe('common');
      expect(res!.element).toBe('metal');
      expect(res!.discovered).toBe(false);
      expect(res!.displayName).toBe('未知异兽');
      assertValidScoutView(res!, `bad speciesId ${String(badSpeciesId)}`);
    }

    // 4. Invalid speciesDef.element (Symbol / unknown string) falls back safely instead of producing `undefined行` or throwing
    const badSpeciesDefRes = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        content: {
          ...CONTENT_PACK,
          species: [
            {
              ...CONTENT_PACK.species[0]!,
              id: 'echo_knell',
              name: '钟鸣兽',
              element: Symbol('bad_el') as unknown as 'metal',
            },
          ],
        },
        codex: { discoveredSpeciesIds: ['echo_knell'] },
      }),
    );
    expect(badSpeciesDefRes).not.toBeNull();
    expect(badSpeciesDefRes!.element).toBe('metal');
    expect(badSpeciesDefRes!.elementLabel).toBe('金行');
    assertValidScoutView(badSpeciesDefRes!, 'invalid speciesDef element');

    // 5. Throwing isTileVisible callback fails closed
    const throwingVis = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        fog: undefined,
        isTileVisible: () => {
          throw new Error('boom');
        },
      }),
    );
    expect(throwingVis).toBeNull();
  });

  it('computeRoamerScoutPillRect survives null/primitive inputs, missing playerPos/roamerPos, and NaN/Infinity/Symbol dimensions', () => {
    const malformedRectInputs: readonly unknown[] = [
      null,
      undefined,
      0,
      'bad',
      true,
      [],
      Symbol('rect'),
      new Date(),
      {},
      {
        roamerPos: null,
        playerPos: null,
        roamerCenterX: 640,
        roamerCenterY: 300,
        tileSize: 52,
        hasStatusPill: true,
        pillWidth: 240,
      },
      {
        roamerPos: { x: NaN, y: Infinity },
        playerPos: { x: -Infinity, y: Symbol('y') },
        roamerCenterX: NaN,
        roamerCenterY: Infinity,
        tileSize: -Infinity,
        hasStatusPill: true,
        pillWidth: NaN,
        pillHeight: Infinity,
        viewportWidth: NaN,
        viewportHeight: -Infinity,
        hasTopBanner: true,
        hasRelicToast: true,
        hasBottomPromptPill: true,
      },
      {
        roamerPos: { x: 8, y: 4 },
        playerPos: { x: 8, y: 5 },
        roamerCenterX: 1e308,
        roamerCenterY: -1e308,
        tileSize: 1e308,
        hasStatusPill: true,
        pillWidth: 1e308,
        pillHeight: 1e308,
        viewportWidth: 1e308,
        viewportHeight: 1e308,
        hasTopBanner: true,
        hasRelicToast: true,
        hasBottomPromptPill: true,
      },
      {
        roamerPos: { x: -0, y: -0 },
        playerPos: { x: -0, y: -0 },
        roamerCenterX: Symbol('cx'),
        roamerCenterY: Symbol('cy'),
        tileSize: Symbol('ts'),
        hasStatusPill: false,
        pillWidth: Symbol('pw'),
        pillHeight: Symbol('ph'),
        viewportWidth: 0,
        viewportHeight: -50,
      },
    ];

    for (let i = 0; i < malformedRectInputs.length; i += 1) {
      const raw = malformedRectInputs[i];
      expect(() => computeRoamerScoutPillRect(raw as RoamerScoutPillRectInput)).not.toThrow();
      const rect = computeRoamerScoutPillRect(raw as RoamerScoutPillRectInput);
      assertFiniteRect(rect, `malformedRectInputs[${i}]`);
    }
  });
});

// =============================================================================
// [W15-3] Sparse `1e7` DoS bounds (< 200ms) & `Array.prototype` pollution
// =============================================================================

describe('[W15-3] Sparse 1e7 DoS bounds (< 200ms) & Array.prototype pollution isolation', () => {
  it('bounds members (12 / hotkey 3), encounters (1024), content.species (4096), discoveredSpeciesIds (1024), and fog/visible under 1e7 sparse arrays (< 200ms)', () => {
    // 1. Sparse 1e7 members: valid living lead at 0, living counter at 1_000_000 (unreachable & beyond cap 12)
    const sparseMembers = makeSparseArray<{ speciesId?: string; element: 'wood' | 'fire'; hp: number }>(
      1e7,
      [
        [0, { speciesId: 'corrode_moss', element: 'wood', hp: 65 }],
        [1_000_000, { speciesId: 'ember_candle', element: 'fire', hp: 55 }],
      ],
    );

    // 2. Sparse 1e7 encounters: valid idle at index 100, closer chasing at index 1025 (beyond cap 1024)
    const sparseEncounters = makeSparseArray<NearbyRoamerScoutInput['encounters'][0]>(1e7, [
      [
        100,
        {
          id: 'enc_in_cap',
          speciesId: 'echo_knell',
          pos: { x: 10, y: 8 },
          tier: 'common',
          aiState: 'idle',
          resolved: false,
        },
      ],
      [
        1025,
        {
          id: 'enc_past_cap',
          speciesId: 'ember_candle',
          pos: { x: 9, y: 8 },
          tier: 'boss',
          aiState: 'chasing',
          resolved: false,
        },
      ],
    ]);

    // 3. Sparse 1e7 content.species: valid species at index 50, decoy override at index 4097 (beyond cap 4096)
    const sparseSpecies = makeSparseArray<SpeciesDef>(1e7, [
      [50, { ...CONTENT_PACK.species[0]!, id: 'echo_knell', name: '钟鸣兽', element: 'metal' }],
      [4097, { ...CONTENT_PACK.species[0]!, id: 'echo_knell', name: '越界假名', element: 'fire' }],
    ]);

    // 4. Sparse 1e7 discoveredSpeciesIds: valid id at index 1025 (beyond cap 1024) MUST NOT be scanned
    const sparseDiscoveredBeyondCap = makeSparseArray<string>(1e7, [[1025, 'echo_knell']]);

    // 5. Sparse 1e7 fog array with only tiles (10, 8) and (9, 8) visible
    const sparseFog = makeSparseArray<FogState>(1e7, [
      [8 * 16 + 10, 'visible'],
      [8 * 16 + 9, 'visible'],
    ]);

    // 6. Sparse 1e7 discoveredSpeciesIds within cap (index 500 <= 1023) IS discovered
    const sparseDiscoveredInCap = makeSparseArray<string>(1e7, [[500, 'echo_knell']]);

    const inputBeyondCap = makeBaseScoutInput({
      fog: sparseFog,
      encounters: sparseEncounters,
      party: { activeIndex: 0, members: sparseMembers },
      codex: { discoveredSpeciesIds: sparseDiscoveredBeyondCap },
      content: { ...CONTENT_PACK, species: sparseSpecies },
    });
    const inputInCap = makeBaseScoutInput({
      fog: sparseFog,
      encounters: sparseEncounters,
      party: { activeIndex: 0, members: sparseMembers },
      codex: { discoveredSpeciesIds: sparseDiscoveredInCap },
      content: { ...CONTENT_PACK, species: sparseSpecies },
    });

    const startMs = performance.now();
    const resBeyondCap = resolveNearbyRoamerScout(inputBeyondCap);
    const resInCap = resolveNearbyRoamerScout(inputInCap);
    const elapsedMs = performance.now() - startMs;
    expect(elapsedMs, `1e7 sparse suite took ${elapsedMs.toFixed(1)}ms`).toBeLessThan(200);

    expect(resBeyondCap).not.toBeNull();
    expect(resBeyondCap!.encounterId).toBe('enc_in_cap');
    expect(resBeyondCap!.element).toBe('metal');
    expect(resBeyondCap!.discovered).toBe(false);
    expect(resBeyondCap!.displayName).toBe('未知异兽');
    expect(resBeyondCap!.counterSlotNumber).toBeNull();
    assertValidScoutView(resBeyondCap!, '1e7 sparse beyond cap');

    expect(resInCap).not.toBeNull();
    expect(resInCap!.encounterId).toBe('enc_in_cap');
    expect(resInCap!.discovered).toBe(true);
    expect(resInCap!.displayName).toBe('钟鸣兽');
    assertValidScoutView(resInCap!, '1e7 sparse in cap');
  });

  it('blocks Array.prototype pollution across members, encounters, content.species, discoveredSpeciesIds, fog, and visible', () => {
    const arrProto = Array.prototype as unknown as Record<number, unknown>;
    const saved0 = Object.getOwnPropertyDescriptor(arrProto, 0);
    const saved1 = Object.getOwnPropertyDescriptor(arrProto, 1);

    try {
      // A. Polluted Array.prototype[0] as living party member -> empty sparse members must return null
      arrProto[0] = { speciesId: 'ember_candle', element: 'fire', hp: 99 };
      const protoMemberRes = resolveNearbyRoamerScout(
        makeBaseScoutInput({
          party: { activeIndex: 0, members: makeSparseArray(1e7) },
        }),
      );
      expect(protoMemberRes).toBeNull();

      // B. Polluted Array.prototype[1] as counter bench member -> sparse hole at [1] must NOT suggest [2]
      arrProto[1] = { speciesId: 'ember_candle', element: 'fire', hp: 99 };
      const protoCounterRes = resolveNearbyRoamerScout(
        makeBaseScoutInput({
          party: {
            activeIndex: 0,
            members: makeSparseArray(3, [[0, { speciesId: 'corrode_moss', element: 'wood', hp: 65 }]]),
          },
        }),
      );
      expect(protoCounterRes).not.toBeNull();
      expect(protoCounterRes!.counterSlotNumber).toBeNull();
      expect(protoCounterRes!.matchupTag).toBe('领队遭克 ▼');

      // C. Polluted Array.prototype[0] as encounter -> empty sparse encounters must return null
      arrProto[0] = {
        id: 'proto_enc',
        speciesId: 'echo_knell',
        pos: { x: 10, y: 8 },
        tier: 'boss',
        aiState: 'chasing',
        resolved: false,
      };
      const protoEncRes = resolveNearbyRoamerScout(
        makeBaseScoutInput({
          encounters: makeSparseArray(1e7),
        }),
      );
      expect(protoEncRes).toBeNull();

      // D. Polluted Array.prototype[0] as speciesDef -> empty sparse content.species must NOT leak fake species
      arrProto[0] = { id: 'echo_knell', name: '原型伪兽', element: 'fire' };
      const protoSpeciesRes = resolveNearbyRoamerScout(
        makeBaseScoutInput({
          codex: { discoveredSpeciesIds: ['echo_knell'] },
          content: { ...CONTENT_PACK, species: makeSparseArray<SpeciesDef>(1e7) },
        }),
      );
      expect(protoSpeciesRes).not.toBeNull();
      expect(protoSpeciesRes!.displayName).toBe('echo_knell');
      expect(protoSpeciesRes!.displayName).not.toBe('原型伪兽');
      expect(protoSpeciesRes!.element).toBe('metal');

      // E. Polluted Array.prototype[0] as discovered speciesId -> empty sparse discoveredSpeciesIds must stay undiscovered
      arrProto[0] = 'echo_knell';
      const protoDiscRes = resolveNearbyRoamerScout(
        makeBaseScoutInput({
          codex: { discoveredSpeciesIds: makeSparseArray<string>(1e7) },
        }),
      );
      expect(protoDiscRes).not.toBeNull();
      expect(protoDiscRes!.discovered).toBe(false);
      expect(protoDiscRes!.displayName).toBe('未知异兽');

      // F. Polluted Array.prototype[0] as fog='visible' -> sparse fog at tile (0,0) must fail closed
      arrProto[0] = 'visible';
      const protoFogRes = resolveNearbyRoamerScout(
        makeBaseScoutInput({
          playerPos: { x: 1, y: 0 },
          fog: makeSparseArray<FogState>(1e7),
          encounters: [
            { id: 'at_origin', speciesId: 'echo_knell', pos: { x: 0, y: 0 }, tier: 'common', resolved: false },
          ],
        }),
      );
      expect(protoFogRes).toBeNull();

      // G. Polluted Array.prototype[0] as visible=true -> sparse visible at tile (0,0) must fail closed
      arrProto[0] = true;
      const protoVisRes = resolveNearbyRoamerScout(
        makeBaseScoutInput({
          playerPos: { x: 1, y: 0 },
          fog: undefined,
          visible: makeSparseArray<boolean>(1e7),
          encounters: [
            { id: 'at_origin', speciesId: 'echo_knell', pos: { x: 0, y: 0 }, tier: 'common', resolved: false },
          ],
        }),
      );
      expect(protoVisRes).toBeNull();

      // H. Non-array fog / visible array-like objects must fail closed
      const arrayLikeFog = resolveNearbyRoamerScout(
        makeBaseScoutInput({
          playerPos: { x: 1, y: 0 },
          fog: { 0: 'visible', length: 256 } as unknown as FogState[],
          encounters: [
            { id: 'at_origin', speciesId: 'echo_knell', pos: { x: 0, y: 0 }, tier: 'common', resolved: false },
          ],
        }),
      );
      expect(arrayLikeFog).toBeNull();

      const arrayLikeVis = resolveNearbyRoamerScout(
        makeBaseScoutInput({
          playerPos: { x: 1, y: 0 },
          fog: undefined,
          visible: { 0: true, length: 256 } as unknown as boolean[],
          encounters: [
            { id: 'at_origin', speciesId: 'echo_knell', pos: { x: 0, y: 0 }, tier: 'common', resolved: false },
          ],
        }),
      );
      expect(arrayLikeVis).toBeNull();
    } finally {
      if (saved0) {
        Object.defineProperty(arrProto, 0, saved0);
      } else {
        delete arrProto[0];
      }
      if (saved1) {
        Object.defineProperty(arrProto, 1, saved1);
      } else {
        delete arrProto[1];
      }
    }
  });
});

// =============================================================================
// [W15-4] `Object.create(proto)` isolation & `Object.create(null)` compatibility
// =============================================================================

describe('[W15-4] Prototype isolation (Object.create(proto)) & null-prototype (Object.create(null)) compatibility', () => {
  it('blocks prototype-inherited fields on input, party, member, encounter, codex, speciesDef, and pill rect input', () => {
    // 1. Inherited `phase: 'explore'` MUST NOT pass phase check
    const inheritedPhaseInput = Object.create({ phase: 'explore' }) as Record<string, unknown>;
    const base = makeBaseScoutInput();
    inheritedPhaseInput.playerPos = base.playerPos;
    inheritedPhaseInput.width = base.width;
    inheritedPhaseInput.height = base.height;
    inheritedPhaseInput.fog = base.fog;
    inheritedPhaseInput.encounters = base.encounters;
    inheritedPhaseInput.party = base.party;
    expect(resolveNearbyRoamerScout(inheritedPhaseInput as unknown as NearbyRoamerScoutInput)).toBeNull();

    // 2. Inherited `modalOpen: true` MUST NOT suppress valid own explore scout
    const inheritedModalInput = Object.create({ modalOpen: true }) as Record<string, unknown>;
    Object.assign(inheritedModalInput, makeBaseScoutInput({ modalOpen: undefined }));
    delete inheritedModalInput.modalOpen;
    const modalIgnored = resolveNearbyRoamerScout(
      inheritedModalInput as unknown as NearbyRoamerScoutInput,
    );
    expect(modalIgnored).not.toBeNull();
    expect(modalIgnored!.encounterId).toBe('enc_1');

    // 3. Inherited `activeIndex`, `hp`, `element` on party & members MUST NOT penetrate
    const inheritedParty = Object.create({ activeIndex: 0 }) as Record<string, unknown>;
    const protoOnlyLiving = Object.create({ hp: 99, element: 'fire' }) as {
      hp: number;
      element: 'fire';
    };
    const protoElementOnly = Object.assign(Object.create({ element: 'fire' }), {
      hp: 60,
    }) as { hp: number; element: 'fire' };
    inheritedParty.members = [protoOnlyLiving, protoElementOnly];

    const partyProtoRes = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        party: inheritedParty as unknown as NearbyRoamerScoutInput['party'],
      }),
    );
    expect(partyProtoRes).not.toBeNull();
    // Neither member should supply an inherited `fire` counter or inherited `activeIndex: 0` lead!
    expect(partyProtoRes!.matchup).toBe('neutral');
    expect(partyProtoRes!.counterSlotNumber).toBeNull();
    expect(partyProtoRes!.matchupTag).toBe('五行平势');

    // When ALL members only have inherited hp, hasAnyLivingAlly MUST be false -> returns null
    const allProtoHpRes = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        party: {
          activeIndex: 0,
          members: [protoOnlyLiving],
        },
      }),
    );
    expect(allProtoHpRes).toBeNull();

    // 4. Inherited `resolved: true`, `tier: 'boss'`, `aiState: 'chasing'`, `chasing: true`, `element: 'fire'`
    //    on encounter MUST NOT penetrate
    const inheritedEnc = Object.create({
      resolved: true,
      tier: 'boss',
      aiState: 'chasing',
      chasing: true,
      element: 'fire',
    }) as Record<string, unknown>;
    inheritedEnc.id = 'own_enc';
    inheritedEnc.speciesId = 'custom_unknown';
    inheritedEnc.pos = { x: 10, y: 8 };

    const encProtoRes = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        content: undefined,
        encounters: [inheritedEnc as unknown as NearbyRoamerScoutInput['encounters'][0]],
      }),
    );
    expect(encProtoRes).not.toBeNull();
    expect(encProtoRes!.encounterId).toBe('own_enc');
    expect(encProtoRes!.isBoss).toBe(false);
    expect(encProtoRes!.isChasing).toBe(false);
    expect(encProtoRes!.tier).toBe('common');
    expect(encProtoRes!.element).toBe('metal'); // fallback, NOT inherited 'fire'!

    // [05e19911 P2-1] Method-style isTileVisible reading `this` (input) must preserve `this` binding
    const methodVisInput: NearbyRoamerScoutInput = {
      ...makeBaseScoutInput(),
      fog: undefined,
      visible: undefined,
      isTileVisible(this: NearbyRoamerScoutInput, pos: { readonly x: number; readonly y: number }): boolean {
        return this.phase === 'explore' && pos.x === 10 && pos.y === 8;
      },
    };
    const methodVisRes = resolveNearbyRoamerScout(methodVisInput);
    expect(methodVisRes).not.toBeNull();
    expect(methodVisRes!.encounterId).toBe('enc_1');

    // 5. Inherited `seenCount` / `pactedCount` on codex entry, inherited `discoveredSpeciesIds` on codex,
    //    inherited `has` on discoveredSpeciesIds, and inherited `name` / `element` on speciesDef MUST NOT penetrate
    const protoEntry = Object.create({ seenCount: 5, pactedCount: 2 }) as {
      speciesId: string;
      seenCount: number;
      pactedCount: number;
      discoveredAffixes: string[];
    };
    const protoEntryRes = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        codex: { entries: { echo_knell: protoEntry } },
      }),
    );
    expect(protoEntryRes).not.toBeNull();
    expect(protoEntryRes!.discovered).toBe(false);
    expect(protoEntryRes!.displayName).toBe('未知异兽');

    const protoCodex = Object.create({
      discoveredSpeciesIds: ['echo_knell'],
      entries: { echo_knell: { speciesId: 'echo_knell', seenCount: 3, pactedCount: 1, discoveredAffixes: [] } },
    }) as NearbyRoamerScoutInput['codex'];
    const protoCodexRes = resolveNearbyRoamerScout(makeBaseScoutInput({ codex: protoCodex }));
    expect(protoCodexRes).not.toBeNull();
    expect(protoCodexRes!.discovered).toBe(false);
    expect(protoCodexRes!.displayName).toBe('未知异兽');

    const protoSet = Object.create({ has: () => true }) as ReadonlySet<string>;
    const protoSetRes = resolveNearbyRoamerScout(
      makeBaseScoutInput({ codex: { discoveredSpeciesIds: protoSet } }),
    );
    expect(protoSetRes).not.toBeNull();
    expect(protoSetRes!.discovered).toBe(false);
    expect(protoSetRes!.displayName).toBe('未知异兽');

    const protoSpeciesDef = Object.create({ name: '原型偷渡兽', element: 'fire' }) as Record<
      string,
      unknown
    >;
    protoSpeciesDef.id = 'echo_knell';
    const protoSpeciesNameRes = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        codex: { discoveredSpeciesIds: ['echo_knell'] },
        content: {
          ...CONTENT_PACK,
          species: [protoSpeciesDef as unknown as SpeciesDef],
        },
      }),
    );
    expect(protoSpeciesNameRes).not.toBeNull();
    expect(protoSpeciesNameRes!.discovered).toBe(true);
    expect(protoSpeciesNameRes!.displayName).toBe('echo_knell');
    expect(protoSpeciesNameRes!.displayName).not.toBe('原型偷渡兽');
    expect(protoSpeciesNameRes!.element).toBe('metal');

    // 6. computeRoamerScoutPillRect ignores prototype-inherited flags/dimensions
    const protoRectInput = Object.create({
      hasTopBanner: true,
      hasRelicToast: true,
      hasBottomPromptPill: true,
      hasStatusPill: true,
      pillWidth: 500,
      pillHeight: 80,
      roamerCenterX: 100,
      roamerCenterY: 100,
    }) as RoamerScoutPillRectInput;
    const rectFromProto = computeRoamerScoutPillRect(protoRectInput);
    const rectFromEmpty = computeRoamerScoutPillRect({} as RoamerScoutPillRectInput);
    expect(rectFromProto).toEqual(rectFromEmpty);
    assertFiniteRect(rectFromProto, 'rect from proto');
  });

  it('is 100% compatible with Object.create(null) across every nested record', () => {
    const nullSpeciesDef = makeNullProto({
      id: 'echo_knell',
      name: '钟鸣兽',
      element: 'metal',
    });
    const nullContent = makeNullProto({
      version: 1,
      species: [nullSpeciesDef],
      skills: [],
      affixes: [],
      relics: [],
      encounters: [],
    });
    const nullCodexEntry = makeNullProto({
      speciesId: 'echo_knell',
      seenCount: 2,
      pactedCount: 0,
      discoveredAffixes: [],
    });
    const nullEntries = makeNullProto({
      echo_knell: nullCodexEntry,
    });
    const nullCodex = makeNullProto({
      entries: nullEntries,
    });
    const nullPlayerPos = makeNullProto({ x: 8, y: 8 });
    const nullEncPos = makeNullProto({ x: 10, y: 8 });
    const nullEnc = makeNullProto({
      id: 'null_proto_boss',
      speciesId: 'echo_knell',
      pos: nullEncPos,
      tier: 'boss',
      aiState: 'chasing',
      resolved: false,
    });
    const nullLead = makeNullProto({ speciesId: 'corrode_moss', element: 'wood', hp: 65 });
    const nullBench = makeNullProto({ speciesId: 'ember_candle', element: 'fire', hp: 55 });
    const nullParty = makeNullProto({
      activeIndex: 0,
      members: [nullLead, nullBench],
    });
    const nullInput = makeNullProto({
      phase: 'explore',
      modalOpen: false,
      playerPos: nullPlayerPos,
      width: 16,
      height: 16,
      fog: makeFogGrid(16, 16, [[10, 8]]),
      encounters: [nullEnc],
      party: nullParty,
      codex: nullCodex,
      content: nullContent,
    });

    const scout = resolveNearbyRoamerScout(nullInput as unknown as NearbyRoamerScoutInput);
    expect(scout).not.toBeNull();
    expect(scout!.encounterId).toBe('null_proto_boss');
    expect(scout!.discovered).toBe(true);
    expect(scout!.displayName).toBe('钟鸣兽');
    expect(scout!.element).toBe('metal');
    expect(scout!.isBoss).toBe(true);
    expect(scout!.isChasing).toBe(true);
    expect(scout!.counterSlotNumber).toBe(2);
    expect(scout!.matchupTag).toBe('遭克 · 按[2]换克制');
    expect(scout!.label).toBe('镇守 · 钟鸣兽 · 金行 · 遭克 · 按[2]换克制');
    assertValidScoutView(scout!, 'null-proto scout');

    const nullRectInput = makeNullProto({
      roamerPos: makeNullProto({ x: 8, y: 7 }),
      playerPos: makeNullProto({ x: 8, y: 8 }),
      roamerCenterX: 640,
      roamerCenterY: 308,
      tileSize: 52,
      hasStatusPill: true,
      pillWidth: 240,
      pillHeight: 24,
      hasTopBanner: false,
      hasRelicToast: false,
      hasBottomPromptPill: false,
    });
    const plainRect = computeRoamerScoutPillRect({
      roamerPos: { x: 8, y: 7 },
      playerPos: { x: 8, y: 8 },
      roamerCenterX: 640,
      roamerCenterY: 308,
      tileSize: 52,
      hasStatusPill: true,
      pillWidth: 240,
      pillHeight: 24,
      hasTopBanner: false,
      hasRelicToast: false,
      hasBottomPromptPill: false,
    });
    const nullRect = computeRoamerScoutPillRect(nullRectInput as unknown as RoamerScoutPillRectInput);
    expect(nullRect).toEqual(plainRect);
    assertFiniteRect(nullRect, 'null-proto rect');
  });
});

// =============================================================================
// [W15-5] `displayName` control-char sanitization & dangerous-key blocking
// =============================================================================

describe('[W15-5] displayName control-char sanitization & dangerous-key fallback', () => {
  const DANGEROUS_DISPLAY_KEYS: readonly string[] = [
    '__proto__',
    '__PROTO__',
    'constructor',
    'CoNsTrUcToR',
    'prototype',
    'ProToTyPe',
    'toString',
    'TOSTRING',
    'valueOf',
    'VALUEOF',
    'hasOwnProperty',
    'HASOWNPROPERTY',
    'undefined',
    'UNDEFINED',
    'NaN',
    'nan',
    'null',
    'NULL',
    '\u0000__proto__\u0007',
    '  \u001fconstructor\u007f  ',
  ];

  it('blocks every dangerous key (case-insensitive) in speciesDef.name and fallback speciesId -> 未知异兽', () => {
    for (const dangerous of DANGEROUS_DISPLAY_KEYS) {
      // Via speciesDef.name
      const viaDef = resolveNearbyRoamerScout(
        makeBaseScoutInput({
          codex: { discoveredSpeciesIds: ['echo_knell'] },
          content: {
            ...CONTENT_PACK,
            species: [
              { ...CONTENT_PACK.species[0]!, id: 'echo_knell', name: dangerous, element: 'metal' },
            ],
          },
        }),
      );
      expect(viaDef, `viaDef ${JSON.stringify(dangerous)}`).not.toBeNull();
      expect(viaDef!.discovered).toBe(true);
      expect(viaDef!.displayName, `viaDef ${JSON.stringify(dangerous)}`).toBe('未知异兽');
      expect(viaDef!.label).toMatch(/^未知异兽 · 金行 · /);
      assertValidScoutView(viaDef!, `viaDef ${JSON.stringify(dangerous)}`);

      // Via fallback speciesId (when content is absent)
      const viaFallback = resolveNearbyRoamerScout(
        makeBaseScoutInput({
          content: undefined,
          encounters: [
            {
              id: 'enc_danger',
              speciesId: dangerous,
              element: 'metal',
              pos: { x: 10, y: 8 },
              tier: 'common',
              resolved: false,
            },
          ],
          codex: { discoveredSpeciesIds: [dangerous] },
        }),
      );
      expect(viaFallback, `viaFallback ${JSON.stringify(dangerous)}`).not.toBeNull();
      expect(viaFallback!.displayName, `viaFallback ${JSON.stringify(dangerous)}`).toBe('未知异兽');
      assertValidScoutView(viaFallback!, `viaFallback ${JSON.stringify(dangerous)}`);
    }
  });

  it('strips control characters from discovered names and falls back to 未知异兽 when blank or non-string', () => {
    const cleanedName = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        codex: { discoveredSpeciesIds: ['echo_knell'] },
        content: {
          ...CONTENT_PACK,
          species: [
            {
              ...CONTENT_PACK.species[0]!,
              id: 'echo_knell',
              name: '\u0000\u0007钟鸣\u001f\u007f\u200b\ufeff兽\u0008',
              element: 'metal',
            },
          ],
        },
      }),
    );
    expect(cleanedName).not.toBeNull();
    expect(cleanedName!.displayName).toBe('钟鸣兽');
    assertValidScoutView(cleanedName!, 'cleaned control chars');

    const whitespaceName = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        codex: { discoveredSpeciesIds: ['echo_knell'] },
        content: {
          ...CONTENT_PACK,
          species: [
            {
              ...CONTENT_PACK.species[0]!,
              id: 'echo_knell',
              name: '钟鸣\n\r\t兽',
              element: 'metal',
            },
          ],
        },
      }),
    );
    expect(whitespaceName).not.toBeNull();
    expect(whitespaceName!.displayName).toBe('钟鸣 兽');
    expect(whitespaceName!.displayName).not.toMatch(CONTROL_CHAR_RE);
    assertValidScoutView(whitespaceName!, 'normalized newline/tab');

    for (const badName of ['\u0000\u0007\n\t   ', '', Symbol('badName'), 123, null] as unknown[]) {
      const res = resolveNearbyRoamerScout(
        makeBaseScoutInput({
          codex: { discoveredSpeciesIds: ['echo_knell'] },
          content: {
            ...CONTENT_PACK,
            species: [
              {
                ...CONTENT_PACK.species[0]!,
                id: 'echo_knell',
                name: badName as string,
                element: 'metal',
              },
            ],
          },
        }),
      );
      expect(res).not.toBeNull();
      expect(res!.displayName).toBe('未知异兽');
      assertValidScoutView(res!, `badName ${String(badName)}`);
    }
  });

  it('[a63ecdd9 Part 2 #4a P2] re-clamps X outside top-right minimap when hasBottomPromptPill lifts Y < 410, and keeps counterSlotNumber null when lead already counters roamer', () => {
    // 1. Geometry repro: hasBottomPromptPill pushes y from >410 into y=395 (<410); x + width MUST clear vw - 236 (1044)
    const liftedRect = computeRoamerScoutPillRect({
      roamerPos: { x: 10, y: 10 },
      playerPos: { x: 10, y: 8 },
      roamerCenterX: 950,
      roamerCenterY: 540,
      tileSize: 48,
      hasStatusPill: false,
      pillWidth: 320,
      pillHeight: 70,
      viewportWidth: 1280,
      viewportHeight: 720,
      hasBottomPromptPill: true,
    });
    expect(liftedRect.y).toBeLessThan(410);
    expect(liftedRect.x + liftedRect.width).toBeLessThanOrEqual(1280 - 236);

    // 1b. Ultra-short viewport with tall pill (y=96, y+pillH=496 > promptTop-4=467) actually enters hasBottomPromptPill
    //     branch (promptSafeMinY=210) and MUST clamp y <= maxY (96) AND x + width <= 1280 - 236
    const shortViewportRect = computeRoamerScoutPillRect({
      roamerPos: { x: 10, y: 10 },
      playerPos: { x: 10, y: 8 },
      roamerCenterX: 950,
      roamerCenterY: 540,
      tileSize: 48,
      hasStatusPill: false,
      pillWidth: 320,
      pillHeight: 400,
      viewportWidth: 1280,
      viewportHeight: 320,
      hasRelicToast: true,
      hasBottomPromptPill: true,
    });
    expect(shortViewportRect.y).toBe(96);
    expect(shortViewportRect.y).toBeLessThanOrEqual(Math.max(96, 320 - 166 - 400));
    expect(shortViewportRect.x + shortViewportRect.width).toBeLessThanOrEqual(1280 - 236);

    // 2. Semantic consistency: when lead ALREADY counters roamer, counterSlotNumber must be null even if bench [2]/[3] also counters
    const leadAdvantageWithBenchCounter = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        party: {
          activeIndex: 0, // fire counters metal roamer
          members: [
            { speciesId: 'ember_candle', element: 'fire', hp: 50 },
            { speciesId: 'ember_wick', element: 'fire', hp: 50 },
            { speciesId: 'ember_candle', element: 'fire', hp: 50 },
          ],
        },
      }),
    );
    expect(leadAdvantageWithBenchCounter).not.toBeNull();
    expect(leadAdvantageWithBenchCounter!.matchup).toBe('advantage');
    expect(leadAdvantageWithBenchCounter!.matchupTag).toBe('领队克敌 ▲');
    expect(leadAdvantageWithBenchCounter!.counterSlotNumber).toBeNull();
  });
});

// =============================================================================
// [W15-6] WeakMap SPECIES_LOOKUP_CACHE parity & static redline audit
// =============================================================================

describe('[W15-6] WeakMap SPECIES_LOOKUP_CACHE parity & static redlines', () => {
  it('preserves SPECIES_LOOKUP_CACHE WeakMap caching for ContentPack objects', () => {
    const mutableSpecies: SpeciesDef[] = [
      { ...CONTENT_PACK.species[0]!, id: 'echo_knell', name: '初始钟鸣兽', element: 'metal' },
    ];
    const syntheticPack: ContentPack = {
      ...CONTENT_PACK,
      species: mutableSpecies,
    };

    const first = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        codex: { discoveredSpeciesIds: ['echo_knell'] },
        content: syntheticPack,
      }),
    );
    expect(first).not.toBeNull();
    expect(first!.displayName).toBe('初始钟鸣兽');

    // Mutate array in place: cached WeakMap lookup for the same `syntheticPack` ref still serves cached entry
    mutableSpecies.push({
      ...CONTENT_PACK.species[0]!,
      id: 'echo_knell',
      name: '不应覆盖缓存名',
      element: 'fire',
    });
    const second = resolveNearbyRoamerScout(
      makeBaseScoutInput({
        codex: { discoveredSpeciesIds: ['echo_knell'] },
        content: syntheticPack,
      }),
    );
    expect(second).not.toBeNull();
    expect(second!.displayName).toBe('初始钟鸣兽');
    expect(second!.element).toBe('metal');
  });

  it('passes static source redlines and declares all bounded roamer scout scan constants in src/scenes/sceneHelpers.ts', () => {
    const src = fs.readFileSync(path.join(WORKTREE_ROOT, 'src/scenes/sceneHelpers.ts'), 'utf8');

    expect(findForbiddenTerm(src), 'Forbidden term in src/scenes/sceneHelpers.ts').toBeNull();
    expect(src, 'Modern slang in src/scenes/sceneHelpers.ts').not.toMatch(SLANG_RE);
    expect(src, 'Western five-point star ★ in src/scenes/sceneHelpers.ts').not.toContain('★');
    expect(src, 'Math.random forbidden in src/scenes/sceneHelpers.ts').not.toContain(
      'Math.' + 'random',
    );

    for (const token of [
      'MAX_ROAMER_SCOUT_MEMBERS_SCAN',
      'MAX_ROAMER_SCOUT_HOTKEY_SLOTS',
      'MAX_ROAMER_SCOUT_ENCOUNTERS_SCAN',
      'MAX_ROAMER_SCOUT_SPECIES_SCAN',
      'MAX_ROAMER_SCOUT_DISCOVERED_IDS_SCAN',
    ] as const) {
      expect(src, `Expected roamer scout bound constant ${token}`).toContain(token);
    }
  });
});
