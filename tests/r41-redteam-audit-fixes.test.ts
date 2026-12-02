import { describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { resolveEliteTrialVictoryRewards } from '../src/sim/battle/combat';
import { resolveRowTargetIndices } from '../src/sim/battle/effects';
import { compactSparseEnemies, hasMalformedPartyMember } from '../src/sim/battle/statuses';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type CreatureInstance,
  type DungeonFloor,
  type EncounterNode,
  type RelicInstance,
  type RunState,
  type SimEvent,
} from '../src/sim/index';

function assertNoNaNInEvents(events: readonly SimEvent[], label: string): void {
  const serialized = JSON.stringify(events, (_k, v) =>
    typeof v === 'number' && !Number.isFinite(v) ? `__NON_FINITE_${String(v)}__` : v,
  );
  expect(serialized, `${label}: events must contain zero non-finite numbers`).not.toContain(
    '__NON_FINITE_',
  );
}

function findWalkableNeighbor(
  dungeon: DungeonFloor,
  target: { readonly x: number; readonly y: number },
): {
  readonly x: number;
  readonly y: number;
  readonly moveBackDir: 'up' | 'down' | 'left' | 'right';
} {
  const dirs: readonly {
    readonly dx: number;
    readonly dy: number;
    readonly moveBackDir: 'up' | 'down' | 'left' | 'right';
  }[] = [
    { dx: -1, dy: 0, moveBackDir: 'right' },
    { dx: 1, dy: 0, moveBackDir: 'left' },
    { dx: 0, dy: -1, moveBackDir: 'down' },
    { dx: 0, dy: 1, moveBackDir: 'up' },
  ];
  for (const d of dirs) {
    const nx = target.x + d.dx;
    const ny = target.y + d.dy;
    const tile = dungeon.tiles[ny * dungeon.width + nx];
    if (tile === 'floor' || tile === 'corridor' || tile === 'stairs_down') {
      return { x: nx, y: ny, moveBackDir: d.moveBackDir };
    }
  }
  throw new Error('no walkable neighbor');
}

function findWalkableMoveDir(
  dungeon: DungeonFloor,
): { readonly dir: 'up' | 'down' | 'left' | 'right'; readonly x: number; readonly y: number } {
  const dirs: readonly {
    readonly dir: 'up' | 'down' | 'left' | 'right';
    readonly dx: number;
    readonly dy: number;
  }[] = [
    { dir: 'right', dx: 1, dy: 0 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'up', dx: 0, dy: -1 },
  ];
  for (const d of dirs) {
    const nx = dungeon.playerPos.x + d.dx;
    const ny = dungeon.playerPos.y + d.dy;
    const tile = dungeon.tiles[ny * dungeon.width + nx];
    if (tile === 'floor' || tile === 'corridor') {
      return { dir: d.dir, x: nx, y: ny };
    }
  }
  throw new Error('no walkable move direction');
}

function enterBattleState(seed = 41001): RunState {
  const base = createRun(seed, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  const enc = base.dungeon.encounters.find((e) => !e.resolved)!;
  const neighbor = findWalkableNeighbor(base.dungeon, enc.pos);
  const adjacentState: RunState = {
    ...base,
    dungeon: {
      ...base.dungeon,
      playerPos: { x: neighbor.x, y: neighbor.y },
    },
  };
  const battle = step(adjacentState, { type: 'move', dir: neighbor.moveBackDir }, CONTENT_PACK);
  expect(battle.phase).toBe('battle');
  expect(battle.battle).not.toBeNull();
  return battle;
}

describe('R41 RedTeam Deep Quality Audit Fixes (mon-core #3, #4, #6)', () => {
  it('[R41-3] defends sparse [null, enemy] and non-finite NaN battle.enemies across resolveRowTargetIndices, use_skill, attempt_pact, and switch_active without TypeError or NaN stateHash', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);

    const battle = enterBattleState(41301);
    const e0 = battle.battle!.enemies[0]!;
    const sparseEnemies: readonly CreatureInstance[] = [null as unknown as CreatureInstance, e0];

    // 0. Zero-allocation fast-path checks on well-formed enemies & party
    const fastEnemies = compactSparseEnemies(battle.battle!.enemies, 0);
    expect(fastEnemies.enemies).toBe(battle.battle!.enemies);
    expect(fastEnemies.targetIndex).toBe(0);
    expect(hasMalformedPartyMember(battle.party.members)).toBe(false);
    expect(hasMalformedPartyMember(battle.battle!.enemies)).toBe(false);

    // 1. Direct resolveRowTargetIndices on [null, e0]
    expect(() => resolveRowTargetIndices(sparseEnemies, 'enemy_active', 'front')).not.toThrow();
    expect(() => resolveRowTargetIndices(sparseEnemies, 'enemy_active', 'back')).not.toThrow();
    expect(() => resolveRowTargetIndices(sparseEnemies, 'enemy_active', undefined)).not.toThrow();
    expect(() => resolveRowTargetIndices(sparseEnemies, 'enemy_all')).not.toThrow();
    expect(resolveRowTargetIndices(sparseEnemies, 'enemy_active', undefined, 1)).toEqual([1]);
    expect(resolveRowTargetIndices(sparseEnemies, 'enemy_active', undefined, 0)).toEqual([1]);

    // 2. Battle actions on s.battle.enemies = [null, e0]
    const sparseBattle: RunState = {
      ...battle,
      battle: {
        ...battle.battle!,
        enemies: sparseEnemies,
      },
    };

    const afterSkillDefault = step(sparseBattle, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(() => stateHash(afterSkillDefault)).not.toThrow();
    assertNoNaNInEvents(afterSkillDefault.lastEvents, 'R41-3 [null, e0] use_skill default');
    if (afterSkillDefault.battle !== null) {
      expect(afterSkillDefault.battle.enemies.every((e) => e != null)).toBe(true);
    }

    const afterSkillTarget1 = step(
      sparseBattle,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    expect(() => stateHash(afterSkillTarget1)).not.toThrow();
    assertNoNaNInEvents(afterSkillTarget1.lastEvents, 'R41-3 [null, e0] use_skill targetIndex=1');
    expect(
      afterSkillTarget1.lastEvents.some((ev) => ev.type === 'attack_resolved'),
      'use_skill targetIndex=1 on [null, e0] should resolve attack on remapped e0',
    ).toBe(true);

    // attempt_pact with targetIndex=1 (both pact condition unmet and pact condition met)
    const afterPactTarget1 = step(
      sparseBattle,
      { type: 'attempt_pact', targetIndex: 1 },
      CONTENT_PACK,
    );
    expect(() => stateHash(afterPactTarget1)).not.toThrow();
    assertNoNaNInEvents(afterPactTarget1.lastEvents, 'R41-3 [null, e0] attempt_pact targetIndex=1');

    const weakenedSparseBattle: RunState = {
      ...battle,
      battle: {
        ...battle.battle!,
        enemyShieldBroken: true,
        enemyAdvantageHits: 2,
        enemies: [
          null as unknown as CreatureInstance,
          { ...e0, hp: 1, shield: 0, weakness: 3 },
        ],
      },
    };
    const afterPactMet = step(
      weakenedSparseBattle,
      { type: 'attempt_pact', targetIndex: 1 },
      CONTENT_PACK,
    );
    expect(() => stateHash(afterPactMet)).not.toThrow();
    assertNoNaNInEvents(afterPactMet.lastEvents, 'R41-3 [null, weakened e0] attempt_pact');

    // switch_active (voluntary switch with living active, and forced switch with fainted active)
    const afterSwitchVoluntary = step(
      sparseBattle,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(() => stateHash(afterSwitchVoluntary)).not.toThrow();
    assertNoNaNInEvents(afterSwitchVoluntary.lastEvents, 'R41-3 [null, e0] switch_active voluntary');

    const faintedLeadSparseBattle: RunState = {
      ...sparseBattle,
      party: {
        ...sparseBattle.party,
        activeIndex: 0,
        members: [{ ...sparseBattle.party.members[0]!, hp: 0 }, sparseBattle.party.members[1]!],
      },
    };
    const afterSwitchForced = step(
      faintedLeadSparseBattle,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(() => stateHash(afterSwitchForced)).not.toThrow();
    assertNoNaNInEvents(afterSwitchForced.lastEvents, 'R41-3 [null, e0] switch_active forced');

    // 3. Non-finite hp: Number.NaN on battle.enemies
    const nanHpEnemyBattle: RunState = {
      ...battle,
      battle: {
        ...battle.battle!,
        enemies: [{ ...e0, hp: Number.NaN }],
      },
    };
    const nanHpSkill = step(nanHpEnemyBattle, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(() => stateHash(nanHpSkill)).not.toThrow();
    assertNoNaNInEvents(nanHpSkill.lastEvents, 'R41-3 enemy hp:NaN use_skill');

    const nanHpPact = step(
      nanHpEnemyBattle,
      { type: 'attempt_pact', targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(() => stateHash(nanHpPact)).not.toThrow();
    assertNoNaNInEvents(nanHpPact.lastEvents, 'R41-3 enemy hp:NaN attempt_pact');

    const nanHpSwitch = step(
      nanHpEnemyBattle,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(() => stateHash(nanHpSwitch)).not.toThrow();
    assertNoNaNInEvents(nanHpSwitch.lastEvents, 'R41-3 enemy hp:NaN switch_active');

    // 4. All other non-finite numeric fields on battle.enemies
    const nanStatsEnemyBattle: RunState = {
      ...battle,
      battle: {
        ...battle.battle!,
        enemies: [
          {
            ...e0,
            maxHp: Number.NaN,
            shield: Number.NaN,
            charge: Number.NaN,
            maxCharge: Number.NaN,
            atk: Number.NaN,
            def: Number.NaN,
            spd: Number.NaN,
            weakness: Number.NaN,
            hostility: Number.NaN,
          },
        ],
      },
    };
    const nanStatsSkill = step(
      nanStatsEnemyBattle,
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    expect(() => stateHash(nanStatsSkill)).not.toThrow();
    assertNoNaNInEvents(nanStatsSkill.lastEvents, 'R41-3 enemy all-NaN stats use_skill');

    const nanStatsPact = step(
      nanStatsEnemyBattle,
      { type: 'attempt_pact', targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(() => stateHash(nanStatsPact)).not.toThrow();
    assertNoNaNInEvents(nanStatsPact.lastEvents, 'R41-3 enemy all-NaN stats attempt_pact');

    const nanStatsSwitch = step(
      nanStatsEnemyBattle,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(() => stateHash(nanStatsSwitch)).not.toThrow();
    assertNoNaNInEvents(nanStatsSwitch.lastEvents, 'R41-3 enemy all-NaN stats switch_active');
  });

  it('[R41-4] defends sparse [null] state.relics and dungeon POI/encounter arrays across restart, choose_reward, interact, and descend without TypeError', () => {
    const base = createRun(41401, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      shrineChoiceMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      altarMode: true,
      eliteTrialMode: true,
      dedupeFloorEncounters: true,
    });

    // 1. s.relics = [null] -> restart
    const nullRelicsState: RunState = {
      ...base,
      relics: [null as unknown as RelicInstance],
    };
    const restarted = step(nullRelicsState, { type: 'restart', seed: 41402 }, CONTENT_PACK);
    expect(restarted.phase).toBe('explore');
    expect(() => stateHash(restarted)).not.toThrow();

    // 2. s.relics = [null] -> choose_reward (pendingShrineOffer)
    const shrineOfferState: RunState = {
      ...nullRelicsState,
      pendingShrineOffer: {
        shrineId: 'shrine_r41_01',
        relicIds: [CONTENT_PACK.relics[0]!.id],
      },
    };
    const afterShrineReward = step(
      shrineOfferState,
      { type: 'choose_reward', optionIndex: 0 },
      CONTENT_PACK,
    );
    expect(() => stateHash(afterShrineReward)).not.toThrow();
    expect(afterShrineReward.relics.every((r) => r != null)).toBe(true);
    expect(afterShrineReward.relics.some((r) => r.id === CONTENT_PACK.relics[0]!.id)).toBe(true);

    // 3. s.relics = [null] -> choose_reward (pendingBattleReward)
    const battleRewardState: RunState = {
      ...nullRelicsState,
      battleRewardMode: true,
      pendingBattleReward: {
        encounterId: 'enc_r41_01',
        source: 'elite',
        relicIds: [CONTENT_PACK.relics[0]!.id],
      },
    };
    const afterBattleReward = step(
      battleRewardState,
      { type: 'choose_reward', optionIndex: 0 },
      CONTENT_PACK,
    );
    expect(() => stateHash(afterBattleReward)).not.toThrow();
    expect(afterBattleReward.relics.every((r) => r != null)).toBe(true);

    // 3b. s.relics = [null] -> vault plunder, shrine claim (non-choice), boss victory trophy, elite trial rare relic
    const vaultNullRelics: RunState = {
      ...nullRelicsState,
      dungeon: {
        ...nullRelicsState.dungeon,
        encounters: [],
        vaults: [
          {
            id: 'vault_r41_01',
            pos: { ...nullRelicsState.dungeon.playerPos },
            opened: false,
            alertRadius: 4,
          },
        ],
      },
      pendingVaultId: 'vault_r41_01',
    };
    const afterVault = step(vaultNullRelics, { type: 'choose_vault', choice: 'plunder' }, CONTENT_PACK);
    expect(() => stateHash(afterVault)).not.toThrow();
    expect(afterVault.relics.every((r) => r != null)).toBe(true);

    const shrineNullRelics: RunState = {
      ...nullRelicsState,
      shrineChoiceMode: false,
      dungeon: {
        ...nullRelicsState.dungeon,
        encounters: [],
        shrines: [{ id: 'shrine_r41_direct', pos: { ...nullRelicsState.dungeon.playerPos }, claimed: false }],
      },
    };
    const afterShrineDirect = step(shrineNullRelics, { type: 'interact' }, CONTENT_PACK);
    expect(() => stateHash(afterShrineDirect)).not.toThrow();
    expect(afterShrineDirect.relics.every((r) => r != null)).toBe(true);

    const trialEvents: SimEvent[] = [];
    const trialRes = resolveEliteTrialVictoryRewards({
      battle: {
        eliteTrialId: 'trial_r41_01',
        eliteTrialKind: 'iron_gauntlet',
        eliteTrialRewardKind: 'rare_relic',
      },
      seed: 41401,
      floor: 1,
      floorHostility: 0,
      dungeon: base.dungeon,
      party: base.party,
      relics: [null as unknown as RelicInstance],
      events: trialEvents,
      content: CONTENT_PACK,
      floorThemeMode: false,
      battleRewardMode: false,
      altarMode: false,
    });
    expect(trialRes.relics.every((r) => r != null)).toBe(true);
    expect(trialRes.relics.length).toBe(1);

    // Boss victory trophy with s.relics = [null] (selectBossTrophyRelicCandidates)
    const bossBattleBase = enterBattleState(41409);
    const bossEnemy = bossBattleBase.battle!.enemies[0]!;
    const bossWinNullRelics: RunState = {
      ...bossBattleBase,
      floor: 1,
      maxFloors: 5,
      relics: [null as unknown as RelicInstance],
      party: {
        ...bossBattleBase.party,
        members: [{ ...bossBattleBase.party.members[0]!, atk: 500 }, bossBattleBase.party.members[1]!],
      },
      battle: {
        ...bossBattleBase.battle!,
        isBoss: true,
        enemies: [{ ...bossEnemy, hp: 1, shield: 0 }],
        bossState: {
          bossUid: bossEnemy.uid,
          archetypeId: 'f3_abyss',
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          charge: null,
          turnsSinceCharge: 0,
          summonCount: 0,
        },
      },
    };
    const afterBossWin = step(bossWinNullRelics, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(afterBossWin.phase).toBe('explore');
    expect(() => stateHash(afterBossWin)).not.toThrow();
    expect(afterBossWin.relics.every((r) => r != null)).toBe(true);

    // 4. s.dungeon.{shrines|sanctuaries|vaults|altars|eliteTrials} = [null] -> interact
    const nonStairsPos =
      base.dungeon.playerPos.x === base.dungeon.stairsPos.x &&
      base.dungeon.playerPos.y === base.dungeon.stairsPos.y
        ? findWalkableMoveDir(base.dungeon)
        : base.dungeon.playerPos;
    const baseOffStairs: RunState = {
      ...base,
      dungeon: {
        ...base.dungeon,
        playerPos: { x: nonStairsPos.x, y: nonStairsPos.y },
      },
    };

    const poiCases: readonly { readonly label: string; readonly patch: Partial<DungeonFloor> }[] = [
      { label: 'shrines=[null]', patch: { shrines: [null as unknown as DungeonFloor['shrines'][number]] } },
      {
        label: 'sanctuaries=[null]',
        patch: {
          shrines: [],
          sanctuaries: [null as unknown as NonNullable<DungeonFloor['sanctuaries']>[number]],
        },
      },
      {
        label: 'vaults=[null]',
        patch: {
          shrines: [],
          sanctuaries: [],
          vaults: [null as unknown as NonNullable<DungeonFloor['vaults']>[number]],
        },
      },
      {
        label: 'altars=[null]',
        patch: {
          shrines: [],
          sanctuaries: [],
          vaults: [],
          altars: [null as unknown as NonNullable<DungeonFloor['altars']>[number]],
        },
      },
      {
        label: 'eliteTrials=[null]',
        patch: {
          shrines: [],
          sanctuaries: [],
          vaults: [],
          altars: [],
          eliteTrials: [null as unknown as NonNullable<DungeonFloor['eliteTrials']>[number]],
        },
      },
    ];
    for (const tc of poiCases) {
      const sparsePoiState: RunState = {
        ...baseOffStairs,
        dungeon: {
          ...baseOffStairs.dungeon,
          ...tc.patch,
        },
      };
      const interacted = step(sparsePoiState, { type: 'interact' }, CONTENT_PACK);
      expect(interacted.phase, `interact with ${tc.label}`).toBe('explore');
      expect(() => stateHash(interacted), `stateHash after interact with ${tc.label}`).not.toThrow();
    }

    // 5. s.dungeon.encounters = [null] with dedupeFloorEncounters: true on unlocked stairs -> descend
    const nullEncounterDescendState: RunState = {
      ...base,
      dedupeFloorEncounters: true,
      dungeon: {
        ...base.dungeon,
        playerPos: { ...base.dungeon.stairsPos },
        stairsUnlocked: true,
        encounters: [null as unknown as EncounterNode],
      },
    };
    const descended = step(nullEncounterDescendState, { type: 'descend' }, CONTENT_PACK);
    expect(descended.floor).toBe(2);
    expect(() => stateHash(descended)).not.toThrow();
  });

  it('[R41-6] sanitizes non-finite party creature stats (charge, shield, maxCharge, atk, def, spd, weakness, hostility, level) on explore step() so stateHash never throws RangeError', () => {
    const base = createRun(41601, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      trapMode: true,
      sanctuaryMode: true,
    });
    const m0 = base.party.members[0]!;
    const m1 = base.party.members[1]!;
    const moveStep = findWalkableMoveDir(base.dungeon);

    const poisonedPartyBase: RunState = {
      ...base,
      party: {
        ...base.party,
        activeIndex: 0,
        members: [
          {
            ...m0,
            charge: Number.NaN,
            shield: Number.NaN,
            maxCharge: Number.NaN,
            atk: Number.NaN,
            def: Number.NaN,
            spd: Number.NaN,
            weakness: Number.NaN,
            hostility: Number.NaN,
            level: Number.NaN,
          },
          m1,
        ],
      },
      dungeon: {
        ...base.dungeon,
        encounters: [],
        shrines: [],
        sanctuaries: [],
        vaults: [],
        altars: [],
        traps: [],
      },
    };

    // 1. wait
    const afterWait = step(poisonedPartyBase, { type: 'wait' }, CONTENT_PACK);
    expect(() => stateHash(afterWait)).not.toThrow();
    expect(Number.isFinite(afterWait.party.members[0]!.charge)).toBe(true);
    expect(Number.isFinite(afterWait.party.members[0]!.shield)).toBe(true);
    expect(Number.isFinite(afterWait.party.members[0]!.maxCharge)).toBe(true);
    assertNoNaNInEvents(afterWait.lastEvents, 'R41-6 wait');

    // 2. move (including onto ember_vent trap that reads charge + maxCharge)
    const emberTrapState: RunState = {
      ...poisonedPartyBase,
      dungeon: {
        ...poisonedPartyBase.dungeon,
        traps: [
          {
            id: 'trap_r41_ember',
            pos: { x: moveStep.x, y: moveStep.y },
            kind: 'ember_vent',
            triggered: false,
            disarmed: false,
            visible: true,
          },
        ],
      },
    };
    const afterMove = step(emberTrapState, { type: 'move', dir: moveStep.dir }, CONTENT_PACK);
    expect(() => stateHash(afterMove)).not.toThrow();
    expect(Number.isFinite(afterMove.party.members[0]!.charge)).toBe(true);
    assertNoNaNInEvents(afterMove.lastEvents, 'R41-6 move ember_vent');

    // 3. interact
    const afterInteract = step(poisonedPartyBase, { type: 'interact' }, CONTENT_PACK);
    expect(() => stateHash(afterInteract)).not.toThrow();
    expect(Number.isFinite(afterInteract.party.members[0]!.charge)).toBe(true);
    assertNoNaNInEvents(afterInteract.lastEvents, 'R41-6 interact');

    // 4. descend
    const descendState: RunState = {
      ...poisonedPartyBase,
      dungeon: {
        ...poisonedPartyBase.dungeon,
        playerPos: { ...poisonedPartyBase.dungeon.stairsPos },
        stairsUnlocked: true,
      },
    };
    const afterDescend = step(descendState, { type: 'descend' }, CONTENT_PACK);
    expect(afterDescend.floor).toBe(2);
    expect(() => stateHash(afterDescend)).not.toThrow();
    expect(Number.isFinite(afterDescend.party.members[0]!.charge)).toBe(true);
    assertNoNaNInEvents(afterDescend.lastEvents, 'R41-6 descend');

    // 5. switch_active in explore
    const afterExploreSwitch = step(
      poisonedPartyBase,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(() => stateHash(afterExploreSwitch)).not.toThrow();
    expect(Number.isFinite(afterExploreSwitch.party.members[0]!.charge)).toBe(true);

    // 6. Single-field charge: Number.NaN specifically on wait (exact R41-6 audit probe)
    const chargeOnlyNaN: RunState = {
      ...base,
      party: {
        ...base.party,
        members: [{ ...m0, charge: Number.NaN }, m1],
      },
      dungeon: { ...base.dungeon, encounters: [] },
    };
    const afterChargeWait = step(chargeOnlyNaN, { type: 'wait' }, CONTENT_PACK);
    expect(() => stateHash(afterChargeWait)).not.toThrow();
    expect(afterChargeWait.party.members[0]!.charge).toBe(0);
  });
});
