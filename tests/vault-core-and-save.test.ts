import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  loadRunSave,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type AlertEncountersResult,
  type ContentPack,
  type Direction,
  type Input,
  type RunState,
  type VaultChoice,
  type VaultNode,
} from '../src/sim/index';

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function createMemoryStorage(): StorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

function descendToFloor(initial: RunState, targetFloor: number, content?: ContentPack): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    const onUnlockedStairs: RunState = deepFreeze({
      ...state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    });
    state = step(onUnlockedStairs, { type: 'descend' }, content);
  }
  return state;
}

function positionAdjacentToVault(
  state: RunState,
  options?: { readonly preserveEncounters?: boolean },
): {
  readonly positioned: RunState;
  readonly dir: Direction;
  readonly vault: VaultNode;
} {
  const vault = state.dungeon.vaults?.find((v) => !v.opened);
  if (vault === undefined) {
    throw new Error(`Expected an unopened vault on Floor ${String(state.floor)}`);
  }
  const offsets: readonly { readonly dx: number; readonly dy: number; readonly dir: Direction }[] = [
    { dx: -1, dy: 0, dir: 'right' },
    { dx: 1, dy: 0, dir: 'left' },
    { dx: 0, dy: -1, dir: 'down' },
    { dx: 0, dy: 1, dir: 'up' },
  ];
  const { width, height, tiles } = state.dungeon;
  for (const cand of offsets) {
    const px = vault.pos.x + cand.dx;
    const py = vault.pos.y + cand.dy;
    if (px < 0 || px >= width || py < 0 || py >= height) {
      continue;
    }
    const tile = tiles[py * width + px];
    if (tile === undefined || tile === 'wall') {
      continue;
    }
    const encounterBlockingStart =
      options?.preserveEncounters === true &&
      state.dungeon.encounters.some((e) => !e.resolved && e.pos.x === px && e.pos.y === py);
    if (encounterBlockingStart) {
      continue;
    }
    const nextVisible = [...state.dungeon.visible];
    const nextExplored = [...state.dungeon.explored];
    nextVisible[py * width + px] = true;
    nextExplored[py * width + px] = true;

    const positioned: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
        visible: nextVisible,
        explored: nextExplored,
        encounters:
          options?.preserveEncounters === true
            ? state.dungeon.encounters
            : state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
        shrines: state.dungeon.shrines.map((s) => ({ ...s, claimed: true })),
      },
    };
    return { positioned, dir: cand.dir, vault };
  }
  throw new Error('Expected at least one walkable tile adjacent to vault');
}

function stepOntoVault(
  state: RunState,
  content?: ContentPack,
  options?: { readonly preserveEncounters?: boolean },
): RunState {
  const { positioned, dir } = positionAdjacentToVault(state, options);
  return step(deepFreeze(positioned), { type: 'move', dir }, content);
}

function manhattan(a: { readonly x: number; readonly y: number }, b: { readonly x: number; readonly y: number }): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

describe('Vault (藏器宝库) Core Sim Contract, Determinism & Save Hardening', () => {
  it('keeps strict runtime exports and 100% backward compatibility when vaultMode is omitted or false', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);

    // Type-level compile check for re-exported VaultNode, VaultChoice, AlertEncountersResult
    const choiceCheck: VaultChoice = 'plunder';
    const alertShapeCheck: AlertEncountersResult | null = null;
    expect(choiceCheck).toBe('plunder');
    expect(alertShapeCheck).toBeNull();

    const defaultRun = createRun(20261130, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const explicitFalseRun = createRun(20261130, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      vaultMode: false,
    });

    expect('vaultMode' in defaultRun).toBe(false);
    expect('pendingVaultId' in defaultRun).toBe(false);
    expect('vaults' in defaultRun.dungeon).toBe(false);
    expect(defaultRun.dungeon.rooms.some((r) => r.kind === 'vault')).toBe(false);

    expect('vaultMode' in explicitFalseRun).toBe(false);
    expect('pendingVaultId' in explicitFalseRun).toBe(false);
    expect('vaults' in explicitFalseRun.dungeon).toBe(false);
    expect(stateHash(defaultRun)).toBe(stateHash(explicitFalseRun));

    const f2Default = descendToFloor(defaultRun, 2, CONTENT_PACK);
    const f2False = descendToFloor(explicitFalseRun, 2, CONTENT_PACK);
    expect('vaultMode' in f2Default).toBe(false);
    expect('vaults' in f2Default.dungeon).toBe(false);
    expect(stateHash(f2Default)).toBe(stateHash(f2False));

    const restartedDefault = step(f2Default, { type: 'restart', seed: 112233 }, CONTENT_PACK);
    const restartedFalse = step(f2False, { type: 'restart', seed: 112233 }, CONTENT_PACK);
    expect('vaultMode' in restartedDefault).toBe(false);
    expect('vaults' in restartedDefault.dungeon).toBe(false);
    expect(stateHash(restartedDefault)).toBe(stateHash(restartedFalse));
  });

  it('deterministically spawns vaults when vaultMode is true, preserves vaultMode across descend/restart, and stays hash-invariant across JSON round-trip', () => {
    const runA = createRun(20261130, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      vaultMode: true,
    });
    const runB = createRun(20261130, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      vaultMode: true,
    });

    expect(runA.vaultMode).toBe(true);
    expect('pendingVaultId' in runA).toBe(false);
    expect(runA.dungeon.vaults).toBeDefined();
    expect(runA.dungeon.vaults!.length).toBeGreaterThanOrEqual(1);
    expect(runA.dungeon.rooms.some((r) => r.kind === 'vault')).toBe(true);
    expect(stateHash(runA)).toBe(stateHash(runB));
    expect(stateHash(JSON.parse(JSON.stringify(runA)) as RunState)).toBe(stateHash(runA));

    const vault0 = runA.dungeon.vaults![0]!;
    expect(vault0.opened).toBe(false);
    expect(Number.isInteger(vault0.alertRadius)).toBe(true);
    expect(vault0.alertRadius).toBeGreaterThan(0);

    // Descend Floor 1 -> Floor 2 -> Floor 3 preserves vaultMode and generates floor vaults deterministically
    const f2A = descendToFloor(runA, 2, CONTENT_PACK);
    const f2B = descendToFloor(runB, 2, CONTENT_PACK);
    expect(f2A.vaultMode).toBe(true);
    expect(f2A.dungeon.vaults).toBeDefined();
    expect(f2A.dungeon.vaults!.length).toBeGreaterThanOrEqual(1);
    expect(stateHash(f2A)).toBe(stateHash(f2B));

    // Restart preserves vaultMode and clears pendingVaultId
    const pendingF2 = stepOntoVault(f2A, CONTENT_PACK);
    expect(pendingF2.pendingVaultId).toBeDefined();
    const restarted = step(deepFreeze(pendingF2), { type: 'restart', seed: 778899 }, CONTENT_PACK);
    expect(restarted.vaultMode).toBe(true);
    expect('pendingVaultId' in restarted).toBe(false);
    expect(restarted.floor).toBe(1);
    expect(restarted.dungeon.vaults).toBeDefined();
  });

  it('advances chasing encounters on move before setting pendingVaultId, and blocks move, wait, interact, descend, and switch_active with vault_choice_pending', () => {
    const start = createRun(551199, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      vaultMode: true,
    });
    const { positioned, dir, vault } = positionAdjacentToVault(start, { preserveEncounters: true });
    const chasingBefore = positioned.dungeon.encounters.map((e) => ({
      ...e,
      aiState: 'chasing' as const,
    }));
    const withChasing: RunState = deepFreeze({
      ...positioned,
      dungeon: {
        ...positioned.dungeon,
        encounters: chasingBefore,
      },
    });

    const pending = deepFreeze(step(withChasing, { type: 'move', dir }, CONTENT_PACK));
    expect(pending.phase).toBe('explore');
    expect(pending.pendingVaultId).toBe(vault.id);
    expect(pending.stats.stepsTaken).toBe(withChasing.stats.stepsTaken + 1);
    expect(pending.dungeon.encounters).not.toEqual(chasingBefore);
    expect(pending.lastEvents[0]).toEqual({
      type: 'moved',
      dir,
      from: withChasing.dungeon.playerPos,
      to: vault.pos,
      floor: withChasing.floor,
    });
    expect(pending.lastEvents.some((ev) => ev.type === 'encounter_moved')).toBe(true);
    expect(pending.lastEvents[pending.lastEvents.length - 1]).toEqual({
      type: 'vault_entered',
      vaultId: vault.id,
      pos: vault.pos,
      alertRadius: vault.alertRadius,
    });

    const onStairsPending: RunState = deepFreeze({
      ...pending,
      dungeon: {
        ...pending.dungeon,
        playerPos: { ...pending.dungeon.stairsPos },
        stairsUnlocked: true,
      },
    });

    const blockedInputs: readonly Input[] = [
      { type: 'move', dir: 'up' },
      { type: 'wait' },
      { type: 'interact' },
      { type: 'descend' },
      { type: 'switch_active', memberIndex: 1 },
    ];

    for (const input of blockedInputs) {
      const next = step(onStairsPending, input, CONTENT_PACK);
      expect(next.pendingVaultId).toBe(vault.id);
      expect(next.floor).toBe(onStairsPending.floor);
      expect(next.party.activeIndex).toBe(0);
      expect(next.dungeon.playerPos).toEqual(onStairsPending.dungeon.playerPos);
      expect(next.rngState).toEqual(onStairsPending.rngState);
      expect(next.lastEvents).toEqual([
        {
          type: 'action_ignored',
          inputType: input.type,
          reason: 'vault_choice_pending',
        },
      ]);
    }
  });

  it('resolves leave with 0 RNG consumed, keeps vault unopened, and allows re-opening via interact or re-stepping', () => {
    const start = createRun(808081, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      vaultMode: true,
    });
    const pending = deepFreeze(stepOntoVault(start, CONTENT_PACK));
    const vault = pending.dungeon.vaults!.find((v) => v.id === pending.pendingVaultId)!;

    const afterLeave = deepFreeze(
      step(pending, { type: 'choose_vault', choice: 'leave' }, CONTENT_PACK),
    );
    expect('pendingVaultId' in afterLeave).toBe(false);
    expect(afterLeave.rngState).toEqual(pending.rngState);
    expect(afterLeave.floorHostility).toBe(pending.floorHostility);
    expect(afterLeave.relics).toEqual(pending.relics);
    expect(afterLeave.party).toEqual(pending.party);
    expect(afterLeave.dungeon.vaults?.find((v) => v.id === vault.id)?.opened).toBe(false);
    expect(afterLeave.lastEvents).toEqual([
      {
        type: 'vault_resolved',
        vaultId: vault.id,
        choice: 'leave',
        hostilityDelta: 0,
        alertedEncounterIds: [],
      },
    ]);

    // Re-open via interact while standing on the unopened vault tile
    const reopenedByInteract = step(afterLeave, { type: 'interact' }, CONTENT_PACK);
    expect(reopenedByInteract.pendingVaultId).toBe(vault.id);
    expect(reopenedByInteract.lastEvents).toEqual([
      {
        type: 'vault_entered',
        vaultId: vault.id,
        pos: vault.pos,
        alertRadius: vault.alertRadius,
      },
    ]);

    // Re-open by stepping away and stepping back onto the vault
    const reopenedByMove = stepOntoVault(afterLeave, CONTENT_PACK);
    expect(reopenedByMove.pendingVaultId).toBe(vault.id);
  });

  it('resolves skim: marks opened, prefers unowned common relics, applies pickup mods, causes 0 hostility/alert, and falls back to 15% active heal when exhausted or contentless', () => {
    const start = createRun(909091, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      vaultMode: true,
    });
    const { positioned, dir, vault } = positionAdjacentToVault(start, { preserveEncounters: true });

    // Place an idle encounter right near the vault (distance <= alertRadius) to verify skim does NOT alert it!
    const nearPos = positioned.dungeon.playerPos;
    const altEncPos = (() => {
      for (let y = 1; y < positioned.dungeon.height - 1; y += 1) {
        for (let x = 1; x < positioned.dungeon.width - 1; x += 1) {
          if (
            positioned.dungeon.tiles[y * positioned.dungeon.width + x] !== 'wall' &&
            (x !== vault.pos.x || y !== vault.pos.y) &&
            (x !== nearPos.x || y !== nearPos.y) &&
            manhattan({ x, y }, vault.pos) <= vault.alertRadius
          ) {
            return { x, y };
          }
        }
      }
      throw new Error('Expected a tile within alertRadius of vault');
    })();

    const withNearIdle: RunState = {
      ...positioned,
      floorHostility: 12,
      dungeon: {
        ...positioned.dungeon,
        encounters: [
          {
            id: 'enc_near_skim',
            speciesId: 'corrode_moss',
            pos: altEncPos,
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 0,
            resolved: false,
          },
        ],
      },
    };

    const pending = deepFreeze(step(deepFreeze(withNearIdle), { type: 'move', dir }, CONTENT_PACK));
    const afterSkimA = step(pending, { type: 'choose_vault', choice: 'skim' }, CONTENT_PACK);
    const afterSkimB = step(pending, { type: 'choose_vault', choice: 'skim' }, CONTENT_PACK);

    // Determinism & JSON hash invariance
    expect(stateHash(afterSkimA)).toBe(stateHash(afterSkimB));
    expect(stateHash(JSON.parse(JSON.stringify(afterSkimA)) as RunState)).toBe(
      stateHash(afterSkimA),
    );

    expect('pendingVaultId' in afterSkimA).toBe(false);
    expect(afterSkimA.dungeon.vaults?.find((v) => v.id === vault.id)?.opened).toBe(true);
    expect(afterSkimA.floorHostility).toBe(12);
    expect(afterSkimA.dungeon.encounters[0]!.aiState).toBe('idle');
    expect(afterSkimA.relics).toHaveLength(1);

    const awardedId = afterSkimA.relics[0]!.id;
    const awardedDef = CONTENT_PACK.relics.find((r) => r.id === awardedId);
    expect(awardedDef).toBeDefined();
    expect(awardedDef!.rarity).toBe('common');

    expect(afterSkimA.lastEvents).toEqual([
      {
        type: 'vault_resolved',
        vaultId: vault.id,
        choice: 'skim',
        relicId: awardedId,
        hostilityDelta: 0,
        alertedEncounterIds: [],
      },
    ]);

    // Interact on opened vault does NOT re-open it
    const afterInteractOpened = step(deepFreeze(afterSkimA), { type: 'interact' }, CONTENT_PACK);
    expect('pendingVaultId' in afterInteractOpened).toBe(false);
    expect(afterInteractOpened.lastEvents).toEqual([
      {
        type: 'interacted',
        floor: afterSkimA.floor,
        pos: afterSkimA.dungeon.playerPos,
      },
    ]);

    // When all common relics are already held, skim falls back to remaining unowned uncommon relics (never rare)
    const allCommonHeld = CONTENT_PACK.relics
      .filter((r) => r.rarity === 'common')
      .map((r) => ({
        id: r.id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      }));
    const noCommonPending: RunState = deepFreeze({
      ...pending,
      relics: allCommonHeld,
    });
    const skimFallbackRelic = step(
      noCommonPending,
      { type: 'choose_vault', choice: 'skim' },
      CONTENT_PACK,
    );
    expect(skimFallbackRelic.relics).toHaveLength(allCommonHeld.length + 1);
    const nonCommonPickedId = skimFallbackRelic.relics[allCommonHeld.length]!.id;
    expect(allCommonHeld.some((r) => r.id === nonCommonPickedId)).toBe(false);
    expect(CONTENT_PACK.relics.find((r) => r.id === nonCommonPickedId)?.rarity).toBe('uncommon');

    // Pickup maxHp / visionRadius bonus applies cleanly on vault relic pickup
    const maxHpAndVisionRelic = CONTENT_PACK.relics.find(
      (r) =>
        (r.rarity === 'common' || r.rarity === 'uncommon') &&
        (r.effects.some((e) => e.op.op === 'modify_max_hp_bp') ||
          (r.downside !== undefined && r.downside.op.op === 'modify_max_hp_bp')),
    );
    const visionRelic = CONTENT_PACK.relics.find(
      (r) => (r.dungeonMod?.visionRadiusDelta ?? 0) !== 0,
    );
    if (maxHpAndVisionRelic !== undefined) {
      const singleRelicPack: ContentPack = {
        ...CONTENT_PACK,
        relics: [maxHpAndVisionRelic],
      };
      const picked = step(pending, { type: 'choose_vault', choice: 'skim' }, singleRelicPack);
      expect(picked.relics.map((r) => r.id)).toEqual([maxHpAndVisionRelic.id]);
      expect(picked.party.members[0]!.maxHp).not.toBe(pending.party.members[0]!.maxHp);
    }
    if (visionRelic !== undefined) {
      const visionOnlyPack: ContentPack = {
        ...CONTENT_PACK,
        relics: [visionRelic],
      };
      const pickedVision = step(pending, { type: 'choose_vault', choice: 'skim' }, visionOnlyPack);
      expect(pickedVision.dungeon.visionRadius).not.toBe(pending.dungeon.visionRadius);
    }

    // Contentless run OR all relics owned -> 15% maxHp fallback heal for active living member only
    const allRelicsHeld = CONTENT_PACK.relics.map((r) => ({
      id: r.id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    }));
    const m0 = pending.party.members[0]!;
    const m1 = pending.party.members[1]!;
    const woundedAllHeld: RunState = deepFreeze({
      ...pending,
      relics: allRelicsHeld,
      party: {
        ...pending.party,
        members: [
          { ...m0, hp: 5 },
          { ...m1, hp: 5 },
        ],
      },
    });
    const expectedHeal = Math.max(1, Math.floor((m0.maxHp * 1500) / 10000));
    const afterAllHeldSkim = step(
      woundedAllHeld,
      { type: 'choose_vault', choice: 'skim' },
      CONTENT_PACK,
    );
    expect(afterAllHeldSkim.relics).toHaveLength(allRelicsHeld.length);
    expect(afterAllHeldSkim.party.members[0]!.hp).toBe(Math.min(m0.maxHp, 5 + expectedHeal));
    expect(afterAllHeldSkim.party.members[1]!.hp).toBe(5); // bench untouched by skim fallback
    expect(afterAllHeldSkim.lastEvents).toEqual([
      {
        type: 'heal_resolved',
        actorUid: m0.uid,
        targetUid: m0.uid,
        amount: expectedHeal,
        resultingHp: Math.min(m0.maxHp, 5 + expectedHeal),
      },
      {
        type: 'vault_resolved',
        vaultId: vault.id,
        choice: 'skim',
        healed: expectedHeal,
        hostilityDelta: 0,
        alertedEncounterIds: [],
      },
    ]);

    // Contentless run triggers identical fallback heal
    const woundedContentless: RunState = deepFreeze({
      ...pending,
      party: {
        ...pending.party,
        members: [
          { ...m0, hp: 5 },
          { ...m1, hp: 5 },
        ],
      },
    });
    const afterContentlessSkim = step(woundedContentless, { type: 'choose_vault', choice: 'skim' });
    expect(afterContentlessSkim.relics).toEqual([]);
    expect(afterContentlessSkim.party.members[0]!.hp).toBe(Math.min(m0.maxHp, 5 + expectedHeal));
    expect(afterContentlessSkim.lastEvents.some((ev) => ev.type === 'vault_resolved' && ev.healed === expectedHeal && ev.relicId === undefined)).toBe(true);
  });

  it('resolves plunder: prefers rare -> uncommon -> common relics, raises hostility +8 capped at 100, alerts encounters within alertRadius, and falls back to 25% living party heal +1 charge', () => {
    const start = createRun(707071, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
      maxFloors: 5,
      vaultMode: true,
    });
    const { positioned, dir, vault } = positionAdjacentToVault(start, { preserveEncounters: true });

    // Find tiles inside alertRadius and outside alertRadius
    const insideTiles: { x: number; y: number }[] = [];
    let outsideTile: { x: number; y: number } | null = null;
    for (let y = 1; y < positioned.dungeon.height - 1; y += 1) {
      for (let x = 1; x < positioned.dungeon.width - 1; x += 1) {
        if (
          positioned.dungeon.tiles[y * positioned.dungeon.width + x] === 'wall' ||
          (x === vault.pos.x && y === vault.pos.y) ||
          (x === positioned.dungeon.playerPos.x && y === positioned.dungeon.playerPos.y)
        ) {
          continue;
        }
        const d = manhattan({ x, y }, vault.pos);
        if (d >= 2 && d <= vault.alertRadius && insideTiles.length < 3) {
          insideTiles.push({ x, y });
        } else if (d > vault.alertRadius && outsideTile === null) {
          outsideTile = { x, y };
        }
      }
    }
    expect(insideTiles.length).toBeGreaterThanOrEqual(3);
    expect(outsideTile).not.toBeNull();

    const customEncounters = [
      {
        id: 'enc_in_idle',
        speciesId: 'corrode_moss',
        pos: insideTiles[0]!,
        tier: 'common' as const,
        aiState: 'idle' as const,
        aggroRadius: 0,
        resolved: false,
      },
      {
        id: 'enc_in_chasing',
        speciesId: 'seal_tortoise',
        pos: insideTiles[1]!,
        tier: 'common' as const,
        aiState: 'chasing' as const,
        aggroRadius: 4,
        resolved: false,
      },
      {
        id: 'enc_in_resolved',
        speciesId: 'ember_candle',
        pos: insideTiles[2]!,
        tier: 'common' as const,
        aiState: 'idle' as const,
        aggroRadius: 4,
        resolved: true,
      },
      {
        id: 'enc_far_idle',
        speciesId: 'echo_eave',
        pos: outsideTile!,
        tier: 'elite' as const,
        aiState: 'idle' as const,
        aggroRadius: 4,
        resolved: false,
      },
    ];

    const preEnter: RunState = deepFreeze({
      ...positioned,
      floorHostility: 10,
      dungeon: {
        ...positioned.dungeon,
        encounters: customEncounters,
      },
    });

    const pending = deepFreeze(step(preEnter, { type: 'move', dir }, CONTENT_PACK));
    const afterPlunder = step(pending, { type: 'choose_vault', choice: 'plunder' }, CONTENT_PACK);

    expect('pendingVaultId' in afterPlunder).toBe(false);
    expect(afterPlunder.dungeon.vaults?.find((v) => v.id === vault.id)?.opened).toBe(true);
    expect(afterPlunder.floorHostility).toBe(18); // 10 + 8
    expect(afterPlunder.relics).toHaveLength(1);

    const rareId = afterPlunder.relics[0]!.id;
    const rareDef = CONTENT_PACK.relics.find((r) => r.id === rareId);
    expect(rareDef).toBeDefined();
    expect(rareDef!.rarity).toBe('rare');

    // Only idle unresolved encounter inside alertRadius is alerted
    expect(afterPlunder.dungeon.encounters.find((e) => e.id === 'enc_in_idle')?.aiState).toBe(
      'chasing',
    );
    expect(afterPlunder.dungeon.encounters.find((e) => e.id === 'enc_in_chasing')?.aiState).toBe(
      'chasing',
    );
    expect(afterPlunder.dungeon.encounters.find((e) => e.id === 'enc_in_resolved')?.aiState).toBe(
      'idle',
    );
    expect(afterPlunder.dungeon.encounters.find((e) => e.id === 'enc_far_idle')?.aiState).toBe(
      'idle',
    );

    expect(afterPlunder.lastEvents).toEqual([
      {
        type: 'vault_resolved',
        vaultId: vault.id,
        choice: 'plunder',
        relicId: rareId,
        hostilityDelta: 8,
        alertedEncounterIds: ['enc_in_idle'],
      },
    ]);

    // Hostility cap at 100 (96 -> 100 delta 4; 100 -> 100 delta 0; >100 never lowered)
    const nearCap = step(
      deepFreeze({ ...pending, floorHostility: 96 }),
      { type: 'choose_vault', choice: 'plunder' },
      CONTENT_PACK,
    );
    expect(nearCap.floorHostility).toBe(100);
    expect(
      nearCap.lastEvents.some(
        (ev) => ev.type === 'vault_resolved' && ev.hostilityDelta === 4,
      ),
    ).toBe(true);

    const atCap = step(
      deepFreeze({ ...pending, floorHostility: 100 }),
      { type: 'choose_vault', choice: 'plunder' },
      CONTENT_PACK,
    );
    expect(atCap.floorHostility).toBe(100);
    expect(
      atCap.lastEvents.some(
        (ev) => ev.type === 'vault_resolved' && ev.hostilityDelta === 0,
      ),
    ).toBe(true);

    const aboveCap = step(
      deepFreeze({ ...pending, floorHostility: 120 }),
      { type: 'choose_vault', choice: 'plunder' },
      CONTENT_PACK,
    );
    expect(aboveCap.floorHostility).toBe(120);
    expect(
      aboveCap.lastEvents.some(
        (ev) => ev.type === 'vault_resolved' && ev.hostilityDelta === 0,
      ),
    ).toBe(true);

    // Tier preference fallback: all rare held -> uncommon
    const allRareHeld = CONTENT_PACK.relics
      .filter((r) => r.rarity === 'rare')
      .map((r) => ({
        id: r.id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      }));
    const afterUncommonPlunder = step(
      deepFreeze({ ...pending, relics: allRareHeld }),
      { type: 'choose_vault', choice: 'plunder' },
      CONTENT_PACK,
    );
    const pickedUncommonId = afterUncommonPlunder.relics[allRareHeld.length]!.id;
    expect(CONTENT_PACK.relics.find((r) => r.id === pickedUncommonId)?.rarity).toBe('uncommon');

    // All rare + uncommon held -> common
    const allRareUncommonHeld = CONTENT_PACK.relics
      .filter((r) => r.rarity === 'rare' || r.rarity === 'uncommon')
      .map((r) => ({
        id: r.id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      }));
    const afterCommonPlunder = step(
      deepFreeze({ ...pending, relics: allRareUncommonHeld }),
      { type: 'choose_vault', choice: 'plunder' },
      CONTENT_PACK,
    );
    const pickedCommonId = afterCommonPlunder.relics[allRareUncommonHeld.length]!.id;
    expect(CONTENT_PACK.relics.find((r) => r.id === pickedCommonId)?.rarity).toBe('common');

    // No unowned relics (contentless) -> fallback heals ALL living members 25% maxHp + 1 charge (clamped <= maxCharge), skips fainted
    const m0 = pending.party.members[0]!;
    const m1 = pending.party.members[1]!;
    const m2 = pending.party.members[2]!;
    const woundedPartyPending: RunState = deepFreeze({
      ...pending,
      party: {
        ...pending.party,
        members: [
          { ...m0, hp: 5, charge: 1 },
          { ...m1, hp: 0, charge: 0 }, // fainted
          { ...m2, hp: 6, charge: m2.maxCharge }, // already at maxCharge
        ],
      },
    });
    const expHeal0 = Math.max(1, Math.floor((m0.maxHp * 2500) / 10000));
    const expHeal2 = Math.max(1, Math.floor((m2.maxHp * 2500) / 10000));
    const afterFallbackPlunder = step(woundedPartyPending, {
      type: 'choose_vault',
      choice: 'plunder',
    });

    expect(afterFallbackPlunder.relics).toEqual([]);
    expect(afterFallbackPlunder.party.members[0]!.hp).toBe(Math.min(m0.maxHp, 5 + expHeal0));
    expect(afterFallbackPlunder.party.members[0]!.charge).toBe(2);
    expect(afterFallbackPlunder.party.members[1]!.hp).toBe(0); // fainted untouched
    expect(afterFallbackPlunder.party.members[1]!.charge).toBe(0);
    expect(afterFallbackPlunder.party.members[2]!.hp).toBe(Math.min(m2.maxHp, 6 + expHeal2));
    expect(afterFallbackPlunder.party.members[2]!.charge).toBe(m2.maxCharge);
    expect(afterFallbackPlunder.floorHostility).toBe(18);
    expect(
      afterFallbackPlunder.lastEvents.some(
        (ev) =>
          ev.type === 'vault_resolved' &&
          ev.choice === 'plunder' &&
          ev.relicId === undefined &&
          ev.healed === expHeal0 + expHeal2 &&
          ev.hostilityDelta === 8 &&
          ev.alertedEncounterIds?.length === 1 &&
          ev.alertedEncounterIds[0] === 'enc_in_idle',
      ),
    ).toBe(true);
  });

  it('handles edge cases cleanly: dead/empty party, invalid choice, no pending vault, non-explore phase, wrong pos, and enterBattle/descend clearing pendingVaultId', () => {
    const start = createRun(314159, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      vaultMode: true,
    });
    const pending = deepFreeze(stepOntoVault(start, CONTENT_PACK));
    const vaultId = pending.pendingVaultId!;

    // 1. Dead party & empty party -> gameover (party_defeated) and pendingVaultId cleared
    const deadPartyPending: RunState = deepFreeze({
      ...pending,
      party: {
        ...pending.party,
        members: pending.party.members.map((m) => ({ ...m, hp: 0 })),
      },
    });
    const emptyPartyPending: RunState = deepFreeze({
      ...pending,
      party: { ...pending.party, members: [], activeIndex: 0 },
    });
    for (const badState of [deadPartyPending, emptyPartyPending]) {
      for (const choice of ['plunder', 'skim', 'leave'] as const) {
        const res = step(badState, { type: 'choose_vault', choice }, CONTENT_PACK);
        expect(res.phase).toBe('gameover');
        expect(res.stats.deathCause).toBe('party_defeated');
        expect('pendingVaultId' in res).toBe(false);
        expect(res.lastEvents).toEqual([{ type: 'phase_changed', from: 'explore', to: 'gameover' }]);
      }
    }

    // 2. Invalid choice -> action_ignored: invalid_vault_choice
    const badChoice = step(
      pending,
      { type: 'choose_vault', choice: 'steal' as unknown as VaultChoice },
      CONTENT_PACK,
    );
    expect(badChoice.pendingVaultId).toBe(vaultId);
    expect(badChoice.rngState).toEqual(pending.rngState);
    expect(badChoice.lastEvents).toEqual([
      {
        type: 'action_ignored',
        inputType: 'choose_vault',
        reason: 'invalid_vault_choice',
      },
    ]);

    // 3. No pending vault -> action_ignored: no_pending_vault
    const noPending = step(
      deepFreeze(start),
      { type: 'choose_vault', choice: 'skim' },
      CONTENT_PACK,
    );
    expect(noPending.lastEvents).toEqual([
      {
        type: 'action_ignored',
        inputType: 'choose_vault',
        reason: 'no_pending_vault',
      },
    ]);

    // 4. Non-explore phase -> action_ignored: not_in_explore_phase
    const notExplore = step(
      deepFreeze({ ...pending, phase: 'victory' as const }),
      { type: 'choose_vault', choice: 'leave' },
      CONTENT_PACK,
    );
    expect(notExplore.lastEvents).toEqual([
      {
        type: 'action_ignored',
        inputType: 'choose_vault',
        reason: 'not_in_explore_phase',
      },
    ]);

    // 5. Player not standing on pending vault -> action_ignored: vault_not_found
    const wrongPos = step(
      deepFreeze({
        ...pending,
        dungeon: {
          ...pending.dungeon,
          playerPos: { ...pending.dungeon.stairsPos },
        },
      }),
      { type: 'choose_vault', choice: 'skim' },
      CONTENT_PACK,
    );
    expect(wrongPos.lastEvents).toEqual([
      {
        type: 'action_ignored',
        inputType: 'choose_vault',
        reason: 'vault_not_found',
      },
    ]);

    // 6. Unresolved encounter standing on vault tile triggers battle cleanly (not pendingVaultId)
    const adj = positionAdjacentToVault(start);
    const enc0 = start.dungeon.encounters[0];
    if (enc0 !== undefined) {
      const occupiedByEnc: RunState = deepFreeze({
        ...adj.positioned,
        dungeon: {
          ...adj.positioned.dungeon,
          encounters: [
            { ...enc0, pos: { ...adj.vault.pos }, resolved: false },
            ...adj.positioned.dungeon.encounters.slice(1),
          ],
        },
      });
      const battleEntered = step(occupiedByEnc, { type: 'move', dir: adj.dir }, CONTENT_PACK);
      expect(battleEntered.phase).toBe('battle');
      expect('pendingVaultId' in battleEntered).toBe(false);
      expect(battleEntered.vaultMode).toBe(true);

      // Stale pendingVaultId (when vaultMode is omitted) is also stripped by enterBattle & descend
      const staleBattle = step(
        deepFreeze({
          ...occupiedByEnc,
          vaultMode: false,
          pendingVaultId: adj.vault.id,
        }),
        { type: 'move', dir: adj.dir },
        CONTENT_PACK,
      );
      expect(staleBattle.phase).toBe('battle');
      expect('pendingVaultId' in staleBattle).toBe(false);

      const staleDescend = step(
        deepFreeze({
          ...start,
          vaultMode: false,
          pendingVaultId: adj.vault.id,
          dungeon: {
            ...start.dungeon,
            playerPos: { ...start.dungeon.stairsPos },
            stairsUnlocked: true,
          },
        }),
        { type: 'descend' },
        CONTENT_PACK,
      );
      expect(staleDescend.floor).toBe(2);
      expect('pendingVaultId' in staleDescend).toBe(false);
    }

    // 7. Stepping onto a vault tile when vaultMode is false does NOT open pendingVaultId
    const adjDisabled = positionAdjacentToVault(start);
    const disabledMove = step(
      deepFreeze({ ...adjDisabled.positioned, vaultMode: false }),
      { type: 'move', dir: adjDisabled.dir },
      CONTENT_PACK,
    );
    expect('pendingVaultId' in disabledMove).toBe(false);
    expect(disabledMove.lastEvents.some((ev) => ev.type === 'vault_entered')).toBe(false);
  });

  it('round-trips valid vault saves (pending, skim, plunder, leave, combined sanctuary+vault) and rejects all tampered vault payloads in storage.ts', () => {
    const storage = createMemoryStorage();
    const start = createRun(606061, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      sanctuaryMode: true,
      vaultMode: true,
    });
    const floor2 = descendToFloor(start, 2, CONTENT_PACK);
    expect(floor2.dungeon.sanctuaries?.length).toBe(1);
    expect(floor2.dungeon.vaults?.length).toBe(1);

    const pending = stepOntoVault(floor2, CONTENT_PACK, { preserveEncounters: true });
    expect(pending.pendingVaultId).toBeDefined();

    // 1. Round-trip pending vault state
    expect(saveRunState(pending, storage, () => 1000).ok).toBe(true);
    const loadedPending = loadRunSave(storage);
    expect(loadedPending.status).toBe('ok');
    if (loadedPending.status === 'ok') {
      expect(loadedPending.data.state.vaultMode).toBe(true);
      expect(loadedPending.data.state.pendingVaultId).toBe(pending.pendingVaultId);
      expect(stateHash(loadedPending.data.state)).toBe(stateHash(pending));
    }

    // 2. Round-trip post-skim state
    const afterSkim = step(pending, { type: 'choose_vault', choice: 'skim' }, CONTENT_PACK);
    expect(saveRunState(afterSkim, storage, () => 2000).ok).toBe(true);
    const loadedSkim = loadRunSave(storage);
    expect(loadedSkim.status).toBe('ok');
    if (loadedSkim.status === 'ok') {
      expect(stateHash(loadedSkim.data.state)).toBe(stateHash(afterSkim));
    }

    // 3. Round-trip post-plunder state (with alertedEncounterIds + relicId + hostilityDelta)
    const afterPlunder = step(pending, { type: 'choose_vault', choice: 'plunder' }, CONTENT_PACK);
    expect(saveRunState(afterPlunder, storage, () => 3000).ok).toBe(true);
    const loadedPlunder = loadRunSave(storage);
    expect(loadedPlunder.status).toBe('ok');
    if (loadedPlunder.status === 'ok') {
      expect(stateHash(loadedPlunder.data.state)).toBe(stateHash(afterPlunder));
    }

    // 4. Round-trip post-leave state
    const afterLeave = step(pending, { type: 'choose_vault', choice: 'leave' }, CONTENT_PACK);
    expect(saveRunState(afterLeave, storage, () => 4000).ok).toBe(true);
    expect(loadRunSave(storage).status).toBe('ok');

    // 5. Round-trip action_ignored with inputType: 'choose_vault'
    const ignoredVaultAction = step(
      afterLeave,
      { type: 'choose_vault', choice: 'skim' },
      CONTENT_PACK,
    );
    expect(saveRunState(ignoredVaultAction, storage, () => 4500).ok).toBe(true);
    expect(loadRunSave(storage).status).toBe('ok');

    // 6. Tampered saves MUST ALL be rejected!
    const writeTampered = (mutated: unknown): ReturnType<typeof loadRunSave> => {
      const castState = mutated as RunState;
      let computed = 'deadbeefdeadbeefdeadbeefdeadbeef';
      try {
        computed = stateHash(castState);
      } catch {
        // e.g. NaN fails stateHash; write placeholder hash so JSON validation rejects it anyway
      }
      storage.setItem(
        RUN_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: SAVE_SCHEMA_VERSION,
          savedAt: 5000,
          stateHash: computed,
          state: castState,
        }),
      );
      return loadRunSave(storage);
    };

    let wallPos = { x: 0, y: 0 };
    for (let y = 0; y < pending.dungeon.height; y += 1) {
      for (let x = 0; x < pending.dungeon.width; x += 1) {
        if (pending.dungeon.tiles[y * pending.dungeon.width + x] === 'wall') {
          wallPos = { x, y };
          break;
        }
      }
    }

    const vault0 = pending.dungeon.vaults![0]!;
    const shrine0 = pending.dungeon.shrines[0]!;
    const sanctuary0 = pending.dungeon.sanctuaries![0]!;

    const badCases: readonly { readonly label: string; readonly state: unknown }[] = [
      {
        label: 'non-boolean vaultMode',
        state: { ...pending, vaultMode: 'true' },
      },
      {
        label: 'dungeon.vaults present when vaultMode omitted',
        state: (() => {
          const { vaultMode: _vm, pendingVaultId: _pv, ...rest } = pending;
          return rest;
        })(),
      },
      {
        label: 'dungeon.vaults present when vaultMode is false',
        state: (() => {
          const { pendingVaultId: _pv, ...rest } = pending;
          return { ...rest, vaultMode: false };
        })(),
      },
      {
        label: 'dungeon.vaults undefined when vaultMode is true',
        state: (() => {
          const { pendingVaultId: _pv, ...rest } = pending;
          const { vaults: _v, ...dungeonNoVaults } = pending.dungeon;
          return { ...rest, dungeon: dungeonNoVaults };
        })(),
      },
      {
        label: 'room kind vault present when vaultMode omitted',
        state: (() => {
          const { vaultMode: _vm, pendingVaultId: _pv, ...rest } = pending;
          const { vaults: _v, ...dungeonNoVaults } = pending.dungeon;
          return { ...rest, dungeon: dungeonNoVaults };
        })(),
      },
      {
        label: 'vault out-of-bounds pos',
        state: {
          ...afterLeave,
          dungeon: {
            ...afterLeave.dungeon,
            vaults: [{ ...vault0, pos: { x: 999, y: 999 } }],
          },
        },
      },
      {
        label: 'vault on wall tile',
        state: {
          ...afterLeave,
          dungeon: {
            ...afterLeave.dungeon,
            vaults: [{ ...vault0, pos: wallPos }],
          },
        },
      },
      {
        label: 'vault on stairsPos',
        state: {
          ...afterLeave,
          dungeon: {
            ...afterLeave.dungeon,
            vaults: [{ ...vault0, pos: { ...afterLeave.dungeon.stairsPos } }],
          },
        },
      },
      {
        label: 'vault overlapping unclaimed shrine',
        state: {
          ...afterLeave,
          dungeon: {
            ...afterLeave.dungeon,
            shrines: [{ ...shrine0, claimed: false }],
            vaults: [{ ...vault0, pos: { ...shrine0.pos } }],
          },
        },
      },
      {
        label: 'vault overlapping unused sanctuary',
        state: {
          ...afterLeave,
          dungeon: {
            ...afterLeave.dungeon,
            vaults: [{ ...vault0, pos: { ...sanctuary0.pos } }],
          },
        },
      },
      {
        label: 'duplicate vault IDs',
        state: {
          ...afterLeave,
          dungeon: {
            ...afterLeave.dungeon,
            vaults: [vault0, { ...vault0 }],
          },
        },
      },
      {
        label: 'too many vaults (> 4)',
        state: {
          ...afterLeave,
          dungeon: {
            ...afterLeave.dungeon,
            vaults: [0, 1, 2, 3, 4].map((i) => ({
              ...vault0,
              id: `vault_extra_${i}`,
            })),
          },
        },
      },
      {
        label: 'negative alertRadius',
        state: {
          ...afterLeave,
          dungeon: {
            ...afterLeave.dungeon,
            vaults: [{ ...vault0, alertRadius: -1 }],
          },
        },
      },
      {
        label: 'float alertRadius',
        state: {
          ...afterLeave,
          dungeon: {
            ...afterLeave.dungeon,
            vaults: [{ ...vault0, alertRadius: 3.5 }],
          },
        },
      },
      {
        label: 'oversized alertRadius (> 64)',
        state: {
          ...afterLeave,
          dungeon: {
            ...afterLeave.dungeon,
            vaults: [{ ...vault0, alertRadius: 65 }],
          },
        },
      },
      {
        label: 'pendingVaultId pointing to opened vault',
        state: {
          ...pending,
          dungeon: {
            ...pending.dungeon,
            vaults: [{ ...vault0, opened: true }],
          },
        },
      },
      {
        label: 'pendingVaultId pointing to nonexistent vault',
        state: {
          ...pending,
          pendingVaultId: 'vault_phantom_99',
        },
      },
      {
        label: 'pendingVaultId with playerPos !== vault.pos',
        state: {
          ...pending,
          dungeon: {
            ...pending.dungeon,
            playerPos: { ...pending.dungeon.stairsPos },
          },
        },
      },
      {
        label: 'pendingVaultId in non-explore phase (victory)',
        state: {
          ...pending,
          phase: 'victory',
          battle: null,
        },
      },
      {
        label: 'pendingVaultId combined with pendingSanctuaryId (mutual exclusion)',
        state: {
          ...pending,
          pendingSanctuaryId: sanctuary0.id,
        },
      },
      {
        label: 'pendingVaultId combined with pendingShrineOffer (mutual exclusion)',
        state: {
          ...pending,
          shrineChoiceMode: true,
          pendingShrineOffer: {
            shrineId: shrine0.id,
            relicIds: [CONTENT_PACK.relics[0]!.id],
          },
        },
      },
      {
        label: 'corrupted vault_entered event (negative alertRadius)',
        state: {
          ...pending,
          lastEvents: [
            {
              type: 'vault_entered',
              vaultId: vault0.id,
              pos: vault0.pos,
              alertRadius: -2,
            },
          ],
        },
      },
      {
        label: 'corrupted vault_resolved event (invalid choice)',
        state: {
          ...afterLeave,
          lastEvents: [
            {
              type: 'vault_resolved',
              vaultId: vault0.id,
              choice: 'steal',
              hostilityDelta: 0,
              alertedEncounterIds: [],
            },
          ],
        },
      },
      {
        label: 'corrupted vault_resolved event (unknown relicId)',
        state: {
          ...afterLeave,
          lastEvents: [
            {
              type: 'vault_resolved',
              vaultId: vault0.id,
              choice: 'skim',
              relicId: 'relic_forged_xyz',
              hostilityDelta: 0,
              alertedEncounterIds: [],
            },
          ],
        },
      },
      {
        label: 'corrupted vault_resolved event (negative healed)',
        state: {
          ...afterLeave,
          lastEvents: [
            {
              type: 'vault_resolved',
              vaultId: vault0.id,
              choice: 'skim',
              healed: -5,
              hostilityDelta: 0,
              alertedEncounterIds: [],
            },
          ],
        },
      },
      {
        label: 'corrupted vault_resolved event (duplicate alertedEncounterIds)',
        state: {
          ...afterLeave,
          lastEvents: [
            {
              type: 'vault_resolved',
              vaultId: vault0.id,
              choice: 'plunder',
              hostilityDelta: 8,
              alertedEncounterIds: ['enc_1', 'enc_1'],
            },
          ],
        },
      },
      {
        label: 'corrupted vault_resolved event (leave with forged relicId)',
        state: {
          ...afterLeave,
          lastEvents: [
            {
              type: 'vault_resolved',
              vaultId: vault0.id,
              choice: 'leave',
              relicId: CONTENT_PACK.relics[0]!.id,
              hostilityDelta: 0,
              alertedEncounterIds: [],
            },
          ],
        },
      },
      {
        label: 'corrupted vault_resolved event (skim with non-zero hostilityDelta)',
        state: {
          ...afterLeave,
          lastEvents: [
            {
              type: 'vault_resolved',
              vaultId: vault0.id,
              choice: 'skim',
              hostilityDelta: 8,
              alertedEncounterIds: [],
            },
          ],
        },
      },
      {
        label: 'corrupted vault_resolved event (plunder with negative hostilityDelta)',
        state: {
          ...afterLeave,
          lastEvents: [
            {
              type: 'vault_resolved',
              vaultId: vault0.id,
              choice: 'plunder',
              hostilityDelta: -4,
              alertedEncounterIds: [],
            },
          ],
        },
      },
    ];

    for (const tc of badCases) {
      expect(writeTampered(tc.state), tc.label).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    }

    // Explicit NaN alertRadius JSON (serialized as null by JSON.stringify) -> rejected
    const nanPayload = JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 5000,
      stateHash: '0123456789abcdef0123456789abcdef',
      state: {
        ...afterLeave,
        dungeon: {
          ...afterLeave.dungeon,
          vaults: [{ ...vault0, alertRadius: Number.NaN }],
        },
      },
    });
    storage.setItem(RUN_STORAGE_KEY, nanPayload);
    expect(loadRunSave(storage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
  });

  it('contains zero forbidden originality terms across touched files', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const filesToScan = [
      path.join(repoRoot, 'src', 'sim', 'types.ts'),
      path.join(repoRoot, 'src', 'sim', 'index.ts'),
      path.join(repoRoot, 'src', 'save', 'storage.ts'),
      path.join(repoRoot, 'docs', 'API.md'),
      path.join(repoRoot, 'tests', 'vault-core-and-save.test.ts'),
    ];
    for (const filePath of filesToScan) {
      const text = fs.readFileSync(filePath, 'utf8');
      expect(findForbiddenTerm(text), filePath).toBeNull();
    }
  });
});
