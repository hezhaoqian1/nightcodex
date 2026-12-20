import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
import {
  BOSS_ARCHETYPE_REGISTRY,
  getBossArchetypeSpec,
  resolveBossArchetype,
} from '../src/sim/boss/index';
import {
  createRun,
  stateHash,
  step,
  type BossArchetypeId,
  type BossChargeState,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import { BOSS_CASES, runBossBenchmark } from '../tools/balance/boss-bench';
import { decideBossBattleAction, prepareFloor3BossCheckpoint } from '../tools/playtest/boss-capture';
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

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function enterBoss(
  seed: number,
  targetFloor: 3 | 5,
  leadSpeciesId: string,
  partySpeciesIds: readonly string[],
  startingRelicIds: readonly string[] = [],
  mutatePreEntry?: (state: RunState) => RunState,
): RunState {
  let state = createRun(seed, {
    starterParty: partySpeciesIds.map((speciesId) => ({ speciesId })),
    ...(startingRelicIds.length > 0 ? { startingRelicIds } : {}),
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  for (let f = 1; f < targetFloor; f += 1) {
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
  if (mutatePreEntry !== undefined) {
    state = mutatePreEntry(state);
  }
  const rawBoss = state.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
  expect(rawBoss).toBeDefined();
  const bossNode: EncounterNode = { ...rawBoss!, speciesId: leadSpeciesId };
  const encounters = state.dungeon.encounters.map((e) =>
    e.id === bossNode.id ? bossNode : { ...e, resolved: true },
  );
  const { width, height, tiles } = state.dungeon;
  for (const d of DIRS) {
    const px = bossNode.pos.x - d.dx;
    const py = bossNode.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height || tiles[py * width + px] === 'wall') {
      continue;
    }
    const entered = step(
      { ...state, dungeon: { ...state.dungeon, playerPos: { x: px, y: py }, encounters } },
      { type: 'move', dir: d.dir },
      CONTENT_PACK,
    );
    if (entered.phase === 'battle' && entered.battle?.bossState !== undefined) {
      return entered;
    }
  }
  throw new Error(`Failed to enter F${targetFloor} boss ${leadSpeciesId}`);
}

function writeTamperedSave(state: RunState): MemoryStorage {
  const mem = new MemoryStorage();
  const payload = {
    schemaVersion: SAVE_SCHEMA_VERSION,
    savedAt: 1700000000000,
    stateHash: stateHash(state),
    state,
  };
  mem.setItem(RUN_STORAGE_KEY, JSON.stringify(payload));
  return mem;
}

function assertSaveRejected(state: RunState, label: string): void {
  const mem = writeTamperedSave(state);
  const loaded = loadRunSave(mem);
  expect(loaded.status, `${label}: tampered save MUST be rejected`).toBe('corrupted');
  const saveRes = saveRunState(state, new MemoryStorage());
  expect(saveRes.ok, `${label}: saveRunState MUST reject tampered state`).toBe(false);
}

function assertSaveAccepted(state: RunState, label: string): void {
  const mem = new MemoryStorage();
  const saveRes = saveRunState(state, mem);
  expect(saveRes.ok, `${label}: saveRunState should succeed`).toBe(true);
  const loaded = loadRunSave(mem);
  expect(loaded.status, `${label}: loadRunSave should succeed`).toBe('ok');
}

function buildValidSummonUnit(
  speciesId: string,
  bossPowerScaleBp: number,
  scaleRatioBp: number,
  floor: number,
  uid: string,
): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId)!;
  const scaleBp = Math.floor((bossPowerScaleBp * scaleRatioBp + 5000) / 10000);
  const maxHp = Math.max(20, Math.floor((sp.baseStats.maxHp * scaleBp + 5000) / 10000));
  const atk = Math.max(4, Math.floor((sp.baseStats.atk * scaleBp + 5000) / 10000));
  const def = Math.max(2, Math.floor((sp.baseStats.def * scaleBp + 5000) / 10000));
  const spd = Math.max(2, Math.floor((sp.baseStats.spd * (9000 + Math.floor(scaleBp / 10)) + 5000) / 10000));
  const shield = Math.max(0, Math.floor(((sp.startingShield ?? 0) * scaleBp + 5000) / 10000));
  return {
    uid,
    speciesId: sp.id,
    element: sp.element,
    clan: sp.clan,
    row: 'back',
    level: floor,
    hp: maxHp,
    maxHp,
    shield,
    atk,
    def,
    spd,
    charge: 1,
    maxCharge: 4,
    weakness: 0,
    hostility: sp.baseHostility,
    skillIds: [...sp.skillIds],
    affixes: [],
    statuses: [],
    powerScaleBp: scaleBp,
  };
}

function withConsistentBattleMeta(state: RunState): RunState {
  if (state.battle === null) return state;
  const enemies = state.battle.enemies;
  const pactTarget = enemies.find((e) => e.hp > 0) ?? enemies[0];
  return {
    ...state,
    battle: {
      ...state.battle,
      enemyIntents: buildEnemyIntents(
        enemies,
        state.party.members[state.party.activeIndex],
        state.battle.turn,
        CONTENT_PACK,
        state.battle.skillCooldowns,
        state.party.members.filter((m) => m.hp > 0).length,
        state.party.members,
        10000,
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
              enemies.filter((e) => e.hp > 0).length,
              CONTENT_PACK,
              state.battle.enemyAdvantageHits,
              0,
              state.battle.brokenEnemyUids,
              state.battle.enemyAdvantageHitsByUid,
              state.battle.bossState !== undefined &&
                state.battle.bossState.bossUid === pactTarget.uid &&
                state.battle.bossState.phase < state.battle.bossState.maxPhases,
            ),
          }
        : {}),
    },
  };
}

function buildChargeFromSpec(archetypeId: BossArchetypeId, phase: 1 | 2 | 3, remainingTurns?: number): BossChargeState {
  const spec = getBossArchetypeSpec(archetypeId)!;
  const c = spec.phaseCharges[phase]!;
  return {
    ultimateId: c.ultimateId,
    element: c.element,
    targetRow: c.targetRow,
    basePower: c.basePower,
    pierceShield: c.pierceShield,
    remainingTurns: remainingTurns ?? c.chargeTurns,
    totalTurns: c.chargeTurns,
    interruptKinds: [...c.interruptKinds],
    ...(c.interruptKinds.includes('min_weakness') && c.interruptMinWeakness !== undefined
      ? { interruptMinWeakness: c.interruptMinWeakness }
      : {}),
    backlashDamageBp: c.backlashDamageBp,
    backlashWeakness: c.backlashWeakness,
    backlashVulnerable: c.backlashVulnerable,
    ...(c.applyCorrode !== undefined ? { applyCorrode: c.applyCorrode } : {}),
    ...(c.applySeal !== undefined ? { applySeal: c.applySeal } : {}),
    ...(c.applyWeakness !== undefined ? { applyWeakness: c.applyWeakness } : {}),
    ...(c.applyVulnerable !== undefined ? { applyVulnerable: c.applyVulnerable } : {}),
    ...(c.applySelfEmber !== undefined ? { applySelfEmber: c.applySelfEmber } : {}),
  };
}

interface Turn1F5AbyssFumeP3Fixture {
  readonly seed: number;
  readonly battleStart: RunState;
  readonly state: RunState;
}

let cachedTurn1F5AbyssFumeP3: Turn1F5AbyssFumeP3Fixture | null = null;

function getAuthenticTurn1F5AbyssFumeP3(): Turn1F5AbyssFumeP3Fixture {
  if (cachedTurn1F5AbyssFumeP3 !== null) {
    return cachedTurn1F5AbyssFumeP3;
  }

  // Construct a deterministic, RNG-loot-independent Floor-5 f5_abyss_fume boss entry via enterBoss()
  // with pinned core species (echo_well lead has no on_enter passive, so battle starts cleanly at P1,
  // and water-element echo_ripple hits fire-element P1 corrode_fume with genuine WuXing advantage)
  // plus core starting relic relic_echo_bell so EOT echo_discharge breaks P2 shield and crosses P2->P3
  // inside a single authentic Turn-1 step().
  const seed = 20001;
  const battleStart = enterBoss(
    seed,
    5,
    'corrode_fume',
    ['echo_well', 'echo_chime', 'corrode_mercury'],
    ['relic_echo_bell'],
    (st) => ({
      ...st,
      party: {
        ...st.party,
        members: st.party.members.map((m, idx) =>
          idx === 0
            ? { ...m, level: 5, hp: 220, maxHp: 220, atk: 150, def: 30, spd: 30 }
            : { ...m, level: 5, hp: 220, maxHp: 220, def: 30 },
        ),
      },
    }),
  );

  expect(battleStart.phase).toBe('battle');
  expect(battleStart.battle?.turn).toBe(1);
  expect(battleStart.battle?.bossState?.archetypeId).toBe('f5_abyss_fume');
  expect(battleStart.battle?.bossState?.phase).toBe(1);

  const lead = battleStart.party.members[0]!;
  const rippleIdx = lead.skillIds.indexOf('echo_ripple');
  expect(rippleIdx).toBeGreaterThanOrEqual(0);

  const afterTurn1 = step(
    battleStart,
    { type: 'use_skill', skillIndex: rippleIdx, targetIndex: 0 },
    CONTENT_PACK,
  );
  const bossUid = afterTurn1.battle?.enemies[0]?.uid;
  const p1ToP2Idx = afterTurn1.lastEvents.findIndex(
    (ev) => ev.type === 'boss_phase_changed' && ev.fromPhase === 1 && ev.toPhase === 2,
  );
  const p2ToP3Idx = afterTurn1.lastEvents.findIndex(
    (ev) => ev.type === 'boss_phase_changed' && ev.fromPhase === 2 && ev.toPhase === 3,
  );
  const hasCausalAdvantageHit =
    bossUid !== undefined &&
    p2ToP3Idx > 0 &&
    afterTurn1.lastEvents
      .slice(0, p2ToP3Idx)
      .some(
        (ev) =>
          ev.type === 'attack_resolved' &&
          ev.targetUid === bossUid &&
          ev.relation === 'advantage',
      );
  const bossState = afterTurn1.battle?.bossState;
  if (
    afterTurn1.battle?.turn !== 2 ||
    bossState === undefined ||
    bossState.phase !== 3 ||
    bossState.charge === null ||
    p1ToP2Idx <= 0 ||
    p2ToP3Idx <= p1ToP2Idx ||
    !hasCausalAdvantageHit
  ) {
    throw new Error(
      `Deterministic f5_abyss_fume seed=${seed} failed to reach authentic Turn-1 P1->P2->P3 double-transition ` +
        `(turn=${String(afterTurn1.battle?.turn)}, phase=${String(bossState?.phase)}, ` +
        `hasCharge=${String(bossState?.charge != null)}, p1ToP2Idx=${String(p1ToP2Idx)}, ` +
        `p2ToP3Idx=${String(p2ToP3Idx)}, hasCausalAdvantageHit=${String(hasCausalAdvantageHit)})`,
    );
  }

  cachedTurn1F5AbyssFumeP3 = { seed, battleStart, state: afterTurn1 };
  return cachedTurn1F5AbyssFumeP3;
}

describe(
  'R14 5-Class Audit A Regressions (P0 Save Bypass, Unmasked R13 #4, Post-Battle Caps, Bench Phantom Cases & Spec Parity)',
  { timeout: 30_000 },
  () => {
  it('Audit A #1 [P0 · Class 4]: rejects Turn-2 Phase-3 else-branch bypass with damageDealt===0 and forged phase skipping while accepting genuine Turn-1 P1->P2->P3', () => {
    // 1A. Repro exact P0 bypass on f5_abyss_fume with zero-multi-phase party & damageDealt === 0
    const start = enterBoss(20001, 5, 'corrode_fume', ['seal_stele', 'seal_ink', 'ember_candle']);
    // Find a zero-damage active skill (seal_bulwark) on seal_stele
    const stele = start.party.members[0]!;
    const bulwarkIdx = stele.skillIds.indexOf('seal_bulwark');
    expect(bulwarkIdx).toBeGreaterThanOrEqual(0);
    const turn2Clean = step(start, { type: 'use_skill', skillIndex: bulwarkIdx }, CONTENT_PACK);
    expect(turn2Clean.phase).toBe('battle');
    expect(turn2Clean.battle?.turn).toBe(2);
    expect(turn2Clean.stats.damageDealt).toBe(0);
    assertSaveAccepted(turn2Clean, '1A clean Turn-2 baseline');

    const boss0 = turn2Clean.battle!.enemies[0]!;
    const spec = getBossArchetypeSpec('f5_abyss_fume')!;
    const p2Tr = spec.phaseTransitions.find((t) => t.phase === 2)!;
    const p3Tr = spec.phaseTransitions.find((t) => t.phase === 3)!;
    const p3ThresholdHp = Math.floor((boss0.maxHp * spec.phaseThresholdsBp[1]!) / 10000);
    const summonUnit = buildValidSummonUnit(
      'corrode_moss',
      boss0.powerScaleBp ?? 6100,
      p2Tr.summon!.scaleRatioBp,
      5,
      'enemy_summon_1_deadbeef',
    );
    const tamperedBoss: CreatureInstance = {
      ...boss0,
      hp: p3ThresholdHp,
      element: 'wood',
      shield: 68,
      def: boss0.def + (p2Tr.defDelta ?? 0) + (p3Tr.defDelta ?? 0),
      spd: boss0.spd + p2Tr.spdDelta + p3Tr.spdDelta,
      skillIds: [...p3Tr.phaseSkillIds!],
    };
    const forgedTurn2P3ZeroDmg: RunState = withConsistentBattleMeta({
      ...turn2Clean,
      battle: {
        ...turn2Clean.battle!,
        enemies: [tamperedBoss, ...turn2Clean.battle!.enemies.slice(1), summonUnit],
        bossState: {
          ...turn2Clean.battle!.bossState!,
          phase: 3,
          summonCount: 1,
          turnsSinceCharge: 0,
          charge: buildChargeFromSpec('f5_abyss_fume', 3, 2),
        },
      },
      lastEvents: [
        {
          type: 'boss_phase_changed',
          bossUid: boss0.uid,
          archetypeId: 'f5_abyss_fume',
          fromPhase: 2,
          toPhase: 3,
          shieldGained: p3Tr.shieldGain,
          spdDelta: p3Tr.spdDelta,
        },
        {
          type: 'boss_element_shifted',
          bossUid: boss0.uid,
          fromElement: 'water',
          toElement: 'wood',
          phase: 3,
        },
        {
          type: 'boss_charge_started',
          bossUid: boss0.uid,
          ultimateId: 'abyss_fume_cataclysm',
          element: 'wood',
          remainingTurns: 2,
          shieldGained: 44,
          interruptKinds: ['counter_element', 'shield_break'],
        },
      ],
    });
    assertSaveRejected(forgedTurn2P3ZeroDmg, '1A P0 Turn-2 Phase-3 else-branch bypass (damageDealt=0)');

    // 1B. Even if damageDealt is forged high + party has multi-phase capability (echo_well) + enemyShieldBroken=true,
    //     forging Turn-2 P3 else-branch WITHOUT boss_phase_changed(1->2) (when no on_enter damage exists) or WITHOUT boss damage event MUST be rejected!
    const echoStart = enterBoss(20001, 5, 'corrode_fume', ['echo_well', 'seal_stele', 'corrode_mercury']);
    const echoT2 = step(echoStart, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const echoBoss0 = echoT2.battle!.enemies[0]!;
    const echoSummon = buildValidSummonUnit(
      'corrode_moss',
      echoBoss0.powerScaleBp ?? 6100,
      p2Tr.summon!.scaleRatioBp,
      5,
      'enemy_summon_1_cafebabe',
    );
    const forgedNoP1ToP2: RunState = withConsistentBattleMeta({
      ...echoT2,
      stats: { ...echoT2.stats, damageDealt: 60 },
      battle: {
        ...echoT2.battle!,
        enemyShieldBroken: true,
        brokenEnemyUids: [echoBoss0.uid],
        enemies: [
          {
            ...echoBoss0,
            hp: Math.floor((echoBoss0.maxHp * spec.phaseThresholdsBp[1]!) / 10000),
            element: 'wood',
            shield: 68,
            def: echoBoss0.def + (p2Tr.defDelta ?? 0) + (p3Tr.defDelta ?? 0),
            spd: echoBoss0.spd + p2Tr.spdDelta + p3Tr.spdDelta,
            skillIds: [...p3Tr.phaseSkillIds!],
          },
          ...echoT2.battle!.enemies.slice(1),
          echoSummon,
        ],
        bossState: {
          ...echoT2.battle!.bossState!,
          phase: 3,
          summonCount: 1,
          turnsSinceCharge: 0,
          charge: buildChargeFromSpec('f5_abyss_fume', 3, 2),
        },
      },
      lastEvents: [
        {
          type: 'boss_phase_changed',
          bossUid: echoBoss0.uid,
          archetypeId: 'f5_abyss_fume',
          fromPhase: 2,
          toPhase: 3,
          shieldGained: p3Tr.shieldGain,
          spdDelta: p3Tr.spdDelta,
        },
        {
          type: 'boss_element_shifted',
          bossUid: echoBoss0.uid,
          fromElement: 'water',
          toElement: 'wood',
          phase: 3,
        },
        {
          type: 'boss_charge_started',
          bossUid: echoBoss0.uid,
          ultimateId: 'abyss_fume_cataclysm',
          element: 'wood',
          remainingTurns: 2,
          shieldGained: 44,
          interruptKinds: ['counter_element', 'shield_break'],
        },
      ],
    });
    assertSaveRejected(forgedNoP1ToP2, '1B forged Turn-2 P3 else-branch missing 1->2 & prior boss damage');

    // 1B2. Even when 1->2 IS present with a single damage event BEFORE 1->2, omitting any damage event BETWEEN 1->2 and 2->3 MUST be rejected!
    const forgedZeroP2Damage: RunState = {
      ...forgedNoP1ToP2,
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: echoT2.party.members[0]!.uid,
          targetUid: echoBoss0.uid,
          skillId: echoT2.party.members[0]!.skillIds[0]!,
          damage: 1,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'boss_phase_changed',
          bossUid: echoBoss0.uid,
          archetypeId: 'f5_abyss_fume',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: p2Tr.shieldGain,
          spdDelta: p2Tr.spdDelta,
        },
        ...forgedNoP1ToP2.lastEvents,
      ],
    };
    assertSaveRejected(forgedZeroP2Damage, '1B2 forged Turn-2 P3 with zero damage between 1->2 and 2->3');

    // 1C. Positive control: Genuine Turn-1 P1->P2->P3 on deterministic f5_abyss_fume battle MUST save & load cleanly!
    const legitDouble = getAuthenticTurn1F5AbyssFumeP3();
    const legitDoubleT2 = legitDouble.state;
    expect(legitDouble.battleStart.battle?.turn).toBe(1);
    expect(legitDouble.battleStart.battle?.bossState?.phase).toBe(1);
    expect(legitDoubleT2.battle?.turn).toBe(2);
    expect(legitDoubleT2.battle?.bossState?.phase).toBe(3);
    expect(legitDoubleT2.battle?.bossState?.charge).not.toBeNull();
    const p1ToP2Idx1C = legitDoubleT2.lastEvents.findIndex(
      (ev) => ev.type === 'boss_phase_changed' && ev.fromPhase === 1 && ev.toPhase === 2,
    );
    const p2ToP3Idx1C = legitDoubleT2.lastEvents.findIndex(
      (ev) => ev.type === 'boss_phase_changed' && ev.fromPhase === 2 && ev.toPhase === 3,
    );
    expect(p1ToP2Idx1C).toBeGreaterThan(0);
    expect(p2ToP3Idx1C).toBeGreaterThan(p1ToP2Idx1C);
    assertSaveAccepted(legitDoubleT2, `1C genuine Turn-1 P1->P2->P3 on f5_abyss_fume seed=${legitDouble.seed}`);

    // 1D. Positive control: Genuine on_enter P1->P2 at battle entry + Turn-1 active skill P2->P3 MUST save & load cleanly!
    const onEnterStart = enterBoss(
      20001,
      5,
      'corrode_fume',
      ['echo_chime', 'echo_well', 'corrode_mercury'],
      [],
      (st) => ({
        ...st,
        party: {
          ...st.party,
          members: st.party.members.map((m, idx) =>
            idx === 0 ? { ...m, hp: 220, maxHp: 220, atk: 150, def: 30, spd: 30 } : { ...m, hp: 220, maxHp: 220, def: 30 },
          ),
        },
      }),
    );
    expect(onEnterStart.battle?.turn).toBe(1);
    expect(onEnterStart.battle?.bossState?.phase).toBe(2);
    const onEnterT2P3 = step(onEnterStart, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(onEnterT2P3.battle?.turn).toBe(2);
    expect(onEnterT2P3.battle?.bossState?.phase).toBe(3);
    assertSaveAccepted(onEnterT2P3, '1D genuine on_enter P1->P2 then Turn-1 P2->P3');
  });

  it('Audit A #6 [P1 · Class 4]: exercises unmasked Turn-2 minInterruptTurn (R13 #4) and caps post-battle explore/victory interrupt selfDamage & ultimate totalDamage', () => {
    // 2A. Unmasked R13 #4 on Turn-2 f5_abyss_fume P3 (charge !== null via chargeOnEnter) with causal advantage attack + boss_charge_interrupted -> boss_phase_changed(2->3) -> shift -> charge_started
    const { battleStart: legitStart2A, state: legitT2P3 } = getAuthenticTurn1F5AbyssFumeP3();
    expect(legitStart2A.battle?.bossState?.phase).toBe(1);
    expect(legitT2P3.battle?.turn).toBe(2);
    expect(legitT2P3.battle?.bossState?.phase).toBe(3);
    const bossUid = legitT2P3.battle!.enemies[0]!.uid;
    const p2ToP3Idx = legitT2P3.lastEvents.findIndex(
      (ev) => ev.type === 'boss_phase_changed' && ev.fromPhase === 2 && ev.toPhase === 3,
    );
    expect(p2ToP3Idx).toBeGreaterThan(0);
    const hasCausalAdvHitBeforeP3 = legitT2P3.lastEvents
      .slice(0, p2ToP3Idx)
      .some(
        (ev) =>
          ev.type === 'attack_resolved' &&
          ev.targetUid === bossUid &&
          ev.relation === 'advantage',
      );
    expect(hasCausalAdvHitBeforeP3).toBe(true);
    // Insert a forged boss_charge_interrupted(phase: 1, reason: counter_element) RIGHT BEFORE boss_phase_changed(2->3).
    // All other guards pass (causal advantage hit exists before it, chargeOnEnter P3 transition + shift + charge_started exist after it!),
    // so ONLY minInterruptTurn === 3 rejects this!
    const forgedUnmaskedTurn2Int: RunState = {
      ...legitT2P3,
      lastEvents: [
        ...legitT2P3.lastEvents.slice(0, p2ToP3Idx),
        {
          type: 'boss_charge_interrupted',
          bossUid,
          ultimateId: 'abyss_fume_cataclysm',
          reason: 'counter_element',
          selfDamage: 4,
          weaknessApplied: 0,
          vulnerableApplied: 0,
          phase: 1,
        } satisfies SimEvent,
        ...legitT2P3.lastEvents.slice(p2ToP3Idx),
      ],
    };
    assertSaveRejected(forgedUnmaskedTurn2Int, '2A unmasked Turn-2 P3 forged boss_charge_interrupted (only minInterruptTurn catches it)');
    // Unmasking proof: raising ONLY battle.turn from 2 -> 3 (with matching Turn-3 intents) passes ALL other save-validator guards,
    // confirming that minInterruptTurn === 3 is genuinely the sole guard rejecting forgedUnmaskedTurn2Int.
    const unmaskedTurn3Control: RunState = {
      ...forgedUnmaskedTurn2Int,
      battle: {
        ...forgedUnmaskedTurn2Int.battle!,
        turn: 3,
        enemyIntents: buildEnemyIntents(
          forgedUnmaskedTurn2Int.battle!.enemies,
          forgedUnmaskedTurn2Int.party.members[forgedUnmaskedTurn2Int.party.activeIndex],
          3,
          CONTENT_PACK,
          forgedUnmaskedTurn2Int.battle!.skillCooldowns,
          forgedUnmaskedTurn2Int.party.members.filter((m) => m.hp > 0).length,
          forgedUnmaskedTurn2Int.party.members,
          10000,
          forgedUnmaskedTurn2Int.battle!.bossState,
        ),
      },
    };
    assertSaveAccepted(
      unmaskedTurn3Control,
      '2A unmasking proof: identical forged interrupt at turn=3 passes all non-minInterruptTurn guards',
    );

    // 2B. Post-battle explore save: forged boss_charge_interrupted selfDamage > stats.damageDealt / maxBacklash AND forged boss_ultimate_unleashed totalDamage > stats.damageTaken MUST be rejected!
    const ck3 = prepareFloor3BossCheckpoint(null, 'f3_abyss');
    let postBossExplore = step(ck3.preBossState, { type: 'move', dir: ck3.entryDir }, CONTENT_PACK);
    const m3 = new BattleUiMirror();
    for (let t = 0; t < 25 && postBossExplore.phase === 'battle'; t += 1) {
      postBossExplore = step(
        postBossExplore,
        decideBossBattleAction(postBossExplore, m3).simInput,
        CONTENT_PACK,
      );
    }
    expect(postBossExplore.phase).toBe('explore');
    const defeatEv = postBossExplore.lastEvents.find((ev) => ev.type === 'boss_defeated');
    expect(defeatEv).toBeDefined();
    assertSaveAccepted(postBossExplore, '2B clean post-boss explore save');

    const forgedPostBossSelfDmg: RunState = {
      ...postBossExplore,
      lastEvents: [
        {
          type: 'boss_charge_interrupted',
          bossUid: defeatEv!.bossUid,
          ultimateId: 'abyss_deluge',
          reason: 'shield_break',
          selfDamage: postBossExplore.stats.damageDealt + 500,
          weaknessApplied: 2,
          vulnerableApplied: 2,
          phase: 2,
        } satisfies SimEvent,
        ...postBossExplore.lastEvents,
      ],
    };
    assertSaveRejected(forgedPostBossSelfDmg, '2B post-boss explore forged boss_charge_interrupted selfDamage > damageDealt');

    const forgedPostBossSelfDmgOverMaxBacklash: RunState = {
      ...postBossExplore,
      stats: { ...postBossExplore.stats, damageDealt: 999_999 },
      lastEvents: [
        {
          type: 'boss_charge_interrupted',
          bossUid: defeatEv!.bossUid,
          ultimateId: 'abyss_deluge',
          reason: 'shield_break',
          selfDamage: 5000,
          weaknessApplied: 2,
          vulnerableApplied: 2,
          phase: 2,
        } satisfies SimEvent,
        ...postBossExplore.lastEvents,
      ],
    };
    assertSaveRejected(forgedPostBossSelfDmgOverMaxBacklash, '2B post-boss explore forged boss_charge_interrupted selfDamage > species maxBacklash');

    // Positive control for high-scale/F10+ post-battle interrupt selfDamage within 50000 bp (5x) ceiling (must NOT false-reject)
    const highScalePostBossSelfDmg: RunState = {
      ...postBossExplore,
      lastEvents: [
        {
          type: 'boss_charge_interrupted',
          bossUid: defeatEv!.bossUid,
          ultimateId: 'abyss_deluge',
          reason: 'shield_break',
          selfDamage: 50,
          weaknessApplied: 2,
          vulnerableApplied: 2,
          phase: 2,
        } satisfies SimEvent,
        ...postBossExplore.lastEvents,
      ],
    };
    assertSaveAccepted(highScalePostBossSelfDmg, '2B post-boss explore high-scale (<=50000 bp) boss_charge_interrupted accepted');

    const forgedPostBossUltDmg: RunState = {
      ...postBossExplore,
      lastEvents: [
        {
          type: 'boss_ultimate_unleashed',
          bossUid: defeatEv!.bossUid,
          ultimateId: 'abyss_deluge',
          element: 'water',
          totalDamage: postBossExplore.stats.damageTaken + 500,
          targetsHit: 3,
          phase: 2,
          targetRow: 'all',
        } satisfies SimEvent,
        ...postBossExplore.lastEvents,
      ],
    };
    assertSaveRejected(forgedPostBossUltDmg, '2B post-boss explore forged boss_ultimate_unleashed totalDamage > damageTaken');

    // 2C. Audit 0b5d854b #1 [P1 · Class 4]: min_weakness interrupt MUST reject 1-stack weakness_applied (totalWeakness=1 < minWeakSpec=2)
    //     where backlashWeakness(+2) inflates post-interrupt boss.weakness to 3!
    const kilnStart = enterBoss(20001, 3, 'ember_kiln', ['seal_stele', 'echo_well', 'corrode_mercury']);
    const kilnT2 = step(kilnStart, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(kilnT2.battle?.turn).toBe(2);
    expect(kilnT2.battle?.bossState?.charge).not.toBeNull();
    // Turn 2 -> Turn 3: cast non-damaging switch so we get a genuine Turn-3 state, then forge 1-stack weakness_applied + min_weakness interrupt
    const kilnT3 = step(kilnT2, { type: 'switch_active', memberIndex: 0 }, CONTENT_PACK);
    expect(kilnT3.battle?.turn).toBe(3);
    const kilnBoss = kilnT3.battle!.enemies[0]!;
    const forgedLowWeakInterrupt: RunState = withConsistentBattleMeta({
      ...kilnT3,
      stats: { ...kilnT3.stats, damageDealt: Math.max(kilnT3.stats.damageDealt, 10) },
      battle: {
        ...kilnT3.battle!,
        enemies: [
          { ...kilnBoss, weakness: 3, hp: Math.max(1, kilnBoss.hp - 4) },
          ...kilnT3.battle!.enemies.slice(1),
        ],
        bossState: {
          ...kilnT3.battle!.bossState!,
          charge: null,
          turnsSinceCharge: 0,
        },
      },
      lastEvents: [
        {
          type: 'weakness_applied',
          targetUid: kilnBoss.uid,
          stacks: 1,
          totalWeakness: 1,
        } satisfies SimEvent,
        {
          type: 'boss_charge_interrupted',
          bossUid: kilnBoss.uid,
          ultimateId: 'kiln_inferno',
          reason: 'min_weakness',
          selfDamage: 4,
          weaknessApplied: 2,
          vulnerableApplied: 2,
          phase: 1,
        } satisfies SimEvent,
      ],
    });
    assertSaveRejected(forgedLowWeakInterrupt, '2C forged min_weakness interrupt from totalWeakness=1 (< minWeakSpec=2)');
  });

  it('Audit A #5 & #7 [P1 · Class 1/3]: boss-bench has zero phantom F5 cases (exact 5 registered archetypes) and docs/BOSSES.md consistently documents all 5 live bosses', () => {
    const registeredIds = Object.keys(BOSS_ARCHETYPE_REGISTRY).sort();
    const benchIds = BOSS_CASES.map((c) => c.id).sort();
    expect(benchIds).toEqual(registeredIds);
    expect(BOSS_CASES).toHaveLength(5);
    for (const c of BOSS_CASES) {
      const resolved = resolveBossArchetype(c.floor, '', c.leadSpeciesId);
      expect(resolved?.archetypeId, `bench case ${c.id} must resolve to its own registered archetype`).toBe(c.id);
    }

    const docsText = readFileSync(resolve(process.cwd(), 'docs/BOSSES.md'), 'utf8');
    expect(docsText).not.toContain('全部四尊已上线首领');
    expect(docsText).toContain('f3_abyss,f3_kiln,f3_fume,f5_warden_brazier,f5_abyss_fume');

    // Quick 1-run default benchmark (no explicit bossIds) runs exactly the 5 real bosses (15 rows)
    const defaultReport = runBossBenchmark({ runs: 1, seed: 20001 });
    expect(defaultReport.bossIds).toHaveLength(5);
    expect(defaultReport.rows).toHaveLength(15);
  }, 20_000);

  it('Audit A #9 [P2 · Class 5]: storage.ts boss charge specs stay in strict 1:1 parity with BOSS_ARCHETYPE_REGISTRY across all 5 bosses and phases', () => {
    const archetypeIds = Object.keys(BOSS_ARCHETYPE_REGISTRY) as BossArchetypeId[];
    expect(archetypeIds.sort()).toEqual([
      'f3_abyss',
      'f3_fume',
      'f3_kiln',
      'f5_abyss_fume',
      'f5_warden_brazier',
    ]);
    for (const archId of archetypeIds) {
      const spec = getBossArchetypeSpec(archId)!;
      const entered = enterBoss(20001, spec.floor as 3 | 5, spec.leadSpeciesIds[0]!, [
        'seal_stele',
        'echo_well',
        'corrode_mercury',
      ]);
      expect(entered.battle?.bossState?.archetypeId).toBe(archId);
      // Step 1 real non-damaging turn via switch_active so P1 charge opens authentically on Turn 2
      const p1Turn2 = step(entered, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
      expect(p1Turn2.phase).toBe('battle');
      expect(p1Turn2.battle?.turn).toBe(2);
      const p1Charge = p1Turn2.battle?.bossState?.charge;
      expect(p1Charge, `P1 charge should open on Turn 2 for ${archId}`).not.toBeNull();
      assertSaveAccepted(p1Turn2, `parity P1 charge accepted for ${archId}`);

      // Verify spec-to-runtime parity AND that mutating basePower by +1 is rejected by storage.ts
      const expectedCharge = buildChargeFromSpec(archId, 1, p1Charge!.remainingTurns);
      expect(p1Charge).toEqual(expectedCharge);

      const mutatedPower: RunState = {
        ...p1Turn2,
        battle: {
          ...p1Turn2.battle!,
          bossState: {
            ...p1Turn2.battle!.bossState!,
            charge: { ...p1Charge!, basePower: p1Charge!.basePower + 1 },
          },
        },
      };
      assertSaveRejected(mutatedPower, `parity mutated basePower rejected for ${archId}`);
    }
  });
});
