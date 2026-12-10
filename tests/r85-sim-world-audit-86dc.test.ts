import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { loadRunSave, saveRunState, type StorageLike } from '../src/save/storage';
import { updateFloorVisibility } from '../src/sim/dungeon/fov';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type AltarKind,
  type AltarNode,
  type ContentPack,
  type Direction,
  type DungeonFloor,
  type Point,
  type RelicInstance,
  type Room,
  type RunState,
  type SecretRoomNode,
  type TileKind,
} from '../src/sim/index';

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    if (!Object.isFrozen(value)) {
      Object.freeze(value);
    }
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

function assertSaveRoundTrip(state: RunState, label: string): void {
  const storage = createMemoryStorage();
  const writeRes = saveRunState(state, storage, () => 1_798_000_000_000);
  expect(writeRes, `${label}: saveRunState`).toEqual({ ok: true });
  const loadRes = loadRunSave(storage);
  expect(loadRes.status, `${label}: loadRunSave`).toBe('ok');
  if (loadRes.status === 'ok') {
    expect(stateHash(loadRes.data.state), `${label}: stateHash round-trip`).toBe(stateHash(state));
  }
}

function descendToFloor(initial: RunState, targetFloor: number, content: ContentPack = CONTENT_PACK): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    const ready: RunState = deepFreeze({
      ...state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((enc) =>
          enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
        ),
      },
    });
    state = step(ready, { type: 'descend' }, content);
  }
  return state;
}

function stepOntoTile(
  state: RunState,
  target: Point,
  content: ContentPack = CONTENT_PACK,
): RunState {
  const { width, height, tiles, encounters } = state.dungeon;
  const blockedEnc = new Set(
    encounters
      .filter((e) => !e.resolved)
      .map((e) => `${String(e.pos.x)},${String(e.pos.y)}`),
  );
  const activeTraps = new Set(
    (state.dungeon.traps ?? [])
      .filter((t) => !t.triggered && !t.disarmed)
      .map((t) => `${String(t.pos.x)},${String(t.pos.y)}`),
  );
  for (const d of DIRS) {
    const px = target.x - d.dx;
    const py = target.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    const key = `${String(px)},${String(py)}`;
    if (tiles[py * width + px] === 'wall' || blockedEnc.has(key) || activeTraps.has(key)) {
      continue;
    }
    const nextVisible = [...state.dungeon.visible];
    const nextExplored = [...state.dungeon.explored];
    nextVisible[py * width + px] = true;
    nextExplored[py * width + px] = true;
    const pre: RunState = deepFreeze({
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
        visible: nextVisible,
        explored: nextExplored,
      },
    });
    const next = step(pre, { type: 'move', dir: d.dir }, content);
    if (
      next.phase === 'explore' &&
      next.dungeon.playerPos.x === target.x &&
      next.dungeon.playerPos.y === target.y
    ) {
      return next;
    }
  }
  throw new Error(
    `Could not step onto tile (${String(target.x)}, ${String(target.y)}) on floor ${String(state.floor)}`,
  );
}

function findSeedWithAltarKind(
  targetKind: AltarKind,
  options?: {
    readonly floor?: number;
    readonly extraLoadout?: Partial<Parameters<typeof createRun>[1]>;
    readonly startSeed?: number;
  },
): { readonly seed: number; readonly state: RunState; readonly altar: AltarNode } {
  const floor = options?.floor ?? 1;
  const startSeed = options?.startSeed ?? 85000;
  for (let seed = startSeed; seed < startSeed + 600; seed += 1) {
    const base = createRun(seed, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: Math.max(5, floor),
      altarMode: true,
      ...(options?.extraLoadout ?? {}),
    });
    const atFloor = floor > 1 ? descendToFloor(base, floor, CONTENT_PACK) : base;
    const altar = atFloor.dungeon.altars?.find((a) => !a.used && a.kind === targetKind);
    if (altar !== undefined) {
      return { seed, state: atFloor, altar };
    }
  }
  throw new Error(`No seed found with altar kind "${targetKind}" on floor ${String(floor)}`);
}

function findPendingVaultState(seed = 85100): RunState {
  const base = createRun(seed, {
    starterParty: DEFAULT_STARTERS,
    content: CONTENT_PACK,
    maxFloors: 5,
    vaultMode: true,
  });
  const vault = base.dungeon.vaults?.find((v) => !v.opened);
  if (vault === undefined) {
    throw new Error(`Expected vault on floor 1 for seed ${String(seed)}`);
  }
  const entered = stepOntoTile(base, vault.pos, CONTENT_PACK);
  expect(entered.pendingVaultId).toBe(vault.id);
  return entered;
}

function makeAllSpecialNodesExplored(dungeon: DungeonFloor): boolean[] {
  const width = dungeon.width;
  const explored = [...dungeon.explored];
  const mark = (pos: Point): void => {
    explored[pos.y * width + pos.x] = true;
  };
  mark(dungeon.stairsPos);
  for (const s of dungeon.shrines) mark(s.pos);
  for (const s of dungeon.sanctuaries ?? []) mark(s.pos);
  for (const v of dungeon.vaults ?? []) mark(v.pos);
  for (const a of dungeon.altars ?? []) mark(a.pos);
  for (const t of dungeon.eliteTrials ?? []) mark(t.pos);
  for (const sr of dungeon.secretRooms ?? []) {
    mark(sr.revealed ? sr.pos : sr.crackedWallPos);
  }
  for (const trap of dungeon.traps ?? []) {
    mark(trap.pos);
  }
  return explored;
}

function buildThemeSecretFloor(options: {
  readonly floorIndex: 3 | 4;
  readonly playerPos?: Point;
}): DungeonFloor {
  const rows = [
    '##########',
    '#...,#####',
    '#...#..###',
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
    for (let x = 0; x < width; x += 1) {
      const ch = rows[y]![x];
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
  const secretRoom: SecretRoomNode = {
    id: `secret_f${String(options.floorIndex)}_01`,
    crackedWallPos: { x: 4, y: 2 },
    pos: { x: 6, y: 2 },
    chamberTiles: [
      { x: 5, y: 2 },
      { x: 6, y: 2 },
      { x: 5, y: 3 },
      { x: 6, y: 3 },
    ],
    kind: 'relic_cache',
    revealed: false,
    claimed: false,
  };
  const total = width * height;
  return updateFloorVisibility({
    width,
    height,
    floorIndex: options.floorIndex,
    isBossFloor: false,
    stairsUnlocked: true,
    tiles,
    rooms,
    playerPos: options.playerPos ?? { x: 3, y: 2 },
    stairsPos: { x: 3, y: 7 },
    encounters: [],
    shrines: [],
    secretRooms: [secretRoom],
    visionRadius: 7,
    visible: new Array<boolean>(total).fill(false),
    explored: new Array<boolean>(total).fill(false),
  });
}

describe('R85 Core Sim World-Audit-86dc-5..8 Fixes', () => {
  it('keeps strict sim runtime export surface [createRun, stateHash, step]', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });

  describe('[World-Audit-86dc-5] 1 HP free blood altar exploit guard (handleChooseAltar)', () => {
    it('rejects blood-pact altar offers across all 3 AltarKinds when every living member is at 1 HP (0 payable HP cost)', () => {
      for (const kind of ['vitality_pact', 'charge_pact', 'sight_pact'] as const) {
        const { state, altar } = findSeedWithAltarKind(kind, { startSeed: 85010 });
        const entered = stepOntoTile(state, altar.pos, CONTENT_PACK);

        // Case A: Sole living survivor at 1 HP (others fainted at 0 HP)
        const soleOneHp: RunState = deepFreeze({
          ...entered,
          party: {
            ...entered.party,
            activeIndex: 0,
            members: entered.party.members.map((m, idx) =>
              idx === 0
                ? { ...m, hp: 1, charge: 0, row: 'front' as const }
                : { ...m, hp: 0, charge: 0, row: 'back' as const },
            ),
          },
        });
        const resSole = step(soleOneHp, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
        expect(resSole.phase).toBe('explore');
        expect(resSole.pendingAltarId).toBe(altar.id);
        expect(resSole.dungeon.altars?.find((a) => a.id === altar.id)?.used).toBe(false);
        expect(resSole.party).toEqual(soleOneHp.party);
        expect(resSole.relics).toEqual(soleOneHp.relics);
        expect(resSole.dungeon.visionRadius).toBe(soleOneHp.dungeon.visionRadius);
        expect(resSole.stats.damageTaken).toBe(soleOneHp.stats.damageTaken);
        expect(resSole.lastEvents).toEqual([
          { type: 'action_ignored', inputType: 'choose_altar', reason: 'insufficient_hp' },
        ]);
        assertSaveRoundTrip(resSole, `86dc-5 sole 1-HP rejected (${kind})`);

        // Player can still choose 'leave' cleanly after rejection
        const leftAfterReject = step(resSole, { type: 'choose_altar', choice: 'leave' }, CONTENT_PACK);
        expect('pendingAltarId' in leftAfterReject).toBe(false);
        expect(leftAfterReject.dungeon.altars?.find((a) => a.id === altar.id)?.used).toBe(false);
        expect(leftAfterReject.lastEvents).toEqual([
          {
            type: 'altar_resolved',
            altarId: altar.id,
            kind,
            choice: 'leave',
            hpSacrificed: 0,
            effect: 'left',
          },
        ]);

        // Case B: Full 3-member living party all at 1 HP -> still 0 payable HP cost -> rejected
        const allThreeOneHp: RunState = deepFreeze({
          ...entered,
          party: {
            ...entered.party,
            members: entered.party.members.map((m) => ({ ...m, hp: 1, charge: 0 })),
          },
        });
        const resAllThree = step(allThreeOneHp, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
        expect(resAllThree.pendingAltarId).toBe(altar.id);
        expect(resAllThree.dungeon.altars?.find((a) => a.id === altar.id)?.used).toBe(false);
        expect(resAllThree.party).toEqual(allThreeOneHp.party);
        expect(resAllThree.relics).toEqual(allThreeOneHp.relics);
        expect(resAllThree.lastEvents).toEqual([
          { type: 'action_ignored', inputType: 'choose_altar', reason: 'insufficient_hp' },
        ]);

        // Positive control: at least 1 living member has hp >= 2 -> pays >= 1 HP, never kills, resolves cleanly
        const payableLowHp: RunState = deepFreeze({
          ...entered,
          party: {
            ...entered.party,
            activeIndex: 0,
            members: entered.party.members.map((m, idx) =>
              idx === 0
                ? { ...m, hp: 2, charge: 0, row: 'front' as const }
                : idx === 1
                  ? { ...m, hp: 1, charge: 0, row: 'back' as const }
                  : { ...m, hp: 0, charge: 0, row: 'back' as const },
            ),
          },
        });
        const resPayable = step(payableLowHp, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
        expect('pendingAltarId' in resPayable).toBe(false);
        expect(resPayable.dungeon.altars?.find((a) => a.id === altar.id)?.used).toBe(true);
        expect(resPayable.party.members[0]!.hp).toBeGreaterThanOrEqual(1);
        expect(resPayable.party.members[1]!.hp).toBeGreaterThanOrEqual(1);
        expect(resPayable.stats.damageTaken).toBe(payableLowHp.stats.damageTaken + 1);
        const ev = resPayable.lastEvents[0];
        expect(ev?.type).toBe('altar_resolved');
        if (ev?.type === 'altar_resolved') {
          expect(ev.hpSacrificed).toBe(1);
        }
        assertSaveRoundTrip(resPayable, `86dc-5 payable low-HP resolved (${kind})`);
      }
    });
  });

  describe('[World-Audit-86dc-6] Vault skim never falls back to rare/boss relic pool (handleChooseVault)', () => {
    it('allows skim to fall back from common to uncommon, but never awards a rare or boss relic when non-rare relics are exhausted', () => {
      const pending = findPendingVaultState(85100);
      const vaultId = pending.pendingVaultId!;

      // 1. All common relics held, uncommon + rare remain -> skim picks an uncommon relic (never rare)
      const allCommonHeld: readonly RelicInstance[] = CONTENT_PACK.relics
        .filter((r) => r.rarity === 'common')
        .map((r) => ({
          id: r.id,
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        }));
      const commonExhausted: RunState = deepFreeze({
        ...pending,
        relics: allCommonHeld,
      });
      const skimUncommon = step(commonExhausted, { type: 'choose_vault', choice: 'skim' }, CONTENT_PACK);
      expect(skimUncommon.relics).toHaveLength(allCommonHeld.length + 1);
      const pickedId = skimUncommon.relics[allCommonHeld.length]!.id;
      const pickedDef = CONTENT_PACK.relics.find((r) => r.id === pickedId);
      expect(pickedDef?.rarity).toBe('uncommon');
      assertSaveRoundTrip(skimUncommon, '86dc-6 skim uncommon fallback');

      // 2. All common + uncommon relics held, ONLY rare relics remain unowned -> skim MUST NOT grant a rare relic;
      //    it falls back cleanly to safe 15% active living heal with 0 RNG consumed and 0 hostility/alert.
      const allNonRareHeld: readonly RelicInstance[] = CONTENT_PACK.relics
        .filter((r) => r.rarity === 'common' || r.rarity === 'uncommon')
        .map((r) => ({
          id: r.id,
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        }));
      const m0 = pending.party.members[0]!;
      const m1 = pending.party.members[1]!;
      const woundedOnlyRareLeft: RunState = deepFreeze({
        ...pending,
        relics: allNonRareHeld,
        party: {
          ...pending.party,
          members: [
            { ...m0, hp: 5 },
            { ...m1, hp: 5 },
            ...pending.party.members.slice(2),
          ],
        },
      });
      const expectedHeal = Math.max(1, Math.floor((m0.maxHp * 1500) / 10000));
      const skimOnlyRareLeft = step(
        woundedOnlyRareLeft,
        { type: 'choose_vault', choice: 'skim' },
        CONTENT_PACK,
      );
      expect('pendingVaultId' in skimOnlyRareLeft).toBe(false);
      expect(skimOnlyRareLeft.dungeon.vaults?.find((v) => v.id === vaultId)?.opened).toBe(true);
      expect(skimOnlyRareLeft.relics).toHaveLength(allNonRareHeld.length);
      expect(skimOnlyRareLeft.rngState).toEqual(woundedOnlyRareLeft.rngState);
      expect(skimOnlyRareLeft.floorHostility).toBe(woundedOnlyRareLeft.floorHostility);
      expect(skimOnlyRareLeft.party.members[0]!.hp).toBe(Math.min(m0.maxHp, 5 + expectedHeal));
      expect(skimOnlyRareLeft.party.members[1]!.hp).toBe(5);
      expect(skimOnlyRareLeft.lastEvents).toEqual([
        {
          type: 'heal_resolved',
          actorUid: m0.uid,
          targetUid: m0.uid,
          amount: expectedHeal,
          resultingHp: Math.min(m0.maxHp, 5 + expectedHeal),
        },
        {
          type: 'vault_resolved',
          vaultId,
          choice: 'skim',
          healed: expectedHeal,
          hostilityDelta: 0,
          alertedEncounterIds: [],
        },
      ]);
      assertSaveRoundTrip(skimOnlyRareLeft, '86dc-6 skim rare-only fallback heal');

      // 3. Control: plunder on the exact same state STILL awards a rare relic (with +8 hostility)
      const plunderOnlyRareLeft = step(
        woundedOnlyRareLeft,
        { type: 'choose_vault', choice: 'plunder' },
        CONTENT_PACK,
      );
      expect(plunderOnlyRareLeft.relics).toHaveLength(allNonRareHeld.length + 1);
      const plunderedId = plunderOnlyRareLeft.relics[allNonRareHeld.length]!.id;
      expect(CONTENT_PACK.relics.find((r) => r.id === plunderedId)?.rarity).toBe('rare');
      expect(plunderOnlyRareLeft.floorHostility).toBe(woundedOnlyRareLeft.floorHostility + 8);

      // 4. Custom pack containing ONLY rare & boss relics -> skim still refuses to leak either rarity
      const rareRelic = CONTENT_PACK.relics.find((r) => r.rarity === 'rare')!;
      const bossRelic = { ...rareRelic, id: 'relic_custom_boss_test', rarity: 'boss' as const };
      const rareAndBossOnlyPack: ContentPack = {
        ...CONTENT_PACK,
        relics: [rareRelic, bossRelic],
      };
      const skimCustom = step(pending, { type: 'choose_vault', choice: 'skim' }, rareAndBossOnlyPack);
      expect(skimCustom.relics).toEqual([]);
      expect(skimCustom.lastEvents).toEqual([
        {
          type: 'vault_resolved',
          vaultId,
          choice: 'skim',
          healed: 0,
          hostilityDelta: 0,
          alertedEncounterIds: [],
        },
      ]);
    });
  });

  describe('[World-Audit-86dc-7] sight_pact zero-yield HP drain guard at MAX_VISION_RADIUS (handleChooseAltar)', () => {
    it('rejects sight_pact without draining HP when vision is already at cap (10) AND 0 traps/nodes remain to reveal', () => {
      const { state, altar } = findSeedWithAltarKind('sight_pact', {
        floor: 1,
        extraLoadout: {
          sanctuaryMode: true,
          vaultMode: true,
          trapMode: true,
          secretRoomMode: true,
          eliteTrialMode: true,
          floorThemeMode: true,
        },
        startSeed: 85200,
      });
      const entered = stepOntoTile(state, altar.pos, CONTENT_PACK);
      // Floor 1 base vision (7) + relic_night_lantern (+1) + relic_shadow_compass (+2) === 10 (MAX_VISION_RADIUS)
      const visionRelics: readonly RelicInstance[] = [
        ...entered.relics,
        {
          id: 'relic_night_lantern',
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
        {
          id: 'relic_shadow_compass',
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ];
      const allExplored = makeAllSpecialNodesExplored(entered.dungeon);
      const allVisibleTraps = (entered.dungeon.traps ?? []).map((t) => ({
        ...t,
        visible: true,
      }));

      // Zero-yield state: visionRadius === 10 AND all traps visible/explored AND all special nodes explored
      const zeroYieldState: RunState = deepFreeze({
        ...entered,
        relics: visionRelics,
        dungeon: updateFloorVisibility({
          ...entered.dungeon,
          visionRadius: 10,
          explored: allExplored,
          traps: allVisibleTraps,
        }),
      });

      const rejected = step(zeroYieldState, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
      expect(rejected.phase).toBe('explore');
      expect(rejected.pendingAltarId).toBe(altar.id);
      expect(rejected.dungeon.altars?.find((a) => a.id === altar.id)?.used).toBe(false);
      expect(rejected.party).toEqual(zeroYieldState.party);
      expect(rejected.stats.damageTaken).toBe(zeroYieldState.stats.damageTaken);
      expect(rejected.dungeon.visionRadius).toBe(10);
      expect(rejected.lastEvents).toEqual([
        { type: 'action_ignored', inputType: 'choose_altar', reason: 'sight_pact_no_effect' },
      ]);
      assertSaveRoundTrip(rejected, '86dc-7 zero-yield sight_pact rejected');

      // Player can still leave cleanly
      const left = step(rejected, { type: 'choose_altar', choice: 'leave' }, CONTENT_PACK);
      expect('pendingAltarId' in left).toBe(false);
      expect(left.dungeon.altars?.find((a) => a.id === altar.id)?.used).toBe(false);

      // Control A: visionRadius === 10 WITH 1 unexplored special node -> real yield -> resolves cleanly
      const stairsIdx =
        entered.dungeon.stairsPos.y * entered.dungeon.width + entered.dungeon.stairsPos.x;
      const withUnexploredStairs = [...allExplored];
      withUnexploredStairs[stairsIdx] = false;
      const nodeYieldState: RunState = deepFreeze({
        ...zeroYieldState,
        dungeon: {
          ...zeroYieldState.dungeon,
          explored: withUnexploredStairs,
        },
      });
      const resolvedNodeYield = step(
        nodeYieldState,
        { type: 'choose_altar', choice: 'offer' },
        CONTENT_PACK,
      );
      expect('pendingAltarId' in resolvedNodeYield).toBe(false);
      expect(resolvedNodeYield.dungeon.altars?.find((a) => a.id === altar.id)?.used).toBe(true);
      const evNode = resolvedNodeYield.lastEvents[0];
      expect(evNode?.type).toBe('altar_resolved');
      if (evNode?.type === 'altar_resolved') {
        expect(evNode.effect).toBe('sight_reveal');
        expect(evNode.hpSacrificed).toBeGreaterThan(0);
        expect(evNode.revealedNodes).toBeGreaterThanOrEqual(1);
      }

      // Control B: visionRadius === 9 (< 10) even with 0 traps & 0 nodes -> +1 vision yield -> resolves cleanly
      const visionYieldState: RunState = deepFreeze({
        ...zeroYieldState,
        dungeon: {
          ...zeroYieldState.dungeon,
          visionRadius: 9,
        },
      });
      const resolvedVisionYield = step(
        visionYieldState,
        { type: 'choose_altar', choice: 'offer' },
        CONTENT_PACK,
      );
      expect('pendingAltarId' in resolvedVisionYield).toBe(false);
      expect(resolvedVisionYield.dungeon.visionRadius).toBe(10);
      const evVis = resolvedVisionYield.lastEvents[0];
      expect(evVis?.type).toBe('altar_resolved');
      if (evVis?.type === 'altar_resolved') {
        expect(evVis.effect).toBe('sight_reveal');
        expect(evVis.visionRadius).toBe(10);
        expect(evVis.hpSacrificed).toBeGreaterThan(0);
      }
    });
  });

  describe('[World-Audit-86dc-8] [E] interact cracked-wall secret room reveal advances floor theme step', () => {
    function findAdjacentFloorForSecret(
      dungeon: DungeonFloor,
      sr: SecretRoomNode,
    ): { readonly pos: Point; readonly bumpDir: Direction } {
      const chamberSet = new Set(sr.chamberTiles.map((c) => `${String(c.x)},${String(c.y)}`));
      const encSet = new Set(
        dungeon.encounters
          .filter((e) => !e.resolved)
          .map((e) => `${String(e.pos.x)},${String(e.pos.y)}`),
      );
      for (const d of DIRS) {
        const px = sr.crackedWallPos.x - d.dx;
        const py = sr.crackedWallPos.y - d.dy;
        if (px < 0 || py < 0 || px >= dungeon.width || py >= dungeon.height) continue;
        const key = `${String(px)},${String(py)}`;
        if (
          dungeon.tiles[py * dungeon.width + px] !== 'wall' &&
          !chamberSet.has(key) &&
          !encSet.has(key)
        ) {
          return { pos: { x: px, y: py }, bumpDir: d.dir };
        }
      }
      throw new Error(`No walkable main-floor neighbor for secret room ${sr.id}`);
    }

    it('advances 3F patrol_lantern turn, lantern positions, and stepsTaken identically to bump-to-reveal and saves cleanly', () => {
      const f1 = createRun(85300, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
        floorThemeMode: true,
        secretRoomMode: true,
      });
      const f3 = descendToFloor(f1, 3, CONTENT_PACK);
      expect(f3.floorTheme?.ruleId).toBe('patrol_lantern');
      const sr = f3.dungeon.secretRooms?.[0];
      expect(sr).toBeDefined();
      const { pos, bumpDir } = findAdjacentFloorForSecret(f3.dungeon, sr!);

      const staged3F: RunState = deepFreeze({
        ...f3,
        stats: { ...f3.stats, stepsTaken: 0 },
        dungeon: updateFloorVisibility({
          ...f3.dungeon,
          playerPos: pos,
          encounters: f3.dungeon.encounters.map((e) => ({ ...e, aiState: 'idle' as const })),
        }),
        floorTheme: {
          ...f3.floorTheme!,
          turn: 0,
        },
      });
      const prevRouteIdx = staged3F.floorTheme!.patrolLanterns![0]!.routeIndex;
      const routeLen = staged3F.floorTheme!.patrolLanterns![0]!.route.length;

      const viaInteract = step(staged3F, { type: 'interact' }, CONTENT_PACK);
      const viaBump = step(staged3F, { type: 'move', dir: bumpDir }, CONTENT_PACK);

      expect(viaInteract.dungeon.secretRooms?.[0]?.revealed).toBe(true);
      expect(viaInteract.floorTheme?.turn).toBe(1);
      expect(viaInteract.floorTheme?.patrolLanterns?.[0]?.routeIndex).toBe(
        (prevRouteIdx + 1) % routeLen,
      );
      expect(viaInteract.stats.stepsTaken).toBe(1);
      expect(viaInteract.lastEvents[0]).toEqual({
        type: 'secret_room_revealed',
        secretRoomId: sr!.id,
        kind: sr!.kind,
        crackedWallPos: { x: sr!.crackedWallPos.x, y: sr!.crackedWallPos.y },
        pos: { x: sr!.pos.x, y: sr!.pos.y },
      });
      // Exact parity between [E] interact-to-reveal and bump-to-reveal
      expect(stateHash(viaInteract)).toBe(stateHash(viaBump));
      // Save/load round-trip passes (floorTheme.turn <= stats.stepsTaken holds!)
      assertSaveRoundTrip(viaInteract, '86dc-8 3F patrol_lantern interact reveal');
    });

    it('advances 4F corrode_tide phase & triggers corrode_tide_surge on flooded tile identically to bump-to-reveal and saves cleanly', () => {
      // Part A: Real procedural 4F run verifies phase transition warning -> surge + save/load round-trip
      const f1 = createRun(85300, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
        floorThemeMode: true,
        secretRoomMode: true,
      });
      const f4 = descendToFloor(f1, 4, CONTENT_PACK);
      expect(f4.floorTheme?.ruleId).toBe('corrode_tide');
      const sr = f4.dungeon.secretRooms?.[0];
      expect(sr).toBeDefined();
      const { pos, bumpDir } = findAdjacentFloorForSecret(f4.dungeon, sr!);

      const stagedReal4F: RunState = deepFreeze({
        ...f4,
        stats: { ...f4.stats, stepsTaken: 2 },
        dungeon: updateFloorVisibility({
          ...f4.dungeon,
          playerPos: pos,
          encounters: f4.dungeon.encounters.map((e) => ({ ...e, aiState: 'idle' as const })),
        }),
        floorTheme: {
          ruleId: 'corrode_tide',
          turn: 2,
          corrodeTide: {
            ...f4.floorTheme!.corrodeTide!,
            turn: 2,
            phase: 'warning',
          },
        },
      });
      const realViaInteract = step(stagedReal4F, { type: 'interact' }, CONTENT_PACK);
      const realViaBump = step(stagedReal4F, { type: 'move', dir: bumpDir }, CONTENT_PACK);
      expect(realViaInteract.dungeon.secretRooms?.[0]?.revealed).toBe(true);
      expect(realViaInteract.floorTheme?.turn).toBe(3);
      expect(realViaInteract.floorTheme?.corrodeTide?.phase).toBe('surge');
      expect(realViaInteract.stats.stepsTaken).toBe(3);
      expect(stateHash(realViaInteract)).toBe(stateHash(realViaBump));
      assertSaveRoundTrip(realViaInteract, '86dc-8 4F corrode_tide real interact reveal');

      // Part B: Standing on a flooded tile adjacent to cracked wall during warning -> surge emits corrode_tide_surge + damage
      const floor4 = buildThemeSecretFloor({ floorIndex: 4, playerPos: { x: 3, y: 2 } });
      const total = floor4.width * floor4.height;
      const floodedMask = new Array<boolean>(total).fill(false);
      floodedMask[2 * floor4.width + 3] = true;

      const stagedFlooded4F: RunState = deepFreeze({
        ...f4,
        stats: { ...f4.stats, stepsTaken: 2 },
        dungeon: floor4,
        floorTheme: {
          ruleId: 'corrode_tide',
          turn: 2, // warning -> next turn 3 is surge!
          corrodeTide: {
            turn: 2,
            period: 4,
            phase: 'warning',
            floodedMask,
          },
        },
      });

      const activeBefore = stagedFlooded4F.party.members[stagedFlooded4F.party.activeIndex]!;
      const viaInteract = step(stagedFlooded4F, { type: 'interact' }, CONTENT_PACK);
      const viaBump = step(stagedFlooded4F, { type: 'move', dir: 'right' }, CONTENT_PACK);

      expect(viaInteract.dungeon.secretRooms?.[0]?.revealed).toBe(true);
      expect(viaInteract.floorTheme?.turn).toBe(3);
      expect(viaInteract.floorTheme?.corrodeTide?.phase).toBe('surge');
      expect(viaInteract.stats.stepsTaken).toBe(3);
      expect(viaInteract.party.members[viaInteract.party.activeIndex]!.hp).toBeLessThan(activeBefore.hp);
      expect(viaInteract.lastEvents).toEqual([
        {
          type: 'secret_room_revealed',
          secretRoomId: 'secret_f4_01',
          kind: 'relic_cache',
          crackedWallPos: { x: 4, y: 2 },
          pos: { x: 6, y: 2 },
        },
        {
          type: 'corrode_tide_surge',
          pos: { x: 3, y: 2 },
          actorUid: activeBefore.uid,
          damage: activeBefore.hp - viaInteract.party.members[viaInteract.party.activeIndex]!.hp,
          floorTurn: 3,
        },
      ]);
      expect(stateHash(viaInteract)).toBe(stateHash(viaBump));
    });
  });
});
