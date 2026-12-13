import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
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
import { mountAltarOfferModal, type AltarOfferModalView } from '../src/ui/altarOfferModal';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { mountVaultOfferModal } from '../src/ui/vaultOfferModal';
import { selectExploreStepInput } from '../tools/balance/onboarding-funnel-bench';
import { decideExploreAction, shouldAcceptBloodPactAltar } from '../tools/playtest/strategy';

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

        // Case C ([WORLD-AUD-CORE-1]): Partial-HP party ([2, 1, 0]) cannot bypass full sacrifice by paying 1 HP
        const partialBypassLowHp: RunState = deepFreeze({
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
        const resPartialBypass = step(
          partialBypassLowHp,
          { type: 'choose_altar', choice: 'offer' },
          CONTENT_PACK,
        );
        expect(resPartialBypass.pendingAltarId).toBe(altar.id);
        expect(resPartialBypass.dungeon.altars?.find((a) => a.id === altar.id)?.used).toBe(false);
        expect(resPartialBypass.party).toEqual(partialBypassLowHp.party);
        expect(resPartialBypass.stats.damageTaken).toBe(partialBypassLowHp.stats.damageTaken);
        expect(resPartialBypass.lastEvents).toEqual([
          { type: 'action_ignored', inputType: 'choose_altar', reason: 'insufficient_hp' },
        ]);

        // Positive control: every living member at exact minimum full-sacrifice boundary (desiredLoss + 1) resolves cleanly
        const desiredLoss0 = Math.max(
          1,
          Math.floor((entered.party.members[0]!.maxHp * altar.hpCostPct) / 100),
        );
        const desiredLoss1 = Math.max(
          1,
          Math.floor((entered.party.members[1]!.maxHp * altar.hpCostPct) / 100),
        );
        const expectedFullSacrifice = desiredLoss0 + desiredLoss1;
        const payableLowHp: RunState = deepFreeze({
          ...entered,
          party: {
            ...entered.party,
            activeIndex: 0,
            members: entered.party.members.map((m, idx) =>
              idx === 0
                ? { ...m, hp: desiredLoss0 + 1, charge: 0, row: 'front' as const }
                : idx === 1
                  ? { ...m, hp: desiredLoss1 + 1, charge: 0, row: 'back' as const }
                  : { ...m, hp: 0, charge: 0, row: 'back' as const },
            ),
          },
        });
        const resPayable = step(payableLowHp, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
        expect('pendingAltarId' in resPayable).toBe(false);
        expect(resPayable.dungeon.altars?.find((a) => a.id === altar.id)?.used).toBe(true);
        expect(resPayable.party.members[0]!.hp).toBeGreaterThanOrEqual(1);
        expect(resPayable.party.members[1]!.hp).toBeGreaterThanOrEqual(1);
        expect(resPayable.stats.damageTaken).toBe(
          payableLowHp.stats.damageTaken + expectedFullSacrifice,
        );
        const ev = resPayable.lastEvents[0];
        expect(ev?.type).toBe('altar_resolved');
        if (ev?.type === 'altar_resolved') {
          expect(ev.hpSacrificed).toBe(expectedFullSacrifice);
        }
        assertSaveRoundTrip(resPayable, `86dc-5 payable boundary-HP resolved (${kind})`);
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

// =============================================================================
// Minimal Headless DOM Harness for Altar & Vault Modal Regression Tests (P1-2 / P2-1)
// =============================================================================

interface FakeDomEnv {
  readonly host: FakeElement;
  readonly doc: FakeDocument;
  readonly dispatchWindowKeyDown: (init: {
    readonly code: string;
    readonly key: string;
    readonly repeat?: boolean;
  }) => { readonly defaultPrevented: boolean };
  readonly restore: () => void;
}

class FakeElement {
  public readonly tagName: string;
  public className = '';
  public id = '';
  public type = '';
  public title = '';
  public hidden = false;
  public disabled = false;
  public tabIndex = 0;
  public dataset: Record<string, string> = {};
  public parentNode: FakeElement | null = null;
  public readonly children: FakeElement[] = [];
  private _textContent = '';
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  private readonly ownerDoc: FakeDocument;

  public constructor(tagName: string, ownerDoc: FakeDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDoc = ownerDoc;
  }

  public get textContent(): string {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(value: string) {
    this._textContent = value;
    this.children.length = 0;
  }

  public get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur === this.ownerDoc.root) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public appendChild(child: FakeElement): FakeElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode !== null) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }

  public setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  public getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  public addEventListener(type: string, fn: (...args: unknown[]) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  public removeEventListener(type: string, fn: (...args: unknown[]) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  public focus(): void {
    this.ownerDoc.activeElement = this;
  }

  public blur(): void {
    if (this.ownerDoc.activeElement === this) {
      this.ownerDoc.activeElement = null;
    }
  }

  public click(): void {
    if (this.disabled) {
      return;
    }
    const set = this.listeners.get('click');
    if (set) {
      for (const fn of [...set]) {
        fn({ target: this });
      }
    }
  }

  public findByClass(cls: string): FakeElement | null {
    if (this.className.split(/\s+/).includes(cls)) {
      return this;
    }
    for (const c of this.children) {
      const hit = c.findByClass(cls);
      if (hit !== null) return hit;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    if (selector !== '[role="dialog"]') return [];
    const out: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      if (node.getAttribute('role') === 'dialog') out.push(node);
      for (const c of node.children) walk(c);
    };
    walk(this);
    return out;
  }
}

class FakeDocument {
  public readonly root: FakeElement;
  public activeElement: FakeElement | null = null;

  public constructor() {
    this.root = new FakeElement('div', this);
  }

  public createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }
}

function installFakeDomEnv(): FakeDomEnv {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const doc = new FakeDocument();
  const winListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const win = {
    addEventListener(type: string, fn: (...args: unknown[]) => void) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (...args: unknown[]) => void) {
      winListeners.get(type)?.delete(fn);
    },
  };
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = win;

  return {
    host: doc.root,
    doc,
    dispatchWindowKeyDown(init) {
      let defaultPrevented = false;
      const ev = {
        code: init.code,
        key: init.key,
        repeat: init.repeat === true,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        target: doc.activeElement ?? doc.root,
        get defaultPrevented() {
          return defaultPrevented;
        },
        preventDefault() {
          defaultPrevented = true;
        },
        stopPropagation() {},
        stopImmediatePropagation() {},
      };
      const set = winListeners.get('keydown');
      if (set) {
        for (const fn of [...set]) {
          fn(ev);
        }
      }
      return { defaultPrevented };
    },
    restore() {
      if (prevDoc === undefined) {
        delete (globalThis as Record<string, unknown>).document;
      } else {
        (globalThis as Record<string, unknown>).document = prevDoc;
      }
      if (prevWin === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = prevWin;
      }
    },
  };
}

let activeFakeDom: FakeDomEnv | null = null;
afterEach(() => {
  if (activeFakeDom !== null) {
    activeFakeDom.restore();
    activeFakeDom = null;
  }
});

describe('R85 Cross-Layer Caller Contract Fixes (ab455b29 P1-1..P2-2)', () => {
  describe('[P1-1] onboarding-funnel-bench.ts choose_altar rejection recovery', () => {
    it('falls back to choose_altar leave when lastEvents already reports choose_altar action_ignored (and guards pre-turn recovery loop)', () => {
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
        startSeed: 85400,
      });
      const entered = stepOntoTile(state, altar.pos, CONTENT_PACK);
      const allExplored = makeAllSpecialNodesExplored(entered.dungeon);
      const zeroYieldState: RunState = deepFreeze({
        ...entered,
        dungeon: updateFloorVisibility({
          ...entered.dungeon,
          visionRadius: 10,
          explored: allExplored,
          traps: (entered.dungeon.traps ?? []).map((t) => ({ ...t, visible: true })),
        }),
      });

      // Step 1: offer rejected by sim -> pendingAltarId remains open with choose_altar action_ignored
      const afterReject = step(zeroYieldState, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
      expect(afterReject.pendingAltarId).toBe(altar.id);
      expect(afterReject.lastEvents).toEqual([
        { type: 'action_ignored', inputType: 'choose_altar', reason: 'sight_pact_no_effect' },
      ]);

      // Step 2: selectExploreStepInput MUST return 'leave' (never re-emit 'offer' forever!)
      const nextDecision = selectExploreStepInput(afterReject, 'guided_pact_and_switch', 1);
      expect(nextDecision.input).toEqual({ type: 'choose_altar', choice: 'leave' });

      // Step 3: verify simulateNoviceRun pre-turn recovery also explicitly leaves on rejected choose_altar offer
      const benchSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'tools/balance/onboarding-funnel-bench.ts'),
        'utf8',
      );
      expect(benchSrc).toMatch(
        /nextInput\.type === 'choose_altar' && nextInput\.choice === 'offer'[\s\S]{0,120}choice: 'leave'/,
      );
    });
  });

  describe('[P1-2] Blood-Pact Altar UI disabled [1] card, blocked reason, and whisper surfacing', () => {
    it('projects offerBlockedReason for 1-HP and zero-yield sight_pact, disables [1] button & hotkey in modal, and surfaces choose_altar rejection whispers', () => {
      // 1. 1-HP sole survivor -> offerBlockedReason set & rejected whisper surfaced cleanly
      const { state: vState, altar: vAltar } = findSeedWithAltarKind('vitality_pact', {
        startSeed: 85420,
      });
      const vEntered = stepOntoTile(vState, vAltar.pos, CONTENT_PACK);
      const soleOneHp: RunState = deepFreeze({
        ...vEntered,
        party: {
          ...vEntered.party,
          activeIndex: 0,
          members: vEntered.party.members.map((m, idx) =>
            idx === 0 ? { ...m, hp: 1, row: 'front' as const } : { ...m, hp: 0, row: 'back' as const },
          ),
        },
      });
      const vmOneHp = projectRunStateToViewModel(soleOneHp, { content: CONTENT_PACK });
      expect(vmOneHp.altarOffer?.totalHpSacrificed).toBe(0);
      expect(vmOneHp.altarOffer?.offerBlockedReason).toBeTruthy();

      const afterOneHpReject = step(soleOneHp, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
      const vmAfterOneHpReject = projectRunStateToViewModel(afterOneHpReject, {
        content: CONTENT_PACK,
      });
      expect(vmAfterOneHpReject.latestEventLine).toContain('无法献血立契');
      expect(vmAfterOneHpReject.latestEventLine).not.toContain('燃血施放');
      const strippedOneHpWhisper = (vmAfterOneHpReject.latestEventLine ?? '').replace(/^#\d+\s+/, '');
      expect(strippedOneHpWhisper.length).toBeLessThanOrEqual(34);

      // Control: non-altar insufficient_hp whisper stays distinct ('燃血施放')
      const skillHpIgnoredState: RunState = deepFreeze({
        ...vState,
        lastEvents: [
          { type: 'action_ignored', inputType: 'use_skill', reason: 'insufficient_hp' },
        ],
      });
      const vmSkillIgnored = projectRunStateToViewModel(skillHpIgnoredState, {
        content: CONTENT_PACK,
      });
      expect(vmSkillIgnored.latestEventLine).toContain('燃血施放');

      // 2. Zero-yield sight_pact -> offerBlockedReason set while keeping blessingDetail contract intact
      const { state: sState, altar: sAltar } = findSeedWithAltarKind('sight_pact', {
        floor: 1,
        extraLoadout: {
          sanctuaryMode: true,
          vaultMode: true,
          trapMode: true,
          secretRoomMode: true,
          eliteTrialMode: true,
          floorThemeMode: true,
        },
        startSeed: 85440,
      });
      const sEntered = stepOntoTile(sState, sAltar.pos, CONTENT_PACK);
      const zeroYieldSight: RunState = deepFreeze({
        ...sEntered,
        dungeon: updateFloorVisibility({
          ...sEntered.dungeon,
          visionRadius: 10,
          explored: makeAllSpecialNodesExplored(sEntered.dungeon),
          traps: (sEntered.dungeon.traps ?? []).map((t) => ({ ...t, visible: true })),
        }),
      });
      const vmZeroSight = projectRunStateToViewModel(zeroYieldSight, { content: CONTENT_PACK });
      expect(vmZeroSight.altarOffer?.offerBlockedReason).toBeTruthy();
      expect(vmZeroSight.altarOffer?.blessingDetail).toContain('本层特殊节点已尽数探明');

      const afterSightReject = step(
        zeroYieldSight,
        { type: 'choose_altar', choice: 'offer' },
        CONTENT_PACK,
      );
      const vmAfterSightReject = projectRunStateToViewModel(afterSightReject, {
        content: CONTENT_PACK,
      });
      expect(vmAfterSightReject.latestEventLine).toBeTruthy();
      expect(vmAfterSightReject.latestEventLine).not.toBe('血契古坛 · [1]献血立契 / [2]暂离保留');
      expect(vmAfterSightReject.latestEventLine).toContain('无需献血');
      const strippedSightWhisper = (vmAfterSightReject.latestEventLine ?? '').replace(/^#\d+\s+/, '');
      expect(strippedSightWhisper.length).toBeLessThanOrEqual(34);

      // Healthy normal altar has no offerBlockedReason
      const vmHealthy = projectRunStateToViewModel(vEntered, { content: CONTENT_PACK });
      expect(vmHealthy.altarOffer?.offerBlockedReason ?? null).toBeNull();

      // 3. Modal DOM behavior when offerBlockedReason is present
      activeFakeDom = installFakeDomEnv();
      const chosen: Array<'offer' | 'leave'> = [];
      const modal = mountAltarOfferModal(activeFakeDom.host as unknown as HTMLElement, {
        onChoose: (c) => chosen.push(c),
      });

      const blockedOffer: AltarOfferModalView = {
        ...vmOneHp.altarOffer!,
      };
      modal.update(blockedOffer);
      const offerBtn = activeFakeDom.host.findByClass('nc-altar-option--offer')!;
      const leaveCardBtn = activeFakeDom.host.findByClass('nc-altar-option--leave')!;

      expect(offerBtn.disabled).toBe(true);
      expect(offerBtn.getAttribute('aria-disabled')).toBe('true');
      expect(offerBtn.textContent).toContain(blockedOffer.offerBlockedReason!);
      // Focus MUST land on enabled [2] leave button, never on disabled [1]
      expect(activeFakeDom.doc.activeElement).toBe(leaveCardBtn);

      // Clicking [1] and pressing Digit1 / Numpad1 MUST NOT fire onChoose('offer')
      offerBtn.click();
      activeFakeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1' });
      activeFakeDom.dispatchWindowKeyDown({ code: 'Numpad1', key: '1' });
      expect(chosen).toEqual([]);

      // Digit2 / leave still works cleanly
      activeFakeDom.dispatchWindowKeyDown({ code: 'Digit2', key: '2' });
      expect(chosen).toEqual(['leave']);

      // Updating from blocked -> unblocked invalidates signature and re-enables [1]
      modal.update({ ...vmHealthy.altarOffer! });
      const reenabledOfferBtn = activeFakeDom.host.findByClass('nc-altar-option--offer')!;
      expect(reenabledOfferBtn.disabled).toBe(false);
      activeFakeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1' });
      expect(chosen).toEqual(['leave', 'offer']);

      // Malformed / null-prototype offerBlockedReason never throws during signature join
      const nullProtoObj = Object.create(null) as unknown as string;
      expect(() =>
        modal.update({
          ...vmHealthy.altarOffer!,
          offerBlockedReason: nullProtoObj,
        }),
      ).not.toThrow();

      // Disabled altar card CSS guard: hover/active gated with :not(:disabled) and explicit :disabled style
      const stylesCss = fs.readFileSync(
        path.resolve(process.cwd(), 'src/ui/styles.css'),
        'utf8',
      );
      expect(stylesCss).toContain('.nc-altar-option:hover:not(:disabled)');
      expect(stylesCss).toContain('.nc-altar-option:active:not(:disabled)');
      expect(stylesCss).toContain('.nc-altar-option--offer:hover:not(:disabled)');
      expect(stylesCss).toContain('.nc-altar-option:disabled');

      modal.destroy();
    });
  });

  describe('[P2-1] Vault modal [2] skim copy parity when only rare/boss relics remain', () => {
    it('sets hasUnownedUncommonRelic accurately in projectVaultPrompt and previews 15% heal fallback in vaultOfferModal when only rare relics remain', () => {
      const pending = findPendingVaultState(85460);

      // Case A: All common held, uncommon + rare remain -> hasUnownedUncommonRelic === true
      const allCommonHeld: readonly RelicInstance[] = CONTENT_PACK.relics
        .filter((r) => r.rarity === 'common')
        .map((r) => ({
          id: r.id,
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        }));
      const vmCommonExhausted = projectRunStateToViewModel(
        deepFreeze({ ...pending, relics: allCommonHeld }),
        { content: CONTENT_PACK },
      );
      expect(vmCommonExhausted.pendingVault?.hasUnownedCommonRelic).toBe(false);
      expect(vmCommonExhausted.pendingVault?.hasUnownedUncommonRelic).toBe(true);
      expect(vmCommonExhausted.pendingVault?.hasUnownedHighTierRelic).toBe(true);

      // Case B: All common + uncommon held, ONLY rare relics remain -> hasUnownedUncommonRelic === false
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
      const onlyRareLeftState: RunState = deepFreeze({
        ...pending,
        relics: allNonRareHeld,
        party: {
          ...pending.party,
          members: [{ ...m0, hp: 5 }, ...pending.party.members.slice(1)],
        },
      });
      const vmOnlyRareLeft = projectRunStateToViewModel(onlyRareLeftState, {
        content: CONTENT_PACK,
      });
      expect(vmOnlyRareLeft.pendingVault?.hasUnownedCommonRelic).toBe(false);
      expect(vmOnlyRareLeft.pendingVault?.hasUnownedUncommonRelic).toBe(false);
      expect(vmOnlyRareLeft.pendingVault?.hasUnownedHighTierRelic).toBe(true);
      expect(vmOnlyRareLeft.pendingVault?.skimFallbackHeal).toBeGreaterThan(0);

      // Render VaultOfferModal: [2] skim MUST preview heal fallback (not promise an unowned relic),
      // while [1] plunder STILL advertises rare relics!
      activeFakeDom = installFakeDomEnv();
      const modal = mountVaultOfferModal(activeFakeDom.host as unknown as HTMLElement, {
        onChoose: () => {},
      });
      modal.update(vmOnlyRareLeft.pendingVault!);
      const plunderText = activeFakeDom.host.findByClass('nc-vault-option--plunder')!.textContent;
      const skimText = activeFakeDom.host.findByClass('nc-vault-option--skim')!.textContent;

      expect(plunderText).toContain('优先启封稀珍遗物');
      expect(skimText).toContain('偏匣已尽，主战回血 +15%');
      expect(skimText).toContain(`+${String(vmOnlyRareLeft.pendingVault!.skimFallbackHeal)}`);
      expect(skimText).not.toContain('改取未持');

      modal.destroy();
    });
  });

  describe('[P2-2] playtest strategy.ts visionRadius >= 10 & repeated choose_altar rejection guards', () => {
    it('rejects sight_pact in shouldAcceptBloodPactAltar when visionRadius >= 10 even without vision relics, and leaves on prior choose_altar rejection in decideExploreAction', () => {
      const { state: sState, altar: sAltar } = findSeedWithAltarKind('sight_pact', {
        floor: 1,
        startSeed: 85480,
      });
      const sEntered = stepOntoTile(sState, sAltar.pos, CONTENT_PACK);
      const cappedNoRelicsState: RunState = deepFreeze({
        ...sEntered,
        relics: [],
        dungeon: {
          ...sEntered.dungeon,
          visionRadius: 10,
        },
      });
      expect(shouldAcceptBloodPactAltar(cappedNoRelicsState, sAltar)).toBe(false);

      // Control: decideExploreAction on a healthy vitality_pact normally chooses 'offer',
      // but if lastEvents contains choose_altar action_ignored, MUST fall back to 'leave'!
      const { state: vState, altar: vAltar } = findSeedWithAltarKind('vitality_pact', {
        floor: 1,
        startSeed: 85490,
      });
      const vEntered = stepOntoTile(vState, vAltar.pos, CONTENT_PACK);
      expect(shouldAcceptBloodPactAltar(vEntered, vAltar)).toBe(true);
      const normalPlan = decideExploreAction(vEntered, { stepsOnFloor: 1, battlesOnFloor: 0 });
      expect(normalPlan.simInput).toEqual({ type: 'choose_altar', choice: 'offer' });

      const afterRejectedOffer: RunState = deepFreeze({
        ...vEntered,
        lastEvents: [
          { type: 'action_ignored', inputType: 'choose_altar', reason: 'insufficient_hp' },
        ],
      });
      const recoveryPlan = decideExploreAction(afterRejectedOffer, {
        stepsOnFloor: 1,
        battlesOnFloor: 0,
      });
      expect(recoveryPlan.simInput).toEqual({ type: 'choose_altar', choice: 'leave' });
      expect(recoveryPlan.keys).toEqual(['Digit2']);
    });
  });
});
