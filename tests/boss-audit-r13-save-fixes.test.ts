import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { buildEnemyIntents, computePactFactors } from '../src/sim/battle/combat';
import { BOSS_ARCHETYPE_REGISTRY } from '../src/sim/boss/registry';
import {
  createRun,
  stateHash,
  step,
  type Direction,
  type EncounterNode,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import { prepareFloor3BossCheckpoint } from '../tools/playtest/boss-capture';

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

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function writeHashValidSave(storage: StorageLike, state: RunState): void {
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796200000000,
      stateHash: stateHash(state),
      state,
    }),
  );
}

function assertRoundTripAccepted(state: RunState, label: string): void {
  const mem = new MemoryStorage();
  const saveRes = saveRunState(state, mem);
  expect(saveRes.ok, `${label}: saveRunState should succeed`).toBe(true);
  const loadRes = loadRunSave(mem);
  expect(loadRes.status, `${label}: loadRunSave should be ok`).toBe('ok');
}

function assertTamperedSaveRejected(state: RunState, label: string): void {
  const mem = new MemoryStorage();
  writeHashValidSave(mem, state);
  expect(loadRunSave(mem).status, `${label}: tampered save must be corrupted`).toBe('corrupted');
}

function withConsistentBattleMeta(state: RunState): RunState {
  if (state.battle === null) return state;
  const enemies = state.battle.enemies;
  const pactTarget = enemies.find((e) => e.hp > 0) ?? enemies[0];
  const nextBattle = {
    ...state.battle,
    enemyIntents: buildEnemyIntents(
      enemies,
      state.party.members[state.party.activeIndex],
      state.battle.turn,
      CONTENT_PACK,
      state.battle.skillCooldowns,
      3,
      state.party.members,
      state.party.activeIndex,
      state.battle.bossState,
    ),
    ...(pactTarget !== undefined
      ? {
          pactTargetUid: pactTarget.uid,
          pactFactors: computePactFactors(
            pactTarget,
            state.party,
            state.floorHostility,
            state.battle.isBoss,
            state.battle.enemyShieldBroken,
            enemies.length,
            CONTENT_PACK,
            state.battle.enemyAdvantageHits,
            0,
            state.relics.map((r) => r.id),
            {},
            state.battle.bossState !== undefined &&
              state.battle.bossState.bossUid === pactTarget.uid &&
              state.battle.bossState.phase < state.battle.bossState.maxPhases,
          ),
        }
      : {}),
  };
  return { ...state, battle: nextBattle };
}

function enterBoss(
  seed: number,
  floor: 3 | 5,
  speciesId: string,
  party: readonly string[],
  relics: readonly string[] = [],
  relicSynergyMode = false,
  mutateBeforeEntry?: (st: RunState) => RunState,
): RunState {
  let state = createRun(seed, {
    starterParty: party.map((id) => ({ speciesId: id })),
    startingRelicIds: relics,
    content: CONTENT_PACK,
    maxFloors: 5,
    ...(relicSynergyMode ? { relicSynergyMode: true } : {}),
  });
  for (let f = 1; f < floor; f += 1) {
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
  if (mutateBeforeEntry !== undefined) {
    state = mutateBeforeEntry(state);
  }
  const rawBoss = state.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
  if (rawBoss === undefined) {
    throw new Error(`No boss encounter on F${String(floor)} seed=${String(seed)}`);
  }
  const bossNode: EncounterNode = { ...rawBoss, speciesId };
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
        dungeon: { ...state.dungeon, playerPos: { x: px, y: py }, encounters, shrines },
      },
      { type: 'move', dir: d.dir },
      CONTENT_PACK,
    );
    if (entered.phase === 'battle' && entered.battle !== null) {
      return entered;
    }
  }
  throw new Error(`Could not enter F${String(floor)} ${speciesId}`);
}

/**
 * Produces a 100% legitimate `f5_abyss_fume` Turn-1 -> Turn-2 Phase-2 state where
 * Turn 1 action pushes the boss into Phase 2 without reaching Phase 3, leaving
 * `battle.turn === 2, bossState.phase === 2, bossState.charge === null, bossState.turnsSinceCharge === 1`.
 */
function buildLegitF5AbyssFumeTurn2Phase2(): RunState {
  const entered = enterBoss(
    20001,
    5,
    'corrode_fume',
    ['echo_well', 'echo_chime', 'corrode_mercury'],
    [],
    false,
    (st) => ({
      ...st,
      party: {
        ...st.party,
        members: st.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: 220, maxHp: 220, atk: 85, def: 30, spd: 30 } : { ...m, hp: 220, maxHp: 220, def: 30 },
        ),
      },
    }),
  );
  expect(entered.battle?.turn).toBe(1);
  expect(entered.battle?.bossState?.archetypeId).toBe('f5_abyss_fume');
  expect(entered.battle?.bossState?.phase).toBe(1);

  const afterT1 = step(entered, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
  expect(afterT1.phase).toBe('battle');
  expect(afterT1.battle?.turn).toBe(2);
  expect(afterT1.battle?.bossState?.archetypeId).toBe('f5_abyss_fume');
  expect(afterT1.battle?.bossState?.phase).toBe(2);
  expect(afterT1.battle?.bossState?.charge).toBeNull();
  expect(afterT1.battle?.bossState?.turnsSinceCharge).toBe(1);
  return afterT1;
}

/**
 * Reaches a genuine `f3_fume` battle state where boss has `weakness === 5` and is actively charging.
 */
function buildCappedWeaknessF3Fume(
  party: readonly string[],
  options?: { readonly wantBreakWeakRelic?: boolean; readonly activeIdxAtCap?: number },
): RunState {
  let start: RunState;
  if (options?.wantBreakWeakRelic === true) {
    const breakWeakRelicIds = new Set(
      CONTENT_PACK.relics
        .filter((r) =>
          r.effects.some(
            (eff) =>
              eff.hook === 'on_break' &&
              eff.op.op === 'apply_weakness' &&
              eff.op.target === 'enemy' &&
              eff.op.stacks > 0,
          ),
        )
        .map((r) => r.id),
    );
    let claimedState: RunState | null = null;
    for (let s = 1; s <= 500; s += 1) {
      const init = createRun(s, {
        starterParty: party.map((speciesId) => ({ speciesId })),
        content: CONTENT_PACK,
        maxFloors: 5,
      });
      const f1Shrine = init.dungeon.shrines[0];
      if (f1Shrine === undefined) continue;
      const claimed = step(
        { ...init, dungeon: { ...init.dungeon, playerPos: f1Shrine.pos } },
        { type: 'interact' },
        CONTENT_PACK,
      );
      if (claimed.relics.some((r) => r.active && breakWeakRelicIds.has(r.id))) {
        claimedState = claimed;
        break;
      }
    }
    expect(claimedState, 'must find seed with active on_break weakness relic').not.toBeNull();
    let cur = claimedState!;
    for (let f = 1; f < 3; f += 1) {
      cur = step(
        {
          ...cur,
          dungeon: {
            ...cur.dungeon,
            playerPos: cur.dungeon.stairsPos,
            stairsUnlocked: true,
            encounters: cur.dungeon.encounters.map((e) => (e.tier === 'boss' ? { ...e, resolved: true } : e)),
          },
        },
        { type: 'interact' },
        CONTENT_PACK,
      );
    }
    const rawBoss = cur.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved)!;
    const bossNode: EncounterNode = { ...rawBoss, speciesId: 'corrode_fume' };
    let entered: RunState | null = null;
    for (const d of DIRS) {
      const px = bossNode.pos.x - d.dx;
      const py = bossNode.pos.y - d.dy;
      if (
        px < 0 ||
        py < 0 ||
        px >= cur.dungeon.width ||
        py >= cur.dungeon.height ||
        cur.dungeon.tiles[py * cur.dungeon.width + px] === 'wall'
      ) {
        continue;
      }
      const next = step(
        {
          ...cur,
          dungeon: {
            ...cur.dungeon,
            playerPos: { x: px, y: py },
            encounters: cur.dungeon.encounters.map((e) =>
              e.id === bossNode.id ? bossNode : { ...e, resolved: true },
            ),
            shrines: cur.dungeon.shrines.map((s) => ({ ...s, claimed: true })),
          },
        },
        { type: 'move', dir: d.dir },
        CONTENT_PACK,
      );
      if (next.phase === 'battle' && next.battle !== null) {
        entered = next;
        break;
      }
    }
    expect(entered).not.toBeNull();
    start = {
      ...entered!,
      party: {
        ...entered!.party,
        members: entered!.party.members.map((m) => ({ ...m, hp: 300, maxHp: 300 })),
      },
    };
  } else {
    start = enterBoss(101, 3, 'corrode_fume', party, [], false, (st) => ({
      ...st,
      party: {
        ...st.party,
        members: st.party.members.map((m) => ({ ...m, hp: 300, maxHp: 300 })),
      },
    }));
  }

  let cur = start;
  const targetActive = options?.activeIdxAtCap ?? 0;
  for (let turn = 1; turn <= 28 && cur.phase === 'battle' && cur.battle !== null; turn += 1) {
    const boss = cur.battle.enemies[0]!;
    if (
      boss.weakness >= 5 &&
      cur.battle.bossState?.charge !== null &&
      cur.party.activeIndex === targetActive
    ) {
      return cur;
    }
    if (boss.weakness < 5) {
      const dewMemberIdx = cur.party.members.findIndex((m) => {
        if (m.hp <= 0 || !m.skillIds.includes('uni_moss_dew')) return false;
        return (cur.battle!.skillCooldowns[`${m.uid}:uni_moss_dew`] ?? 0) === 0;
      });
      if (dewMemberIdx >= 0 && cur.party.activeIndex === dewMemberIdx) {
        const skIdx = cur.party.members[dewMemberIdx]!.skillIds.indexOf('uni_moss_dew');
        cur = step(cur, { type: 'use_skill', skillIndex: skIdx, targetIndex: 0 }, CONTENT_PACK);
        continue;
      }
      if (dewMemberIdx >= 0 && cur.party.activeIndex !== dewMemberIdx) {
        cur = step(cur, { type: 'switch_active', memberIndex: dewMemberIdx }, CONTENT_PACK);
        continue;
      }
    }
    if (cur.battle.bossState?.charge !== null && cur.party.activeIndex !== targetActive) {
      cur = step(cur, { type: 'switch_active', memberIndex: targetActive }, CONTENT_PACK);
      continue;
    }
    const nextSwitch = cur.party.members.findIndex(
      (m, idx) => idx !== cur.party.activeIndex && m.hp > 0 && idx !== targetActive,
    );
    const fallbackSwitch = cur.party.members.findIndex((m, idx) => idx !== cur.party.activeIndex && m.hp > 0);
    cur = step(
      cur,
      { type: 'switch_active', memberIndex: nextSwitch >= 0 ? nextSwitch : fallbackSwitch },
      CONTENT_PACK,
    );
  }
  throw new Error('Failed to reach capped weakness===5 charging state on f3_fume');
}

describe('R13 Save Validation & Capture Hotfix Regressions (#1, #3, #4, #8, R78-4)', () => {
  it('R13 #1 [P1]: accepts legitimate f5_abyss_fume Turn-2 Phase-2 (charge===null, turnsSinceCharge===1) while rejecting forged Turn-2 turnsSinceCharge===0 and forged Turn-2 P2 boss_charge_started', () => {
    // Verify registry parity: only f5_abyss_fume P2 & P3 omit firstChargeTurn
    expect(BOSS_ARCHETYPE_REGISTRY.f5_abyss_fume?.phaseCharges[1]?.firstChargeTurn).toBe(1);
    expect(BOSS_ARCHETYPE_REGISTRY.f5_abyss_fume?.phaseCharges[2]?.firstChargeTurn).toBeUndefined();
    expect(BOSS_ARCHETYPE_REGISTRY.f5_abyss_fume?.phaseCharges[3]?.firstChargeTurn).toBeUndefined();

    // 1A. Legitimate live f5_abyss_fume Turn-1 -> Turn-2 Phase-2 save MUST succeed & load 'ok'
    const legitT2P2 = buildLegitF5AbyssFumeTurn2Phase2();
    assertRoundTripAccepted(legitT2P2, '1A legit f5_abyss_fume Turn-2 P2 charge===null');

    // 1B. Companion forgery gap #1: Turn-2 P2 charge===null with turnsSinceCharge===0 MUST be rejected
    const forgedZeroTurnsSinceCharge = withConsistentBattleMeta({
      ...legitT2P2,
      battle: {
        ...legitT2P2.battle!,
        bossState: {
          ...legitT2P2.battle!.bossState!,
          turnsSinceCharge: 0,
        },
      },
    });
    assertTamperedSaveRejected(
      forgedZeroTurnsSinceCharge,
      '1B forged f5_abyss_fume Turn-2 P2 turnsSinceCharge===0',
    );

    // 1C. Companion forgery gap #2: Forged f5_abyss_fume Phase-2 boss_charge_started at battle.turn === 2 MUST be rejected
    const boss = legitT2P2.battle!.enemies[0]!;
    const p2ChargeSpec = BOSS_ARCHETYPE_REGISTRY.f5_abyss_fume!.phaseCharges[2]!;
    const forgedT2P2Charge = withConsistentBattleMeta({
      ...legitT2P2,
      battle: {
        ...legitT2P2.battle!,
        enemies: legitT2P2.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, shield: Math.max(e.shield, p2ChargeSpec.chargeShieldGain) } : e,
        ),
        bossState: {
          ...legitT2P2.battle!.bossState!,
          turnsSinceCharge: 0,
          charge: {
            ultimateId: p2ChargeSpec.ultimateId,
            element: p2ChargeSpec.element,
            targetRow: p2ChargeSpec.targetRow,
            basePower: p2ChargeSpec.basePower,
            pierceShield: p2ChargeSpec.pierceShield,
            remainingTurns: p2ChargeSpec.chargeTurns,
            totalTurns: p2ChargeSpec.chargeTurns,
            interruptKinds: [...p2ChargeSpec.interruptKinds],
            backlashDamageBp: p2ChargeSpec.backlashDamageBp,
            backlashWeakness: p2ChargeSpec.backlashWeakness,
            backlashVulnerable: p2ChargeSpec.backlashVulnerable,
            applyCorrode: p2ChargeSpec.applyCorrode,
            applyWeakness: p2ChargeSpec.applyWeakness,
          },
        },
      },
      lastEvents: [
        ...legitT2P2.lastEvents,
        {
          type: 'boss_charge_started',
          bossUid: boss.uid,
          ultimateId: p2ChargeSpec.ultimateId,
          element: p2ChargeSpec.element,
          remainingTurns: p2ChargeSpec.chargeTurns,
          shieldGained: p2ChargeSpec.chargeShieldGain,
          interruptKinds: [...p2ChargeSpec.interruptKinds],
        },
      ],
    });
    assertTamperedSaveRejected(
      forgedT2P2Charge,
      '1C forged f5_abyss_fume Turn-2 P2 boss_charge_started',
    );

    // 1D. Positive control: Legitimate Turn-1 P1->P2->P3 on f5_abyss_fume (chargeOnEnter: true) at battle.turn === 2 MUST save & load 'ok',
    //     while mutating it to charge===null at battle.turn === 2 MUST be rejected!
    const p2OnEnter = enterBoss(
      20001,
      5,
      'corrode_fume',
      ['echo_torch', 'echo_chime', 'corrode_mercury'],
      [],
      false,
      (st) => ({
        ...st,
        party: {
          ...st.party,
          members: st.party.members.map((m, idx) =>
            idx === 0 ? { ...m, hp: 300, maxHp: 300, atk: 130, def: 40, spd: 30 } : { ...m, hp: 300, maxHp: 300, def: 40 },
          ),
        },
      }),
    );
    expect(p2OnEnter.battle?.turn).toBe(1);
    expect(p2OnEnter.battle?.bossState?.phase).toBe(2);
    const legitT2P3 = step(p2OnEnter, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(legitT2P3.phase).toBe('battle');
    expect(legitT2P3.battle?.turn).toBe(2);
    expect(legitT2P3.battle?.bossState?.phase).toBe(3);
    expect(legitT2P3.battle?.bossState?.charge).not.toBeNull();
    expect(legitT2P3.lastEvents.some((e) => e.type === 'boss_charge_started')).toBe(true);
    assertRoundTripAccepted(legitT2P3, '1D legit f5_abyss_fume Turn-2 P3 chargeOnEnter');

    const forgedT2P3NoCharge = withConsistentBattleMeta({
      ...legitT2P3,
      battle: {
        ...legitT2P3.battle!,
        bossState: {
          ...legitT2P3.battle!.bossState!,
          charge: null,
          turnsSinceCharge: 1,
        },
      },
      lastEvents: legitT2P3.lastEvents.filter((e) => e.type !== 'boss_charge_started'),
    });
    assertTamperedSaveRejected(
      forgedT2P3NoCharge,
      '1D forged f5_abyss_fume Turn-2 P3 charge===null (violates chargeOnEnter)',
    );

    // 1E. Positive control: Carried P1 charge into P2 on Turn 2 (battle.turn === 3, phase === 2, charge.remainingTurns === 1) MUST save & load 'ok'!
    const carryStart2 = enterBoss(
      20001,
      5,
      'corrode_fume',
      ['echo_well', 'seal_stele', 'corrode_mercury'],
      [],
      false,
      (st) => ({
        ...st,
        party: {
          ...st.party,
          members: st.party.members.map((m, idx) =>
            idx === 1 ? { ...m, hp: 300, maxHp: 300, atk: 120, def: 40, spd: 30 } : { ...m, hp: 300, maxHp: 300, def: 40 },
          ),
        },
      }),
    );
    const carryT2b = step(carryStart2, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(carryT2b.battle?.turn).toBe(2);
    expect(carryT2b.battle?.bossState?.phase).toBe(1);
    expect(carryT2b.battle?.bossState?.charge?.remainingTurns).toBe(2);
    // Turn 2: seal_stele (Earth, NOT Water counter to P1 Fire, does NOT kill escort) hits boss -> pushes P1->P2 carrying charge!
    const carryT3 = step(carryT2b, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(carryT3.phase).toBe('battle');
    expect(carryT3.battle?.turn).toBe(3);
    expect(carryT3.battle?.bossState?.phase).toBe(2);
    expect(carryT3.battle?.bossState?.charge?.remainingTurns).toBe(1);
    assertRoundTripAccepted(carryT3, '1E legit f5_abyss_fume Turn-3 P2 carried charge rem=1');
  });

  it('R13 #3 [P1] & [R78-4][P2]: rejects capped weakness===5 min_weakness bypasses via bench/fainted uni_iron_break, enemy EOT corrode shield_broken, and bench faint + voluntary switch', () => {
    // 3A. Untouched bench ally & fainted bench ally owning uni_iron_break MUST NOT justify active non-weakness break at weakness===5
    const benchCapState = buildCappedWeaknessF3Fume(
      ['ember_brazier', 'corrode_moss', 'corrode_rust'], // ember_brazier has NO weakness/on_break; corrode_rust on bench HAS uni_iron_break!
      { activeIdxAtCap: 0 },
    );
    const benchBoss = benchCapState.battle!.enemies[0]!;
    const activeBrazier = benchCapState.party.members[0]!;
    expect(activeBrazier.speciesId).toBe('ember_brazier');
    expect(benchCapState.party.members[2]!.skillIds).toContain('uni_iron_break');

    const baseBenchBreak = withConsistentBattleMeta({
      ...benchCapState,
      stats: { ...benchCapState.stats, damageDealt: Math.max(benchCapState.stats.damageDealt, 20) },
      battle: {
        ...benchCapState.battle!,
        enemyShieldBroken: true,
        brokenEnemyUids: [benchBoss.uid],
        enemies: benchCapState.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, shield: 0, hp: Math.max(1, e.hp - 4) } : e,
        ),
        bossState: { ...benchCapState.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
      },
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: activeBrazier.uid,
          targetUid: benchBoss.uid,
          skillId: 'ember_stoke',
          damage: 1,
          blockedByShield: 4,
          relation: 'neutral',
          isCrit: false,
        },
        { type: 'shield_broken', targetUid: benchBoss.uid },
        {
          type: 'boss_charge_interrupted',
          bossUid: benchBoss.uid,
          ultimateId: 'fume_blight',
          reason: 'min_weakness',
          selfDamage: 4,
          weaknessApplied: 0,
          vulnerableApplied: 0,
          phase: benchCapState.battle!.bossState!.phase,
        },
      ],
    });
    assertTamperedSaveRejected(
      baseBenchBreak,
      '3A-1 untouched bench uni_iron_break must NOT justify active non-weakness break',
    );

    // Also test fainted bench ally with uni_iron_break
    const faintedBenchBreak = withConsistentBattleMeta({
      ...baseBenchBreak,
      party: {
        ...baseBenchBreak.party,
        members: baseBenchBreak.party.members.map((m, i) => (i === 2 ? { ...m, hp: 0 } : m)),
      },
    });
    assertTamperedSaveRejected(
      faintedBenchBreak,
      '3A-2 fainted bench uni_iron_break must NOT justify active non-weakness break',
    );

    // Positive control 3A-3: When active member ITSELF owns uni_iron_break (corrode_rust) and breaks boss shield at weakness===5, live step() save/load succeeds!
    const rustCapState = buildCappedWeaknessF3Fume(
      ['corrode_rust', 'corrode_moss', 'corrode_bronze'],
      { activeIdxAtCap: 0 },
    );
    const rustStaged: RunState = {
      ...rustCapState,
      battle: {
        ...rustCapState.battle!,
        enemies: rustCapState.battle!.enemies.map((e, i) => (i === 0 ? { ...e, shield: 4 } : e)),
      },
    };
    const rustBroken = step(rustStaged, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(
      rustBroken.lastEvents.some((e) => e.type === 'boss_charge_interrupted' && e.reason === 'min_weakness'),
      '3A-3 live active uni_iron_break must trigger min_weakness interrupt',
    ).toBe(true);
    expect(
      rustBroken.lastEvents.some(
        (e) => e.type === 'weakness_applied' && e.targetUid === rustBroken.battle?.bossState?.bossUid,
      ),
      '3A-3 capped weakness===5 emits no weakness_applied',
    ).toBe(false);
    assertRoundTripAccepted(rustBroken, '3A-3 legit active uni_iron_break capped interrupt');

    // 3B. Enemy EOT corrode (status_damage -> shield_broken) MUST NOT trigger on_break relic/passive evidence at weakness===5!
    const relicCapState = buildCappedWeaknessF3Fume(
      ['corrode_rust', 'corrode_moss', 'ember_brazier'],
      { wantBreakWeakRelic: true, activeIdxAtCap: 0 },
    );
    const relicBoss = relicCapState.battle!.enemies[0]!;
    const forgedCorrodeBreakInt = withConsistentBattleMeta({
      ...relicCapState,
      stats: { ...relicCapState.stats, damageDealt: Math.max(relicCapState.stats.damageDealt, 20) },
      battle: {
        ...relicCapState.battle!,
        enemyShieldBroken: true,
        brokenEnemyUids: [relicBoss.uid],
        enemies: relicCapState.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, shield: 0, hp: Math.max(1, e.hp - 4) } : e,
        ),
        bossState: { ...relicCapState.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
      },
      lastEvents: [
        {
          type: 'status_damage',
          targetUid: relicBoss.uid,
          statusId: 'corrode',
          damage: 1,
          blockedByShield: 3,
          remainingHp: Math.max(1, relicBoss.hp - 4),
          stacks: 1,
        },
        { type: 'shield_broken', targetUid: relicBoss.uid },
        {
          type: 'boss_charge_interrupted',
          bossUid: relicBoss.uid,
          ultimateId: 'fume_blight',
          reason: 'min_weakness',
          selfDamage: 4,
          weaknessApplied: 0,
          vulnerableApplied: 0,
          phase: relicCapState.battle!.bossState!.phase,
        },
      ],
    });
    assertTamperedSaveRejected(
      forgedCorrodeBreakInt,
      '3B enemy EOT corrode status_damage shield_broken must NOT satisfy on_break evidence',
    );

    // 3C. [R78-4][P2] Branch C: bench ally unit_fainted + voluntary active_switched MUST NOT bypass voluntary-switch check!
    const switchCapState = buildCappedWeaknessF3Fume(
      ['corrode_moss', 'corrode_bronze', 'ember_brazier'],
      { activeIdxAtCap: 1 }, // corrode_bronze (idx 1) is active and owns uni_moss_dew; ember_brazier (idx 2) is bench
    );
    const swBoss = switchCapState.battle!.enemies[0]!;
    const swM0 = switchCapState.party.members[0]!;
    const swM2 = switchCapState.party.members[2]!;
    expect(switchCapState.party.members[1]!.skillIds).toContain('uni_moss_dew');

    // Forged: bench ally m2 fainted, player voluntarily switched 0 -> 1 (m0 is still alive!)
    const forgedBenchFaintSwitch = withConsistentBattleMeta({
      ...switchCapState,
      stats: {
        ...switchCapState.stats,
        damageDealt: Math.max(switchCapState.stats.damageDealt, 10),
        creaturesLost: switchCapState.stats.creaturesLost + 1,
      },
      party: {
        ...switchCapState.party,
        activeIndex: 1,
        members: switchCapState.party.members.map((m, i) =>
          i === 2 ? { ...m, hp: 0, row: 'back' as const } : { ...m, row: i === 1 ? ('front' as const) : ('back' as const) },
        ),
      },
      battle: {
        ...switchCapState.battle!,
        enemies: switchCapState.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, hp: Math.max(1, e.hp - 4) } : e,
        ),
        bossState: { ...switchCapState.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
      },
      lastEvents: [
        { type: 'unit_fainted', uid: swM2.uid, side: 'player' },
        { type: 'active_switched', fromIndex: 0, toIndex: 1 },
        {
          type: 'boss_charge_interrupted',
          bossUid: swBoss.uid,
          ultimateId: 'fume_blight',
          reason: 'min_weakness',
          selfDamage: 4,
          weaknessApplied: 0,
          vulnerableApplied: 0,
          phase: switchCapState.battle!.bossState!.phase,
        },
      ],
    });
    assertTamperedSaveRejected(
      forgedBenchFaintSwitch,
      '3C-1 [R78-4] bench ally faint + voluntary active_switched must be rejected',
    );

    // 3C-2a [Audit 8f4f6116 #1A]: Per combat.ts:2118, when m0 faints before the player speed slot,
    // the forced replacement m1 NEVER receives a player active turn (cannot cast uni_moss_dew on that turn).
    // Only on_enter passives (covered in boss-audit-r14-combat-hooks.test.ts) can legally fire on forced replacement,
    // so forging active-only uni_moss_dew after forced active_switched(0->1) MUST be rejected!
    const forgedForcedReplaceActiveSkill = withConsistentBattleMeta({
      ...switchCapState,
      stats: {
        ...switchCapState.stats,
        damageDealt: Math.max(switchCapState.stats.damageDealt, 10),
        creaturesLost: switchCapState.stats.creaturesLost + 1,
      },
      party: {
        ...switchCapState.party,
        activeIndex: 1,
        members: switchCapState.party.members.map((m, i) =>
          i === 0 ? { ...m, hp: 0, row: 'back' as const } : { ...m, row: i === 1 ? ('front' as const) : ('back' as const) },
        ),
      },
      battle: {
        ...switchCapState.battle!,
        enemies: switchCapState.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, hp: Math.max(1, e.hp - 4) } : e,
        ),
        bossState: { ...switchCapState.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
      },
      lastEvents: [
        { type: 'unit_fainted', uid: swM0.uid, side: 'player' },
        { type: 'active_switched', fromIndex: 0, toIndex: 1 },
        {
          type: 'boss_charge_interrupted',
          bossUid: swBoss.uid,
          ultimateId: 'fume_blight',
          reason: 'min_weakness',
          selfDamage: 4,
          weaknessApplied: 0,
          vulnerableApplied: 0,
          phase: switchCapState.battle!.bossState!.phase,
        },
      ],
    });
    assertTamperedSaveRejected(
      forgedForcedReplaceActiveSkill,
      '3C-2a [Audit 8f4f6116 #1A] forged active uni_moss_dew after forced replacement must be rejected',
    );

    // 3C-2b [R78-4]: Positive control — genuine zero-switch active m1 casting uni_moss_dew at cap 5 MUST load 'ok'!
    const validZeroSwitchDew = withConsistentBattleMeta({
      ...switchCapState,
      stats: {
        ...switchCapState.stats,
        damageDealt: Math.max(switchCapState.stats.damageDealt, 10),
      },
      battle: {
        ...switchCapState.battle!,
        enemies: switchCapState.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, hp: Math.max(1, e.hp - 4) } : e,
        ),
        bossState: { ...switchCapState.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
      },
      lastEvents: [
        {
          type: 'boss_charge_interrupted',
          bossUid: swBoss.uid,
          ultimateId: 'fume_blight',
          reason: 'min_weakness',
          selfDamage: 4,
          weaknessApplied: 0,
          vulnerableApplied: 0,
          phase: switchCapState.battle!.bossState!.phase,
        },
      ],
    });
    const memZeroSwitchOk = new MemoryStorage();
    writeHashValidSave(memZeroSwitchOk, validZeroSwitchDew);
    expect(loadRunSave(memZeroSwitchOk).status, '3C-2b [R78-4] genuine zero-switch active uni_moss_dew').toBe('ok');
  });

  it('R13 #4 [P2]: rejects forged Turn-2 boss_charge_interrupted when charge===null (on f5_abyss_fume P2 AND dead-boss/living-add state) while accepting genuine Turn-3 interrupt', () => {
    const legitT2P2 = buildLegitF5AbyssFumeTurn2Phase2();
    const boss = legitT2P2.battle!.enemies[0]!;
    const active = legitT2P2.party.members[legitT2P2.party.activeIndex]!;

    // 4A. Forged Turn-2 boss_charge_interrupted on f5_abyss_fume P2 (where charge===null, turnsSinceCharge===1 IS legal at turn===2!)
    //     Supply matching attack_resolved(advantage) + counter_element evidence so ONLY minInterruptTurn catches it!
    const forgedTurn2P2Interrupt = withConsistentBattleMeta({
      ...legitT2P2,
      battle: {
        ...legitT2P2.battle!,
        enemyAdvantageHits: Math.max(1, legitT2P2.battle!.enemyAdvantageHits),
        enemyAdvantageHitsByUid: {
          ...(legitT2P2.battle!.enemyAdvantageHitsByUid ?? {}),
          [boss.uid]: Math.max(1, legitT2P2.battle!.enemyAdvantageHitsByUid?.[boss.uid] ?? 0),
        },
      },
      lastEvents: [
        ...legitT2P2.lastEvents,
        {
          type: 'attack_resolved',
          actorUid: active.uid,
          targetUid: boss.uid,
          skillId: 'basic_strike',
          damage: 1,
          blockedByShield: 0,
          relation: 'advantage',
          isCrit: false,
        },
        {
          type: 'boss_charge_interrupted',
          bossUid: boss.uid,
          ultimateId: 'abyss_fume_cataclysm',
          reason: 'counter_element',
          selfDamage: 4,
          weaknessApplied: 0,
          vulnerableApplied: 0,
          phase: 1,
        } satisfies SimEvent,
      ],
    });
    assertTamperedSaveRejected(
      forgedTurn2P2Interrupt,
      '4A forged Turn-2 boss_charge_interrupted (charge===null) on f5_abyss_fume P2',
    );

    // Also test phase: 2 on the same Turn-2 state
    const forgedTurn2P2Phase2Int = withConsistentBattleMeta({
      ...forgedTurn2P2Interrupt,
      lastEvents: forgedTurn2P2Interrupt.lastEvents.map((ev) =>
        ev.type === 'boss_charge_interrupted' ? { ...ev, phase: 2 as const } : ev,
      ),
    });
    assertTamperedSaveRejected(
      forgedTurn2P2Phase2Int,
      '4A-2 forged Turn-2 phase:2 boss_charge_interrupted (charge===null) on f5_abyss_fume P2',
    );

    // 4A-3. Forged Turn-2 boss_charge_interrupted when boss hp===0 & living escort (charge===null is ALREADY legal on fcc94de!)
    //       Wait: on f3_abyss, boss is Phase 2 (maxPhases===2) so hp===0 with living summon/escort at battle.turn === 2 is schema-legal!
    const deadBossStart = enterBoss(
      20001,
      3,
      'corrode_abyss',
      ['echo_chime', 'seal_stele', 'corrode_moss'],
      [],
      false,
      (st) => ({
        ...st,
        party: {
          ...st.party,
          members: st.party.members.map((m, idx) =>
            idx === 0 ? { ...m, hp: 300, maxHp: 300, atk: 240, def: 40, spd: 30 } : { ...m, hp: 300, maxHp: 300, def: 40 },
          ),
        },
      }),
    );
    expect(deadBossStart.battle?.turn).toBe(1);
    expect(deadBossStart.battle?.bossState?.phase).toBe(2);
    // Turn 1: kill Phase-2 boss while leaving escort/summon alive -> battle.turn === 2, boss.hp === 0, charge === null!
    const t2DeadBoss = step(deadBossStart, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(t2DeadBoss.phase).toBe('battle');
    expect(t2DeadBoss.battle?.turn).toBe(2);
    expect(t2DeadBoss.battle?.enemies[0]?.hp).toBe(0);
    expect(t2DeadBoss.battle?.bossState?.charge).toBeNull();
    assertRoundTripAccepted(t2DeadBoss, '4A-3 baseline legit Turn-2 dead-boss living-add state');

    const deadBossUid = t2DeadBoss.battle!.enemies[0]!.uid;
    const deadBossActive = t2DeadBoss.party.members[t2DeadBoss.party.activeIndex]!;
    const forgedTurn2DeadBossInt = withConsistentBattleMeta({
      ...t2DeadBoss,
      battle: {
        ...t2DeadBoss.battle!,
        enemyAdvantageHits: Math.max(1, t2DeadBoss.battle!.enemyAdvantageHits),
        enemyAdvantageHitsByUid: {
          ...(t2DeadBoss.battle!.enemyAdvantageHitsByUid ?? {}),
          [deadBossUid]: Math.max(1, t2DeadBoss.battle!.enemyAdvantageHitsByUid?.[deadBossUid] ?? 0),
        },
      },
      lastEvents: [
        ...t2DeadBoss.lastEvents,
        {
          type: 'attack_resolved',
          actorUid: deadBossActive.uid,
          targetUid: deadBossUid,
          skillId: 'basic_strike',
          damage: 1,
          blockedByShield: 0,
          relation: 'advantage',
          isCrit: false,
        },
        {
          type: 'boss_charge_interrupted',
          bossUid: deadBossUid,
          ultimateId: 'abyss_deluge',
          reason: 'counter_element',
          selfDamage: 4,
          weaknessApplied: 0,
          vulnerableApplied: 0,
          phase: 2,
        } satisfies SimEvent,
      ],
    });
    assertTamperedSaveRejected(
      forgedTurn2DeadBossInt,
      '4A-3 forged Turn-2 boss_charge_interrupted (charge===null, boss.hp===0) must be rejected',
    );

    // 4B. Positive control: Genuine Turn-2 interrupt (ends at battle.turn === 3, charge === null, turnsSinceCharge === 1) MUST load 'ok'
    const startInt2 = enterBoss(20001, 5, 'corrode_fume', ['seal_stele', 'echo_well', 'corrode_mercury']);
    const t2Ch2 = step(startInt2, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(t2Ch2.battle?.turn).toBe(2);
    expect(t2Ch2.battle?.bossState?.phase).toBe(1);
    expect(t2Ch2.battle?.bossState?.charge).not.toBeNull();
    const t3Interrupted = step(t2Ch2, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(t3Interrupted.phase).toBe('battle');
    expect(t3Interrupted.battle?.turn).toBe(3);
    expect(t3Interrupted.battle?.bossState?.charge).toBeNull();
    expect(
      t3Interrupted.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'counter_element',
      ),
    ).toBe(true);
    assertRoundTripAccepted(t3Interrupted, '4B genuine Turn-2 interrupt ending at battle.turn === 3');
  });

  it('R13 #8 [P2]: boss-capture.ts validates saveRunState & loadRunSave on EVERY battle turn inside prepareFloor3BossCheckpoint and succeeds on f5_abyss_fume', () => {
    const captureSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'tools/playtest/boss-capture.ts'),
      'utf8',
    );
    const loopIdx = captureSrc.indexOf('while (sim.phase === \'battle\'');
    expect(loopIdx).toBeGreaterThan(0);
    const loopSlice = captureSrc.slice(loopIdx, loopIdx + 1200);
    // Must perform saveRunState + loadRunSave validation inside the battle loop (not just preBoss!)
    expect(
      loopSlice.includes('saveRunState') || loopSlice.includes('assertBossDryRunSaveRoundTrip'),
      'boss-capture.ts battle loop must invoke per-turn save/load validation',
    ).toBe(true);
    expect(
      captureSrc.includes('turnsSinceCharge'),
      'boss-capture.ts diagnostic error must include turnsSinceCharge',
    ).toBe(true);

    // Runtime end-to-end check: prepareFloor3BossCheckpoint(null, 'f5_abyss_fume') must succeed with per-turn save/load validation enabled!
    const cp = prepareFloor3BossCheckpoint(null, 'f5_abyss_fume');
    expect(cp.dryRunMilestones.sawPhase2).toBe(true);
    expect(cp.dryRunMilestones.sawPhase3).toBe(true);
    expect(cp.dryRunMilestones.sawDefeat).toBe(true);
    expect(cp.dryRunTurns).toBeGreaterThan(0);
  });

  it('R13b #3 [P1 · Class 5]: rejects Branch-A forged bare shield_broken (enemyShieldBroken:false or non-stripper) and Branch-C post-interrupt bench unit_fainted bypass at weakness===5', () => {
    // 3a-1. Forged bare shield_broken without enemyShieldBroken===true (and with boss.shield > 0) while active corrode_rust owns uni_iron_break
    const rustCapState = buildCappedWeaknessF3Fume(
      ['corrode_rust', 'corrode_moss', 'ember_brazier'],
      { activeIdxAtCap: 0 },
    );
    const rustBoss = rustCapState.battle!.enemies[0]!;
    const forgedBareBreakNoFlag = withConsistentBattleMeta({
      ...rustCapState,
      battle: {
        ...rustCapState.battle!,
        enemyShieldBroken: false,
        brokenEnemyUids: [],
        enemies: rustCapState.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, shield: Math.max(10, e.shield) } : e,
        ),
        bossState: { ...rustCapState.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
      },
      lastEvents: [
        { type: 'shield_broken', targetUid: rustBoss.uid },
        {
          type: 'boss_charge_interrupted',
          bossUid: rustBoss.uid,
          ultimateId: 'fume_blight',
          reason: 'min_weakness',
          selfDamage: 0,
          weaknessApplied: 0,
          vulnerableApplied: 0,
          phase: rustCapState.battle!.bossState!.phase,
        },
      ],
    });
    assertTamperedSaveRejected(
      forgedBareBreakNoFlag,
      'R13b #3a-1 forged bare shield_broken with enemyShieldBroken:false must be rejected',
    );

    // 3a-2. Forged bare shield_broken even with enemyShieldBroken:true + brokenEnemyUids:[bossUid] when active member owns NO strip_shield skill!
    const forgedBareBreakNoStripper = withConsistentBattleMeta({
      ...forgedBareBreakNoFlag,
      battle: {
        ...forgedBareBreakNoFlag.battle!,
        enemyShieldBroken: true,
        brokenEnemyUids: [rustBoss.uid],
      },
    });
    assertTamperedSaveRejected(
      forgedBareBreakNoStripper,
      'R13b #3a-2 forged bare shield_broken with non-strip_shield active member must be rejected',
    );

    // 3b. Branch C: active ember_brazier (NO zero-attack weakness skill), bench corrode_bronze (owns uni_moss_dew) faints to enemy AoE in postInterruptEvents (NO active_switched)
    const benchFaintCapState = buildCappedWeaknessF3Fume(
      ['ember_brazier', 'corrode_moss', 'corrode_bronze'],
      { activeIdxAtCap: 0 },
    );
    const bfBoss = benchFaintCapState.battle!.enemies[0]!;
    const bfBench = benchFaintCapState.party.members[2]!;
    expect(benchFaintCapState.party.members[0]!.speciesId).toBe('ember_brazier');
    expect(bfBench.skillIds).toContain('uni_moss_dew');
    const forgedPostBenchFaint = withConsistentBattleMeta({
      ...benchFaintCapState,
      stats: {
        ...benchFaintCapState.stats,
        damageDealt: Math.max(benchFaintCapState.stats.damageDealt, 10),
        creaturesLost: benchFaintCapState.stats.creaturesLost + 1,
      },
      party: {
        ...benchFaintCapState.party,
        activeIndex: 0,
        members: benchFaintCapState.party.members.map((m, i) =>
          i === 2 ? { ...m, hp: 0, row: 'back' as const } : m,
        ),
      },
      battle: {
        ...benchFaintCapState.battle!,
        enemies: benchFaintCapState.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, hp: Math.max(1, e.hp - 4) } : e,
        ),
        bossState: { ...benchFaintCapState.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
      },
      lastEvents: [
        {
          type: 'boss_charge_interrupted',
          bossUid: bfBoss.uid,
          ultimateId: 'fume_blight',
          reason: 'min_weakness',
          selfDamage: 4,
          weaknessApplied: 0,
          vulnerableApplied: 0,
          phase: benchFaintCapState.battle!.bossState!.phase,
        },
        { type: 'unit_fainted', uid: bfBench.uid, side: 'player' },
      ],
    });
    assertTamperedSaveRejected(
      forgedPostBenchFaint,
      'R13b #3b post-interrupt bench unit_fainted must NOT satisfy Branch C zero-attack weakness evidence',
    );
  });

  it('R13b-R2 [P1 · Class 5]: accepts live composite strip_shield+damage AoE break (seal_brand seal_sear with intervening add shield_broken) while rejecting forged shield_broken ahead of non-strip_shield attack', () => {
    // 1. Genuine LIVE stock CONTENT_PACK battle: seal_brand (seal_sear: AoE [strip_shield(12), damage(11)] + uni_iron_break)
    //    vs f3_fume (charging min_weakness, weakness===5, boss shield<=12 AND living add shield<=12, 0 relics!).
    const liveCap = buildCappedWeaknessF3Fume(
      ['seal_brand', 'corrode_moss', 'corrode_bronze'],
      { activeIdxAtCap: 0 },
    );
    expect(liveCap.party.members[0]!.speciesId).toBe('seal_brand');
    expect(liveCap.battle!.enemies.length).toBeGreaterThanOrEqual(2);
    const stagedAoEBreak: RunState = {
      ...liveCap,
      battle: {
        ...liveCap.battle!,
        enemies: liveCap.battle!.enemies.map((e, idx) =>
          idx === 0
            ? { ...e, shield: 6, hp: Math.max(40, e.hp) }
            : { ...e, hp: Math.max(20, e.hp), shield: 6 },
        ),
      },
    };
    const afterSealSear = step(
      stagedAoEBreak,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    const bossUid = afterSealSear.battle!.bossState!.bossUid;
    const bossBreakIdx = afterSealSear.lastEvents.findIndex(
      (ev) => ev.type === 'shield_broken' && ev.targetUid === bossUid,
    );
    const bossAtkIdx = afterSealSear.lastEvents.findIndex(
      (ev) => ev.type === 'attack_resolved' && ev.targetUid === bossUid && ev.skillId === 'seal_sear',
    );
    expect(bossBreakIdx, 'live seal_sear must emit boss shield_broken').toBeGreaterThanOrEqual(0);
    expect(
      bossAtkIdx,
      'live seal_sear must emit intervening add break/weakness events before boss attack_resolved',
    ).toBeGreaterThan(bossBreakIdx + 1);
    expect(
      afterSealSear.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'min_weakness',
      ),
      'live seal_sear + uni_iron_break must trigger min_weakness interrupt at weakness===5',
    ).toBe(true);
    expect(
      afterSealSear.lastEvents.some(
        (ev) => ev.type === 'weakness_applied' && ev.targetUid === bossUid,
      ),
      'capped weakness===5 emits no boss weakness_applied',
    ).toBe(false);
    assertRoundTripAccepted(
      afterSealSear,
      'R13b-R2 live seal_brand seal_sear AoE strip_shield+damage break at weakness===5',
    );

    // 2. Companion tamper test: forged shield_broken(bossUid) immediately BEFORE non-strip_shield basic_strike
    //    (with enemyShieldBroken: true carried from earlier turn) MUST be rejected!
    const nonStripCap = buildCappedWeaknessF3Fume(
      ['corrode_rust', 'corrode_moss', 'ember_brazier'],
      { activeIdxAtCap: 0 },
    );
    const nsBoss = nonStripCap.battle!.enemies[0]!;
    const nsActive = nonStripCap.party.members[0]!;
    const forgedPreAttackBreak = withConsistentBattleMeta({
      ...nonStripCap,
      stats: { ...nonStripCap.stats, damageDealt: Math.max(nonStripCap.stats.damageDealt, 20) },
      battle: {
        ...nonStripCap.battle!,
        enemyShieldBroken: true,
        brokenEnemyUids: [nsBoss.uid],
        enemies: nonStripCap.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, shield: 0, hp: Math.max(1, e.hp - 4) } : e,
        ),
        bossState: { ...nonStripCap.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
      },
      lastEvents: [
        { type: 'shield_broken', targetUid: nsBoss.uid },
        {
          type: 'attack_resolved',
          actorUid: nsActive.uid,
          targetUid: nsBoss.uid,
          skillId: 'basic_strike',
          damage: 1,
          blockedByShield: 0,
          relation: 'neutral',
          isCrit: false,
        },
        {
          type: 'boss_charge_interrupted',
          bossUid: nsBoss.uid,
          ultimateId: 'fume_blight',
          reason: 'min_weakness',
          selfDamage: 4,
          weaknessApplied: 0,
          vulnerableApplied: 0,
          phase: nonStripCap.battle!.bossState!.phase,
        },
      ],
    });
    assertTamperedSaveRejected(
      forgedPreAttackBreak,
      'R13b-R2 forged shield_broken ahead of non-strip_shield basic_strike must be rejected',
    );
  });

  it('R13b-R3 [P1 · Class 5]: accepts live composite strip_shield+damage with intervening damage on_break passive (corrode_thorn corrode_briar + uni_root_crack + relic_bone_harpoon) while rejecting forged on_break + basic_strike', () => {
    // 1. Live stock CONTENT_PACK battle: corrode_thorn (corrode_briar + uni_root_crack) + relic_bone_harpoon
    //    vs f3_fume charging min_weakness at weakness===5.
    const thornCap = buildCappedWeaknessF3Fume(
      ['corrode_thorn', 'corrode_moss', 'corrode_bronze'],
      { wantBreakWeakRelic: true, activeIdxAtCap: 0 },
    );
    expect(thornCap.party.members[0]!.speciesId).toBe('corrode_thorn');
    expect(thornCap.party.members[0]!.skillIds).toContain('corrode_briar');
    expect(thornCap.party.members[0]!.skillIds).toContain('uni_root_crack');
    const stagedThorn: RunState = {
      ...thornCap,
      battle: {
        ...thornCap.battle!,
        enemies: thornCap.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, shield: 6, hp: Math.max(50, e.hp) } : e,
        ),
      },
    };
    const afterBriar = step(
      stagedThorn,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    const bossUid = afterBriar.battle!.bossState!.bossUid;
    const breakIdx = afterBriar.lastEvents.findIndex(
      (ev) => ev.type === 'shield_broken' && ev.targetUid === bossUid,
    );
    const rootCrackIdx = afterBriar.lastEvents.findIndex(
      (ev) => ev.type === 'attack_resolved' && ev.targetUid === bossUid && ev.skillId === 'uni_root_crack',
    );
    const briarIdx = afterBriar.lastEvents.findIndex(
      (ev) => ev.type === 'attack_resolved' && ev.targetUid === bossUid && ev.skillId === 'corrode_briar',
    );
    expect(breakIdx, 'live corrode_briar must emit boss shield_broken').toBeGreaterThanOrEqual(0);
    expect(rootCrackIdx, 'live uni_root_crack on_break damage must appear after shield_broken').toBeGreaterThan(breakIdx);
    expect(briarIdx, 'live corrode_briar attack_resolved must appear after uni_root_crack').toBeGreaterThan(rootCrackIdx);
    expect(
      afterBriar.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'min_weakness',
      ),
      'live corrode_briar + relic_bone_harpoon must interrupt min_weakness at weakness===5',
    ).toBe(true);
    assertRoundTripAccepted(
      afterBriar,
      'R13b-R3 live corrode_thorn corrode_briar + uni_root_crack + relic_bone_harpoon save',
    );

    // 2. Negative control: forged [shield_broken, attack_resolved(uni_root_crack), attack_resolved(basic_strike)]
    //    MUST still be rejected!
    const tBoss = thornCap.battle!.enemies[0]!;
    const tActive = thornCap.party.members[0]!;
    const forgedOnBreakBasic = withConsistentBattleMeta({
      ...thornCap,
      stats: { ...thornCap.stats, damageDealt: Math.max(thornCap.stats.damageDealt, 20) },
      battle: {
        ...thornCap.battle!,
        enemyShieldBroken: true,
        brokenEnemyUids: [tBoss.uid],
        enemies: thornCap.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, shield: 0, hp: Math.max(1, e.hp - 4) } : e,
        ),
        bossState: { ...thornCap.battle!.bossState!, charge: null, turnsSinceCharge: 1 },
      },
      lastEvents: [
        { type: 'shield_broken', targetUid: tBoss.uid },
        {
          type: 'attack_resolved',
          actorUid: tActive.uid,
          targetUid: tBoss.uid,
          skillId: 'uni_root_crack',
          damage: 1,
          blockedByShield: 0,
          relation: 'neutral',
          isCrit: false,
        },
        {
          type: 'attack_resolved',
          actorUid: tActive.uid,
          targetUid: tBoss.uid,
          skillId: 'basic_strike',
          damage: 1,
          blockedByShield: 0,
          relation: 'neutral',
          isCrit: false,
        },
        {
          type: 'boss_charge_interrupted',
          bossUid: tBoss.uid,
          ultimateId: 'fume_blight',
          reason: 'min_weakness',
          selfDamage: 4,
          weaknessApplied: 0,
          vulnerableApplied: 0,
          phase: thornCap.battle!.bossState!.phase,
        },
      ],
    });
    assertTamperedSaveRejected(
      forgedOnBreakBasic,
      'R13b-R3 forged shield_broken + uni_root_crack + basic_strike must be rejected',
    );
  });
});
