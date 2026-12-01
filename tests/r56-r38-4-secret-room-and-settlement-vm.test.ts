import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { createDefaultMetaProgress, type MetaProgress } from '../src/save/progression';
import { updateFloorVisibility } from '../src/sim/dungeon';
import {
  createRun,
  step,
  type CodexSnapshot,
  type CreatureInstance,
  type Direction,
  type DungeonFloor,
  type EncounterNode,
  type Point,
  type RelicInstance,
  type Room,
  type RunState,
  type SecretRoomKind,
  type SecretRoomNode,
  type SimEvent,
  type TileKind,
} from '../src/sim/index';
import {
  createLiveViewModelSource,
  projectRunStateToViewModel,
  resolveSpeciesDisplayName,
  resolveVisualClanForSpecies,
} from '../src/ui/liveAdapter';

// =============================================================================
// Shared Deterministic Test Helpers
// =============================================================================

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

const FUME_TEST_PARTY = [
  { speciesId: 'seal_stele' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'echo_well' },
] as const;

function descendToFloor(seed: number, targetFloor: number): RunState {
  let state = createRun(seed, {
    starterParty: FUME_TEST_PARTY,
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  for (let floor = 1; floor < targetFloor; floor += 1) {
    const onStairs: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: state.dungeon.stairsPos,
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((enc) =>
          enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
        ),
      },
    };
    state = step(onStairs, { type: 'interact' }, CONTENT_PACK);
  }
  return state;
}

function stepIntoEncounter(state: RunState, encounter: EncounterNode): RunState {
  const { width, height, tiles, encounters, shrines, sanctuaries, vaults, altars } = state.dungeon;
  const blocked = new Set<string>([
    ...encounters
      .filter((e) => !e.resolved && e.id !== encounter.id)
      .map((e) => `${e.pos.x},${e.pos.y}`),
    ...shrines.filter((s) => !s.claimed).map((s) => `${s.pos.x},${s.pos.y}`),
    ...(sanctuaries ?? []).filter((s) => !s.used).map((s) => `${s.pos.x},${s.pos.y}`),
    ...(vaults ?? []).filter((v) => !v.opened).map((v) => `${v.pos.x},${v.pos.y}`),
    ...(altars ?? []).filter((a) => !a.used).map((a) => `${a.pos.x},${a.pos.y}`),
  ]);
  for (const d of DIRS) {
    const px = encounter.pos.x - d.dx;
    const py = encounter.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || blocked.has(`${px},${py}`)) continue;
    const preIdx = py * width + px;
    const nextVisible = [...state.dungeon.visible];
    const nextExplored = [...state.dungeon.explored];
    nextVisible[preIdx] = true;
    nextExplored[preIdx] = true;
    const pre: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
        visible: nextVisible,
        explored: nextExplored,
      },
    };
    const next = step(pre, { type: 'move', dir: d.dir }, CONTENT_PACK);
    if (next.phase === 'battle' && next.battle?.encounterId === encounter.id) {
      return next;
    }
  }
  throw new Error(`Could not enter encounter ${encounter.id} (${encounter.speciesId})`);
}

function createLiveFumeTurn2ChargeBattle(): RunState {
  for (let seed = 1; seed <= 400; seed += 1) {
    const f3 = descendToFloor(seed, 3);
    const bossNode = f3.dungeon.encounters.find(
      (e) => e.tier === 'boss' && !e.resolved && e.speciesId === 'corrode_fume',
    );
    if (bossNode === undefined) continue;
    const turn1 = stepIntoEncounter(f3, bossNode);
    expect(turn1.battle?.bossState?.archetypeId).toBe('f3_fume');

    // Step through battle turns using non-interrupting actions until f3_fume starts charging
    let cur = turn1;
    for (let t = 0; t < 4; t += 1) {
      if (cur.battle?.bossState?.charge !== null && cur.battle?.bossState?.charge !== undefined) {
        return cur;
      }
      cur = step(cur, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    }
    if (cur.battle?.bossState?.charge !== null && cur.battle?.bossState?.charge !== undefined) {
      return cur;
    }
  }
  throw new Error('Could not reach live f3_fume charge battle within seed scan');
}

function buildStandardSecretFloor(options?: {
  readonly kind?: SecretRoomKind;
  readonly secretRoomId?: string;
  readonly playerPos?: Point;
  readonly visionRadius?: number;
  readonly revealed?: boolean;
  readonly claimed?: boolean;
  readonly allHidden?: boolean;
}): DungeonFloor {
  const revealed = options?.revealed === true;
  const rows = [
    '##########',
    '#...#..###',
    revealed ? '#......###' : '#...#..###',
    '#...#..###',
    '##,#######',
    '#...######',
    '#...######',
    '#..>######',
    '##########',
  ];
  const height = rows.length;
  const width = rows[0]!.length;
  const tiles: TileKind[] = [];
  for (let y = 0; y < height; y += 1) {
    const row = rows[y]!;
    for (let x = 0; x < width; x += 1) {
      const ch = row[x];
      if (ch === '#') tiles.push('wall');
      else if (ch === ',') tiles.push('corridor');
      else if (ch === '>') tiles.push('stairs_down');
      else tiles.push('floor');
    }
  }
  const rooms: readonly Room[] = [
    { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
    { id: 1, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
  ];
  const chamberTiles: readonly Point[] = [
    { x: 5, y: 1 },
    { x: 6, y: 1 },
    { x: 5, y: 2 },
    { x: 6, y: 2 },
    { x: 5, y: 3 },
    { x: 6, y: 3 },
  ];
  const mainSecret: SecretRoomNode = {
    id: options?.secretRoomId ?? 'secret_f1_01',
    crackedWallPos: { x: 4, y: 2 },
    pos: { x: 6, y: 2 },
    chamberTiles,
    kind: options?.kind ?? 'relic_cache',
    revealed,
    claimed: options?.claimed === true,
  };
  const total = width * height;
  const baseFloor: DungeonFloor = {
    width,
    height,
    floorIndex: 1,
    isBossFloor: false,
    stairsUnlocked: true,
    tiles,
    rooms,
    playerPos: options?.playerPos ?? { x: 3, y: 2 },
    stairsPos: { x: 3, y: 7 },
    encounters: [],
    shrines: [],
    secretRooms: [mainSecret],
    visionRadius: options?.visionRadius ?? 7,
    visible: new Array<boolean>(total).fill(false),
    explored: new Array<boolean>(total).fill(false),
  };
  if (options?.allHidden === true) {
    return baseFloor;
  }
  return updateFloorVisibility(baseFloor);
}

function buildSecretRunState(options?: {
  readonly seed?: number;
  readonly kind?: SecretRoomKind;
  readonly playerPos?: Point;
  readonly secretRoomMode?: boolean;
  readonly floorHostility?: number;
  readonly relics?: readonly RelicInstance[];
  readonly revealed?: boolean;
  readonly claimed?: boolean;
  readonly allHidden?: boolean;
  readonly damageParty?: boolean;
}): RunState {
  const base = createRun(options?.seed ?? 20261201, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
    content: CONTENT_PACK,
    ...(options?.secretRoomMode !== undefined
      ? { secretRoomMode: options.secretRoomMode }
      : { secretRoomMode: true }),
  });
  const dungeon = buildStandardSecretFloor({
    kind: options?.kind ?? 'relic_cache',
    playerPos: options?.playerPos ?? { x: 3, y: 2 },
    revealed: options?.revealed,
    claimed: options?.claimed,
    allHidden: options?.allHidden,
    visionRadius: base.dungeon.visionRadius,
  });
  const members =
    options?.damageParty === true
      ? base.party.members.map((m) => ({
          ...m,
          hp: Math.max(1, Math.floor(m.maxHp / 2)),
          charge: 0,
        }))
      : base.party.members;

  return {
    ...base,
    floorHostility: options?.floorHostility ?? base.floorHostility,
    dungeon,
    party: { ...base.party, members },
    relics: options?.relics ?? base.relics,
  };
}

function makeCodexWithSpecies(
  speciesIds: readonly string[],
  totalSpeciesCount: number = CONTENT_PACK.species.length,
): CodexSnapshot {
  const entries: Record<
    string,
    {
      readonly speciesId: string;
      readonly seenCount: number;
      readonly pactedCount: number;
      readonly discoveredAffixes: readonly string[];
    }
  > = {};
  for (const id of speciesIds) {
    entries[id] = {
      speciesId: id,
      seenCount: 1,
      pactedCount: 1,
      discoveredAffixes: [],
    };
  }
  const pactedSpeciesCount = Object.keys(entries).length;
  return {
    entries,
    pactedSpeciesCount,
    totalSpeciesCount,
    globalBonusBp:
      totalSpeciesCount > 0
        ? Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / totalSpeciesCount))
        : 0,
  };
}

// =============================================================================
// Deliverable 1: [R38-4][P1] Malformed / Null / Sparse party & speciesId Hardening
// =============================================================================

describe('[R56-A | R38-4 P1] Malformed / null / sparse party & speciesId hardening in liveAdapter', () => {
  it('guards resolveSpeciesDisplayName and resolveVisualClanForSpecies against null, undefined, numbers, objects, and blank strings', () => {
    const badIds: readonly unknown[] = [null, undefined, 123, 0, Number.NaN, {}, [], '', '   '];
    for (const bad of badIds) {
      expect(() => resolveSpeciesDisplayName(bad as string)).not.toThrow();
      expect(() => resolveSpeciesDisplayName(bad as string, CONTENT_PACK)).not.toThrow();
      expect(resolveSpeciesDisplayName(bad as string)).toBe('未知异兽');
      expect(resolveSpeciesDisplayName(bad as string, CONTENT_PACK)).toBe('未知异兽');

      expect(() => resolveVisualClanForSpecies(bad as string)).not.toThrow();
      expect(() => resolveVisualClanForSpecies(bad as string, CONTENT_PACK)).not.toThrow();
      const visual = resolveVisualClanForSpecies(bad as string, CONTENT_PACK);
      expect(['corrode', 'seal', 'echo', 'ember']).toContain(visual.clan);
      expect(['metal', 'wood', 'water', 'fire', 'earth']).toContain(visual.element);
    }
  });

  it('never throws TypeError during a live f3_fume Turn-2 Boss charge battle with null party, sparse [null, valid], empty [{}], or non-string speciesId', () => {
    const liveChargeBattle = createLiveFumeTurn2ChargeBattle();
    expect(liveChargeBattle.phase).toBe('battle');
    expect(liveChargeBattle.battle?.bossState?.archetypeId).toBe('f3_fume');
    expect(liveChargeBattle.battle?.bossState?.charge).not.toBeNull();

    const validMember = liveChargeBattle.party.members[0]!;
    const validBench = liveChargeBattle.party.members[1]!;
    const liveBattle = liveChargeBattle.battle!;
    const bossEnemy = liveBattle.enemies[0]!;
    const baseCharge = liveBattle.bossState!.charge!;

    // Strip matchingUltimateIntent on several variants so projectBossStageView MUST execute
    // the fallback previewTarget damage calculation path where activeAllyUnit / previewTarget live!
    const battleNoUltIntent = {
      ...liveBattle,
      enemyIntents: [],
    };
    const battleFrontChargeNoIntent = {
      ...battleNoUltIntent,
      bossState: {
        ...liveBattle.bossState!,
        charge: { ...baseCharge, targetRow: 'front' as const },
      },
    };
    const battleAllChargeNoIntent = {
      ...battleNoUltIntent,
      bossState: {
        ...liveBattle.bossState!,
        charge: { ...baseCharge, targetRow: 'all' as const },
      },
    };

    const fuzzCases: ReadonlyArray<{ readonly label: string; readonly state: RunState }> = [
      {
        label: 'party: null during f3_fume charge (live intents)',
        state: {
          ...liveChargeBattle,
          party: null as unknown as RunState['party'],
        },
      },
      {
        label: 'party: null during f3_fume back-row charge preview fallback',
        state: {
          ...liveChargeBattle,
          party: null as unknown as RunState['party'],
          battle: battleNoUltIntent,
        },
      },
      {
        label: 'party: { members: [null, valid], activeIndex: 0 } during back-row charge',
        state: {
          ...liveChargeBattle,
          party: {
            members: [null as unknown as CreatureInstance, validBench],
            activeIndex: 0,
            maxSize: 3,
          },
          battle: battleNoUltIntent,
        },
      },
      {
        label: 'party: { members: [null, valid], activeIndex: 0 } during front-row charge',
        state: {
          ...liveChargeBattle,
          party: {
            members: [null as unknown as CreatureInstance, validBench],
            activeIndex: 0,
            maxSize: 3,
          },
          battle: battleFrontChargeNoIntent,
        },
      },
      {
        label: 'party: { members: [null, null], activeIndex: 0 } during all-row charge',
        state: {
          ...liveChargeBattle,
          party: {
            members: [null as unknown as CreatureInstance, null as unknown as CreatureInstance],
            activeIndex: 0,
            maxSize: 3,
          },
          battle: battleAllChargeNoIntent,
        },
      },
      {
        label: 'party: { members: [{} as any], activeIndex: 0 } during f3_fume charge',
        state: {
          ...liveChargeBattle,
          party: {
            members: [{} as unknown as CreatureInstance],
            activeIndex: 0,
            maxSize: 3,
          },
          battle: battleNoUltIntent,
        },
      },
      {
        label: 'party: { members: [{} as any, valid], activeIndex: 0 } with live intents',
        state: {
          ...liveChargeBattle,
          party: {
            members: [{} as unknown as CreatureInstance, validMember],
            activeIndex: 0,
            maxSize: 3,
          },
        },
      },
      {
        label: 'party with non-finite activeIndex (NaN / out-of-range) and non-string speciesIds (null / 123 / {})',
        state: {
          ...liveChargeBattle,
          party: {
            members: [
              { ...validMember, speciesId: null as unknown as string },
              { ...validBench, speciesId: 123 as unknown as string },
              { ...validBench, uid: 'u_obj_sp', speciesId: {} as unknown as string },
            ],
            activeIndex: Number.NaN,
            maxSize: 3,
          },
          battle: {
            ...battleNoUltIntent,
            enemies: [
              { ...bossEnemy, speciesId: 123 as unknown as string },
              null as unknown as CreatureInstance,
              {} as unknown as CreatureInstance,
            ],
          },
          lastEvents: [
            {
              type: 'encounter_triggered',
              encounterId: 'enc_fuzz',
              speciesId: null as unknown as string,
              tier: 'boss',
              initiatedBy: 'player',
            },
            {
              type: 'pact_resolved',
              speciesId: {} as unknown as string,
              succeeded: false,
              chanceBp: 2500,
              enraged: true,
            },
          ],
        },
      },
    ];

    for (const tc of fuzzCases) {
      let vm: ReturnType<typeof projectRunStateToViewModel> | undefined;
      expect(
        () => {
          vm = projectRunStateToViewModel(tc.state, { content: CONTENT_PACK });
        },
        `Case failed: ${tc.label}`,
      ).not.toThrow();
      expect(vm, `Case returned undefined: ${tc.label}`).toBeDefined();
      expect(vm!.battle?.bossStage, `Case missing bossStage: ${tc.label}`).toBeDefined();
      expect(Number.isFinite(vm!.battle!.bossStage!.charge!.estimatedPower)).toBe(true);
      expect(vm!.battle!.bossStage!.charge!.estimatedPower).toBeGreaterThan(0);
    }

    // Verify malformed speciesId resolves to '未知异兽' cleanly
    const badSpeciesVm = projectRunStateToViewModel(fuzzCases[fuzzCases.length - 1]!.state, {
      content: CONTENT_PACK,
    });
    expect(badSpeciesVm.party.every((u) => u.name === '未知异兽')).toBe(true);
    expect(badSpeciesVm.battle?.bossStage?.bossName).toBe('未知异兽');

    // Verify createLiveViewModelSource also survives normal -> malformed -> normal transitions
    let activeState: RunState = liveChargeBattle;
    const source = createLiveViewModelSource(() => activeState, { content: CONTENT_PACK });
    expect(() => source.getSnapshot()).not.toThrow();
    for (const tc of fuzzCases) {
      activeState = tc.state;
      expect(() => source.getSnapshot(), `LiveSource failed: ${tc.label}`).not.toThrow();
    }
    activeState = liveChargeBattle;
    expect(source.getSnapshot().battle?.bossStage?.archetypeId).toBe('f3_fume');
  });
});

// =============================================================================
// Deliverable 2: secretRoomMode Anti-Spoiler Minimap, Floor Telemetry & Whispers
// =============================================================================

describe('[R56-A] secretRoomMode anti-spoiler minimap marker, FloorTelemetryView & truthful whispers', () => {
  it('enforces strict anti-spoiler fog gating across hidden -> seen cracked wall -> revealed chamber -> claimed lifecycle and never overwrites existing markers', () => {
    // 1. Completely hidden floor: neither crackedWallPos nor pos leaks 'secret', secretRoomUnclaimed omitted
    const hiddenState = buildSecretRunState({ allHidden: true });
    const hiddenVm = projectRunStateToViewModel(hiddenState, { content: CONTENT_PACK });
    const cellAt = (vm: ReturnType<typeof projectRunStateToViewModel>, x: number, y: number) =>
      vm.dungeon.cells[y * vm.dungeon.width + x]!;

    expect(cellAt(hiddenVm, 4, 2).fog).toBe('hidden');
    expect(cellAt(hiddenVm, 4, 2).marker).toBe('none');
    expect(cellAt(hiddenVm, 6, 2).fog).toBe('hidden');
    expect(cellAt(hiddenVm, 6, 2).marker).toBe('none');
    expect(hiddenVm.dungeon.floorTelemetry?.secretRoomUnclaimed).toBeUndefined();

    // 2. Player stands at (3, 2) looking at unrevealed crackedWallPos (4, 2):
    //    crackedWallPos has fog !== 'hidden' -> marker === 'secret' & secretRoomUnclaimed === 1,
    //    while interior reward tile (6, 2) stays hidden & marker === 'none'!
    const seenWallState = buildSecretRunState({ playerPos: { x: 3, y: 2 }, kind: 'relic_cache' });
    const seenWallVm = projectRunStateToViewModel(seenWallState, { content: CONTENT_PACK });
    expect(cellAt(seenWallVm, 4, 2).fog).not.toBe('hidden');
    expect(cellAt(seenWallVm, 4, 2).marker).toBe('secret');
    expect(cellAt(seenWallVm, 6, 2).fog).toBe('hidden');
    expect(cellAt(seenWallVm, 6, 2).marker).toBe('none');
    expect(seenWallVm.dungeon.floorTelemetry?.secretRoomUnclaimed).toBe(1);

    // 3. Real sim bump-to-reveal: move 'right' from (3, 2) into cracked wall (4, 2)
    const revealedState = step(seenWallState, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(revealedState.dungeon.secretRooms?.[0]?.revealed).toBe(true);
    expect(revealedState.dungeon.secretRooms?.[0]?.claimed).toBe(false);
    const revealedVm = projectRunStateToViewModel(revealedState, { content: CONTENT_PACK });
    expect(cellAt(revealedVm, 4, 2).marker).toBe('none');
    expect(cellAt(revealedVm, 6, 2).fog).not.toBe('hidden');
    expect(cellAt(revealedVm, 6, 2).marker).toBe('secret');
    expect(revealedVm.dungeon.floorTelemetry?.secretRoomUnclaimed).toBe(1);
    expect(revealedVm.latestEventLine).toContain('石壁裂痕豁然崩开，现出一处隐秘暗室！');
    expect(findForbiddenTerm(revealedVm.latestEventLine ?? '')).toBeNull();

    // 4. Anti-spoiler on revealed-but-unseen interior tile: if pos has fog === 'hidden', never leak!
    const total = revealedState.dungeon.width * revealedState.dungeon.height;
    const revealedPosHidden: RunState = {
      ...revealedState,
      dungeon: {
        ...revealedState.dungeon,
        visible: new Array<boolean>(total).fill(false),
        explored: new Array<boolean>(total).fill(false),
      },
    };
    const hiddenRevVm = projectRunStateToViewModel(revealedPosHidden, { content: CONTENT_PACK });
    expect(cellAt(hiddenRevVm, 6, 2).marker).toBe('none');
    expect(hiddenRevVm.dungeon.floorTelemetry?.secretRoomUnclaimed).toBeUndefined();

    // 5. Walk into chamber (4,2) -> (5,2) -> claim at (6,2)
    const s1 = step(revealedState, { type: 'move', dir: 'right' }, CONTENT_PACK);
    const s2 = step(s1, { type: 'move', dir: 'right' }, CONTENT_PACK);
    const claimedState = step(s2, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(claimedState.dungeon.secretRooms?.[0]?.claimed).toBe(true);
    const claimedVm = projectRunStateToViewModel(claimedState, { content: CONTENT_PACK });
    expect(cellAt(claimedVm, 4, 2).marker).toBe('none');
    expect(cellAt(claimedVm, 6, 2).marker).toBe('none');
    expect(claimedVm.dungeon.floorTelemetry?.secretRoomUnclaimed).toBeUndefined();

    // 6. Marker overwrite protection: NEVER overwrite 'boss' or 'exit' markers
    const bossOnSecretPos: RunState = {
      ...revealedState,
      dungeon: {
        ...revealedState.dungeon,
        encounters: [
          {
            id: 'enc_boss_overlap',
            speciesId: 'corrode_fume',
            pos: { x: 6, y: 2 },
            tier: 'boss',
            aiState: 'idle',
            aggroRadius: 3,
            resolved: false,
          },
        ],
      },
    };
    const overlapVm = projectRunStateToViewModel(bossOnSecretPos, { content: CONTENT_PACK });
    expect(cellAt(overlapVm, 6, 2).marker).toBe('boss');

    // 7. Strict opt-in: both secretRoomMode: false and secretRoomMode: undefined suppress secret markers, telemetry & whispers, and malformed secretRooms never throw
    const optedOutState: RunState = { ...seenWallState, secretRoomMode: false };
    const optedOutVm = projectRunStateToViewModel(optedOutState, { content: CONTENT_PACK });
    expect(cellAt(optedOutVm, 4, 2).marker).toBe('none');
    expect(optedOutVm.dungeon.floorTelemetry?.secretRoomUnclaimed).toBeUndefined();

    const { secretRoomMode: _omittedSecretMode, ...undefinedSecretBase } = seenWallState;
    const undefinedSecretState: RunState = {
      ...undefinedSecretBase,
      lastEvents: [
        {
          type: 'secret_room_revealed',
          secretRoomId: 'secret_f1_01',
          kind: 'relic_cache',
          crackedWallPos: { x: 4, y: 2 },
          pos: { x: 6, y: 2 },
        },
      ],
    };
    const undefinedSecretVm = projectRunStateToViewModel(undefinedSecretState, {
      content: CONTENT_PACK,
    });
    expect(cellAt(undefinedSecretVm, 4, 2).marker).toBe('none');
    expect(undefinedSecretVm.dungeon.floorTelemetry?.secretRoomUnclaimed).toBeUndefined();
    expect(undefinedSecretVm.latestEventLine ?? '').not.toContain('暗室');

    // Cache invalidation in createLiveViewModelSource when secretRoomMode flips
    let toggleState: RunState = seenWallState;
    const liveSrc = createLiveViewModelSource(() => toggleState, { content: CONTENT_PACK });
    expect(liveSrc.getSnapshot().dungeon.floorTelemetry?.secretRoomUnclaimed).toBe(1);
    toggleState = optedOutState;
    expect(liveSrc.getSnapshot().dungeon.floorTelemetry?.secretRoomUnclaimed).toBeUndefined();

    const malformedSecretState: RunState = {
      ...seenWallState,
      dungeon: {
        ...seenWallState.dungeon,
        secretRooms: [
          null as unknown as SecretRoomNode,
          undefined as unknown as SecretRoomNode,
          {} as unknown as SecretRoomNode,
          {
            id: 'bad_oob',
            crackedWallPos: { x: -5, y: 999 },
            pos: { x: 999, y: -1 },
            chamberTiles: [],
            kind: 'relic_cache',
            revealed: false,
            claimed: false,
          },
        ],
      },
    };
    expect(() =>
      projectRunStateToViewModel(malformedSecretState, { content: CONTENT_PACK }),
    ).not.toThrow();
  });

  it('formats truthful whispers for secret_room_revealed and all secret_room_claimed branches with headline precedence and zero forbidden terms', () => {
    const allRelicsOwned: RelicInstance[] = CONTENT_PACK.relics.map((r) => ({
      id: r.id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    }));

    const claimViaSim = (opts: Parameters<typeof buildSecretRunState>[0]): RunState => {
      const start = buildSecretRunState({ ...opts, revealed: true, playerPos: { x: 5, y: 2 } });
      return step(start, { type: 'move', dir: 'right' }, CONTENT_PACK);
    };

    // 1. relic_cache with unowned relic -> names exact relic, does NOT falsely claim charge +1
    const relicCacheState = claimViaSim({ kind: 'relic_cache' });
    const grantedRelicId = relicCacheState.relics[0]!.id;
    const grantedRelicName = CONTENT_PACK.relics.find((r) => r.id === grantedRelicId)!.name;
    const relicCacheVm = projectRunStateToViewModel(relicCacheState, { content: CONTENT_PACK });
    expect(relicCacheVm.latestEventLine).toContain('暗室藏器');
    expect(relicCacheVm.latestEventLine).toContain(`获「${grantedRelicName}」`);
    expect(relicCacheVm.latestEventLine).not.toContain('充能');
    expect(findForbiddenTerm(relicCacheVm.latestEventLine ?? '')).toBeNull();

    // 2. relic_cache fallback (all relics owned, damaged party) -> reports healAmount & charge +1
    const relicFallbackState = claimViaSim({
      kind: 'relic_cache',
      relics: allRelicsOwned,
      damageParty: true,
    });
    const fallbackEv = relicFallbackState.lastEvents.find(
      (e): e is Extract<SimEvent, { readonly type: 'secret_room_claimed' }> =>
        e.type === 'secret_room_claimed',
    )!;
    expect(fallbackEv.healAmount).toBeGreaterThan(0);
    const relicFallbackVm = projectRunStateToViewModel(relicFallbackState, {
      content: CONTENT_PACK,
    });
    expect(relicFallbackVm.latestEventLine).toContain('暗室藏器');
    expect(relicFallbackVm.latestEventLine).toContain(`全队回血 +${fallbackEv.healAmount}`);
    expect(relicFallbackVm.latestEventLine).toContain('充能 +1');
    expect(findForbiddenTerm(relicFallbackVm.latestEventLine ?? '')).toBeNull();

    // 3. shrine_alcove (damaged party + floorHostility 20) -> healAmount + hostilityDelta (-15) + charge +1
    const shrineAlcoveState = claimViaSim({
      kind: 'shrine_alcove',
      damageParty: true,
      floorHostility: 20,
    });
    const shrineEv = shrineAlcoveState.lastEvents.find(
      (e): e is Extract<SimEvent, { readonly type: 'secret_room_claimed' }> =>
        e.type === 'secret_room_claimed',
    )!;
    const shrineAlcoveVm = projectRunStateToViewModel(shrineAlcoveState, {
      content: CONTENT_PACK,
    });
    expect(shrineAlcoveVm.latestEventLine).toContain('隐秘神龛');
    expect(shrineAlcoveVm.latestEventLine).toContain(`全队回血 +${shrineEv.healAmount}`);
    expect(shrineAlcoveVm.latestEventLine).toContain('本层敌意 -15');
    expect(shrineAlcoveVm.latestEventLine).toContain('充能 +1');
    expect(findForbiddenTerm(shrineAlcoveVm.latestEventLine ?? '')).toBeNull();

    // 4. lore_vault (unowned relic + floorHostility 15) -> relic name + hostilityDelta (-10) + charge +1
    const loreVaultState = claimViaSim({ kind: 'lore_vault', floorHostility: 15 });
    const loreEv = loreVaultState.lastEvents.find(
      (e): e is Extract<SimEvent, { readonly type: 'secret_room_claimed' }> =>
        e.type === 'secret_room_claimed',
    )!;
    const loreRelicName = CONTENT_PACK.relics.find((r) => r.id === loreEv.relicId)!.name;
    const loreVaultVm = projectRunStateToViewModel(loreVaultState, { content: CONTENT_PACK });
    expect(loreVaultVm.latestEventLine).toContain('古卷秘室');
    expect(loreVaultVm.latestEventLine).toContain(`获「${loreRelicName}」`);
    expect(loreVaultVm.latestEventLine).toContain('本层敌意 -10');
    expect(loreVaultVm.latestEventLine).toContain('充能 +1');
    expect(findForbiddenTerm(loreVaultVm.latestEventLine ?? '')).toBeNull();

    // 5. lore_vault fallback (all relics owned, damaged party, hostility 0 -> never claims hostility relief!)
    const loreFallbackState = claimViaSim({
      kind: 'lore_vault',
      relics: allRelicsOwned,
      damageParty: true,
      floorHostility: 0,
    });
    const loreFbEv = loreFallbackState.lastEvents.find(
      (e): e is Extract<SimEvent, { readonly type: 'secret_room_claimed' }> =>
        e.type === 'secret_room_claimed',
    )!;
    const loreFallbackVm = projectRunStateToViewModel(loreFallbackState, {
      content: CONTENT_PACK,
    });
    expect(loreFallbackVm.latestEventLine).toContain('古卷秘室');
    expect(loreFallbackVm.latestEventLine).toContain(`全队回血 +${loreFbEv.healAmount}`);
    expect(loreFallbackVm.latestEventLine).not.toContain('敌意');
    expect(loreFallbackVm.latestEventLine).toContain('充能 +1');
    expect(findForbiddenTerm(loreFallbackVm.latestEventLine ?? '')).toBeNull();

    // 6. Headline precedence: secret_room_revealed and secret_room_claimed beat trailing encounter_moved
    const withTrailingMove: RunState = {
      ...loreVaultState,
      lastEvents: [
        ...loreVaultState.lastEvents,
        {
          type: 'encounter_moved',
          encounterId: 'enc_01',
          from: { x: 2, y: 2 },
          to: { x: 3, y: 2 },
          aiState: 'idle',
        },
      ],
    };
    const headlineVm = projectRunStateToViewModel(withTrailingMove, { content: CONTENT_PACK });
    expect(headlineVm.latestEventLine).toContain('古卷秘室');
  });
});

// =============================================================================
// Deliverable 3: Settlement Starter Codex Delta Clarity & Static Guardrails
// =============================================================================

describe('[R56-A] Settlement starter codex delta clarity & static guardrails', () => {
  it('clarifies starter first-time codex entry in carryoverBullets when newlyBoundSpecies is empty (Run 1) while preserving settled-meta and wild-pact behavior', () => {
    const freshMeta: MetaProgress = createDefaultMetaProgress(CONTENT_PACK);
    expect(freshMeta.codex.pactedSpeciesCount).toBe(0);

    const run1 = createRun(20261202, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    expect(run1.codex.pactedSpeciesCount).toBe(3);

    // 1. Run-1 defeat with 0 wild pacts + pre-run fresh meta (0 -> 3):
    //    mid-card newlyBoundSpecies remains [], while carryoverBullets[0] clarifies 0/N -> 3/N (含首发首次入谱 3 种)
    const defeatRun1: RunState = {
      ...run1,
      phase: 'gameover',
      stats: { ...run1.stats, maxFloorReached: 2, deathFloor: 2, deathCause: 'party_defeated' },
    };
    const vmDefeat = projectRunStateToViewModel(defeatRun1, {
      content: CONTENT_PACK,
      meta: freshMeta,
    });
    const total = CONTENT_PACK.species.length;
    expect(vmDefeat.settlement?.newlyBoundSpecies).toEqual([]);
    expect(vmDefeat.settlement?.previousCodexBoundCount).toBe(0);
    expect(vmDefeat.settlement?.codexBoundCount).toBe(3);
    expect(vmDefeat.settlement?.runBonusDeltaLabel).toBe(vmDefeat.settlement?.nextRunBonusLabel);
    expect(vmDefeat.settlement?.runBonusDeltaLabel).toMatch(/^\+0\.\d%$/);
    expect(vmDefeat.settlement?.carryoverBullets?.[0]).toContain(`已结契 0/${total} → 3/${total}`);
    expect(vmDefeat.settlement?.carryoverBullets?.[0]).toContain('本局新增 +3 种');
    expect(vmDefeat.settlement?.carryoverBullets?.[0]).toContain('含首发首次入谱 3 种');
    expect(vmDefeat.settlement?.carryoverBullets?.[0]).toContain('战败不重置');
    for (const b of vmDefeat.settlement?.carryoverBullets ?? []) {
      expect(findForbiddenTerm(b)).toBeNull();
    }

    // 2. Run-1 victory with 3 starters + 2 wild pacts (0 -> 5): uses 跨局永久留存 + 含首发首次入谱 3 种
    const victoryRun1: RunState = {
      ...run1,
      phase: 'victory',
      floor: 5,
      codex: makeCodexWithSpecies([
        'echo_eave',
        'corrode_moss',
        'ember_candle',
        'echo_bamboo',
        'echo_string',
      ]),
      stats: {
        ...run1.stats,
        maxFloorReached: 5,
        pactsSucceeded: 2,
        newlyPactedSpeciesIds: ['echo_bamboo', 'echo_string'],
      },
    };
    const vmVictory = projectRunStateToViewModel(victoryRun1, {
      content: CONTENT_PACK,
      meta: freshMeta,
    });
    expect(vmVictory.settlement?.previousCodexBoundCount).toBe(0);
    expect(vmVictory.settlement?.codexBoundCount).toBe(5);
    expect(vmVictory.settlement?.newlyBoundSpecies).toHaveLength(2);
    expect(vmVictory.settlement?.carryoverBullets?.[0]).toContain(`已结契 0/${total} → 5/${total}`);
    expect(vmVictory.settlement?.carryoverBullets?.[0]).toContain('本局新增 +5 种');
    expect(vmVictory.settlement?.carryoverBullets?.[0]).toContain('含首发首次入谱 3 种');
    expect(vmVictory.settlement?.carryoverBullets?.[0]).toContain('跨局永久留存');
    expect(vmVictory.settlement?.carryoverBullets?.[0]).not.toContain('战败不重置');

    // 3. Stale freshMeta (0 bound) against a 10-bound veteran run MUST NOT fabricate 含首发首次入谱 10 种
    const veteranCodex = makeCodexWithSpecies(CONTENT_PACK.species.slice(0, 10).map((s) => s.id));
    const veteranRun: RunState = {
      ...defeatRun1,
      codex: veteranCodex,
      stats: { ...defeatRun1.stats, newlyPactedSpeciesIds: [] },
    };
    const vmVeteranStaleMeta = projectRunStateToViewModel(veteranRun, {
      content: CONTENT_PACK,
      meta: freshMeta,
    });
    expect(vmVeteranStaleMeta.settlement?.previousCodexBoundCount).toBe(10);
    expect(vmVeteranStaleMeta.settlement?.carryoverBullets?.[0]).not.toContain('含首发首次入谱');

    // 4. Already-settled meta (meta.codex === run.codex) preserves wild-pact delta cleanly
    const settledMeta: MetaProgress = {
      ...freshMeta,
      codex: victoryRun1.codex,
    };
    const vmSettledMeta = projectRunStateToViewModel(victoryRun1, {
      content: CONTENT_PACK,
      meta: settledMeta,
    });
    expect(vmSettledMeta.settlement?.previousCodexBoundCount).toBe(3);
    expect(vmSettledMeta.settlement?.codexBoundCount).toBe(5);
    expect(vmSettledMeta.settlement?.carryoverBullets?.[0]).toContain(`已结契 3/${total} → 5/${total}`);
  });

  it('enforces architecture & perf guardrails across src/ui/viewModel.ts and src/ui/liveAdapter.ts', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const vmSrc = fs.readFileSync(path.join(repoRoot, 'src/ui/viewModel.ts'), 'utf8');
    const adapterSrc = fs.readFileSync(path.join(repoRoot, 'src/ui/liveAdapter.ts'), 'utf8');

    for (const [name, src] of [
      ['src/ui/viewModel.ts', vmSrc],
      ['src/ui/liveAdapter.ts', adapterSrc],
    ] as const) {
      // Zero deep src/sim/* imports (ONLY ../sim/index)
      expect(src, `${name} must not import deep src/sim internals`).not.toMatch(
        /from\s+['"]\.\.\/sim\/(?!index['"])/,
      );
      expect(src, `${name} must not call Math.random()`).not.toMatch(/\bMath\.random\s*\(/);
      expect(findForbiddenTerm(src), `${name} contains forbidden term`).toBeNull();
    }

    // Zero Map<string / Set<string / coordinate template keys between projectDungeon and projectRelics
    const fnStart = adapterSrc.indexOf('function projectDungeon(');
    const fnEnd = adapterSrc.indexOf('function projectRelics(', fnStart);
    expect(fnStart).toBeGreaterThan(-1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const slice = adapterSrc.slice(fnStart, fnEnd);
    expect(slice).not.toContain('new Map<string');
    expect(slice).not.toContain('new Set<string');
    expect(slice).not.toMatch(/`\$\{[^}]+\},\$\{[^}]+\}`/);
  });
});
