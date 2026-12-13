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
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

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

    // Real f5_warden_brazier Phase 3 (shield_break IS in P3 interruptKinds!) with rem=1 from auto-selected F5 checkpoint
    const ck = prepareFloor3BossCheckpoint(null, 'f5_warden_brazier');
    let f5Walk = step(ck.preBossState, { type: 'move', dir: ck.entryDir }, CONTENT_PACK);
    const f5Mirror = new BattleUiMirror();
    let f5P3Rem1: RunState | null = null;
    for (let t = 0; t < 20 && f5Walk.phase === 'battle'; t += 1) {
      // Decouple from CONTENT_PACK encounter-pool RNG: if P3 charge opens at rem=2 and a bench ally is alive,
      // wait 1 turn via switch_active so we deterministically sample a genuine P3 rem=1 state before interrupt!
      const bsNow = f5Walk.battle?.bossState;
      let action = decideBossBattleAction(f5Walk, f5Mirror).simInput;
      if (bsNow?.phase === 3 && (bsNow.charge === null || bsNow.charge.remainingTurns === 2)) {
        const benchIdx = f5Walk.party.members.findIndex(
          (m, idx) => idx !== f5Walk.party.activeIndex && m.hp > 0,
        );
        if (benchIdx >= 0) {
          action = { type: 'switch_active', memberIndex: benchIdx };
        }
      }
      f5Walk = step(f5Walk, action, CONTENT_PACK);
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
  }, 20_000);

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

  it('3.2: aligns f5_warden_brazier Phase 3 skills to Earth/Fire (dropping Metal ember_molten) & caps ember via maxSelfEmber: 5 so Wood counter corrode_thorn survives P3 cleanly', () => {
    // Unit verification of Phase 3 phaseSkillIds swap + maxSelfEmber: 5 cap on P2 -> P3 transition & EOT turn-end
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
    expect(p3FromBlazed.enemies[0]!.skillIds).toEqual([
      'ember_mound_pack',
      'ember_smoke',
      'ember_stoke',
    ]);
    expect(p3FromBlazed.enemies[0]!.skillIds).not.toContain('ember_molten');
    expect(getStatusStacks(p3FromBlazed.enemies[0]!, STATUS_EMBER)).toBe(5);

    // Turn-end advanceBossTurnEnd also enforces Phase 3 maxSelfEmber: 5 (preventing runaway ember spiral)
    const overheatedP3 = addStatusStacks(p3FromBlazed.enemies[0]!, STATUS_EMBER, 5).updatedUnit;
    expect(getStatusStacks(overheatedP3, STATUS_EMBER)).toBe(10);
    const eotCapped = advanceBossTurnEnd({
      bossState: deepFreeze(p3FromBlazed.bossState),
      enemies: deepFreeze([overheatedP3, escort]),
      battleTurn: 8,
    });
    expect(getStatusStacks(eotCapped.enemies[0]!, STATUS_EMBER)).toBe(5);

    // Real f5_warden_brazier F5 E2E trace: P3 swaps out Metal ember_molten, caps ember <= 5, and Wood counter corrode_thorn survives ALL of Phase 3!
    const ck = prepareFloor3BossCheckpoint(null, 'f5_warden_brazier');
    let s = step(ck.preBossState, { type: 'move', dir: ck.entryDir }, CONTENT_PACK);
    const mirror = new BattleUiMirror();
    let sawP3 = false;
    let firstP3State: RunState | null = null;
    let sawMoltenInP3 = false;
    let maxP3Ember = 0;
    let maxHitOnThornInP3 = 0;
    let thornDiedInP3 = false;
    for (let t = 0; t < 25 && s.phase === 'battle'; t += 1) {
      const inP3Before = s.battle?.bossState?.phase === 3;
      const thornBefore = s.party.members.find((m) => m.speciesId === 'corrode_thorn');
      s = step(s, decideBossBattleAction(s, mirror).simInput, CONTENT_PACK);
      const inP3After = s.phase === 'battle' && s.battle?.bossState?.phase === 3;
      if (inP3After && s.battle !== null) {
        sawP3 = true;
        if (s.battle.enemies[0]!.hp > 0) {
          if (firstP3State === null) {
            firstP3State = s;
          }
          expect(s.battle.enemies[0]!.skillIds).toEqual([
            'ember_mound_pack',
            'ember_smoke',
            'ember_stoke',
          ]);
          maxP3Ember = Math.max(maxP3Ember, getStatusStacks(s.battle.enemies[0]!, STATUS_EMBER));
        }
      }
      if (inP3Before && thornBefore !== undefined) {
        for (const ev of s.lastEvents) {
          if (ev.type === 'attack_resolved' && ev.targetUid === thornBefore.uid) {
            if (ev.skillId === 'ember_molten') {
              sawMoltenInP3 = true;
            }
            maxHitOnThornInP3 = Math.max(maxHitOnThornInP3, ev.damage);
          }
        }
        const thornAfter = s.party.members.find((m) => m.speciesId === 'corrode_thorn');
        if (thornAfter === undefined || thornAfter.hp <= 0) {
          thornDiedInP3 = true;
        }
      }
    }
    expect(sawP3).toBe(true);
    expect(firstP3State).not.toBeNull();
    assertSaveAndLoadAccepted(firstP3State!, 'f5_warden_brazier P3 genuine aligned save');
    // Save-tamper guards for P3 phaseSkillIds & maxSelfEmber:
    const tamperedP3Skills: RunState = {
      ...firstP3State!,
      battle: {
        ...firstP3State!.battle!,
        enemies: firstP3State!.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, skillIds: ['ember_kindle', 'ember_molten', 'ember_stoke'] } : e,
        ),
      },
    };
    assertSaveAndLoadRejected(tamperedP3Skills, 'f5_warden_brazier P3 tampered skillIds');
    const tamperedP3Ember: RunState = {
      ...firstP3State!,
      battle: {
        ...firstP3State!.battle!,
        enemies: firstP3State!.battle!.enemies.map((e, idx) =>
          idx === 0 ? addStatusStacks(e, STATUS_EMBER, 6).updatedUnit : e,
        ),
      },
    };
    assertSaveAndLoadRejected(tamperedP3Ember, 'f5_warden_brazier P3 tampered ember > 5');
    expect(sawMoltenInP3).toBe(false);
    expect(maxP3Ember).toBeLessThanOrEqual(5);
    expect(maxHitOnThornInP3).toBeLessThanOrEqual(40);
    expect(thornDiedInP3).toBe(false);
    expect(s.phase).toBe('explore');
  }, 20_000);

  it('3.3: collapses surviving escort shields to 0 and applies vulnerable >= 2 at turn end once the boss is defeated with shield_broken & status_applied events', () => {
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
    expect(res.events).toEqual([
      { type: 'shield_broken', targetUid: shieldedEscort.uid },
      {
        type: 'status_applied',
        targetUid: shieldedEscort.uid,
        statusId: STATUS_VULNERABLE,
        stacks: 2,
      },
      { type: 'shield_broken', targetUid: highVulnEscort.uid },
    ]);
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

    // Real f5_warden_brazier F5 E2E: escort seal_edict shield collapses to 0 + vulnerable >= 2 right when boss dies, and remains save-valid!
    const ck = prepareFloor3BossCheckpoint(null, 'f5_warden_brazier');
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
            for (const esc of livingEscorts) {
              expect(esc.shield).toBe(0);
              expect(getStatusStacks(esc, STATUS_VULNERABLE)).toBeGreaterThanOrEqual(2);
            }
            cleanupTurnsAfterBossDeath += 1;
          }
        }
      }
    }
    expect(s.phase).toBe('explore');
    if (sawCollapsedEscort) {
      expect(cleanupTurnsAfterBossDeath).toBeLessThanOrEqual(2);
    }
  }, 20_000);
});

describe('Audit R9b — Verifier ca26de26 NEW #1 & #2: Switch-Forecast P3 Parity & Post-Victory boss_charge_started Rejection', () => {
  it('NEW #1 [P1 · Class 2/3/5]: liveAdapter switchForecast mirrors f5_warden_brazier P3 phaseSkillIds swap & maxSelfEmber: 5 (no false 危·致死 on Wood counter echo_bamboo) and f3_abyss P2 backlash/defDelta', () => {
    // Build an authentic combat.ts-generated Turn-start state where f5_warden_brazier P2 telegraphs `ember_molten`
    // (charge=2, ember=5, hp=24, shield=0, charge=null) and bench Wood counter echo_bamboo (55 HP) triggers P2->P3 on_enter!
    const f5Base = enterBossDirect(20001, 5, 'ember_brazier', [
      'seal_vermilion',
      'echo_bamboo',
      'echo_well',
    ]);
    const boss0 = f5Base.battle!.enemies[0]!;
    const p2PreTurn = addStatusStacks(
      {
        ...boss0,
        hp: 23,
        shield: 0,
        element: 'fire' as const,
        def: boss0.def + 10,
        spd: boss0.spd + 7,
        charge: 1,
        skillIds: ['ember_kindle', 'ember_molten', 'ember_stoke'],
        statuses: [],
      },
      STATUS_EMBER,
      2,
    ).updatedUnit;
    const preTurnSetup: RunState = {
      ...f5Base,
      party: {
        ...f5Base.party,
        activeIndex: 2,
        members: f5Base.party.members.map((m, idx) =>
          idx === 0
            ? { ...m, row: 'back' as const, hp: 180, maxHp: 180, shield: 0, def: 12, spd: 99 }
            : idx === 1
              ? { ...m, row: 'back' as const, hp: 55, maxHp: 85, shield: 0, atk: 55, def: 12, spd: 12 }
              : { ...m, row: 'front' as const, hp: 180, maxHp: 180, shield: 0, def: 12, spd: 99 },
        ),
      },
      battle: {
        ...f5Base.battle!,
        turn: 3,
        bossState: {
          ...f5Base.battle!.bossState!,
          phase: 2,
          charge: null,
          turnsSinceCharge: 0,
          summonCount: 1,
        },
        enemies: [p2PreTurn, { ...f5Base.battle!.enemies[1]!, hp: 0, shield: 0 }],
      },
    };
    // Switch 2->0 advances Turn 3->4: boss casts ember_kindle (+5 HP -> 28, +1 charge -> 2, +2 ember +1 stoke -> 5),
    // turnsSinceCharge becomes 1 (< 2), and combat.ts telegraphs authentic `ember_molten` for Turn 4 with ZERO post-turn mutation!
    const targetSwitchState = step(preTurnSetup, { type: 'switch_active', memberIndex: 0 }, CONTENT_PACK);
    expect(
      targetSwitchState.battle!.enemyIntents.some(
        (i) => i.actorUid === boss0.uid && i.skillId === 'ember_molten',
      ),
    ).toBe(true);

    const realStep = step(targetSwitchState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(realStep.phase).toBe('battle');
    expect(realStep.battle!.bossState!.phase).toBe(3);
    expect(realStep.battle!.enemies[0]!.skillIds).toEqual([
      'ember_mound_pack',
      'ember_smoke',
      'ember_stoke',
    ]);
    const realBambooAfter = realStep.party.members[1]!;
    const realDmg = 55 - realBambooAfter.hp;
    expect(realBambooAfter.hp).toBeGreaterThan(0);

    const vm = projectRunStateToViewModel(targetSwitchState, { content: CONTENT_PACK });
    const forecast = vm.party[1]?.switchForecast;
    expect(forecast).toBeDefined();
    expect(forecast!.estimatedIncomingDamage).toBe(realDmg);
    expect(forecast!.lethalRisk).toBe(false);
    expect(forecast!.badgeLabel).not.toContain('致死');
  });

  it('NEW #2 [P2 · Class 5]: storage.ts rejects valid-hash forged boss_charge_started in post-victory explore / victory saves', () => {
    const ck = prepareFloor3BossCheckpoint(null, 'f5_warden_brazier');
    let s = step(ck.preBossState, { type: 'move', dir: ck.entryDir }, CONTENT_PACK);
    const mirror = new BattleUiMirror();
    for (let t = 0; t < 25 && s.phase === 'battle'; t += 1) {
      s = step(s, decideBossBattleAction(s, mirror).simInput, CONTENT_PACK);
    }
    expect(s.phase).toBe('explore');
    const defEv = s.lastEvents.find((ev) => ev.type === 'boss_defeated');
    expect(defEv).toBeDefined();
    assertSaveAndLoadAccepted(s, 'legitimate post-victory explore save');

    const forgedPostVictoryChargeStart: RunState = {
      ...s,
      lastEvents: [
        ...s.lastEvents,
        {
          type: 'boss_charge_started',
          bossUid: defEv!.type === 'boss_defeated' ? defEv!.bossUid : 'enemy_boss',
          ultimateId: 'brazier_cataclysm',
          element: 'earth',
          remainingTurns: 2,
          shieldGained: 10,
          interruptKinds: ['counter_element', 'shield_break', 'charge_lock'],
        } satisfies BossSimEvent,
      ],
    };
    assertSaveAndLoadRejected(
      forgedPostVictoryChargeStart,
      'post-victory explore save with forged boss_charge_started',
    );
  }, 20_000);
});
