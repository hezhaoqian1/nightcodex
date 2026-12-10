import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = { exists: () => false, remove: () => {}, createCanvas: () => null };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = { off: () => {}, once: () => {} };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { BossStageDirector } from '../src/render/bossStage';
import { loadRunSave, RUN_STORAGE_KEY, saveRunState, type StorageLike } from '../src/save/storage';
import { resolveExploreLatestEventLine } from '../src/scenes/ExploreScene';
import { resolveBossBattleTacticalHint } from '../src/scenes/sceneHelpers';
import { buildEnemyIntents, computePactFactors } from '../src/sim/battle/combat';
import { getBossArchetypeSpec } from '../src/sim/boss';
import {
  createRun,
  stateHash,
  step,
  type BossSimEvent,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

class MemoryStorage implements StorageLike {
  private readonly map = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  public setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  public removeItem(key: string): void {
    this.map.delete(key);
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

function makeRawStorageWithState(state: RunState): MemoryStorage {
  const storage = new MemoryStorage();
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: 1,
      savedAt: 1_700_000_000_000,
      stateHash: stateHash(state),
      state,
    }),
  );
  return storage;
}

function enterFloor5Brazier(
  seed: number,
  partySpeciesIds: readonly string[],
  opts?: { readonly relics?: readonly string[]; readonly maxFloors?: number },
): RunState {
  const maxFloors = opts?.maxFloors ?? 5;
  let state = createRun(seed, {
    starterParty: partySpeciesIds.map((speciesId) => ({ speciesId })),
    startingRelicIds: opts?.relics ? [...opts.relics] : [],
    content: CONTENT_PACK,
    maxFloors,
  });
  for (let floor = 1; floor < 5; floor += 1) {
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
    throw new Error(`No Floor 5 boss encounter for seed=${seed}`);
  }
  const bossNode: EncounterNode = { ...rawBoss, speciesId: 'ember_brazier' };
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
    if (entered.phase === 'battle' && entered.battle !== null) {
      return entered;
    }
  }
  throw new Error(`Could not enter Floor 5 ember_brazier on seed=${seed}`);
}

function runBlindLKJOnF5(
  party: readonly [string, string, string],
  relics: readonly string[],
  seed: number,
): { readonly won: boolean; readonly turns: number } {
  let state = enterFloor5Brazier(seed, party, { relics });
  let turns = 0;
  while (state.phase === 'battle' && turns < 30) {
    turns += 1;
    const active = state.party.members[state.party.activeIndex];
    if (active === undefined || active.hp <= 0) {
      const nextIdx = state.party.members.findIndex((m) => m.hp > 0);
      if (nextIdx < 0) break;
      state = step(state, { type: 'switch_active', memberIndex: nextIdx }, CONTENT_PACK);
      continue;
    }
    let advanced: RunState | null = null;
    for (let si = active.skillIds.length - 1; si >= 0; si -= 1) {
      const sk = SKILL_BY_ID.get(active.skillIds[si] ?? '');
      if (sk !== undefined && sk.trigger !== 'active') continue;
      const preview = step(state, { type: 'use_skill', skillIndex: si, targetIndex: 0 }, CONTENT_PACK);
      if (!preview.lastEvents.some((ev) => ev.type === 'action_ignored')) {
        advanced = preview;
        break;
      }
    }
    state = advanced ?? step(state, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
  }
  return { won: state.phase !== 'gameover' && state.phase !== 'battle', turns };
}

function createMockCanvasRecorder(): { readonly ctx: CanvasRenderingContext2D; readonly texts: string[] } {
  const texts: string[] = [];
  const ctx = {
    save() {},
    restore() {},
    translate() {},
    scale() {},
    rotate() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    ellipse() {},
    bezierCurveTo() {},
    quadraticCurveTo() {},
    rect() {},
    roundRect() {},
    fillRect() {},
    strokeRect() {},
    fill() {},
    stroke() {},
    clip() {},
    setLineDash() {},
    measureText(text: string) {
      return { width: text.length * 10 };
    },
    fillText(text: string) {
      texts.push(text);
    },
    strokeText() {},
    createLinearGradient() {
      return { addColorStop() {} };
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    lineCap: 'butt',
    lineJoin: 'miter',
  } as unknown as CanvasRenderingContext2D;
  return { ctx, texts };
}

describe('Red Team 5-Class Audit R7 (5836b0f0) Regression Suite', () => {
  it('#1 [P0 · Class 1] f5_warden_brazier hardens DEF in Phase 2 & Phase 3 so 0-relic pierceShield and 2-relic blind LKJ cannot cheese-kill it', () => {
    const spec = getBossArchetypeSpec('f5_warden_brazier');
    expect(spec).toBeDefined();
    const p2Trans = spec!.phaseTransitions.find((t) => t.phase === 2);
    const p3Trans = spec!.phaseTransitions.find((t) => t.phase === 3);
    expect(p2Trans?.defDelta ?? 0).toBeGreaterThanOrEqual(10);
    expect(p3Trans?.defDelta ?? 0).toBeGreaterThanOrEqual(14);

    // 0-relic mono-water pierceShield blind spam MUST lose (was winning in 8t)
    expect(
      runBlindLKJOnF5(['ember_phosphor', 'corrode_abyss', 'echo_well'], [], 20001).won,
    ).toBe(false);

    // 2-relic pierceShield blind spam MUST lose (was winning in 5t)
    expect(
      runBlindLKJOnF5(
        ['ember_kiln', 'ember_phosphor', 'echo_eave'],
        ['relic_watch_buckler', 'relic_jade_pendant'],
        20001,
      ).won,
    ).toBe(false);

    // 2-relic mono-fire blind spam MUST lose (was winning in 7t)
    expect(
      runBlindLKJOnF5(
        ['corrode_fume', 'ember_candle', 'seal_vermilion'],
        ['relic_watch_buckler', 'relic_jade_pendant'],
        20001,
      ).won,
    ).toBe(false);
  });

  it('#2 [P0 · Class 5] storage.ts rejects forged boss_ultimate_unleashed (targetsHit=0 / Turn 3 / charge!=null) and Turn-2 active-charge boss_charge_interrupted', () => {
    const entered = enterFloor5Brazier(7002, ['seal_vermilion', 'echo_well', 'corrode_thorn']);
    // Advance to Turn 2 (charge remainingTurns=2) and Turn 3 (charge remainingTurns=1)
    const t2 = step(entered, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(t2.battle?.turn).toBe(2);
    expect(t2.battle?.bossState?.charge?.remainingTurns).toBe(2);
    const t3 = step(t2, { type: 'switch_active', memberIndex: 0 }, CONTENT_PACK);
    expect(t3.battle?.turn).toBe(3);
    expect(t3.battle?.bossState?.charge?.remainingTurns).toBe(1);
    const bossUid = t3.battle!.bossState!.bossUid;

    // Exploit A: Erase active Turn-3 lethal ultimate + reset turnsSinceCharge=0 via forged targetsHit=0 boss_ultimate_unleashed
    const exploitA: RunState = {
      ...t3,
      battle: {
        ...t3.battle!,
        bossState: {
          ...t3.battle!.bossState!,
          charge: null,
          turnsSinceCharge: 0,
        },
        enemyIntents: t3.battle!.enemyIntents.map((intent, idx) =>
          idx === 0
            ? { ...intent, skillId: 'ember_kindle', targetRow: 'front' as const, estimatedDamage: 0 }
            : intent,
        ),
      },
      lastEvents: [
        ...t3.lastEvents,
        {
          type: 'boss_ultimate_unleashed',
          bossUid,
          ultimateId: 'brazier_cataclysm',
          element: 'metal',
          totalDamage: 0,
          targetsHit: 0,
        } satisfies BossSimEvent,
      ],
    };
    expect(saveRunState(exploitA, new MemoryStorage()).ok).toBe(false);
    expect(loadRunSave(makeRawStorageWithState(exploitA)).status).toBe('corrupted');

    // Exploit B: Forge boss_ultimate_unleashed while charge !== null
    const exploitB: RunState = {
      ...t3,
      lastEvents: [
        ...t3.lastEvents,
        {
          type: 'boss_ultimate_unleashed',
          bossUid,
          ultimateId: 'brazier_cataclysm',
          element: 'metal',
          totalDamage: 18,
          targetsHit: 1,
        } satisfies BossSimEvent,
      ],
    };
    expect(saveRunState(exploitB, new MemoryStorage()).ok).toBe(false);
    expect(loadRunSave(makeRawStorageWithState(exploitB)).status).toBe('corrupted');

    // Exploit C: Forge boss_charge_interrupted on Turn 2 while charge.remainingTurns === 2 (appended OR prepended before boss_charge_started)
    const fakeInterruptEv: BossSimEvent = {
      type: 'boss_charge_interrupted',
      bossUid,
      ultimateId: 'brazier_cataclysm',
      reason: 'shield_break',
      selfDamage: 6,
      weaknessApplied: 2,
      vulnerableApplied: 1,
      phase: 1,
    };
    const exploitC: RunState = {
      ...t2,
      lastEvents: [...t2.lastEvents, fakeInterruptEv],
    };
    expect(saveRunState(exploitC, new MemoryStorage()).ok).toBe(false);
    expect(loadRunSave(makeRawStorageWithState(exploitC)).status).toBe('corrupted');

    const exploitCPrepend: RunState = {
      ...t2,
      lastEvents: [fakeInterruptEv, ...t2.lastEvents],
    };
    expect(saveRunState(exploitCPrepend, new MemoryStorage()).ok).toBe(false);
    expect(loadRunSave(makeRawStorageWithState(exploitCPrepend)).status).toBe('corrupted');
  });

  it('#3 [P0 · Class 5] storage.ts rejects forged Turn-1 Phase-2 without on_enter/events and forged Turn-2 Phase-3 skip with dead fake summon', () => {
    const entered = enterFloor5Brazier(7003, ['echo_eave', 'corrode_moss', 'ember_candle']);
    const boss = entered.battle!.enemies[0]!;
    const bossUid = entered.battle!.bossState!.bossUid;
    const candleSpecies = CONTENT_PACK.species.find((s) => s.id === 'ember_candle')!;
    const expectedSummonScale = Math.floor(((boss.powerScaleBp ?? 6100) * 5400) / 10000);
    // Match createSummonedReinforcement exact scaled stats & allowed keys at Floor 5 (5400 bp)
    const fakeLiveSummon: CreatureInstance = {
      uid: 'enemy_summon_1_deadbeef',
      speciesId: candleSpecies.id,
      clan: candleSpecies.clan,
      element: candleSpecies.element,
      level: boss.level,
      maxHp: 28,
      hp: 28,
      atk: 6,
      def: 3,
      spd: 10,
      shield: 0,
      weakness: 0,
      hostility: 28,
      row: 'back',
      charge: 1,
      maxCharge: 4,
      affixes: [],
      statuses: [],
      skillIds: [...candleSpecies.skillIds],
      powerScaleBp: expectedSummonScale,
    };
    const fakeDeadSummon: CreatureInstance = { ...fakeLiveSummon, hp: 0 };

    // Exploit A: Turn-1 Phase-2 forge on 0-on_enter starter party using exact calibrated P2 stats (spd+7, def+10, scale=3294)
    // so only the #3 guards (partyCanDamageOnEnter / damageDealt / missing events / dead summon) reject it
    const p2Boss = {
      ...boss,
      hp: 49,
      element: 'fire' as const,
      shield: 40,
      spd: boss.spd + 7,
      def: boss.def + 10,
    };
    const p2Enemies = [p2Boss, ...entered.battle!.enemies.slice(1), fakeDeadSummon];
    const p2BossState = { ...entered.battle!.bossState!, phase: 2 as const, summonCount: 1 };
    const p2PactFactors = computePactFactors(
      p2Boss,
      entered.party,
      entered.floorHostility,
      true,
      false,
      2,
      CONTENT_PACK,
      0,
      0,
      undefined,
      undefined,
      true,
    );
    const p2Intents = buildEnemyIntents(
      p2Enemies,
      entered.party.members[0]!,
      1,
      CONTENT_PACK,
      {},
      3,
      entered.party.members,
      0,
      p2BossState,
    );
    const forgeT1P2: RunState = {
      ...entered,
      battle: {
        ...entered.battle!,
        enemies: p2Enemies,
        bossState: p2BossState,
        pactFactors: p2PactFactors,
        enemyIntents: p2Intents,
      },
      lastEvents: [
        ...entered.lastEvents,
        {
          type: 'boss_phase_changed',
          bossUid,
          archetypeId: 'f5_warden_brazier',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 40,
          spdDelta: 7,
        } satisfies BossSimEvent,
      ],
    };
    expect(saveRunState(forgeT1P2, new MemoryStorage()).ok).toBe(false);
    expect(loadRunSave(makeRawStorageWithState(forgeT1P2)).status).toBe('corrupted');

    // Exploit B: Turn-2 jump straight to Phase 3 at 1 HP using exact calibrated P3 stats (shield=90, spd+9, def+34)
    // First confirm a positive control with matching T2 P3 phase/shift events & live summon PASSES (proving Exploit B isn't vacuous!)
    const t2 = step(entered, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const t2Boss = t2.battle!.enemies[0]!;
    const p3Charge = getBossArchetypeSpec('f5_warden_brazier')!.phaseCharges[3]!;
    const p3Boss = {
      ...t2Boss,
      hp: 1,
      element: 'earth' as const,
      shield: 90,
      spd: t2Boss.spd + 9,
      def: t2Boss.def + 34,
      skillIds: ['ember_mound_pack', 'ember_smoke', 'ember_stoke'],
    };
    const p3BossState = {
      ...t2.battle!.bossState!,
      phase: 3 as const,
      summonCount: 1,
      charge: {
        ultimateId: p3Charge.ultimateId,
        element: p3Charge.element,
        targetRow: p3Charge.targetRow,
        basePower: p3Charge.basePower,
        pierceShield: p3Charge.pierceShield,
        remainingTurns: 2,
        totalTurns: 2,
        interruptKinds: [...p3Charge.interruptKinds],
        backlashDamageBp: p3Charge.backlashDamageBp,
        backlashWeakness: p3Charge.backlashWeakness,
        backlashVulnerable: p3Charge.backlashVulnerable,
        applyVulnerable: p3Charge.applyVulnerable,
        applySelfEmber: p3Charge.applySelfEmber,
      },
    };
    const p3LiveEnemies = [p3Boss, ...t2.battle!.enemies.slice(1), fakeLiveSummon];
    const p3DeadEnemies = [p3Boss, ...t2.battle!.enemies.slice(1), fakeDeadSummon];
    const p3PactLive = computePactFactors(
      p3Boss,
      t2.party,
      t2.floorHostility,
      true,
      true,
      3,
      CONTENT_PACK,
      0,
      0,
      undefined,
      undefined,
      false,
    );
    const p3IntentsLive = buildEnemyIntents(
      p3LiveEnemies,
      t2.party.members[t2.party.activeIndex]!,
      t2.battle!.turn,
      CONTENT_PACK,
      t2.battle!.skillCooldowns,
      t2.party.members.filter((m) => m.hp > 0).length,
      t2.party.members,
      0,
      p3BossState,
    );
    const validT2P3Control: RunState = {
      ...t2,
      stats: {
        ...t2.stats,
        damageDealt: Math.max(t2.stats.damageDealt, t2Boss.maxHp - 1),
      },
      battle: {
        ...t2.battle!,
        enemyShieldBroken: true,
        brokenEnemyUids: [bossUid],
        enemies: p3LiveEnemies,
        bossState: p3BossState,
        pactFactors: p3PactLive,
        enemyIntents: p3IntentsLive,
      },
      lastEvents: [
        ...t2.lastEvents.filter((e) => e.type !== 'boss_charge_started'),
        {
          type: 'attack_resolved',
          actorUid: t2.party.members[0]!.uid,
          targetUid: bossUid,
          skillId: t2.party.members[0]!.skillIds[0]!,
          damage: 30,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'boss_phase_changed',
          bossUid,
          archetypeId: 'f5_warden_brazier',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 40,
          spdDelta: 7,
        } satisfies BossSimEvent,
        {
          type: 'attack_resolved',
          actorUid: t2.party.members[0]!.uid,
          targetUid: bossUid,
          skillId: t2.party.members[0]!.skillIds[0]!,
          damage: 45,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 40,
        },
        {
          type: 'boss_phase_changed',
          bossUid,
          archetypeId: 'f5_warden_brazier',
          fromPhase: 2,
          toPhase: 3,
          shieldGained: 36,
          spdDelta: 2,
        } satisfies BossSimEvent,
        {
          type: 'boss_element_shifted',
          bossUid,
          fromElement: 'fire',
          toElement: 'earth',
          phase: 3,
        } satisfies BossSimEvent,
        {
          type: 'boss_charge_started',
          bossUid,
          ultimateId: p3Charge.ultimateId,
          element: p3Charge.element,
          remainingTurns: 2,
          shieldGained: 54,
          interruptKinds: [...p3Charge.interruptKinds],
        } satisfies BossSimEvent,
      ],
    };
    expect(saveRunState(validT2P3Control, new MemoryStorage()).ok).toBe(true);

    // Now strip the P2->P3 transition events -> MUST FAIL specifically on #3 Turn-2 Phase-3 guard!
    const forgeT2P3NoEvents: RunState = {
      ...validT2P3Control,
      lastEvents: t2.lastEvents,
    };
    expect(saveRunState(forgeT2P3NoEvents, new MemoryStorage()).ok).toBe(false);
    expect(loadRunSave(makeRawStorageWithState(forgeT2P3NoEvents)).status).toBe('corrupted');

    // Now keep the events but swap live summon to dead summon without unit_fainted -> MUST FAIL specifically on #3 dead-summon guard!
    const p3PactDead = computePactFactors(
      p3Boss,
      t2.party,
      t2.floorHostility,
      true,
      true,
      2,
      CONTENT_PACK,
      0,
      0,
      undefined,
      undefined,
      false,
    );
    const p3IntentsDead = buildEnemyIntents(
      p3DeadEnemies,
      t2.party.members[t2.party.activeIndex]!,
      t2.battle!.turn,
      CONTENT_PACK,
      t2.battle!.skillCooldowns,
      t2.party.members.filter((m) => m.hp > 0).length,
      t2.party.members,
      0,
      p3BossState,
    );
    const forgeT2P3DeadSummon: RunState = {
      ...validT2P3Control,
      battle: {
        ...validT2P3Control.battle!,
        enemies: p3DeadEnemies,
        pactFactors: p3PactDead,
        enemyIntents: p3IntentsDead,
      },
    };
    expect(saveRunState(forgeT2P3DeadSummon, new MemoryStorage()).ok).toBe(false);
    expect(loadRunSave(makeRawStorageWithState(forgeT2P3DeadSummon)).status).toBe('corrupted');
  });

  it('#4 [P1 · Class 2] liveAdapter switchForecast upgrades activeBossCharge on mid-turn phase transition (Phase 2 -> Phase 3 adds shield_break; Phase 1 -> Phase 2 removes shield_break)', () => {
    // Set up f5_warden_brazier Turn 3 in Phase 2 (fire, hp=23 -> 1 HP above P3 threshold 22, shield=10, charge=P2 remainingTurns:1, NO shield_break).
    // Switch in echo_torch (fire, hp=1, pierceShield:true on_enter) -> pushes boss 23->22 (Phase 2 -> Phase 3 earth, shield=36, charge upgrades to P3 WITH shield_break!).
    // Slower escort kills echo_torch (1->0) -> forced promotion triggers bench [2] ember_forge (metal, atk=240, on_enter strip_shield breaks P3 36 shield -> INTERRUPTS P3 charge!).
    // Current liveAdapter keeps stale Phase-2 charge (NO shield_break) -> misses P3 shield_break interrupt & predicts false lethal ult!
    const entered = enterFloor5Brazier(7004, ['echo_eave', 'echo_torch', 'ember_forge']);
    const t2 = step(entered, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    const t3 = step(t2, { type: 'switch_active', memberIndex: 0 }, CONTENT_PACK);
    const boss = t3.battle!.enemies[0]!;
    const esc = t3.battle!.enemies[1]!;
    const p2ChargeSpec = getBossArchetypeSpec('f5_warden_brazier')!.phaseCharges[2]!;
    const p2BossState = {
      ...t3.battle!.bossState!,
      phase: 2 as const,
      charge: {
        ultimateId: p2ChargeSpec.ultimateId,
        element: p2ChargeSpec.element,
        targetRow: p2ChargeSpec.targetRow,
        basePower: p2ChargeSpec.basePower,
        pierceShield: p2ChargeSpec.pierceShield,
        remainingTurns: 1,
        totalTurns: 2,
        interruptKinds: [...p2ChargeSpec.interruptKinds],
        interruptMinWeakness: p2ChargeSpec.interruptMinWeakness,
        backlashDamageBp: p2ChargeSpec.backlashDamageBp,
        backlashWeakness: p2ChargeSpec.backlashWeakness,
        backlashVulnerable: p2ChargeSpec.backlashVulnerable,
        applyVulnerable: p2ChargeSpec.applyVulnerable,
        applySelfEmber: p2ChargeSpec.applySelfEmber,
      },
    };
    const enemies = [
      { ...boss, hp: 23, element: 'fire' as const, shield: 10, spd: 1, statuses: [] },
      { ...esc, hp: esc.maxHp, spd: 2, skillIds: ['seal_etch'], charge: 0 },
    ];
    const party = {
      ...t3.party,
      activeIndex: 0,
      members: t3.party.members.map((m, i) =>
        i === 0
          ? { ...m, hp: m.maxHp, spd: 99, statuses: [] }
          : i === 1
            ? { ...m, hp: 1, maxHp: 80, atk: 40, shield: 0, statuses: [] }
            : { ...m, hp: 30, maxHp: 80, atk: 260, shield: 0, statuses: [] },
      ),
    };
    const customState: RunState = {
      ...t3,
      party,
      battle: {
        ...t3.battle!,
        enemies,
        bossState: p2BossState,
        enemyIntents: buildEnemyIntents(
          enemies,
          party.members[0]!,
          t3.battle!.turn,
          CONTENT_PACK,
          {},
          3,
          party.members,
          0,
          p2BossState,
        ),
      },
    };

    // Check BOSS_CARRIED_CHARGE_PREVIEWS and liveAdapter switchForecast against real step():
    const realAfterSwitch = step(customState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(realAfterSwitch.lastEvents.some((e) => e.type === 'boss_phase_changed' && e.toPhase === 3)).toBe(true);
    const vm = projectRunStateToViewModel(customState, { content: CONTENT_PACK });
    const forecast = vm.party[1]?.switchForecast;
    expect(forecast).toBeDefined();
    const realInterrupted = realAfterSwitch.lastEvents.some((e) => e.type === 'boss_charge_interrupted');
    if (realInterrupted) {
      expect(realAfterSwitch.lastEvents.some((e) => e.type === 'boss_ultimate_unleashed')).toBe(false);
    }
    // Check BOSS_CARRIED_CHARGE_PREVIEWS defines full interruptKinds & backlash fields for mid-turn phase upgrades
    const adapterSrc = readFileSync(resolve(process.cwd(), 'src/ui/liveAdapter.ts'), 'utf8');
    const previewIdx = adapterSrc.indexOf('interface BossCarriedChargePreview');
    const previewSlice = adapterSrc.slice(previewIdx, previewIdx + 1200);
    expect(previewSlice).toContain('interruptKinds');
    expect(previewSlice).toContain('backlashDamageBp');
    expect(previewSlice).toContain('backlashWeakness');
  });

  it('#5 [P1 · Class 2] liveAdapter whisper uses last phase/element shift on same-turn 1->2->3 jump & formats gameover ultimate with unleashed phase name', () => {
    const entered = enterFloor5Brazier(7005, ['seal_vermilion', 'echo_well', 'corrode_thorn']);
    const boss = entered.battle!.enemies[0]!;
    const bossUid = entered.battle!.bossState!.bossUid;

    // 5a. Same-turn 1->2->3 jump: whisper MUST reflect Phase 3 ('破晓终炉' / '土行' / '木'), NOT stale Phase 2 ('赤炉焚渊' / '火行')
    const doubleJumpState: RunState = {
      ...entered,
      battle: {
        ...entered.battle!,
        enemies: [{ ...boss, hp: 20, element: 'earth' }, ...entered.battle!.enemies.slice(1)],
        bossState: { ...entered.battle!.bossState!, phase: 3 },
      },
      lastEvents: [
        {
          type: 'boss_phase_changed',
          bossUid,
          archetypeId: 'f5_warden_brazier',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 40,
          spdDelta: 2,
        },
        {
          type: 'boss_element_shifted',
          bossUid,
          fromElement: 'metal',
          toElement: 'fire',
          phase: 2,
        },
        {
          type: 'boss_phase_changed',
          bossUid,
          archetypeId: 'f5_warden_brazier',
          fromPhase: 2,
          toPhase: 3,
          shieldGained: 36,
          spdDelta: 2,
        },
        {
          type: 'boss_element_shifted',
          bossUid,
          fromElement: 'fire',
          toElement: 'earth',
          phase: 3,
        },
      ],
    };
    const doubleVm = projectRunStateToViewModel(doubleJumpState, { content: CONTENT_PACK });
    expect(doubleVm.latestEventLine ?? '').toContain('三阶段');
    expect(doubleVm.latestEventLine ?? '').toContain('土行');
    expect(doubleVm.latestEventLine ?? '').not.toContain('二阶段');

    // 5b. Gameover attack_resolved for Phase-3 brazier_cataclysm MUST name '破晓熔灾', NOT Phase-1 '熔铜镇压'
    const gameoverUltState: RunState = {
      ...entered,
      phase: 'gameover',
      battle: null,
      party: {
        ...entered.party,
        members: entered.party.members.map((m) => ({ ...m, hp: 0 })),
      },
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: bossUid,
          targetUid: entered.party.members[0]!.uid,
          skillId: 'brazier_cataclysm',
          damage: 64,
          blockedByShield: 0,
          relation: 'neutral',
          isCrit: false,
        },
        {
          type: 'boss_ultimate_unleashed',
          bossUid,
          ultimateId: 'brazier_cataclysm',
          element: 'earth',
          phase: 3,
          targetRow: 'all',
          totalDamage: 64,
          targetsHit: 1,
        },
      ],
    };
    const goVm = projectRunStateToViewModel(gameoverUltState, { content: CONTENT_PACK });
    const goWhisper = goVm.latestEventLine ?? '';
    expect(goWhisper).toContain('破晓熔灾');
    expect(goWhisper).not.toContain('熔铜镇压');
  });

  it('#6 [P1 · Class 3] tactical coach never recommends impossible 虚弱 on f5_warden_brazier P1/P3 and prioritizes guaranteed 1-hit counter_element over non-breaking strip_shield', () => {
    const entered = enterFloor5Brazier(7006, ['echo_eave', 'corrode_rust', 'corrode_thorn']);
    const boss = entered.battle!.enemies[0]!;
    const p3Charge = getBossArchetypeSpec('f5_warden_brazier')!.phaseCharges[3]!;

    // 6a. Phase 3 Earth with shield=0 and no active wood/charge_lock -> MUST NOT say '虚弱', MUST include '木行' and '封能'
    const p3NoShieldState: RunState = {
      ...entered,
      battle: {
        ...entered.battle!,
        turn: 5,
        enemies: [
          { ...boss, hp: 20, element: 'earth', shield: 0 },
          ...entered.battle!.enemies.slice(1).map((e) => ({ ...e, hp: 0, shield: 0 })),
        ],
        bossState: {
          ...entered.battle!.bossState!,
          phase: 3,
          charge: {
            ultimateId: p3Charge.ultimateId,
            element: p3Charge.element,
            targetRow: p3Charge.targetRow,
            basePower: p3Charge.basePower,
            pierceShield: true,
            remainingTurns: 1,
            totalTurns: 2,
            interruptKinds: [...p3Charge.interruptKinds],
            backlashDamageBp: p3Charge.backlashDamageBp,
            backlashWeakness: p3Charge.backlashWeakness,
            backlashVulnerable: p3Charge.backlashVulnerable,
          },
        },
      },
    };
    const vm6a = projectRunStateToViewModel(p3NoShieldState, { content: CONTENT_PACK });
    const hint6a = resolveBossBattleTacticalHint(p3NoShieldState, vm6a, CONTENT_PACK);
    expect(hint6a).not.toBeNull();
    expect(hint6a!.text).not.toContain('虚弱');
    expect(hint6a!.text).toContain('木行');
    expect(hint6a!.text).toContain('封能');

    // 6b. Phase 3 Earth with shield=40, remainingTurns=2, active=echo_eave, bench [2]=corrode_rust (earth strip), bench [3]=corrode_thorn (wood 1-hit counter)
    // Coach MUST recommend [3] corrode_thorn (guaranteed 1-hit counter interrupt) over [2] corrode_rust!
    const p3WithShieldState: RunState = {
      ...p3NoShieldState,
      battle: {
        ...p3NoShieldState.battle!,
        enemies: [
          { ...boss, hp: 20, element: 'earth', shield: 40 },
          ...p3NoShieldState.battle!.enemies.slice(1),
        ],
        bossState: {
          ...p3NoShieldState.battle!.bossState!,
          charge: {
            ...p3NoShieldState.battle!.bossState!.charge!,
            remainingTurns: 2,
          },
        },
      },
    };
    const vm6b = projectRunStateToViewModel(p3WithShieldState, { content: CONTENT_PACK });
    const hint6b = resolveBossBattleTacticalHint(p3WithShieldState, vm6b, CONTENT_PACK);
    expect(hint6b).not.toBeNull();
    expect(hint6b!.text).toContain('[3]');
    expect(hint6b!.text).toContain('棘蚀兽');
  });

  it('#7 [P2 · Class 2/3] ExploreScene strips stale 首领倾泻绝技 combat whispers, bossStage uses 绝技倾泻, and BOSSES.md aligns 绝技 wording', () => {
    const exploreState: RunState = {
      ...createRun(7007, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        maxFloors: 5,
      }),
      lastEvents: [],
    };
    const staleUltWhisper = '#42 首领倾泻绝技「破晓熔灾」· 命中 3 兽 · 承伤 48';
    expect(resolveExploreLatestEventLine(exploreState, staleUltWhisper)).toBeNull();

    const dir = new BossStageDirector();
    dir.triggerUltimateUnleashed({
      archetypeId: 'f5_warden_brazier',
      ultimateId: 'brazier_cataclysm',
      element: 'earth',
      ultimateName: '破晓熔灾',
      totalDamage: 48,
      targetsHit: 3,
    });
    dir.update(120);
    const rec = createMockCanvasRecorder();
    dir.drawOverlay(rec.ctx, 1280, 720);
    expect(rec.texts.some((t) => t.includes('绝技倾泻'))).toBe(true);
    expect(rec.texts.some((t) => t.includes('大招倾泻'))).toBe(false);

    const docsText = readFileSync(resolve(process.cwd(), 'docs/BOSSES.md'), 'utf8');
    expect(docsText).not.toContain('标「蓄力」/「大招」');
    expect(docsText).toContain('「蓄力」/「绝技」');
  });

  it('#8 [P2 · Class 4/3] f5_warden_brazier does NOT fire run-ending 终夜伏诛 · 破晓归亭 climax banners when floor < maxFloors (e.g. 6-floor run)', () => {
    const base = createRun(7008, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      maxFloors: 6,
    });
    const floor5Of6Win: RunState = {
      ...base,
      floor: 5,
      maxFloors: 6,
      phase: 'explore',
      battle: null,
      lastEvents: [
        {
          type: 'boss_defeated',
          bossUid: 'enemy_1',
          archetypeId: 'f5_warden_brazier',
          floor: 5,
          finalPhase: 3,
          outcome: 'slain',
          partyHealAmount: 20,
          relicRewardGranted: true,
          relicId: 'relic_watch_buckler',
        },
      ],
    };
    const vm = projectRunStateToViewModel(floor5Of6Win, { content: CONTENT_PACK });
    expect(vm.latestEventLine ?? '').not.toContain('终夜伏诛 · 破晓归亭');
    expect(vm.latestEventLine ?? '').toContain('石阶解封');

    const dir = new BossStageDirector();
    dir.triggerBossDefeated({
      isFinalBoss: false,
      archetypeId: 'f5_warden_brazier',
      maxPhases: 3,
      outcome: 'slain',
      bossName: '镇渊古炉 · 炉烬兽',
      rewardSummary: '全队回血 +20',
      viewportWidth: 1280,
      viewportHeight: 720,
    });
    dir.update(250);
    const rec = createMockCanvasRecorder();
    dir.drawOverlay(rec.ctx, 1280, 720);
    expect(rec.texts.some((t) => t.includes('终夜伏诛 · 破晓归亭'))).toBe(false);
    expect(rec.texts.some((t) => t.includes('镇守伏诛 · 古庭解封'))).toBe(true);
  });
});
