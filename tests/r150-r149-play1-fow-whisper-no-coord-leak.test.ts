import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  buildBrowserRunModeLoadoutPatch,
  DEFAULT_BROWSER_RUN_MODE_FLAGS,
} from '../src/save/browserModes';
import { createRun, step } from '../src/sim/index';
import { stateHash } from '../src/sim/hash';
import type { DungeonFloor, EncounterNode, RunState, SimEvent, TileKind } from '../src/sim/types';
import {
  createExploreWhisperPriorityHold,
  createLiveViewModelSource,
  projectRunStateToViewModel,
} from '../src/ui/liveAdapter';

const RAW_COORD_TUPLE_RE = /\(\s*-?\d+\s*,\s*-?\d+\s*\)/;

function estimateMono12WidthPx(text: string): number {
  let widthTenths = 0;
  for (let i = 0; i < text.length; i += 1) {
    widthTenths += text.charCodeAt(i) > 0x2e7f ? 122 : 74;
  }
  return widthTenths / 10;
}

function assertCleanNoCoordWhisper(line: string | null | undefined, label: string): void {
  expect(line, `${label}: whisper must be non-empty`).toBeTruthy();
  const s = line!;
  expect(s, `${label}: must not leak raw (x, y) coords -> "${s}"`).not.toMatch(RAW_COORD_TUPLE_RE);
  expect(s, `${label}: must not contain 追击至 -> "${s}"`).not.toContain('追击至');
  expect(s, `${label}: must not contain 游荡至 -> "${s}"`).not.toContain('游荡至');
  expect(s, `${label}: must not contain undefined/null/NaN -> "${s}"`).not.toMatch(
    /\b(?:undefined|null|NaN|Infinity)\b/,
  );
  expect(s, `${label}: must not contain literal U+2605 star`).not.toContain('\u2605');
  expect(
    estimateMono12WidthPx(s),
    `${label}: must fit single-line 277px HUD budget -> "${s}"`,
  ).toBeLessThanOrEqual(277);
}

function buildOpenGridBase(seed: number, width = 24, height = 20, playerPos = { x: 10, y: 10 }): RunState {
  const base = createRun(seed, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  const total = width * height;
  const floor: DungeonFloor = {
    ...base.dungeon,
    width,
    height,
    tiles: new Array<TileKind>(total).fill('floor'),
    visible: new Array<boolean>(total).fill(true),
    explored: new Array<boolean>(total).fill(true),
    playerPos,
    encounters: [],
    shrines: [],
    sanctuaries: [],
    vaults: [],
    altars: [],
    eliteTrials: [],
    traps: [],
    secretRooms: [],
  };
  return {
    ...base,
    tick: 12,
    dungeon: floor,
  };
}

function withCodexSeen(state: RunState, speciesIds: readonly string[]): RunState {
  const entries = { ...state.codex.entries };
  for (const id of speciesIds) {
    entries[id] = {
      speciesId: id,
      seenCount: 1,
      pactedCount: 0,
      discoveredAffixes: [],
    };
  }
  return {
    ...state,
    codex: {
      ...state.codex,
      entries,
    },
  };
}

function withCodexUnseen(state: RunState, speciesIds: readonly string[]): RunState {
  const entries = { ...state.codex.entries };
  for (const id of speciesIds) {
    entries[id] = {
      speciesId: id,
      seenCount: 0,
      pactedCount: 0,
      discoveredAffixes: [],
    };
  }
  return {
    ...state,
    codex: {
      ...state.codex,
      entries,
    },
  };
}

describe('[R149-Play-1] Explore encounter_moved whispers use relative 8-direction bearing with zero raw (x, y) coordinate leakage', () => {
  it('reproduces live 16780 seed=20270189 1F walk (#8 & #13) with bearing + distance and zero (x, y) coords, preserving stateHash', () => {
    const starterParty = [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ] as const;
    let run = createRun(20270189, {
      starterParty,
      maxFloors: 5,
      content: CONTENT_PACK,
      rollStarterAffixes: true,
      ...buildBrowserRunModeLoadoutPatch(DEFAULT_BROWSER_RUN_MODE_FLAGS),
    });

    const hashBeforeWalk = stateHash(run);
    expect(hashBeforeWalk).toBeTruthy();

    // Walk south 8 steps down the 1F corridor from (8, 9) -> (8, 17)
    for (let i = 0; i < 8; i += 1) {
      run = step(run, { type: 'move', dir: 'down' }, CONTENT_PACK);
    }
    expect(run.tick).toBe(8);
    expect(run.dungeon.playerPos).toEqual({ x: 8, y: 17 });
    const elite0 = run.dungeon.encounters[0]!;
    expect(elite0.tier).toBe('elite');
    expect(elite0.pos).toEqual({ x: 4, y: 18 });
    expect(run.dungeon.visible[18 * run.dungeon.width + 4]).toBe(true);

    const hashAtTick8BeforeVm = stateHash(run);
    const vmTick8 = projectRunStateToViewModel(run, { content: CONTENT_PACK });
    expect(stateHash(run)).toBe(hashAtTick8BeforeVm);
    assertCleanNoCoordWhisper(vmTick8.latestEventLine, 'seed=20270189 tick=8');
    // (4, 18) relative to (8, 17): dx = -4 (West), dy = +1 (South) => 西南, Manhattan dist = 5
    expect(vmTick8.latestEventLine).toBe('#8 未知精锐 自西南逼近 · 距 5 格');
    expect(vmTick8.latestEventLine).not.toContain('(4, 18)');

    // Continue walking through tick=12; every chasing encounter_moved whisper must stay coord-free
    for (let i = 0; i < 4; i += 1) {
      run = step(run, { type: 'move', dir: 'down' }, CONTENT_PACK);
      if (run.phase !== 'explore') break;
      const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
      if (run.lastEvents.some((ev) => ev.type === 'encounter_moved')) {
        assertCleanNoCoordWhisper(vm.latestEventLine, `seed=20270189 tick=${run.tick}`);
      }
    }

    // Verify exact tick=13 adjacent chase scenario: player at (8, 20), elite moves to (7, 20) (dist 1, due West)
    const tick13State: RunState = {
      ...run,
      tick: 13,
      dungeon: {
        ...run.dungeon,
        playerPos: { x: 8, y: 20 },
        visible: run.dungeon.visible.map((v, idx) =>
          idx === 20 * run.dungeon.width + 7 ? true : v,
        ),
        encounters: run.dungeon.encounters.map((enc, idx) =>
          idx === 0 ? { ...enc, pos: { x: 7, y: 20 }, aiState: 'chasing' } : enc,
        ),
      },
      lastEvents: [
        {
          type: 'encounter_moved',
          encounterId: elite0.id,
          from: { x: 6, y: 20 },
          to: { x: 7, y: 20 },
          aiState: 'chasing',
        },
      ],
    };
    const vmTick13 = projectRunStateToViewModel(tick13State, { content: CONTENT_PACK });
    assertCleanNoCoordWhisper(vmTick13.latestEventLine, 'seed=20270189 tick=13');
    expect(vmTick13.latestEventLine).toBe('#13 未知精锐 自西侧逼近 · 距 1 格');
    expect(vmTick13.latestEventLine).not.toContain('(7, 20)');
  });

  it('formats all 8 cardinal/intercardinal bearings (dy<0=北, dy>0=南, dx<0=西, dx>0=东) plus same-tile 近身 for both chasing and idle movers', () => {
    const base = withCodexSeen(buildOpenGridBase(15001, 24, 20, { x: 10, y: 10 }), ['seal_tile']);

    const vectors: ReadonlyArray<{
      readonly label: string;
      readonly to: { readonly x: number; readonly y: number };
      readonly expectedChase: string;
      readonly expectedIdle: string;
    }> = [
      {
        label: 'North (dy < 0, dx = 0)',
        to: { x: 10, y: 8 },
        expectedChase: '#12 瓦印兽 自北侧逼近 · 距 2 格',
        expectedIdle: '#12 瓦印兽 于北侧游荡 · 距 2 格',
      },
      {
        label: 'South (dy > 0, dx = 0)',
        to: { x: 10, y: 13 },
        expectedChase: '#12 瓦印兽 自南侧逼近 · 距 3 格',
        expectedIdle: '#12 瓦印兽 于南侧游荡 · 距 3 格',
      },
      {
        label: 'East (dx > 0, dy = 0)',
        to: { x: 14, y: 10 },
        expectedChase: '#12 瓦印兽 自东侧逼近 · 距 4 格',
        expectedIdle: '#12 瓦印兽 于东侧游荡 · 距 4 格',
      },
      {
        label: 'West (dx < 0, dy = 0)',
        to: { x: 7, y: 10 },
        expectedChase: '#12 瓦印兽 自西侧逼近 · 距 3 格',
        expectedIdle: '#12 瓦印兽 于西侧游荡 · 距 3 格',
      },
      {
        label: 'Northeast (dx > 0, dy < 0)',
        to: { x: 12, y: 8 },
        expectedChase: '#12 瓦印兽 自东北逼近 · 距 4 格',
        expectedIdle: '#12 瓦印兽 于东北游荡 · 距 4 格',
      },
      {
        label: 'Northwest (dx < 0, dy < 0)',
        to: { x: 8, y: 7 },
        expectedChase: '#12 瓦印兽 自西北逼近 · 距 5 格',
        expectedIdle: '#12 瓦印兽 于西北游荡 · 距 5 格',
      },
      {
        label: 'Southeast (dx > 0, dy > 0)',
        to: { x: 13, y: 12 },
        expectedChase: '#12 瓦印兽 自东南逼近 · 距 5 格',
        expectedIdle: '#12 瓦印兽 于东南游荡 · 距 5 格',
      },
      {
        label: 'Southwest (dx < 0, dy > 0)',
        to: { x: 6, y: 11 },
        expectedChase: '#12 瓦印兽 自西南逼近 · 距 5 格',
        expectedIdle: '#12 瓦印兽 于西南游荡 · 距 5 格',
      },
      {
        label: 'Same tile (dx = 0, dy = 0 -> 近身)',
        to: { x: 10, y: 10 },
        expectedChase: '#12 瓦印兽 近身逼近',
        expectedIdle: '#12 瓦印兽 近身游荡',
      },
    ];

    for (const v of vectors) {
      for (const aiState of ['chasing', 'idle'] as const) {
        const state: RunState = {
          ...base,
          dungeon: {
            ...base.dungeon,
            encounters: [
              {
                id: 'enc_dir',
                speciesId: 'seal_tile',
                tier: 'common',
                pos: v.to,
                aiState,
                aggroRadius: 5,
                resolved: false,
              },
            ],
          },
          lastEvents: [
            {
              type: 'encounter_moved',
              encounterId: 'enc_dir',
              from: { x: v.to.x, y: v.to.y },
              to: v.to,
              aiState,
            },
          ],
        };
        const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
        const expected = aiState === 'chasing' ? v.expectedChase : v.expectedIdle;
        assertCleanNoCoordWhisper(vm.latestEventLine, `${v.label} (${aiState})`);
        expect(vm.latestEventLine).toBe(expected);
      }
    }
  });

  it('auto-compacts overlong displayName + huge tick to stay <= 277px without leaking raw coordinates', () => {
    const overlongPack = {
      ...CONTENT_PACK,
      species: [
        ...CONTENT_PACK.species,
        {
          ...CONTENT_PACK.species[0]!,
          id: 'custom_overlong_fow_beast',
          name: '超长玄冥九幽镇岳夜兽',
        },
      ],
    };
    const base = withCodexSeen(buildOpenGridBase(15002, 44, 24, { x: 10, y: 10 }), [
      'custom_overlong_fow_beast',
    ]);

    for (const aiState of ['chasing', 'idle'] as const) {
      // #9999 fits right at the 277px spaced budget; #10000 overflows 277px and triggers compact `·距23格`
      const vm9999 = projectRunStateToViewModel(
        {
          ...base,
          tick: 9999,
          dungeon: {
            ...base.dungeon,
            encounters: [
              {
                id: 'enc_huge',
                speciesId: 'custom_overlong_fow_beast',
                tier: 'elite',
                pos: { x: 25, y: 18 },
                aiState,
                aggroRadius: 6,
                resolved: false,
              },
            ],
          },
          lastEvents: [
            {
              type: 'encounter_moved',
              encounterId: 'enc_huge',
              from: { x: 26, y: 18 },
              to: { x: 25, y: 18 },
              aiState,
            },
          ],
        },
        { content: overlongPack },
      );
      assertCleanNoCoordWhisper(vm9999.latestEventLine, `tick 9999 overlong ${aiState}`);
      expect(vm9999.latestEventLine).toContain('精锐·');
      expect(vm9999.latestEventLine).toContain('东南');
      expect(vm9999.latestEventLine).toContain('距 23 格');

      const vm10000 = projectRunStateToViewModel(
        {
          ...base,
          tick: 10000,
          dungeon: {
            ...base.dungeon,
            encounters: [
              {
                id: 'enc_huge',
                speciesId: 'custom_overlong_fow_beast',
                tier: 'elite',
                pos: { x: 25, y: 18 },
                aiState,
                aggroRadius: 6,
                resolved: false,
              },
            ],
          },
          lastEvents: [
            {
              type: 'encounter_moved',
              encounterId: 'enc_huge',
              from: { x: 26, y: 18 },
              to: { x: 25, y: 18 },
              aiState,
            },
          ],
        },
        { content: overlongPack },
      );
      assertCleanNoCoordWhisper(vm10000.latestEventLine, `tick 10000 overlong compact ${aiState}`);
      expect(vm10000.latestEventLine).toContain('精锐·');
      expect(vm10000.latestEventLine).toContain('东南');
      expect(vm10000.latestEventLine).toContain('距23格');
    }
  });

  it('keeps FoW-hidden (visible === false) movers strictly silent for single, multi-mover, and mixed collapsed events with zero leak', () => {
    const base = withCodexUnseen(buildOpenGridBase(15003, 24, 20, { x: 10, y: 10 }), [
      'corrode_bronze',
      'seal_tile',
    ]);
    const hiddenVisible = new Array<boolean>(24 * 20).fill(false);

    // 1. Single FoW-hidden chasing elite -> strictly null (zero coords, zero presence leak)
    const singleHiddenVm = projectRunStateToViewModel(
      {
        ...base,
        dungeon: {
          ...base.dungeon,
          visible: hiddenVisible,
          encounters: [
            {
              id: 'enc_fog_elite',
              speciesId: 'corrode_bronze',
              tier: 'elite',
              pos: { x: 6, y: 8 },
              aiState: 'chasing',
              aggroRadius: 5,
              resolved: false,
            },
          ],
        },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: 'enc_fog_elite',
            from: { x: 5, y: 8 },
            to: { x: 6, y: 8 },
            aiState: 'chasing',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(singleHiddenVm.latestEventLine).toBeNull();

    // 2. Multiple FoW-hidden movers -> strictly null
    const multiHiddenVm = projectRunStateToViewModel(
      {
        ...base,
        dungeon: {
          ...base.dungeon,
          visible: hiddenVisible,
          encounters: [
            {
              id: 'enc_fog_1',
              speciesId: 'corrode_bronze',
              tier: 'elite',
              pos: { x: 6, y: 8 },
              aiState: 'chasing',
              aggroRadius: 5,
              resolved: false,
            },
            {
              id: 'enc_fog_2',
              speciesId: 'seal_tile',
              tier: 'common',
              pos: { x: 14, y: 12 },
              aiState: 'chasing',
              aggroRadius: 5,
              resolved: false,
            },
          ],
        },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: 'enc_fog_1',
            from: { x: 5, y: 8 },
            to: { x: 6, y: 8 },
            aiState: 'chasing',
          },
          {
            type: 'encounter_moved',
            encounterId: 'enc_fog_2',
            from: { x: 15, y: 12 },
            to: { x: 14, y: 12 },
            aiState: 'chasing',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(multiHiddenVm.latestEventLine).toBeNull();

    // 3. Mixed: 1 visible common + 1 FoW-hidden elite -> excludes hidden elite, formats visible mover with bearing (zero coords)
    const partialVisible = hiddenVisible.slice();
    partialVisible[10 * 24 + 12] = true;
    const mixedVm = projectRunStateToViewModel(
      withCodexSeen(
        {
          ...base,
          dungeon: {
            ...base.dungeon,
            visible: partialVisible,
            encounters: [
              {
                id: 'enc_vis_common',
                speciesId: 'seal_tile',
                tier: 'common',
                pos: { x: 12, y: 10 },
                aiState: 'chasing',
                aggroRadius: 5,
                resolved: false,
              },
              {
                id: 'enc_fog_elite',
                speciesId: 'corrode_bronze',
                tier: 'elite',
                pos: { x: 6, y: 8 },
                aiState: 'chasing',
                aggroRadius: 5,
                resolved: false,
              },
            ],
          },
          lastEvents: [
            {
              type: 'encounter_moved',
              encounterId: 'enc_vis_common',
              from: { x: 13, y: 10 },
              to: { x: 12, y: 10 },
              aiState: 'chasing',
            },
            {
              type: 'encounter_moved',
              encounterId: 'enc_fog_elite',
              from: { x: 5, y: 8 },
              to: { x: 6, y: 8 },
              aiState: 'chasing',
            },
          ],
        },
        ['seal_tile', 'corrode_bronze'],
      ),
      { content: CONTENT_PACK },
    );
    assertCleanNoCoordWhisper(mixedVm.latestEventLine, 'mixed visible + FoW-hidden');
    expect(mixedVm.latestEventLine).toBe('#12 瓦印兽 自东侧逼近 · 距 2 格');
    expect(mixedVm.latestEventLine).not.toContain('精锐');
    expect(mixedVm.latestEventLine).not.toContain('股追兵');

    // 4. Collapsed 2+ visible chasers (including Codex-unseen elite) -> zero raw coords and <= 277px
    const twoVisibleChasersVm = projectRunStateToViewModel(
      {
        ...base,
        dungeon: {
          ...base.dungeon,
          encounters: [
            {
              id: 'enc_vis_e',
              speciesId: 'corrode_bronze',
              tier: 'elite',
              pos: { x: 6, y: 11 }, // dist 5
              aiState: 'chasing',
              aggroRadius: 5,
              resolved: false,
            },
            {
              id: 'enc_vis_c',
              speciesId: 'seal_tile',
              tier: 'common',
              pos: { x: 11, y: 10 }, // dist 1
              aiState: 'chasing',
              aggroRadius: 5,
              resolved: false,
            },
          ],
        },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: 'enc_vis_e',
            from: { x: 5, y: 11 },
            to: { x: 6, y: 11 },
            aiState: 'chasing',
          },
          {
            type: 'encounter_moved',
            encounterId: 'enc_vis_c',
            from: { x: 12, y: 10 },
            to: { x: 11, y: 10 },
            aiState: 'chasing',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanNoCoordWhisper(twoVisibleChasersVm.latestEventLine, '2 visible chasers collapsed');
    expect(twoVisibleChasersVm.latestEventLine).toBe('#12 未知精锐 等 2 股追兵 · 最近距 1 格');
  });

  it('fails closed on hostile/malformed inputs (null/float/throwing playerPos, missing/throwing visible, throwing to.x/enc.pos.x, revoked Proxy, single-read ev.to)', () => {
    const base = withCodexSeen(buildOpenGridBase(15004, 24, 20, { x: 10, y: 10 }), ['seal_tile']);
    const commonEnc: EncounterNode = {
      id: 'enc_safe',
      speciesId: 'seal_tile',
      tier: 'common',
      pos: { x: 12, y: 10 },
      aiState: 'chasing',
      aggroRadius: 4,
      resolved: false,
    };

    // 1. playerPos: null -> clean bearingless fallback, zero crash, zero coords
    const nullPosChaseVm = projectRunStateToViewModel(
      {
        ...base,
        dungeon: {
          ...base.dungeon,
          playerPos: null as unknown as RunState['dungeon']['playerPos'],
          encounters: [commonEnc],
        },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: 'enc_safe',
            from: { x: 13, y: 10 },
            to: { x: 12, y: 10 },
            aiState: 'chasing',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanNoCoordWhisper(nullPosChaseVm.latestEventLine, 'null playerPos chasing');
    expect(nullPosChaseVm.latestEventLine).toBe('#12 瓦印兽 正在逼近');

    const nullPosIdleVm = projectRunStateToViewModel(
      {
        ...base,
        dungeon: {
          ...base.dungeon,
          playerPos: null as unknown as RunState['dungeon']['playerPos'],
          encounters: [{ ...commonEnc, aiState: 'idle' }],
        },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: 'enc_safe',
            from: { x: 13, y: 10 },
            to: { x: 12, y: 10 },
            aiState: 'idle',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanNoCoordWhisper(nullPosIdleVm.latestEventLine, 'null playerPos idle');
    expect(nullPosIdleVm.latestEventLine).toBe('#12 瓦印兽 正在游荡');

    // 2. Missing visible array -> fails closed to null
    const missingVisVm = projectRunStateToViewModel(
      {
        ...base,
        dungeon: {
          ...base.dungeon,
          visible: undefined as unknown as boolean[],
          encounters: [commonEnc],
        },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: 'enc_safe',
            from: { x: 13, y: 10 },
            to: { x: 12, y: 10 },
            aiState: 'chasing',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(missingVisVm.latestEventLine).toBeNull();

    // 3. Throwing visible Proxy (throws when resolveEncounterMoveCandidate reads toIdx) -> fails closed to null without crashing
    const visReadCounts = new Map<string, number>();
    const targetIdxKey = String(10 * 24 + 12);
    const throwingVisProxy = new Proxy<boolean[]>(new Array<boolean>(24 * 20).fill(true), {
      get(target, prop, receiver) {
        if (prop === targetIdxKey) {
          const prev = visReadCounts.get(targetIdxKey) ?? 0;
          visReadCounts.set(targetIdxKey, prev + 1);
          // projectDungeon reads encIdx once for markerGrid + once for cell fog; throw on resolveEncounterMoveCandidate's read
          if (prev >= 2) {
            throw new Error(`hostile visible[${String(prop)}]`);
          }
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const throwingVisVm = projectRunStateToViewModel(
      {
        ...base,
        dungeon: {
          ...base.dungeon,
          visible: throwingVisProxy,
          encounters: [commonEnc],
        },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: 'enc_safe',
            from: { x: 13, y: 10 },
            to: { x: 12, y: 10 },
            aiState: 'chasing',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(visReadCounts.get(targetIdxKey) ?? 0).toBeGreaterThanOrEqual(3);
    expect(throwingVisVm.latestEventLine).toBeNull();

    // 4. Single-read ev.to, ev.to.x, ev.to.y (getter throws on read #2) in projectRunStateToViewModel
    let toReads = 0;
    let toXReads = 0;
    let toYReads = 0;
    const singleReadPoint: Record<string, unknown> = {};
    Object.defineProperty(singleReadPoint, 'x', {
      enumerable: true,
      get() {
        toXReads += 1;
        if (toXReads > 1) throw new Error(`to.x read #${String(toXReads)}`);
        return 12;
      },
    });
    Object.defineProperty(singleReadPoint, 'y', {
      enumerable: true,
      get() {
        toYReads += 1;
        if (toYReads > 1) throw new Error(`to.y read #${String(toYReads)}`);
        return 10;
      },
    });
    const singleReadEv: Record<string, unknown> = {
      type: 'encounter_moved',
      encounterId: 'enc_safe',
      aiState: 'chasing',
    };
    Object.defineProperty(singleReadEv, 'to', {
      enumerable: true,
      get() {
        toReads += 1;
        if (toReads > 1) throw new Error(`ev.to read #${String(toReads)}`);
        return singleReadPoint;
      },
    });
    const singleReadVm = projectRunStateToViewModel(
      {
        ...base,
        dungeon: {
          ...base.dungeon,
          encounters: [commonEnc],
        },
        lastEvents: [singleReadEv as unknown as SimEvent],
      },
      { content: CONTENT_PACK },
    );
    expect(toReads).toBe(1);
    expect(toXReads).toBe(1);
    expect(toYReads).toBe(1);
    assertCleanNoCoordWhisper(singleReadVm.latestEventLine, 'single-read ev.to/x/y');
    expect(singleReadVm.latestEventLine).toBe('#12 瓦印兽 自东侧逼近 · 距 2 格');
  });

  it('hardens isFinitePoint & readVisibleExploreGridPoint against throwing point getters and revoked Proxies in createExploreWhisperPriorityHold and createLiveViewModelSource', () => {
    const base = withCodexSeen(buildOpenGridBase(15005, 24, 20, { x: 10, y: 10 }), ['seal_tile']);
    const throwingPt: Record<string, unknown> = {};
    Object.defineProperty(throwingPt, 'x', {
      enumerable: true,
      get() {
        throw new Error('hostile point.x getter');
      },
    });
    Object.defineProperty(throwingPt, 'y', {
      enumerable: true,
      get() {
        throw new Error('hostile point.y getter');
      },
    });
    const revocable = Proxy.revocable({ x: 12, y: 10 }, {});
    revocable.revoke();

    // Part A: Direct createExploreWhisperPriorityHold check with hostile enc.pos, ev.to, playerPos, and visible Proxy
    const tracker = createExploreWhisperPriorityHold();
    const trapHoldState: RunState = {
      ...base,
      trapMode: true,
      tick: 20,
      stats: { ...base.stats, stepsTaken: 20 },
      dungeon: {
        ...base.dungeon,
        playerPos: throwingPt as unknown as RunState['dungeon']['playerPos'],
        encounters: [
          {
            id: 'enc_throwing_pos',
            speciesId: 'seal_tile',
            tier: 'common',
            pos: throwingPt as unknown as EncounterNode['pos'],
            aiState: 'chasing',
            aggroRadius: 4,
            resolved: false,
          },
          {
            id: 'enc_revoked_pos',
            speciesId: 'seal_tile',
            tier: 'common',
            pos: revocable.proxy,
            aiState: 'chasing',
            aggroRadius: 4,
            resolved: false,
          },
        ],
      },
      lastEvents: [
        {
          type: 'trap_triggered',
          trapId: 'trap_1',
          kind: 'spike_plate',
          pos: { x: 10, y: 10 },
          actorUid: base.party.members[0]!.uid,
          damage: 4,
          chargeGained: 0,
          hostilityDelta: 0,
        },
      ],
    };
    expect(() => tracker.resolve(trapHoldState, '#20 踏中断刃石板 · 受 4 伤')).not.toThrow();

    const hostileVisibleProxy = new Proxy<boolean[]>([], {
      get(_target, prop) {
        if (prop === 'length') return 24 * 20;
        throw new Error(`hostile visible[${String(prop)}]`);
      },
    });
    const nextHostileHoldState: RunState = {
      ...trapHoldState,
      tick: 21,
      stats: { ...trapHoldState.stats, stepsTaken: 21 },
      dungeon: {
        ...trapHoldState.dungeon,
        visible: hostileVisibleProxy,
      },
      lastEvents: [
        {
          type: 'moved',
          dir: 'right',
          from: { x: 9, y: 10 },
          to: { x: 10, y: 10 },
          floor: 1,
        },
        {
          type: 'encounter_moved',
          encounterId: 'enc_throwing_pos',
          from: { x: 11, y: 10 },
          to: throwingPt as unknown as { x: number; y: number },
          aiState: 'chasing',
        },
        {
          type: 'encounter_moved',
          encounterId: 'enc_revoked_pos',
          from: { x: 11, y: 10 },
          to: revocable.proxy,
          aiState: 'chasing',
        },
      ],
    };
    expect(() => tracker.resolve(nextHostileHoldState, '#21 向东行至 (10, 10)')).not.toThrow();
    expect(tracker.resolve(nextHostileHoldState, '#21 向东行至 (10, 10)')).toBe(
      '#20 踏中断刃石板 · 受 4 伤',
    );

    // Part B: Full end-to-end createLiveViewModelSource with hostile ev.to.x and revoked Proxy ev.to during held trap whisper
    let liveState: RunState = {
      ...base,
      trapMode: true,
      tick: 20,
      stats: { ...base.stats, stepsTaken: 20 },
      lastEvents: [
        {
          type: 'trap_triggered',
          trapId: 'trap_1',
          kind: 'spike_plate',
          pos: { x: 10, y: 10 },
          actorUid: base.party.members[0]!.uid,
          damage: 4,
          chargeGained: 0,
          hostilityDelta: 0,
        },
      ],
    };

    const source = createLiveViewModelSource(() => liveState, { content: CONTENT_PACK });
    expect(() => source.getSnapshot()).not.toThrow();

    liveState = {
      ...liveState,
      tick: 21,
      stats: { ...liveState.stats, stepsTaken: 21 },
      lastEvents: [
        {
          type: 'moved',
          dir: 'right',
          from: { x: 9, y: 10 },
          to: { x: 10, y: 10 },
          floor: 1,
        },
        {
          type: 'encounter_moved',
          encounterId: 'enc_throwing_pos',
          from: { x: 11, y: 10 },
          to: throwingPt as unknown as { x: number; y: number },
          aiState: 'chasing',
        },
        {
          type: 'encounter_moved',
          encounterId: 'enc_revoked_pos',
          from: { x: 11, y: 10 },
          to: revocable.proxy,
          aiState: 'chasing',
        },
      ],
    };
    expect(() => source.getSnapshot()).not.toThrow();
    const afterHostileLine = source.getSnapshot().latestEventLine;
    expect(afterHostileLine).toContain('#20 踏中断刃石板');
  });
});
