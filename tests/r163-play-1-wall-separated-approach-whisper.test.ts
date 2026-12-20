import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  step,
  type DungeonFloor,
  type EncounterNode,
  type RunState,
  type SimEvent,
  type TileKind,
} from '../src/sim/index';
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

function assertCleanApproachWhisper(line: string | null | undefined, label: string): void {
  expect(line, `${label}: expected non-empty whisper`).toBeTruthy();
  const s = line!;
  expect(findForbiddenTerm(s), `${label}: forbidden term`).toBeNull();
  expect(s, `${label}: raw coord leak`).not.toMatch(RAW_COORD_TUPLE_RE);
  expect(s, `${label}: undefined/NaN leak`).not.toMatch(/\b(?:undefined|null|NaN|Infinity)\b/);
  expect(s, `${label}: literal star`).not.toContain('\u2605');
  expect(estimateMono12WidthPx(s), `${label}: <= 277px single-line HUD budget`).toBeLessThanOrEqual(277);
}

function makeFloorGrid(
  seed: number,
  width: number,
  height: number,
  playerPos: { readonly x: number; readonly y: number },
  wallCoords: ReadonlyArray<readonly [number, number]> = [],
  options?: {
    readonly allVisible?: boolean;
    readonly visibleOverrides?: ReadonlyArray<readonly [number, number, boolean]>;
    readonly exploredOverrides?: ReadonlyArray<readonly [number, number, boolean]>;
  },
): RunState {
  const base = createRun(seed, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
    maxFloors: 5,
    content: CONTENT_PACK,
    trapMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    floorThemeMode: true,
  });
  const total = width * height;
  const tiles = new Array<TileKind>(total).fill('floor');
  for (const [wx, wy] of wallCoords) {
    if (wx >= 0 && wx < width && wy >= 0 && wy < height) {
      tiles[wy * width + wx] = 'wall';
    }
  }
  const visible = new Array<boolean>(total).fill(options?.allVisible ?? true);
  if (options?.visibleOverrides !== undefined) {
    for (const [vx, vy, val] of options.visibleOverrides) {
      visible[vy * width + vx] = val;
    }
  }
  const explored = new Array<boolean>(total).fill(options?.allVisible ?? true);
  if (options?.exploredOverrides !== undefined) {
    for (const [ex, ey, val] of options.exploredOverrides) {
      explored[ey * width + ex] = val;
    }
  }
  const floor: DungeonFloor = {
    ...base.dungeon,
    width,
    height,
    tiles,
    visible,
    explored,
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
    tick: 15,
    stats: { ...base.stats, stepsTaken: 15 },
    dungeon: floor,
  };
}

function withCodexStatus(
  state: RunState,
  speciesIds: readonly string[],
  discovered: boolean,
): RunState {
  const entries = { ...state.codex.entries };
  for (const id of speciesIds) {
    entries[id] = {
      speciesId: id,
      seenCount: discovered ? 1 : 0,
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

describe('[R163-Play-1] Wall-separated approach whispers are filtered while reachable threats stay crisp', () => {
  it('suppresses false approach whisper for a diagonal-corner enemy blocked by two stone walls (both sealed and long-detour pinch)', () => {
    // Diagonal wall pinch: Player at (5,5), Elite 铭印兽 at (6,6), stone walls at (6,5) and (5,6)
    // Case A: Sealed diagonal wall pinch (unreachable)
    const sealedWalls: Array<readonly [number, number]> = [
      [6, 5],
      [5, 6],
      [6, 4],
      [6, 3],
      [4, 6],
      [3, 6],
      [6, 2],
      [6, 1],
      [6, 0],
      [2, 6],
      [1, 6],
      [0, 6],
    ];
    const sealedBase = withCodexStatus(
      makeFloorGrid(16301, 14, 14, { x: 5, y: 5 }, sealedWalls),
      ['seal_inscribe'],
      false,
    );
    const sealedState: RunState = {
      ...sealedBase,
      dungeon: {
        ...sealedBase.dungeon,
        encounters: [
          {
            id: 'enc_diag_sealed',
            speciesId: 'seal_inscribe',
            tier: 'elite',
            pos: { x: 6, y: 6 },
            aiState: 'chasing',
            aggroRadius: 5,
            resolved: false,
          },
        ],
      },
      lastEvents: [
        { type: 'moved', dir: 'right', from: { x: 4, y: 5 }, to: { x: 5, y: 5 }, floor: 1 },
        {
          type: 'encounter_moved',
          encounterId: 'enc_diag_sealed',
          from: { x: 7, y: 6 },
          to: { x: 6, y: 6 },
          aiState: 'chasing',
        },
      ],
    };
    const sealedVm = projectRunStateToViewModel(sealedState, { content: CONTENT_PACK });
    expect(sealedVm.latestEventLine).not.toContain('逼近');
    expect(sealedVm.latestEventLine).toBe('#15 向东行至 (5, 5)');

    // Case B: Minimal 2-wall diagonal pinch (only (6,5) & (5,6) are walls -> shortest walk detour = 6 > directDist 2 + 2)
    const pinchBase = withCodexStatus(
      makeFloorGrid(16302, 14, 14, { x: 5, y: 5 }, [
        [6, 5],
        [5, 6],
      ]),
      ['seal_inscribe'],
      true,
    );
    const pinchOnlyMoveVm = projectRunStateToViewModel(
      {
        ...pinchBase,
        dungeon: {
          ...pinchBase.dungeon,
          encounters: [
            {
              id: 'enc_diag_pinch',
              speciesId: 'seal_inscribe',
              tier: 'elite',
              pos: { x: 6, y: 6 },
              aiState: 'chasing',
              aggroRadius: 5,
              resolved: false,
            },
          ],
        },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: 'enc_diag_pinch',
            from: { x: 7, y: 6 },
            to: { x: 6, y: 6 },
            aiState: 'chasing',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(pinchOnlyMoveVm.latestEventLine).toBeNull();
  });

  it('never spams false approach whispers across 10 consecutive wall-hugging steps or repeated move_blocked wall-bumps', () => {
    // Room split vertically by stone wall x=6 from y=2..13 (single far doorway at (6, 1))
    // Walking along x=5 (y=3..12) while elite 铭印兽 chases along x=7 (y=3..12):
    // directDist = 2 (东侧), actual walk detour = 6..24 > directDist + 2 on every single step!
    const wallColumn: Array<readonly [number, number]> = [];
    for (let y = 2; y <= 13; y += 1) {
      wallColumn.push([6, y]);
    }
    const base = withCodexStatus(
      makeFloorGrid(16303, 14, 16, { x: 5, y: 3 }, wallColumn),
      ['seal_inscribe'],
      false,
    );

    let liveState: RunState = base;
    const liveSource = createLiveViewModelSource(() => liveState, { content: CONTENT_PACK });

    for (let stepIdx = 0; stepIdx < 10; stepIdx += 1) {
      const py = 3 + stepIdx;
      const tick = 20 + stepIdx;
      liveState = {
        ...base,
        tick,
        stats: { ...base.stats, stepsTaken: tick },
        dungeon: {
          ...base.dungeon,
          playerPos: { x: 5, y: py },
          encounters: [
            {
              id: 'enc_wall_elite',
              speciesId: 'seal_inscribe',
              tier: 'elite',
              pos: { x: 7, y: py },
              aiState: 'chasing',
              aggroRadius: 5,
              resolved: false,
            },
          ],
        },
        lastEvents: [
          {
            type: 'moved',
            dir: 'down',
            from: { x: 5, y: py - 1 },
            to: { x: 5, y: py },
            floor: 1,
          },
          {
            type: 'encounter_moved',
            encounterId: 'enc_wall_elite',
            from: { x: 7, y: py - 1 },
            to: { x: 7, y: py },
            aiState: 'chasing',
          },
        ],
      };

      const statelessVm = projectRunStateToViewModel(liveState, { content: CONTENT_PACK });
      const statefulVm = liveSource.getSnapshot();
      expect(statelessVm.latestEventLine, `stateless step ${stepIdx}`).toBe(`#${tick} 向南行至 (5, ${py})`);
      expect(statelessVm.latestEventLine, `stateless step ${stepIdx}`).not.toContain('逼近');
      expect(statefulVm.latestEventLine, `stateful step ${stepIdx}`).toBe(`#${tick} 向南行至 (5, ${py})`);
      expect(statefulVm.latestEventLine, `stateful step ${stepIdx}`).not.toContain('逼近');
    }

    // Repeated move_blocked wall-bumps against x=6 wall (both standalone and paired with wall-separated encounter_moved)
    for (let bump = 0; bump < 5; bump += 1) {
      const tick = 40 + bump;
      const events: SimEvent[] =
        bump % 2 === 0
          ? [{ type: 'move_blocked', dir: 'right', pos: { x: 5, y: 8 } }]
          : [
              { type: 'move_blocked', dir: 'right', pos: { x: 5, y: 8 } },
              {
                type: 'encounter_moved',
                encounterId: 'enc_wall_elite',
                from: { x: 7, y: 7 },
                to: { x: 7, y: 8 },
                aiState: 'chasing',
              },
            ];
      liveState = {
        ...base,
        tick,
        stats: { ...base.stats, stepsTaken: tick },
        dungeon: {
          ...base.dungeon,
          playerPos: { x: 5, y: 8 },
          encounters: [
            {
              id: 'enc_wall_elite',
              speciesId: 'seal_inscribe',
              tier: 'elite',
              pos: { x: 7, y: 8 },
              aiState: 'chasing',
              aggroRadius: 5,
              resolved: false,
            },
          ],
        },
        lastEvents: events,
      };
      const bumpVm = liveSource.getSnapshot();
      expect(bumpVm.latestEventLine, `bump ${bump}`).toBe(`#${tick} 东侧石壁阻路`);
      expect(bumpVm.latestEventLine, `bump ${bump}`).not.toContain('逼近');
    }
  });

  it('filters out wall-separated elites in multi-mover turns and preserves priority-hold until a chaser clears the wall', () => {
    const wallColumn: Array<readonly [number, number]> = [];
    for (let y = 2; y <= 10; y += 1) {
      wallColumn.push([6, y]);
    }
    const base = withCodexStatus(
      makeFloorGrid(16304, 14, 14, { x: 5, y: 6 }, wallColumn),
      ['seal_inscribe', 'seal_tile'],
      true,
    );

    // 1. Mixed turn: wall-separated elite on east (7,6) + unobstructed common on west (3,6) -> reports ONLY reachable common
    const mixedVm = projectRunStateToViewModel(
      {
        ...base,
        dungeon: {
          ...base.dungeon,
          encounters: [
            {
              id: 'enc_blocked_elite',
              speciesId: 'seal_inscribe',
              tier: 'elite',
              pos: { x: 7, y: 6 },
              aiState: 'chasing',
              aggroRadius: 5,
              resolved: false,
            },
            {
              id: 'enc_open_common',
              speciesId: 'seal_tile',
              tier: 'common',
              pos: { x: 3, y: 6 },
              aiState: 'chasing',
              aggroRadius: 5,
              resolved: false,
            },
          ],
        },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: 'enc_blocked_elite',
            from: { x: 7, y: 5 },
            to: { x: 7, y: 6 },
            aiState: 'chasing',
          },
          {
            type: 'encounter_moved',
            encounterId: 'enc_open_common',
            from: { x: 2, y: 6 },
            to: { x: 3, y: 6 },
            aiState: 'chasing',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanApproachWhisper(mixedVm.latestEventLine, 'mixed blocked elite + open common');
    expect(mixedVm.latestEventLine).toBe('#15 瓦印兽 自西侧逼近 · 距 2 格');
    expect(mixedVm.latestEventLine).not.toContain('铭印兽');
    expect(mixedVm.latestEventLine).not.toContain('股追兵');

    // 2. Priority hold: wall-separated elite waking behind wall MUST NOT break held trap whisper;
    //    once it clears the wall around the doorway into unobstructed reach, it IMMEDIATELY breaks the hold!
    let holdState: RunState = {
      ...base,
      tick: 30,
      stats: { ...base.stats, stepsTaken: 30 },
      dungeon: {
        ...base.dungeon,
        playerPos: { x: 5, y: 5 },
      },
      lastEvents: [
        {
          type: 'trap_triggered',
          trapId: 'trap_hold',
          kind: 'spike_plate',
          pos: { x: 5, y: 5 },
          actorUid: base.party.members[0]!.uid,
          damage: 5,
          chargeGained: 0,
          hostilityDelta: 0,
        },
      ],
    };
    const source = createLiveViewModelSource(() => holdState, { content: CONTENT_PACK });
    const heldTrapLine = source.getSnapshot().latestEventLine;
    expect(heldTrapLine).toContain('#30 踏中断刃石板');

    // Step +1: wall-separated elite moves at (7, 5) behind wall x=6 -> held trap whisper MUST survive!
    holdState = {
      ...holdState,
      tick: 31,
      stats: { ...holdState.stats, stepsTaken: 31 },
      dungeon: {
        ...holdState.dungeon,
        playerPos: { x: 5, y: 6 },
        encounters: [
          {
            id: 'enc_round_wall',
            speciesId: 'seal_inscribe',
            tier: 'elite',
            pos: { x: 7, y: 6 },
            aiState: 'chasing',
            aggroRadius: 5,
            resolved: false,
          },
        ],
      },
      lastEvents: [
        { type: 'moved', dir: 'down', from: { x: 5, y: 5 }, to: { x: 5, y: 6 }, floor: 1 },
        {
          type: 'encounter_moved',
          encounterId: 'enc_round_wall',
          from: { x: 7, y: 5 },
          to: { x: 7, y: 6 },
          aiState: 'chasing',
        },
      ],
    };
    expect(source.getSnapshot().latestEventLine).toBe(heldTrapLine);

    // Step +2: same elite clears wall and approaches unobstructed from (5, 4) -> MUST immediately break hold!
    holdState = {
      ...holdState,
      tick: 32,
      stats: { ...holdState.stats, stepsTaken: 32 },
      dungeon: {
        ...holdState.dungeon,
        playerPos: { x: 5, y: 6 },
        encounters: [
          {
            id: 'enc_round_wall',
            speciesId: 'seal_inscribe',
            tier: 'elite',
            pos: { x: 5, y: 4 },
            aiState: 'chasing',
            aggroRadius: 5,
            resolved: false,
          },
        ],
      },
      lastEvents: [
        {
          type: 'encounter_moved',
          encounterId: 'enc_round_wall',
          from: { x: 5, y: 3 },
          to: { x: 5, y: 4 },
          aiState: 'chasing',
        },
      ],
    };
    const emergedLine = source.getSnapshot().latestEventLine;
    assertCleanApproachWhisper(emergedLine, 'elite cleared wall');
    expect(emergedLine).toBe('#32 精锐·铭印兽 自北侧逼近 · 距 2 格');
  });

  it('preserves crisp approach whispers for unobstructed adjacent, corridor, open L-corner, and single-pillar foes', () => {
    // 1. Unobstructed adjacent (dist 1) & corridor (dist 2, dist 3)
    const openBase = withCodexStatus(
      makeFloorGrid(16305, 16, 12, { x: 5, y: 5 }),
      ['seal_inscribe'],
      false,
    );
    for (const [toX, expectedDist] of [
      [6, 1],
      [7, 2],
      [8, 3],
    ] as const) {
      const vm = projectRunStateToViewModel(
        {
          ...openBase,
          dungeon: {
            ...openBase.dungeon,
            encounters: [
              {
                id: 'enc_open_e',
                speciesId: 'seal_inscribe',
                tier: 'elite',
                pos: { x: toX, y: 5 },
                aiState: 'chasing',
                aggroRadius: 5,
                resolved: false,
              },
            ],
          },
          lastEvents: [
            {
              type: 'encounter_moved',
              encounterId: 'enc_open_e',
              from: { x: toX + 1, y: 5 },
              to: { x: toX, y: 5 },
              aiState: 'chasing',
            },
          ],
        },
        { content: CONTENT_PACK },
      );
      assertCleanApproachWhisper(vm.latestEventLine, `open corridor dist ${expectedDist}`);
      expect(vm.latestEventLine).toBe(`#15 未知精锐 自东侧逼近 · 距 ${expectedDist} 格`);
    }

    // 2. Open L-corner: wall ONLY at (6, 5), (5, 6) is open floor -> walkDist = 2 = directDist
    const lCornerBase = withCodexStatus(
      makeFloorGrid(16306, 14, 14, { x: 5, y: 5 }, [[6, 5]]),
      ['seal_inscribe'],
      true,
    );
    const lCornerVm = projectRunStateToViewModel(
      {
        ...lCornerBase,
        dungeon: {
          ...lCornerBase.dungeon,
          encounters: [
            {
              id: 'enc_lcorner',
              speciesId: 'seal_inscribe',
              tier: 'elite',
              pos: { x: 6, y: 6 },
              aiState: 'chasing',
              aggroRadius: 5,
              resolved: false,
            },
          ],
        },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: 'enc_lcorner',
            from: { x: 7, y: 6 },
            to: { x: 6, y: 6 },
            aiState: 'chasing',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanApproachWhisper(lCornerVm.latestEventLine, 'open L-corner');
    expect(lCornerVm.latestEventLine).toBe('#15 精锐·铭印兽 自东南逼近 · 距 2 格');

    // 3. Single 1-tile stone pillar in open room: wall ONLY at (6, 5), foe at (7, 5) -> reachable around pillar in walkDist = 4
    const pillarVm = projectRunStateToViewModel(
      {
        ...lCornerBase,
        dungeon: {
          ...lCornerBase.dungeon,
          encounters: [
            {
              id: 'enc_pillar',
              speciesId: 'seal_inscribe',
              tier: 'elite',
              pos: { x: 7, y: 5 },
              aiState: 'chasing',
              aggroRadius: 5,
              resolved: false,
            },
          ],
        },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: 'enc_pillar',
            from: { x: 8, y: 5 },
            to: { x: 7, y: 5 },
            aiState: 'chasing',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanApproachWhisper(pillarVm.latestEventLine, 'single pillar honest walkDist');
    expect(pillarVm.latestEventLine).toBe('#15 精锐·铭印兽 自东侧逼近 · 距 4 格');
  });

  it('preserves FoW secrecy and fails closed (< 20ms) on revoked Proxies, sparse 1e7 arrays, oversized grids, and malformed tiles', () => {
    // 1. FoW safety: unseen/unexplored tile leaks zero coords or species names
    const fogBase = withCodexStatus(
      makeFloorGrid(16307, 14, 14, { x: 5, y: 5 }, [], {
        allVisible: true,
        visibleOverrides: [[6, 5, false]],
        exploredOverrides: [[6, 5, false]],
      }),
      ['seal_inscribe'],
      true,
    );
    const fogVm = projectRunStateToViewModel(
      {
        ...fogBase,
        dungeon: {
          ...fogBase.dungeon,
          encounters: [
            {
              id: 'enc_fog_secret',
              speciesId: 'seal_inscribe',
              tier: 'elite',
              pos: { x: 6, y: 5 },
              aiState: 'chasing',
              aggroRadius: 5,
              resolved: false,
            },
          ],
        },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: 'enc_fog_secret',
            from: { x: 7, y: 5 },
            to: { x: 6, y: 5 },
            aiState: 'chasing',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(fogVm.latestEventLine).toBeNull();

    // 2. Hostile/malformed tiles & revoked Proxy & 1e7 sparse arrays fail closed within < 20ms each
    const base = withCodexStatus(
      makeFloorGrid(16308, 14, 14, { x: 5, y: 5 }),
      ['seal_inscribe'],
      true,
    );
    const chaserEnc: EncounterNode = {
      id: 'enc_hostile',
      speciesId: 'seal_inscribe',
      tier: 'elite',
      pos: { x: 7, y: 5 },
      aiState: 'chasing',
      aggroRadius: 5,
      resolved: false,
    };
    const chaserEvent: SimEvent = {
      type: 'encounter_moved',
      encounterId: 'enc_hostile',
      from: { x: 8, y: 5 },
      to: { x: 7, y: 5 },
      aiState: 'chasing',
    };

    const revokedTiles = Proxy.revocable(base.dungeon.tiles.slice(), {});
    revokedTiles.revoke();

    const revokedDungeon = Proxy.revocable(base.dungeon, {});
    revokedDungeon.revoke();

    const throwingTileProxy = new Proxy(base.dungeon.tiles.slice(), {
      get(target, prop, receiver) {
        if (prop === String(5 * 14 + 6)) {
          throw new Error('hostile tile read during BFS');
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const sparseTiles1e7 = new Array<TileKind>(10_000_000);
    sparseTiles1e7[5 * 14 + 5] = 'floor';
    sparseTiles1e7[5 * 14 + 7] = 'floor';

    const sparseExactHoleTiles = new Array<TileKind>(14 * 14);
    sparseExactHoleTiles[5 * 14 + 5] = 'floor';
    sparseExactHoleTiles[5 * 14 + 7] = 'floor';

    const nonStringTiles = new Array<unknown>(14 * 14).fill(123) as unknown as TileKind[];

    const sparseEncounters1e7 = new Array<EncounterNode>(10_000_000);
    sparseEncounters1e7[0] = chaserEnc;

    let reentrantStateRef: RunState | null = null;
    const reentrantTilesProxy = new Proxy(base.dungeon.tiles.slice(), {
      get(target, prop, receiver) {
        if (prop === String(5 * 14 + 6) && reentrantStateRef !== null) {
          const nested = reentrantStateRef;
          reentrantStateRef = null;
          // Re-entrant projection must not corrupt BFS scratch buffers or throw
          projectRunStateToViewModel(nested, { content: CONTENT_PACK });
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const hostileCases: ReadonlyArray<{ readonly label: string; readonly state: RunState; readonly expectNull: boolean }> = [
      {
        label: 'revoked tiles Proxy',
        state: {
          ...base,
          dungeon: { ...base.dungeon, tiles: revokedTiles.proxy, encounters: [chaserEnc] },
          lastEvents: [chaserEvent],
        },
        expectNull: true,
      },
      {
        label: 'revoked dungeon Proxy',
        state: {
          ...base,
          dungeon: revokedDungeon.proxy,
          lastEvents: [chaserEvent],
        },
        expectNull: true,
      },
      {
        label: 'throwing tiles Proxy mid-BFS',
        state: {
          ...base,
          dungeon: { ...base.dungeon, tiles: throwingTileProxy, encounters: [chaserEnc] },
          lastEvents: [chaserEvent],
        },
        expectNull: true,
      },
      {
        label: 'sparse 1e7 tiles array',
        state: {
          ...base,
          dungeon: { ...base.dungeon, tiles: sparseTiles1e7, encounters: [chaserEnc] },
          lastEvents: [chaserEvent],
        },
        expectNull: true,
      },
      {
        label: 'sparse exact-length hole tiles array',
        state: {
          ...base,
          dungeon: { ...base.dungeon, tiles: sparseExactHoleTiles, encounters: [chaserEnc] },
          lastEvents: [chaserEvent],
        },
        expectNull: true,
      },
      {
        label: 'non-string malformed tiles',
        state: {
          ...base,
          dungeon: { ...base.dungeon, tiles: nonStringTiles, encounters: [chaserEnc] },
          lastEvents: [chaserEvent],
        },
        expectNull: true,
      },
      {
        label: 'null tiles',
        state: {
          ...base,
          dungeon: { ...base.dungeon, tiles: null as unknown as TileKind[], encounters: [chaserEnc] },
          lastEvents: [chaserEvent],
        },
        expectNull: true,
      },
      {
        label: 'oversized grid > 65536 cells',
        state: {
          ...base,
          dungeon: {
            ...base.dungeon,
            width: 257,
            height: 257,
            tiles: new Array<TileKind>(257 * 257).fill('floor'),
            visible: new Array<boolean>(257 * 257).fill(true),
            explored: new Array<boolean>(257 * 257).fill(true),
            encounters: [chaserEnc],
          },
          lastEvents: [chaserEvent],
        },
        expectNull: true,
      },
      {
        label: 'sparse 1e7 encounters array with valid tiles',
        state: {
          ...base,
          dungeon: { ...base.dungeon, encounters: sparseEncounters1e7 },
          lastEvents: [chaserEvent],
        },
        expectNull: false,
      },
    ];

    const holdSeedState: RunState = {
      ...base,
      tick: 14,
      dungeon: { ...base.dungeon, encounters: [] },
      lastEvents: [
        {
          type: 'trap_triggered',
          trapId: 'trap_hostile_seed',
          kind: 'spike_plate',
          pos: { x: 4, y: 5 },
          actorUid: base.party.members[0]!.uid,
          damage: 6,
          chargeGained: 0,
          hostilityDelta: 0,
        },
      ],
    };
    const holdSeedLine = '#14 踏中断刃石板 · 檐鸣兽损血 -6';
    for (const hc of hostileCases) {
      const holdTracker = createExploreWhisperPriorityHold();
      // Seed an active held whisper so hasUrgentVisibleChaseAlert & syncExploreChaserSnapshot execute!
      expect(holdTracker.resolve(holdSeedState, holdSeedLine)).toBe(holdSeedLine);
      const t0 = performance.now();
      const vm = projectRunStateToViewModel(hc.state, { content: CONTENT_PACK });
      const holdResult = holdTracker.resolve(hc.state, vm.latestEventLine ?? null);
      const elapsedMs = performance.now() - t0;
      expect(elapsedMs, `${hc.label}: must complete < 20ms`).toBeLessThan(20);
      if (hc.expectNull) {
        expect(vm.latestEventLine, `${hc.label}: must fail closed to null`).toBeNull();
        const resetsContext =
          hc.label === 'revoked dungeon Proxy' || hc.label === 'oversized grid > 65536 cells';
        expect(
          holdResult,
          resetsContext
            ? `${hc.label}: changed/unreadable dungeon dims reset hold to null`
            : `${hc.label}: active trap hold must stay intact on fail-closed hostile input`,
        ).toBe(resetsContext ? null : holdSeedLine);
      } else {
        assertCleanApproachWhisper(vm.latestEventLine, hc.label);
        expect(vm.latestEventLine).toBe('#15 精锐·铭印兽 自东侧逼近 · 距 2 格');
        expect(holdResult, `${hc.label}: real visible chaser breaks hold`).toBe(
          '#15 精锐·铭印兽 自东侧逼近 · 距 2 格',
        );
      }
    }

    // Re-entrant tiles Proxy must never throw or leave scratch buffer stuck
    const reentrantState: RunState = {
      ...base,
      dungeon: { ...base.dungeon, tiles: reentrantTilesProxy, encounters: [chaserEnc] },
      lastEvents: [chaserEvent],
    };
    reentrantStateRef = reentrantState;
    const t0 = performance.now();
    expect(() => projectRunStateToViewModel(reentrantState, { content: CONTENT_PACK })).not.toThrow();
    expect(performance.now() - t0).toBeLessThan(20);
    // Subsequent valid call after re-entrancy still works cleanly
    const afterReentrantVm = projectRunStateToViewModel(
      {
        ...base,
        dungeon: { ...base.dungeon, encounters: [chaserEnc] },
        lastEvents: [chaserEvent],
      },
      { content: CONTENT_PACK },
    );
    expect(afterReentrantVm.latestEventLine).toBe('#15 精锐·铭印兽 自东侧逼近 · 距 2 格');
  });

  it('[d14ea029 P1-1 & P2-2] real step() 1F Hearth wall-separated chaser crossing directDist 9 -> 11 -> 13 stays filtered and never shatters held trap whisper', () => {
    const walls: Array<readonly [number, number]> = [];
    // Outer stone borders + solid dividing wall at x=10 (y=1..13), leaving only doorway (10,14) -> walkDist = 31
    for (let x = 0; x < 24; x += 1) {
      walls.push([x, 0], [x, 15]);
    }
    for (let y = 1; y <= 14; y += 1) {
      walls.push([0, y], [23, y]);
    }
    for (let y = 1; y <= 13; y += 1) {
      walls.push([10, y]);
    }
    const base = makeFloorGrid(20261639, 24, 16, { x: 6, y: 3 }, walls, { allVisible: true });
    const trap = {
      id: 'trap_hearth_hold',
      kind: 'spike_plate' as const,
      pos: { x: 7, y: 3 },
      triggered: false,
      disarmed: false,
      visible: true,
    };
    const behindWallElite: EncounterNode = {
      id: 'enc_hearth_elite',
      speciesId: 'seal_inscribe',
      tier: 'elite',
      pos: { x: 16, y: 2 },
      resolved: false,
      aiState: 'chasing',
      aggroRadius: 6,
    };
    const startState: RunState = {
      ...base,
      trapMode: true,
      floorThemeMode: true,
      floorTheme: {
        ruleId: 'standard_lantern',
        turn: 1,
        courtyardHearths: [
          {
            id: 'hearth_east',
            roomId: 0,
            pos: { x: 15, y: 3 },
            state: 'kindled',
            turnsRemaining: 8,
            kindledRadius: 5,
            emberRadius: 3,
          },
        ],
      },
      dungeon: {
        ...base.dungeon,
        traps: [trap],
        encounters: [behindWallElite],
      },
    };

    let currentState = startState;
    const source = createLiveViewModelSource(() => currentState, { content: CONTENT_PACK });
    source.getSnapshot();

    // Step 1: move right into (7,3) spike_plate while behind-wall elite moves at directDist = 9 (actual walkDist = 31)
    currentState = step(currentState, { type: 'move', dir: 'right' }, CONTENT_PACK);
    const ev1 = currentState.lastEvents.find((e) => e.type === 'encounter_moved');
    expect(ev1?.type).toBe('encounter_moved');
    if (ev1?.type === 'encounter_moved') {
      const dist1 =
        Math.abs(ev1.to.x - currentState.dungeon.playerPos.x) +
        Math.abs(ev1.to.y - currentState.dungeon.playerPos.y);
      expect(dist1).toBeLessThanOrEqual(10);
    }
    const vmStep1 = source.getSnapshot();
    expect(vmStep1.latestEventLine).toContain('踏中断刃石板');
    expect(vmStep1.latestEventLine).not.toContain('逼近');

    // Step 2: walk LEFT away from dividing wall to (6,3) -> directDist crosses 10 -> 11 (still walkDist = 31!)
    currentState = step(currentState, { type: 'move', dir: 'left' }, CONTENT_PACK);
    const ev2 = currentState.lastEvents.find((e) => e.type === 'encounter_moved');
    expect(ev2?.type).toBe('encounter_moved');
    if (ev2?.type === 'encounter_moved') {
      const dist2 =
        Math.abs(ev2.to.x - currentState.dungeon.playerPos.x) +
        Math.abs(ev2.to.y - currentState.dungeon.playerPos.y);
      expect(dist2).toBeGreaterThanOrEqual(11);
    }
    const vmStep2 = source.getSnapshot();
    expect(vmStep2.latestEventLine).toContain('踏中断刃石板');
    expect(vmStep2.latestEventLine).not.toContain('逼近');
    expect(
      projectRunStateToViewModel(currentState, { content: CONTENT_PACK }).latestEventLine ?? '',
    ).not.toContain('逼近');

    // Step 3: walk LEFT again to (5,3) -> directDist = 13 (still behind dividing wall!)
    currentState = step(currentState, { type: 'move', dir: 'left' }, CONTENT_PACK);
    const ev3 = currentState.lastEvents.find((e) => e.type === 'encounter_moved');
    expect(ev3?.type).toBe('encounter_moved');
    if (ev3?.type === 'encounter_moved') {
      const dist3 =
        Math.abs(ev3.to.x - currentState.dungeon.playerPos.x) +
        Math.abs(ev3.to.y - currentState.dungeon.playerPos.y);
      expect(dist3).toBeGreaterThanOrEqual(13);
    }
    const vmStep3 = source.getSnapshot();
    expect(vmStep3.latestEventLine).toContain('踏中断刃石板');
    expect(vmStep3.latestEventLine).not.toContain('逼近');
    expect(
      projectRunStateToViewModel(currentState, { content: CONTENT_PACK }).latestEventLine ?? '',
    ).not.toContain('逼近');

    // Direct stateless projection at directDist = 11+ behind solid dividing wall also returns null (not false approach)
    const directDist12Vm = projectRunStateToViewModel(
      {
        ...currentState,
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: behindWallElite.id,
            from: { x: 16, y: 2 },
            to: { x: 16, y: 3 },
            aiState: 'chasing',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(directDist12Vm.latestEventLine).toBeNull();
  });

  it('[d14ea029 P2-1] treats non-standard tile strings (void, empty, WALL) as non-walkable matching sim movement/fov whitelist', () => {
    const base = makeFloorGrid(20261640, 12, 10, { x: 5, y: 5 }, [], { allVisible: true });
    const enc: EncounterNode = {
      id: 'enc_void_wall',
      speciesId: 'seal_inscribe',
      tier: 'elite',
      pos: { x: 7, y: 5 },
      resolved: false,
      aiState: 'chasing',
      aggroRadius: 5,
    };
    const ev: SimEvent = {
      type: 'encounter_moved',
      encounterId: enc.id,
      from: { x: 8, y: 5 },
      to: { x: 7, y: 5 },
      aiState: 'chasing',
    };
    for (const nonWalkableTile of ['void', '', 'WALL'] as const) {
      const tiles = [...base.dungeon.tiles] as unknown as string[];
      for (let y = 0; y < 10; y += 1) {
        tiles[y * 12 + 6] = nonWalkableTile;
      }
      const vm = projectRunStateToViewModel(
        {
          ...base,
          tick: 15,
          dungeon: {
            ...base.dungeon,
            tiles: tiles as unknown as TileKind[],
            encounters: [enc],
          },
          lastEvents: [ev],
        },
        { content: CONTENT_PACK },
      );
      expect(
        vm.latestEventLine,
        `dividing column "${nonWalkableTile}" must block approach whisper`,
      ).toBeNull();
    }
  });

  it('respects all static redlines in src/ui/liveAdapter.ts', () => {
    const src = fs.readFileSync(path.resolve('src/ui/liveAdapter.ts'), 'utf8');
    expect(src).not.toMatch(/\b(?:any)\b(?=\s*[;,)=|&>\]])/);
    expect(src).not.toMatch(/:\s*any\b|\bas\s+any\b|<any>/);
    expect(src).not.toMatch(/@ts-ignore|@ts-expect-error|eslint-disable/);
    expect(src).not.toMatch(new RegExp('\\bp' + 'oke', 'i'));
    expect(src).not.toMatch(/\b(?:HP|ATK|DEF|SPD|RNG|DPS|EOT)\b/);
    expect(src).not.toContain('掉' + '血');
    expect(src).not.toContain('\u2605');
    expect(src).not.toMatch(/#(?:FFFFFF|000000)\b/i);
    // Sim imports ONLY from ../sim/index
    const simImports = [...src.matchAll(/from\s+['"](\.\.\/sim\/[^'"]+)['"]/g)].map((m) => m[1]);
    expect(simImports.length).toBeGreaterThan(0);
    for (const imp of simImports) {
      expect(imp).toBe('../sim/index');
    }
  });
});
