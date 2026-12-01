import { describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import {
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import {
  applyPostBattleRecovery,
} from '../src/sim/battle/combat';
import {
  applyRelicPickupMaxHpMod,
  computeRelicCombatProfile,
} from '../src/sim/battle/relics';
import { compactSparseParty } from '../src/sim/battle/statuses';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type CreatureInstance,
  type DungeonFloor,
  type RelicInstance,
  type RunState,
  type SimEvent,
} from '../src/sim/index';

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

function makeAllRelicsOwned(): readonly RelicInstance[] {
  return CONTENT_PACK.relics.map((r) => ({
    id: r.id,
    active: true,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  }));
}

function assertRoundTripsCleanly(state: RunState, label: string): void {
  const storage = createMemoryStorage();
  const writeRes = saveRunState(state, storage, () => 1733000000000);
  expect(writeRes, `${label}: saveRunState`).toEqual({ ok: true });
  const loadRes = loadRunSave(storage);
  expect(loadRes.status, `${label}: loadRunSave`).toBe('ok');
  if (loadRes.status === 'ok') {
    expect(stateHash(loadRes.data.state), `${label}: stateHash parity`).toBe(stateHash(state));
  }
}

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
): { readonly x: number; readonly y: number; readonly moveBackDir: 'up' | 'down' | 'left' | 'right' } {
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

function makeBattleRun(
  members: readonly CreatureInstance[],
  activeIndex: number,
  seed = 4001,
  enemyHpOverride?: number,
): RunState {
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
  const enemies =
    enemyHpOverride !== undefined
      ? battle.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: enemyHpOverride, shield: 0 } : { ...e, hp: 0, shield: 0 },
        )
      : battle.battle!.enemies;
  return {
    ...battle,
    party: {
      ...battle.party,
      activeIndex,
      members,
    },
    battle: {
      ...battle.battle!,
      enemies,
    },
  };
}

function descendFloor(state: RunState, content: ContentPack = CONTENT_PACK): RunState {
  const onStairs: RunState = {
    ...state,
    dungeon: {
      ...state.dungeon,
      playerPos: { ...state.dungeon.stairsPos },
      stairsUnlocked: true,
      encounters: state.dungeon.encounters.map((e) =>
        e.tier === 'boss' ? { ...e, resolved: true } : e,
      ),
    },
  };
  return step(onStairs, { type: 'descend' }, content);
}

describe('R40 RedTeam Deep Quality Audit Fixes (mon-core #1-#5)', () => {
  it('[R40-1] defends sparse [null, living] and [living, null] parties across both relic hooks and all 7 explore interactions without TypeError', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);

    const base = createRun(40101, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      floorThemeMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      altarMode: true,
      trapMode: true,
      shrineChoiceMode: false,
    });
    const livingA: CreatureInstance = {
      ...base.party.members[0]!,
      hp: Math.max(2, Math.floor(base.party.members[0]!.maxHp / 2)),
      charge: 0,
    };
    const livingB: CreatureInstance = {
      ...base.party.members[1]!,
      hp: Math.max(2, Math.floor(base.party.members[1]!.maxHp / 2)),
      charge: 0,
    };

    const sparsePairs: readonly {
      readonly label: string;
      readonly members: readonly CreatureInstance[];
      readonly activeIndex: number;
    }[] = [
      {
        label: '[null, living] active=0',
        members: [null as unknown as CreatureInstance, livingB],
        activeIndex: 0,
      },
      {
        label: '[living, null] active=1',
        members: [livingA, null as unknown as CreatureInstance],
        activeIndex: 1,
      },
      {
        label: '[living, null] active=0',
        members: [livingA, null as unknown as CreatureInstance],
        activeIndex: 0,
      },
    ];

    // 1. Relic hook #1: computeRelicCombatProfile
    for (const sp of sparsePairs) {
      expect(
        () =>
          computeRelicCombatProfile(
            base.relics,
            { ...base.party, members: sp.members, activeIndex: sp.activeIndex },
            CONTENT_PACK,
          ),
        `computeRelicCombatProfile ${sp.label}`,
      ).not.toThrow();
    }

    // 2. Relic hook #2: applyRelicPickupMaxHpMod (with real modify_max_hp_bp relic)
    for (const sp of sparsePairs) {
      let updatedParty = base.party;
      expect(() => {
        updatedParty = applyRelicPickupMaxHpMod(
          { ...base.party, members: sp.members, activeIndex: sp.activeIndex },
          'relic_iron_sash',
          CONTENT_PACK,
        );
      }, `applyRelicPickupMaxHpMod ${sp.label}`).not.toThrow();
      const livingAfter = updatedParty.members.filter((m) => m != null);
      expect(livingAfter.length, `applyRelicPickupMaxHpMod preserves living ${sp.label}`).toBe(1);
      expect(livingAfter[0]!.maxHp).toBeGreaterThan(0);
    }

    // 3. Explore #1: advanceFloorThemeStep (corrode_tide surge on flooded tile)
    const pPos = base.dungeon.playerPos;
    const tileIdx = pPos.y * base.dungeon.width + pPos.x;
    const floodedMask = new Array<boolean>(base.dungeon.width * base.dungeon.height).fill(false);
    floodedMask[tileIdx] = true;
    for (const sp of sparsePairs) {
      const tideState: RunState = {
        ...base,
        party: { ...base.party, members: sp.members, activeIndex: sp.activeIndex },
        dungeon: { ...base.dungeon, encounters: [] },
        floorThemeMode: true,
        floorTheme: {
          ruleId: 'corrode_tide',
          turn: 1, // nextTurn = 2 -> 2 % 3 === period - 1 -> 'surge'
          corrodeTide: {
            period: 3,
            turn: 1,
            phase: 'warning',
            floodedMask,
          },
        },
      };
      const next = step(tideState, { type: 'wait' }, CONTENT_PACK);
      expect(next.phase, `corrode_tide surge ${sp.label}`).toBe('explore');
      expect(
        next.lastEvents.some((e) => e.type === 'corrode_tide_surge'),
        `corrode_tide_surge emitted ${sp.label}`,
      ).toBe(true);
    }

    // 4. Explore #2: resolveTrapTrigger (step onto spike_plate)
    const neighborPos = (() => {
      const dirs: readonly { readonly dir: 'up' | 'down' | 'left' | 'right'; readonly dx: number; readonly dy: number }[] = [
        { dir: 'right', dx: 1, dy: 0 },
        { dir: 'left', dx: -1, dy: 0 },
        { dir: 'down', dx: 0, dy: 1 },
        { dir: 'up', dx: 0, dy: -1 },
      ];
      for (const d of dirs) {
        const nx = pPos.x + d.dx;
        const ny = pPos.y + d.dy;
        const tile = base.dungeon.tiles[ny * base.dungeon.width + nx];
        if (tile === 'floor' || tile === 'corridor') {
          return { dir: d.dir, x: nx, y: ny };
        }
      }
      throw new Error('no walkable adjacent tile');
    })();
    for (const sp of sparsePairs) {
      const trapState: RunState = {
        ...base,
        party: { ...base.party, members: sp.members, activeIndex: sp.activeIndex },
        dungeon: {
          ...base.dungeon,
          encounters: [],
          shrines: [],
          sanctuaries: [],
          vaults: [],
          altars: [],
          traps: [
            {
              id: 'trap_r40_01',
              pos: { x: neighborPos.x, y: neighborPos.y },
              kind: 'spike_plate',
              triggered: false,
              disarmed: false,
              visible: true,
            },
          ],
        },
      };
      const next = step(trapState, { type: 'move', dir: neighborPos.dir }, CONTENT_PACK);
      expect(next.phase, `trap trigger ${sp.label}`).toBe('explore');
      expect(
        next.lastEvents.some((e) => e.type === 'trap_triggered'),
        `trap_triggered emitted ${sp.label}`,
      ).toBe(true);
    }

    // 5. Explore #3: handleChooseVault ('skim' and 'plunder' fallback heal when all relics owned)
    const allRelics = makeAllRelicsOwned();
    for (const sp of sparsePairs) {
      const vaultState: RunState = {
        ...base,
        relics: allRelics,
        party: { ...base.party, members: sp.members, activeIndex: sp.activeIndex },
        dungeon: {
          ...base.dungeon,
          encounters: [],
          vaults: [
            {
              id: 'vault_r40_01',
              pos: { ...pPos },
              opened: false,
              alertRadius: 4,
            },
          ],
        },
        pendingVaultId: 'vault_r40_01',
      };
      const afterSkim = step(vaultState, { type: 'choose_vault', choice: 'skim' }, CONTENT_PACK);
      expect(afterSkim.lastEvents.some((e) => e.type === 'vault_resolved'), `vault skim ${sp.label}`).toBe(true);
      assertNoNaNInEvents(afterSkim.lastEvents, `vault skim ${sp.label}`);

      const afterPlunder = step(
        vaultState,
        { type: 'choose_vault', choice: 'plunder' },
        CONTENT_PACK,
      );
      expect(
        afterPlunder.lastEvents.some((e) => e.type === 'vault_resolved'),
        `vault plunder ${sp.label}`,
      ).toBe(true);
      assertNoNaNInEvents(afterPlunder.lastEvents, `vault plunder ${sp.label}`);
    }

    // 6. Explore #4: handleChooseAltar ('offer' for vitality_pact, charge_pact fallback, sight_pact)
    for (const altarKind of ['vitality_pact', 'charge_pact', 'sight_pact'] as const) {
      for (const sp of sparsePairs) {
        const altarState: RunState = {
          ...base,
          relics: allRelics,
          party: { ...base.party, members: sp.members, activeIndex: sp.activeIndex },
          dungeon: {
            ...base.dungeon,
            encounters: [],
            altars: [
              {
                id: `altar_r40_${altarKind}`,
                pos: { ...pPos },
                kind: altarKind,
                used: false,
                hpCostPct: 20,
              },
            ],
          },
          pendingAltarId: `altar_r40_${altarKind}`,
        };
        const afterAltar = step(altarState, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
        expect(
          afterAltar.lastEvents.some((e) => e.type === 'altar_resolved'),
          `altar ${altarKind} ${sp.label}`,
        ).toBe(true);
        assertNoNaNInEvents(afterAltar.lastEvents, `altar ${altarKind} ${sp.label}`);
      }
    }

    // 7. Explore #5: handleChooseSanctuary ('kindle' and 'meditate')
    for (const sp of sparsePairs) {
      const sancState: RunState = {
        ...base,
        party: { ...base.party, members: sp.members, activeIndex: sp.activeIndex },
        dungeon: {
          ...base.dungeon,
          encounters: [],
          sanctuaries: [
            {
              id: 'sanc_r40_01',
              pos: { ...pPos },
              used: false,
            },
          ],
        },
        pendingSanctuaryId: 'sanc_r40_01',
      };
      const afterKindle = step(
        sancState,
        { type: 'choose_sanctuary', choice: 'kindle' },
        CONTENT_PACK,
      );
      expect(
        afterKindle.lastEvents.some((e) => e.type === 'sanctuary_resolved'),
        `sanctuary kindle ${sp.label}`,
      ).toBe(true);
      assertNoNaNInEvents(afterKindle.lastEvents, `sanctuary kindle ${sp.label}`);

      const afterMeditate = step(
        sancState,
        { type: 'choose_sanctuary', choice: 'meditate' },
        CONTENT_PACK,
      );
      expect(
        afterMeditate.lastEvents.some((e) => e.type === 'sanctuary_resolved'),
        `sanctuary meditate ${sp.label}`,
      ).toBe(true);
      assertNoNaNInEvents(afterMeditate.lastEvents, `sanctuary meditate ${sp.label}`);
    }

    // 8. Explore #6: claimShrine (all relics owned fallback heal via healPartyAtShrine)
    for (const sp of sparsePairs) {
      const shrineState: RunState = {
        ...base,
        relics: allRelics,
        party: { ...base.party, members: sp.members, activeIndex: sp.activeIndex },
        dungeon: {
          ...base.dungeon,
          encounters: [],
          shrines: [{ id: 'shrine_r40_01', pos: { ...pPos }, claimed: false }],
        },
      };
      const afterShrine = step(shrineState, { type: 'interact' }, CONTENT_PACK);
      expect(
        afterShrine.lastEvents.some((e) => e.type === 'shrine_claimed'),
        `claimShrine ${sp.label}`,
      ).toBe(true);
      assertNoNaNInEvents(afterShrine.lastEvents, `claimShrine ${sp.label}`);
    }

    // 9. Explore #7: advancePartyOnDescend
    for (const sp of sparsePairs) {
      const stairsState: RunState = {
        ...base,
        party: { ...base.party, members: sp.members, activeIndex: sp.activeIndex },
        dungeon: {
          ...base.dungeon,
          playerPos: { ...base.dungeon.stairsPos },
          stairsUnlocked: true,
          encounters: [],
        },
      };
      const descended = step(stairsState, { type: 'descend' }, CONTENT_PACK);
      expect(descended.floor, `descend ${sp.label}`).toBe(2);
      assertNoNaNInEvents(descended.lastEvents, `descend ${sp.label}`);
    }
  });

  it('[R40-2] prevents hp:NaN immortality and event pollution in battle, auto-promotes living bench on enterBattle, and keeps [living, {}] post-battle recovery NaN-free', () => {
    const base = createRun(40201, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const lead = base.party.members[0]!;
    const ally = base.party.members[1]!;

    // 0. Fast-path zero-allocation check on well-formed party
    const fastCompacted = compactSparseParty(base.party.members, 0, 1);
    expect(fastCompacted.members).toBe(base.party.members);
    expect(fastCompacted.activeIndex).toBe(0);
    expect(fastCompacted.targetIndex).toBe(1);

    // 1. Active hp: NaN with living bench: use_skill and attempt_pact must NOT execute with NaN actor
    const nanLead: CreatureInstance = { ...lead, hp: Number.NaN };
    const nanBattle = makeBattleRun([nanLead, ally], 0, 40202);
    const afterSkill = step(nanBattle, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(afterSkill.lastEvents[0]).toMatchObject({
      type: 'action_ignored',
      reason: 'no_active_creature',
    });
    assertNoNaNInEvents(afterSkill.lastEvents, 'use_skill with hp:NaN active');

    const afterPact = step(nanBattle, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK);
    expect(afterPact.lastEvents[0]).toMatchObject({
      type: 'action_ignored',
      reason: 'no_active_creature',
    });
    assertNoNaNInEvents(afterPact.lastEvents, 'attempt_pact with hp:NaN active');

    // Switching from hp: NaN active to living bench sanitizes NaN slot to hp: 0 and activates living ally
    const afterSwitch = step(nanBattle, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterSwitch.party.activeIndex).toBe(1);
    expect(afterSwitch.party.members[0]!.hp).toBe(0);
    expect(Number.isFinite(afterSwitch.party.members[0]!.hp)).toBe(true);
    expect(afterSwitch.party.members[1]!.hp).toBeGreaterThan(0);
    assertNoNaNInEvents(afterSwitch.lastEvents, 'switch_active from hp:NaN active');

    // 2. Only party member has hp: NaN -> battle actions must transition to gameover (NOT immortal)
    const soloNanBattle = makeBattleRun([nanLead], 0, 40203);
    expect(step(soloNanBattle, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK).phase).toBe(
      'gameover',
    );
    expect(step(soloNanBattle, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK).phase).toBe(
      'gameover',
    );
    expect(step(soloNanBattle, { type: 'switch_active', memberIndex: 0 }, CONTENT_PACK).phase).toBe(
      'gameover',
    );

    // 3. enterBattle with [{ ...lead, hp: NaN }, ally] active=0 sanitizes NaN -> 0 and auto-switches to living ally
    const enc = base.dungeon.encounters.find((e) => !e.resolved)!;
    const encNeighbor = findWalkableNeighbor(base.dungeon, enc.pos);
    const exploreNanLead: RunState = {
      ...base,
      party: { ...base.party, activeIndex: 0, members: [nanLead, ally] },
      dungeon: { ...base.dungeon, playerPos: { x: encNeighbor.x, y: encNeighbor.y } },
    };
    const entered = step(exploreNanLead, { type: 'move', dir: encNeighbor.moveBackDir }, CONTENT_PACK);
    expect(entered.phase).toBe('battle');
    expect(entered.party.activeIndex).toBe(1);
    expect(entered.party.members[0]!.hp).toBe(0);
    expect(entered.party.members[1]!.hp).toBeGreaterThan(0);
    expect(entered.lastEvents.some((e) => e.type === 'active_switched')).toBe(true);
    assertNoNaNInEvents(entered.lastEvents, 'enterBattle with hp:NaN lead');

    // 4. Direct applyPostBattleRecovery on [damagedLiving, {}] must NOT produce NaN HP or NaN heal_resolved
    const damagedLead: CreatureInstance = {
      ...lead,
      hp: Math.max(1, lead.maxHp - 10),
    };
    const directEvents: SimEvent[] = [];
    const recovered = applyPostBattleRecovery(
      {
        ...base.party,
        activeIndex: 0,
        members: [damagedLead, {} as CreatureInstance],
      },
      directEvents,
    );
    expect(recovered.members[0]!.hp).toBeGreaterThan(damagedLead.hp);
    expect(Number.isNaN(recovered.members[1]?.hp)).toBe(false);
    assertNoNaNInEvents(directEvents, 'direct applyPostBattleRecovery [damagedLiving, {}]');

    // 5. Real battle victory with [damagedLiving, {}] produces zero NaN in party or events
    const emptyObjWinBattle = makeBattleRun(
      [{ ...damagedLead, atk: 500 }, {} as CreatureInstance],
      0,
      40204,
      1,
    );
    const wonEmptyObj = step(emptyObjWinBattle, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(wonEmptyObj.phase).toBe('explore');
    for (const m of wonEmptyObj.party.members) {
      expect(Number.isFinite(m.hp)).toBe(true);
      expect(Number.isFinite(m.maxHp)).toBe(true);
    }
    assertNoNaNInEvents(wonEmptyObj.lastEvents, 'battle victory [damagedLiving, {}]');
  });

  it('[R40-3] compacts sparse party BEFORE emitting active_switched in handleBattleSwitch so toIndex === party.activeIndex < party.members.length', () => {
    const base = createRun(40301, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const livingA = base.party.members[0]!;
    const livingB = base.party.members[1]!;
    const faintedA: CreatureInstance = { ...livingA, hp: 0 };

    // Case 1: [null, living], activeIndex = 0 -> switch_active(1)
    const nullLeadBattle = makeBattleRun(
      [null as unknown as CreatureInstance, livingB],
      0,
      40302,
    );
    const afterNullLeadSwitch = step(
      nullLeadBattle,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterNullLeadSwitch.phase).toBe('battle');
    expect(afterNullLeadSwitch.party.members.length).toBe(1);
    expect(afterNullLeadSwitch.party.activeIndex).toBe(0);
    const nullLeadSwitchEv = afterNullLeadSwitch.lastEvents.find(
      (e): e is Extract<SimEvent, { readonly type: 'active_switched' }> =>
        e.type === 'active_switched',
    );
    expect(nullLeadSwitchEv).toBeDefined();
    expect(nullLeadSwitchEv!.toIndex).toBe(afterNullLeadSwitch.party.activeIndex);
    expect(nullLeadSwitchEv!.toIndex).toBeLessThan(afterNullLeadSwitch.party.members.length);
    expect(nullLeadSwitchEv!.fromIndex).toBeGreaterThanOrEqual(0);
    expect(nullLeadSwitchEv!.fromIndex).toBeLessThan(afterNullLeadSwitch.party.members.length);
    assertRoundTripsCleanly(afterNullLeadSwitch, 'R40-3 [null, living] switch_active');

    // Case 2: [fainted, null, living], activeIndex = 0 -> switch_active(2)
    const middleNullBattle = makeBattleRun(
      [faintedA, null as unknown as CreatureInstance, livingB],
      0,
      40303,
    );
    const afterMiddleNullSwitch = step(
      middleNullBattle,
      { type: 'switch_active', memberIndex: 2 },
      CONTENT_PACK,
    );
    expect(afterMiddleNullSwitch.phase).toBe('battle');
    expect(afterMiddleNullSwitch.party.members.length).toBe(2);
    expect(afterMiddleNullSwitch.party.activeIndex).toBe(1);
    const middleNullSwitchEv = afterMiddleNullSwitch.lastEvents.find(
      (e): e is Extract<SimEvent, { readonly type: 'active_switched' }> =>
        e.type === 'active_switched',
    );
    expect(middleNullSwitchEv).toBeDefined();
    expect(middleNullSwitchEv!.fromIndex).toBe(0);
    expect(middleNullSwitchEv!.toIndex).toBe(afterMiddleNullSwitch.party.activeIndex);
    expect(middleNullSwitchEv!.toIndex).toBe(1);
    expect(middleNullSwitchEv!.toIndex).toBeLessThan(afterMiddleNullSwitch.party.members.length);
    assertRoundTripsCleanly(afterMiddleNullSwitch, 'R40-3 [fainted, null, living] switch_active');
  });

  it('[R40-4] rejects fractional, -0, and overflow (1e308 / >1e8) creature stats in isValidRestartMember so restarted state always passes saveRunState', () => {
    // Use fallback starter (without ContentPack) so restart exercises the non-rebuilt path where
    // poisoned member stats would otherwise leak directly into the restarted creature!
    const fallbackRun = createRun(40401, {
      starterParty: [{ speciesId: 'starter_echo' }],
      maxFloors: 5,
    });
    const baseStarter = fallbackRun.party.members[0]!;

    const poisonedStatCases: readonly {
      readonly label: string;
      readonly patch: Partial<CreatureInstance>;
    }[] = [
      { label: 'fractional maxHp', patch: { maxHp: 36.5, hp: 36 } },
      { label: 'fractional atk', patch: { atk: 10.25 } },
      { label: 'fractional def', patch: { def: 6.5 } },
      { label: 'fractional spd', patch: { spd: 8.75 } },
      { label: 'fractional level', patch: { level: 2.5 } },
      { label: 'fractional hostility', patch: { hostility: 1.5 } },
      { label: '1e308 maxHp', patch: { maxHp: 1e308, hp: 36 } },
      { label: '1e308 atk', patch: { atk: 1e308 } },
      { label: '1e308 def', patch: { def: 1e308 } },
      { label: '1e308 spd', patch: { spd: 1e308 } },
      { label: '1e308 level', patch: { level: 1e308 } },
      { label: '1e308 hostility', patch: { hostility: 1e308 } },
      { label: '100_000_001 maxHp (> MAX_BOUNDED_UNIT_STAT)', patch: { maxHp: 100_000_001, hp: 36 } },
      { label: '-0 def', patch: { def: -0 } },
      { label: '-0 hostility', patch: { hostility: -0 } },
    ];

    for (let i = 0; i < poisonedStatCases.length; i += 1) {
      const tc = poisonedStatCases[i]!;
      const tampered: RunState = {
        ...fallbackRun,
        party: {
          ...fallbackRun.party,
          activeIndex: 0,
          members: [{ ...baseStarter, ...tc.patch }],
        },
      };
      const restarted = step(tampered, { type: 'restart', seed: 40410 + i });
      expect(restarted.phase, tc.label).toBe('explore');
      expect(restarted.party.members.length, tc.label).toBe(1);
      const lead = restarted.party.members[0]!;
      expect(Number.isSafeInteger(lead.maxHp), `${tc.label}: maxHp int`).toBe(true);
      expect(Number.isSafeInteger(lead.atk), `${tc.label}: atk int`).toBe(true);
      expect(Number.isSafeInteger(lead.def), `${tc.label}: def int`).toBe(true);
      expect(Number.isSafeInteger(lead.spd), `${tc.label}: spd int`).toBe(true);
      expect(Number.isSafeInteger(lead.level), `${tc.label}: level int`).toBe(true);
      expect(Number.isSafeInteger(lead.hostility), `${tc.label}: hostility int`).toBe(true);
      expect(lead.maxHp, `${tc.label}: maxHp <= 1e8`).toBeLessThanOrEqual(100_000_000);
      expect(lead.atk, `${tc.label}: atk <= 1e8`).toBeLessThanOrEqual(100_000_000);
      expect(lead.def, `${tc.label}: def <= 1e8`).toBeLessThanOrEqual(100_000_000);
      expect(lead.spd, `${tc.label}: spd <= 1e8`).toBeLessThanOrEqual(100_000_000);
      expect(lead.hostility, `${tc.label}: hostility <= 1e8`).toBeLessThanOrEqual(100_000_000);
      assertRoundTripsCleanly(restarted, `R40-4 no-content restart (${tc.label})`);
    }

    // Also verify with CONTENT_PACK using a custom/non-rebuilt fallback starter with poisoned stats
    const contentRun = createRun(40499, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const tamperedContent: RunState = {
      ...contentRun,
      party: {
        ...contentRun.party,
        activeIndex: 0,
        members: [
          {
            ...contentRun.party.members[0]!,
            maxHp: 1e308,
            atk: 12.5,
          },
        ],
      },
    };
    const restartedContent = step(tamperedContent, { type: 'restart', seed: 40500 }, CONTENT_PACK);
    assertRoundTripsCleanly(restartedContent, 'R40-4 CONTENT_PACK restart fallback');
  });

  it('[R40-5] clamps boss encounter floor independently per tier so Floor 6+ boss never degrades to common when common floorMax=10 and boss floorMax=5', () => {
    const commonSpeciesIds = new Set(['corrode_moss', 'ember_candle']);
    const bossSpeciesIds = new Set(['corrode_abyss', 'ember_kiln']);
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [
        { floorMin: 1, floorMax: 10, speciesId: 'corrode_moss', weight: 10, tier: 'common' },
        { floorMin: 1, floorMax: 10, speciesId: 'ember_candle', weight: 10, tier: 'common' },
        { floorMin: 3, floorMax: 5, speciesId: 'corrode_abyss', weight: 10, tier: 'boss' },
        { floorMin: 3, floorMax: 5, speciesId: 'ember_kiln', weight: 10, tier: 'boss' },
      ],
    };

    let run = createRun(40501, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 6,
      content: customPack,
    });
    for (let f = 2; f <= 6; f += 1) {
      run = descendFloor(run, customPack);
      expect(run.floor).toBe(f);
    }

    expect(run.floor).toBe(6);
    expect(run.dungeon.isBossFloor).toBe(true);
    const f6Boss = run.dungeon.encounters.find((e) => e.tier === 'boss');
    expect(f6Boss).toBeDefined();
    expect(
      bossSpeciesIds.has(f6Boss!.speciesId),
      `Floor 6 boss (${f6Boss!.speciesId}) must come from boss tier, not degrade to common`,
    ).toBe(true);
    expect(commonSpeciesIds.has(f6Boss!.speciesId)).toBe(false);

    // Zero-drift control on standard CONTENT_PACK Floors 1..5: Floor 5 still elects from Floor 5 Guardians
    const f5Guardians = new Set(['corrode_fume', 'corrode_abyss', 'ember_brazier', 'seal_edict']);
    let stdRun = createRun(8800, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    for (let f = 2; f <= 5; f += 1) {
      stdRun = descendFloor(stdRun, CONTENT_PACK);
    }
    const f5Boss = stdRun.dungeon.encounters.find((e) => e.tier === 'boss');
    expect(f5Boss).toBeDefined();
    expect(f5Guardians.has(f5Boss!.speciesId)).toBe(true);

    // Ensure DungeonFloor type import stays used cleanly
    const floorCheck: DungeonFloor = run.dungeon;
    expect(floorCheck.floorIndex).toBe(6);
  });
});
