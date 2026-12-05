import { describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { createEnemyCreatureFromSlot } from '../src/sim/battle/combat';
import {
  STATUS_EMBER,
  STATUS_VULNERABLE,
  addStatusStacks,
  getStatusStacks,
} from '../src/sim/battle/statuses';
import {
  advanceBossTurnEnd,
  applyBossPhaseTransitionIfNeeded,
  createInitialBossBattleState,
  getBossArchetypeSpec,
} from '../src/sim/boss';
import {
  createRun,
  stateHash,
  step,
  type BossSimEvent,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type FloorEncounterEnemySlot,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import {
  decideBossBattleAction,
  prepareFloor3BossCheckpoint,
} from '../tools/playtest/boss-capture';
import { BattleUiMirror } from '../tools/playtest/strategy';

class MemoryStorage implements StorageLike {
  private readonly store = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  public setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
  public removeItem(key: string): void {
    this.store.delete(key);
  }
}

const SKILL_BY_ID: ReadonlyMap<string, SkillDef> = new Map(
  CONTENT_PACK.skills.map((s) => [s.id, s]),
);

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function makeRawStorageWithValidHash(state: RunState): MemoryStorage {
  const storage = new MemoryStorage();
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1_796_200_000_000,
      stateHash: stateHash(state),
      state,
    }),
  );
  return storage;
}

function assertSaveAndLoadRejected(tampered: RunState, label: string): void {
  expect(saveRunState(tampered, new MemoryStorage()).ok, `${label}: saveRunState must reject`).toBe(
    false,
  );
  expect(
    loadRunSave(makeRawStorageWithValidHash(tampered)).status,
    `${label}: valid-hash loadRunSave must reject as corrupted`,
  ).toBe('corrupted');
}

function assertSaveAndLoadAccepted(legit: RunState, label: string): void {
  const storage = new MemoryStorage();
  expect(saveRunState(legit, storage), `${label}: saveRunState must accept`).toEqual({ ok: true });
  expect(loadRunSave(storage).status, `${label}: loadRunSave must accept`).toBe('ok');
}

function enterBossDirect(
  seed: number,
  targetFloor: 3 | 5,
  leadSpeciesId: 'corrode_abyss' | 'ember_kiln' | 'ember_brazier',
  party: readonly string[],
  relics: readonly string[] = [],
  relicSynergyMode = false,
): RunState {
  let state = createRun(seed, {
    starterParty: party.map((speciesId) => ({ speciesId })),
    startingRelicIds: relics,
    content: CONTENT_PACK,
    maxFloors: 5,
    ...(relicSynergyMode ? { relicSynergyMode: true } : {}),
  });
  for (let floor = 1; floor < targetFloor; floor += 1) {
    const encounters = state.dungeon.encounters.map((e) =>
      e.tier === 'boss' ? { ...e, resolved: true } : e,
    );
    state = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: state.dungeon.stairsPos,
          stairsUnlocked: true,
          encounters,
        },
      },
      { type: 'interact' },
      CONTENT_PACK,
    );
  }
  const rawBoss = state.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
  if (rawBoss === undefined) {
    throw new Error(`No F${String(targetFloor)} boss on seed=${String(seed)}`);
  }
  const bossNode: EncounterNode = { ...rawBoss, speciesId: leadSpeciesId };
  const encounters = state.dungeon.encounters.map((e) =>
    e.id === bossNode.id ? bossNode : { ...e, resolved: true },
  );
  const shrines = state.dungeon.shrines.map((s) => ({ ...s, claimed: true }));
  const { width, height, tiles } = state.dungeon;
  for (const d of DIRS) {
    const px = bossNode.pos.x - d.dx;
    const py = bossNode.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height || tiles[py * width + px] === 'wall') {
      continue;
    }
    const entered = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: { x: px, y: py },
          encounters,
          shrines,
        },
      },
      { type: 'move', dir: d.dir },
      CONTENT_PACK,
    );
    if (entered.phase === 'battle' && entered.battle?.bossState !== undefined) {
      return entered;
    }
  }
  throw new Error(`Failed to enter ${leadSpeciesId} on seed=${String(seed)}`);
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

describe('Audit R9 — Defect #1 [P1 · Class 5]: Valid-Hash Save-Tamper Bypasses in storage.ts', () => {
  it('Vector A: rejects boss.shield <= 0 while a shield_break-interruptible charge is active (rem=1 or rem=2), while preserving non-shield_break charges at shield=0', () => {
    // 1. f3_abyss Phase 1 Turn 3 (rem=1, interruptKinds=['shield_break'])
    const abyssStart = enterBossDirect(20001, 3, 'corrode_abyss', [
      'seal_jade',
      'echo_eave',
      'corrode_moss',
    ]);
    const abyssT2 = step(abyssStart, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(abyssT2.battle!.turn).toBe(2);
    expect(abyssT2.battle!.bossState!.charge?.remainingTurns).toBe(2);
    const abyssT3 = step(abyssT2, { type: 'switch_active', memberIndex: 0 }, CONTENT_PACK);
    expect(abyssT3.battle!.turn).toBe(3);
    expect(abyssT3.battle!.bossState!.charge?.remainingTurns).toBe(1);
    expect(abyssT3.battle!.enemies[0]!.shield).toBeGreaterThan(0);

    // Positive control: genuine Turn-3 charge with intact shield saves & loads cleanly
    assertSaveAndLoadAccepted(abyssT3, 'f3_abyss P1 rem=1 genuine intact shield');

    // Exploit A1: zero boss shield on Turn 3 (rem=1) while shield_break charge is active!
    const abyssP1ZeroShield: RunState = {
      ...abyssT3,
      battle: {
        ...abyssT3.battle!,
        enemies: abyssT3.battle!.enemies.map((e, idx) => (idx === 0 ? { ...e, shield: 0 } : e)),
      },
    };
    assertSaveAndLoadRejected(abyssP1ZeroShield, 'f3_abyss P1 rem=1 shield=0 tamper');

    // 2. f3_abyss Phase 2 Turn with rem=1 (interruptKinds=['shield_break','counter_element','charge_lock'])
    const abyssP2Entry = step(
      {
        ...abyssStart,
        party: {
          ...abyssStart.party,
          members: abyssStart.party.members.map((m) => ({ ...m, hp: 300, maxHp: 300, def: 40 })),
        },
        battle: {
          ...abyssStart.battle!,
          enemies: abyssStart.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: 30, shield: 0 } : e,
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(abyssP2Entry.battle!.bossState!.phase).toBe(2);
    let abyssP2Rem1 = abyssP2Entry;
    for (let i = 0; i < 5 && abyssP2Rem1.battle!.bossState!.charge?.remainingTurns !== 1; i += 1) {
      abyssP2Rem1 = step(
        abyssP2Rem1,
        { type: 'switch_active', memberIndex: abyssP2Rem1.party.activeIndex === 0 ? 1 : 0 },
        CONTENT_PACK,
      );
    }
    expect(abyssP2Rem1.battle!.bossState!.phase).toBe(2);
    expect(abyssP2Rem1.battle!.bossState!.charge?.remainingTurns).toBe(1);
    assertSaveAndLoadAccepted(abyssP2Rem1, 'f3_abyss P2 rem=1 genuine intact shield');

    const abyssP2ZeroShield: RunState = {
      ...abyssP2Rem1,
      battle: {
        ...abyssP2Rem1.battle!,
        enemies: abyssP2Rem1.battle!.enemies.map((e, idx) => (idx === 0 ? { ...e, shield: 0 } : e)),
      },
    };
    assertSaveAndLoadRejected(abyssP2ZeroShield, 'f3_abyss P2 rem=1 shield=0 tamper');

    // 3. f5_warden_brazier Phase 1 (shield_break) & Phase 3 (shield_break) vs Phase 2 (NO shield_break)
    const f5Start = enterBossDirect(20001, 5, 'ember_brazier', [
      'seal_vermilion',
      'echo_well',
      'corrode_thorn',
    ]);
    const f5T2 = step(f5Start, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const f5T3 = step(f5T2, { type: 'switch_active', memberIndex: 0 }, CONTENT_PACK);
    expect(f5T3.battle!.bossState!.phase).toBe(1);
    expect(f5T3.battle!.bossState!.charge?.remainingTurns).toBe(1);
    assertSaveAndLoadAccepted(f5T3, 'f5_warden_brazier P1 rem=1 genuine intact shield');

    const f5P1ZeroShield: RunState = {
      ...f5T3,
      battle: {
        ...f5T3.battle!,
        enemies: f5T3.battle!.enemies.map((e, idx) => (idx === 0 ? { ...e, shield: 0 } : e)),
      },
    };
    assertSaveAndLoadRejected(f5P1ZeroShield, 'f5_warden_brazier P1 rem=1 shield=0 tamper');

    // Positive control (non-shield_break charge): f3_kiln P1 has interruptKinds=['counter_element','min_weakness','charge_lock'] (NO shield_break).
    // Breaking its shield via neutral Water echo_eave (no on_break weakness passive) leaves shield=0 with rem=1 active -> MUST still save & load cleanly!
    const kilnStart = enterBossDirect(20001, 3, 'ember_kiln', [
      'echo_eave',
      'seal_jade',
      'corrode_moss',
    ]);
    const kilnT2 = step(kilnStart, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(kilnT2.battle!.bossState!.charge?.remainingTurns).toBe(2);
    const kilnT3ZeroShield = step(
      {
        ...kilnT2,
        party: {
          ...kilnT2.party,
          activeIndex: 0,
          members: kilnT2.party.members.map((m, idx) => ({
            ...m,
            row: idx === 0 ? ('front' as const) : ('back' as const),
          })),
        },
        battle: {
          ...kilnT2.battle!,
          enemies: kilnT2.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: e.maxHp, shield: 4 } : e,
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(kilnT3ZeroShield.battle!.bossState!.charge?.remainingTurns).toBe(1);
    expect(kilnT3ZeroShield.battle!.enemies[0]!.shield).toBe(0);
    assertSaveAndLoadAccepted(
      kilnT3ZeroShield,
      'f3_kiln P1 (non-shield_break) rem=1 genuine shield=0',
    );

    // Real f5_warden_brazier Phase 3 (shield_break IS in P3 interruptKinds!) with rem=1 from seed=211
    const ck = prepareFloor3BossCheckpoint(211, 'f5_warden_brazier');
    let f5Walk = step(ck.preBossState, { type: 'move', dir: ck.entryDir }, CONTENT_PACK);
    const f5Mirror = new BattleUiMirror();
    let f5P3Rem1: RunState | null = null;
    for (let t = 0; t < 20 && f5Walk.phase === 'battle'; t += 1) {
      f5Walk = step(f5Walk, decideBossBattleAction(f5Walk, f5Mirror).simInput, CONTENT_PACK);
      if (
        f5Walk.phase === 'battle' &&
        f5Walk.battle?.bossState?.phase === 3 &&
        f5Walk.battle.bossState.charge?.remainingTurns === 1
      ) {
        f5P3Rem1 = f5Walk;
        break;
      }
    }
    expect(f5P3Rem1).not.toBeNull();
    assertSaveAndLoadAccepted(f5P3Rem1!, 'f5_warden_brazier P3 rem=1 genuine intact shield');

    const f5P3ZeroShield: RunState = {
      ...f5P3Rem1!,
      battle: {
        ...f5P3Rem1!.battle!,
        enemies: f5P3Rem1!.battle!.enemies.map((e, idx) => (idx === 0 ? { ...e, shield: 0 } : e)),
      },
    };
    assertSaveAndLoadRejected(f5P3ZeroShield, 'f5_warden_brazier P3 rem=1 shield=0 tamper');
  });

  it('Vector B: locks battle boss_charge_started strictly to validatedBossState.phase and active charge state (rejects lower-phase forgery and stale rem=1)', () => {
    // 1. f3_abyss Phase 2 fresh charge (rem=2)
    const abyssStart = enterBossDirect(20001, 3, 'corrode_abyss', [
      'seal_jade',
      'echo_eave',
      'corrode_moss',
    ]);
    const abyssP2Entry = step(
      {
        ...abyssStart,
        party: {
          ...abyssStart.party,
          members: abyssStart.party.members.map((m) => ({ ...m, hp: 300, maxHp: 300, def: 40 })),
        },
        battle: {
          ...abyssStart.battle!,
          enemies: abyssStart.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: 30, shield: 0 } : e,
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    let abyssP2Fresh = abyssP2Entry;
    for (let i = 0; i < 4 && abyssP2Fresh.battle!.bossState!.charge === null; i += 1) {
      abyssP2Fresh = step(
        abyssP2Fresh,
        { type: 'switch_active', memberIndex: abyssP2Fresh.party.activeIndex === 0 ? 1 : 0 },
        CONTENT_PACK,
      );
    }
    expect(abyssP2Fresh.battle!.bossState!.phase).toBe(2);
    expect(abyssP2Fresh.battle!.bossState!.charge?.remainingTurns).toBe(2);
    expect(abyssP2Fresh.lastEvents.some((ev) => ev.type === 'boss_charge_started')).toBe(true);
    assertSaveAndLoadAccepted(abyssP2Fresh, 'f3_abyss P2 genuine fresh boss_charge_started');

    // Exploit B1: Forge Phase-1 boss_charge_started (interruptKinds: ['shield_break']) in a Phase-2 f3_abyss battle save!
    const abyssUid = abyssP2Fresh.battle!.bossState!.bossUid;
    const forgedAbyssP1ChargeEv: BossSimEvent = {
      type: 'boss_charge_started',
      bossUid: abyssUid,
      ultimateId: 'abyss_deluge',
      element: 'water',
      remainingTurns: 2,
      shieldGained: 10,
      interruptKinds: ['shield_break'],
    };
    const abyssForgedP1Ev: RunState = {
      ...abyssP2Fresh,
      lastEvents: abyssP2Fresh.lastEvents.map((ev) =>
        ev.type === 'boss_charge_started' ? forgedAbyssP1ChargeEv : ev,
      ),
    };
    assertSaveAndLoadRejected(abyssForgedP1Ev, 'f3_abyss P2 with forged P1 boss_charge_started');

    // Exploit B3: Forge current-phase boss_charge_started on a Turn where charge.remainingTurns === 1!
    const abyssP2Ticked = step(
      abyssP2Fresh,
      { type: 'switch_active', memberIndex: abyssP2Fresh.party.activeIndex === 0 ? 1 : 0 },
      CONTENT_PACK,
    );
    expect(abyssP2Ticked.battle!.bossState!.charge?.remainingTurns).toBe(1);
    const abyssStaleChargeStart: RunState = {
      ...abyssP2Ticked,
      lastEvents: [
        ...abyssP2Ticked.lastEvents,
        {
          type: 'boss_charge_started',
          bossUid: abyssUid,
          ultimateId: 'abyss_deluge',
          element: 'water',
          remainingTurns: 2,
          shieldGained: 0,
          interruptKinds: ['shield_break', 'counter_element', 'charge_lock'],
        } satisfies BossSimEvent,
      ],
    };
    assertSaveAndLoadRejected(
      abyssStaleChargeStart,
      'f3_abyss P2 rem=1 with forged boss_charge_started',
    );

    // 2. f5_warden_brazier Phase 3 fresh charge (rem=2, element: 'earth')
    const f5Start = enterBossDirect(20001, 5, 'ember_brazier', [
      'seal_vermilion',
      'echo_well',
      'corrode_thorn',
    ]);
    const f5T2 = step(f5Start, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const f5P2 = step(
      {
        ...f5T2,
        party: {
          ...f5T2.party,
          activeIndex: 0,
          members: f5T2.party.members.map((m, idx) => ({
            ...m,
            row: idx === 0 ? ('front' as const) : ('back' as const),
            hp: 400,
            maxHp: 400,
            atk: idx === 0 ? 500 : m.atk,
            def: 40,
          })),
        },
        battle: {
          ...f5T2.battle!,
          enemies: f5T2.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: 60, shield: 0 } : { ...e, hp: 0, shield: 0 },
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    // Interrupt P2 so P3 starts a fresh charge cleanly
    const f5P2Int = step(
      {
        ...f5P2,
        party: {
          ...f5P2.party,
          activeIndex: 1,
          members: f5P2.party.members.map((m, idx) => ({
            ...m,
            row: idx === 1 ? ('front' as const) : ('back' as const),
            atk: 5,
          })),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(f5P2Int.battle!.bossState!.charge).toBeNull();
    const f5P3Entry = step(
      {
        ...f5P2Int,
        party: {
          ...f5P2Int.party,
          activeIndex: 0,
          members: f5P2Int.party.members.map((m, idx) => ({
            ...m,
            row: idx === 0 ? ('front' as const) : ('back' as const),
            atk: 500,
          })),
        },
        battle: {
          ...f5P2Int.battle!,
          enemies: f5P2Int.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: 35, shield: 0 } : { ...e, hp: 0, shield: 0 },
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(f5P3Entry.battle!.bossState!.phase).toBe(3);
    let f5P3Fresh = f5P3Entry;
    for (let i = 0; i < 4 && f5P3Fresh.battle!.bossState!.charge === null; i += 1) {
      f5P3Fresh = step(
        f5P3Fresh,
        { type: 'switch_active', memberIndex: f5P3Fresh.party.activeIndex === 0 ? 1 : 0 },
        CONTENT_PACK,
      );
    }
    expect(f5P3Fresh.battle!.bossState!.phase).toBe(3);
    expect(f5P3Fresh.battle!.bossState!.charge?.remainingTurns).toBe(2);
    expect(f5P3Fresh.battle!.bossState!.charge?.element).toBe('earth');
    assertSaveAndLoadAccepted(f5P3Fresh, 'f5_warden_brazier P3 genuine fresh boss_charge_started');

    const f5Uid = f5P3Fresh.battle!.bossState!.bossUid;
    // Exploit B2a: Forge Phase-1 Metal boss_charge_started in Phase-3 Earth save
    const forgedF5P1Ev: BossSimEvent = {
      type: 'boss_charge_started',
      bossUid: f5Uid,
      ultimateId: 'brazier_cataclysm',
      element: 'metal',
      remainingTurns: 2,
      shieldGained: 20,
      interruptKinds: ['shield_break', 'counter_element', 'charge_lock'],
    };
    const f5ForgedP1: RunState = {
      ...f5P3Fresh,
      lastEvents: f5P3Fresh.lastEvents.map((ev) =>
        ev.type === 'boss_charge_started' ? forgedF5P1Ev : ev,
      ),
    };
    assertSaveAndLoadRejected(f5ForgedP1, 'f5_warden_brazier P3 with forged P1 boss_charge_started');

    // Exploit B2b: Forge Phase-2 Fire boss_charge_started in Phase-3 Earth save
    const forgedF5P2Ev: BossSimEvent = {
      type: 'boss_charge_started',
      bossUid: f5Uid,
      ultimateId: 'brazier_cataclysm',
      element: 'fire',
      remainingTurns: 2,
      shieldGained: 10,
      interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
    };
    const f5ForgedP2: RunState = {
      ...f5P3Fresh,
      lastEvents: f5P3Fresh.lastEvents.map((ev) =>
        ev.type === 'boss_charge_started' ? forgedF5P2Ev : ev,
      ),
    };
    assertSaveAndLoadRejected(f5ForgedP2, 'f5_warden_brazier P3 with forged P2 boss_charge_started');
  });
});

describe('Audit R9 — Defect #3 [P1 · Class 1]: f3_abyss 0-Relic LKJ Anti-Cheese, f5_warden_brazier P3 Ember Quench & Escort Shield Collapse', () => {
  it('3.1: shuts down 0-relic [L->K->J] spam with [seal_vermilion, corrode_rust, seal_edict] on f3_abyss to 0/20 (relicSynergyMode false & true) while keeping P1 untouched', () => {
    const spec = getBossArchetypeSpec('f3_abyss')!;
    expect(spec.phaseCharges[1]!.chargeShieldGain).toBe(46);
    expect(spec.phaseCharges[1]!.interruptKinds).toEqual(['shield_break']);

    for (const relicSynergyMode of [false, true]) {
      let wins = 0;
      for (let seed = 20001; seed <= 20020; seed += 1) {
        let s = enterBossDirect(
          seed,
          3,
          'corrode_abyss',
          ['seal_vermilion', 'corrode_rust', 'seal_edict'],
          [],
          relicSynergyMode,
        );
        for (let t = 0; t < 40 && s.phase === 'battle'; t += 1) {
          const active = s.party.members[s.party.activeIndex];
          if (active === undefined || active.hp <= 0) {
            const nextIdx = s.party.members.findIndex((m) => m.hp > 0);
            if (nextIdx < 0) break;
            s = step(s, { type: 'switch_active', memberIndex: nextIdx }, CONTENT_PACK);
            continue;
          }
          const actives = active.skillIds.flatMap((id, idx) =>
            (SKILL_BY_ID.get(id)?.trigger ?? 'active') === 'active' ? [idx] : [],
          );
          let advanced: RunState | null = null;
          for (const k of [...actives].reverse()) {
            const cand = step(s, { type: 'use_skill', skillIndex: k }, CONTENT_PACK);
            if (!cand.lastEvents.some((ev) => ev.type === 'action_ignored')) {
              advanced = cand;
              break;
            }
          }
          s = advanced ?? step(s, { type: 'use_skill', skillIndex: actives[0] ?? 0 }, CONTENT_PACK);
        }
        if (s.phase === 'explore') {
          wins += 1;
        }
      }
      expect(
        wins,
        `f3_abyss 0-relic LKJ [seal_vermilion, corrode_rust, seal_edict] (synergy=${String(relicSynergyMode)}) must win 0/20`,
      ).toBe(0);
    }
  });

  it('3.2: caps f5_warden_brazier Phase 3 runaway ember stacking via maxSelfEmber: 7 (transition & EOT) so Wood counter corrode_thorn survives ember_molten on seed=211', () => {
    // Unit verification of maxSelfEmber: 7 cap on P2 -> P3 transition & EOT turn-end
    const f5Entry = CONTENT_PACK.encounters.find(
      (enc) => enc.encounterId === 'enc_f5_elite_warden_brazier',
    )!;
    const rawBoss = createEnemyCreatureFromSlot(
      f5Entry.enemySlots![0] as FloorEncounterEnemySlot,
      5,
      0x40000001,
      CONTENT_PACK,
    );
    const escort = createEnemyCreatureFromSlot(
      f5Entry.enemySlots![1] as FloorEncounterEnemySlot,
      5,
      0x40000002,
      CONTENT_PACK,
    );
    const p2BossState = {
      ...createInitialBossBattleState(5, 'enc_f5_elite_warden_brazier', rawBoss)!,
      phase: 2 as const,
      summonCount: 1,
    };
    const blazedBoss = addStatusStacks(
      { ...rawBoss, element: 'fire', hp: 22, shield: 10, def: 17, spd: 15 },
      STATUS_EMBER,
      8,
    ).updatedUnit;
    const p3FromBlazed = applyBossPhaseTransitionIfNeeded({
      bossState: deepFreeze(p2BossState),
      enemies: deepFreeze([blazedBoss, escort]),
      floor: 5,
      content: CONTENT_PACK,
      nextUidSeed: () => 0x12345678,
    });
    expect(p3FromBlazed.transitioned).toBe(true);
    expect(p3FromBlazed.bossState.phase).toBe(3);
    expect(p3FromBlazed.enemies[0]!.element).toBe('earth');
    expect(getStatusStacks(p3FromBlazed.enemies[0]!, STATUS_EMBER)).toBe(7);

    // Turn-end advanceBossTurnEnd also enforces Phase 3 maxSelfEmber: 7 (preventing 7->10->12 runaway spiral)
    const overheatedP3 = addStatusStacks(p3FromBlazed.enemies[0]!, STATUS_EMBER, 5).updatedUnit;
    expect(getStatusStacks(overheatedP3, STATUS_EMBER)).toBe(12);
    const eotCapped = advanceBossTurnEnd({
      bossState: deepFreeze(p3FromBlazed.bossState),
      enemies: deepFreeze([overheatedP3, escort]),
      battleTurn: 8,
    });
    expect(getStatusStacks(eotCapped.enemies[0]!, STATUS_EMBER)).toBe(7);

    // Real f5_warden_brazier seed=211 E2E trace: P3 caps ember at <= 7 & corrode_thorn survives ember_molten!
    const ck = prepareFloor3BossCheckpoint(211, 'f5_warden_brazier');
    let s = step(ck.preBossState, { type: 'move', dir: ck.entryDir }, CONTENT_PACK);
    const mirror = new BattleUiMirror();
    let sawP3 = false;
    let maxP3Ember = 0;
    let thornSurvivedMolten = true;
    for (let t = 0; t < 25 && s.phase === 'battle'; t += 1) {
      const thornBefore = s.party.members.find((m) => m.speciesId === 'corrode_thorn');
      s = step(s, decideBossBattleAction(s, mirror).simInput, CONTENT_PACK);
      if (s.phase === 'battle' && s.battle !== null && s.battle.bossState?.phase === 3) {
        sawP3 = true;
        maxP3Ember = Math.max(maxP3Ember, getStatusStacks(s.battle.enemies[0]!, STATUS_EMBER));
      }
      const moltenOnThorn =
        thornBefore !== undefined &&
        s.lastEvents.some(
          (ev) =>
            ev.type === 'attack_resolved' &&
            ev.skillId === 'ember_molten' &&
            ev.targetUid === thornBefore.uid,
        );
      if (moltenOnThorn) {
        const thornAfter = s.party.members.find((m) => m.speciesId === 'corrode_thorn');
        if (thornAfter === undefined || thornAfter.hp <= 0) {
          thornSurvivedMolten = false;
        }
      }
    }
    expect(sawP3).toBe(true);
    expect(maxP3Ember).toBeLessThanOrEqual(7);
    expect(thornSurvivedMolten).toBe(true);
    expect(s.phase).toBe('explore');
  });

  it('3.3: collapses surviving escort shields to 0 and applies vulnerable >= 2 at turn end once the boss is defeated (events: [])', () => {
    // Unit verification of advanceBossTurnEnd boss-defeated escort shield collapse
    const f5Entry = CONTENT_PACK.encounters.find(
      (enc) => enc.encounterId === 'enc_f5_elite_warden_brazier',
    )!;
    const rawBoss = createEnemyCreatureFromSlot(
      f5Entry.enemySlots![0] as FloorEncounterEnemySlot,
      5,
      0x40000001,
      CONTENT_PACK,
    );
    const rawEscort = createEnemyCreatureFromSlot(
      f5Entry.enemySlots![1] as FloorEncounterEnemySlot,
      5,
      0x40000002,
      CONTENT_PACK,
    );
    const bossState = createInitialBossBattleState(5, 'enc_f5_elite_warden_brazier', rawBoss)!;

    const deadBoss: CreatureInstance = { ...rawBoss, hp: 0, shield: 0 };
    const shieldedEscort: CreatureInstance = { ...rawEscort, hp: 38, shield: 96 };
    const highVulnEscort: CreatureInstance = addStatusStacks(
      { ...rawEscort, uid: 'enemy_high_vuln', hp: 20, shield: 12 },
      STATUS_VULNERABLE,
      4,
    ).updatedUnit;
    const deadEscort: CreatureInstance = {
      ...rawEscort,
      uid: 'enemy_dead_escort',
      hp: 0,
      shield: 15,
    };

    const res = advanceBossTurnEnd({
      bossState: deepFreeze(bossState),
      enemies: deepFreeze([deadBoss, shieldedEscort, highVulnEscort, deadEscort]),
      battleTurn: 11,
    });
    expect(res.events).toEqual([]);
    expect(res.enemies[1]!.shield).toBe(0);
    expect(getStatusStacks(res.enemies[1]!, STATUS_VULNERABLE)).toBe(2);
    expect(res.enemies[2]!.shield).toBe(0);
    expect(getStatusStacks(res.enemies[2]!, STATUS_VULNERABLE)).toBe(4); // preserves higher vulnerable
    expect(res.enemies[3]!.shield).toBe(15); // dead escort untouched

    // Living boss must NOT collapse escort shields
    const aliveRes = advanceBossTurnEnd({
      bossState: deepFreeze(bossState),
      enemies: deepFreeze([{ ...rawBoss, hp: 20 }, shieldedEscort]),
      battleTurn: 2,
    });
    expect(aliveRes.enemies[1]!.shield).toBe(96);
    expect(getStatusStacks(aliveRes.enemies[1]!, STATUS_VULNERABLE)).toBe(0);

    // Real f5_warden_brazier seed=211 E2E: escort seal_edict shield collapses to 0 + vulnerable >= 2 right when boss dies, and remains save-valid!
    const ck = prepareFloor3BossCheckpoint(211, 'f5_warden_brazier');
    let s = step(ck.preBossState, { type: 'move', dir: ck.entryDir }, CONTENT_PACK);
    const mirror = new BattleUiMirror();
    let sawCollapsedEscort = false;
    let cleanupTurnsAfterBossDeath = 0;
    let bossDied = false;
    for (let t = 0; t < 25 && s.phase === 'battle'; t += 1) {
      s = step(s, decideBossBattleAction(s, mirror).simInput, CONTENT_PACK);
      if (s.phase === 'battle' && s.battle !== null) {
        const b = s.battle.enemies[0]!;
        const livingEscorts = s.battle.enemies.slice(1).filter((e) => e.hp > 0);
        if (b.hp <= 0 && livingEscorts.length > 0) {
          if (!bossDied) {
            bossDied = true;
            for (const esc of livingEscorts) {
              expect(esc.shield).toBe(0);
              expect(getStatusStacks(esc, STATUS_VULNERABLE)).toBeGreaterThanOrEqual(2);
            }
            assertSaveAndLoadAccepted(s, 'f5_warden_brazier post-boss-death collapsed escort save');
            sawCollapsedEscort = true;
          } else {
            cleanupTurnsAfterBossDeath += 1;
          }
        }
      }
    }
    expect(s.phase).toBe('explore');
    if (sawCollapsedEscort) {
      expect(cleanupTurnsAfterBossDeath).toBeLessThanOrEqual(1);
    }
  });
});
