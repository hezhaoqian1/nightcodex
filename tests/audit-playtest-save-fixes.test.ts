import { describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  loadRunSave,
  type StorageLike,
} from '../src/save/storage';
import { getBossArchetypeSpec } from '../src/sim/boss/registry';
import {
  createRun,
  stateHash,
  step,
  type BossChargeState,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type RelicInstance,
  type RunState,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import {
  aggregateProbeTelemetry,
  type ProbeTelemetrySegment,
} from '../tools/playtest/probe';
import {
  BattleUiMirror,
  createShadowRun,
  decideBattleAction,
  getActiveSkillSlots,
} from '../tools/playtest/strategy';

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

function writeHashValidSave(storage: StorageLike, state: RunState): void {
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796101200000,
      stateHash: stateHash(state),
      state,
    }),
  );
}

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function mkUnit(
  uid: string,
  speciesId: string,
  row: 'front' | 'back',
  overrides: Partial<CreatureInstance> = {},
): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId);
  if (sp === undefined) {
    throw new Error(`Unknown species: ${speciesId}`);
  }
  return {
    uid,
    speciesId: sp.id,
    element: sp.element,
    clan: sp.clan,
    row,
    level: 3,
    hp: sp.baseStats.maxHp,
    maxHp: sp.baseStats.maxHp,
    shield: 0,
    atk: sp.baseStats.atk,
    def: sp.baseStats.def,
    spd: sp.baseStats.spd,
    charge: 0,
    maxCharge: 3,
    weakness: 0,
    hostility: 0,
    skillIds: [...sp.skillIds],
    affixes: [],
    statuses: [],
    ...overrides,
  };
}

function enterF5Boss(
  seed: number,
  bossSpeciesId: 'corrode_fume' | 'ember_brazier',
  party: readonly string[],
  pack: ContentPack = CONTENT_PACK,
): RunState {
  let state = createRun(seed, {
    starterParty: party.map((speciesId) => ({ speciesId })),
    content: pack,
    maxFloors: 5,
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
      pack,
    );
  }
  const rawBoss = state.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
  if (rawBoss === undefined) {
    throw new Error(`No F5 boss encounter for seed=${String(seed)}`);
  }
  const bossNode: EncounterNode = { ...rawBoss, speciesId: bossSpeciesId };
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
      pack,
    );
    if (entered.phase === 'battle' && entered.battle !== null) {
      return entered;
    }
  }
  throw new Error(`Failed to enter F5 ${bossSpeciesId} for seed=${String(seed)}`);
}

function mkTelemetrySeg(resumeTimeoutCount?: number): ProbeTelemetrySegment {
  return {
    errors: [],
    warnings: [],
    framePacing: {
      totalFrames: 10,
      medianMs: 16.7,
      effectiveHz: 60,
      maxFrameMs: 16.8,
      p95Ms: 16.8,
      p99Ms: 16.8,
      over20ms: 0,
      over33ms: 0,
      over50ms: 0,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 0.1,
      bootFrames: 0,
      bootMaxFrameMs: 0,
    },
    longTasks: {
      supported: true,
      bootCount: 0,
      bootMaxMs: 0,
      gameplayCount: 0,
      gameplayMaxMs: 0,
      gameplayTotalMs: 0,
      totalCount: 0,
      maxDurationMs: 0,
    },
    battleEntries: [],
    ...(resumeTimeoutCount !== undefined ? { resumeTimeoutCount } : {}),
    rawFrames: { gameplayFrameDeltas: [16.7, 16.7, 16.7], bootFrameDeltas: [] },
  };
}

describe('Playtest & Save Red-Team Audit Fixes (#3, #5, #6, #7)', () => {
  it('Audit #3 [P1]: strategy guards null skillIds in deepStalemate, blank/null-only skillIds in getActiveSkillSlots, and null/sparse state.relics', () => {
    const base = createShadowRun(42, 5);

    // (a) deepStalemate (battle.turn >= 16) with skillIds: null on active/bench AND shielded target
    const nullSkillActive = mkUnit('a0_null', 'seal_stele', 'front', {
      hp: 120,
      maxHp: 120,
      atk: 12,
      skillIds: null as unknown as string[],
    });
    const nullSkillBench = mkUnit('a1_null', 'echo_eave', 'back', {
      hp: 120,
      maxHp: 120,
      atk: 26,
      skillIds: null as unknown as string[],
    });
    const shieldEnemy = mkUnit('e0_sh', 'seal_stele', 'front', {
      hp: 140,
      maxHp: 140,
      shield: 20,
    });
    const deepStalemateState: RunState = {
      ...base,
      phase: 'battle',
      party: { activeIndex: 0, maxSize: 3, members: [nullSkillActive, nullSkillBench] },
      battle: {
        encounterId: 'enc_audit3_deep_stalemate',
        isBoss: false,
        turn: 16,
        enemies: [shieldEnemy],
        enemyIntents: [],
        pactTargetUid: shieldEnemy.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 20,
          chanceBp: 1500,
          breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 1000 },
          bondCondition: null,
          conditionMet: true,
        },
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        awaitingAction: 'player',
        skillCooldowns: {},
      },
    };
    expect(() => decideBattleAction(deepStalemateState, new BattleUiMirror())).not.toThrow();

    // (b) getActiveSkillSlots strictly matches liveAdapter.projectUnitSkills:
    //     non-empty blank/null-only skillIds ([''] / ['', null]) return [] (no bogus KeyK),
    //     while decideBattleAction's last-resort KeyJ fallback legally dispatches skillIndex 0 with 0 action_ignored!
    for (const blankIds of [[''], ['', null as unknown as string]] as const) {
      const blankOnlyUnit = mkUnit('a0_blank', 'echo_eave', 'front', {
        hp: 100,
        maxHp: 100,
        skillIds: [...blankIds],
      });
      const bossBlankSkillState: RunState = {
        ...deepStalemateState,
        party: { activeIndex: 0, maxSize: 3, members: [blankOnlyUnit] },
        battle: {
          ...deepStalemateState.battle!,
          isBoss: true,
          turn: 2,
        },
      };
      const vmSkills = projectRunStateToViewModel(bossBlankSkillState, { content: CONTENT_PACK })
        .battle?.activeSkills;
      expect(vmSkills).toEqual([]);
      expect(getActiveSkillSlots(blankOnlyUnit)).toEqual([]);

      const blankPlan = decideBattleAction(bossBlankSkillState, new BattleUiMirror());
      expect(blankPlan.keys).toEqual(['KeyJ']);
      expect(blankPlan.simInput).toEqual({ type: 'use_skill', skillIndex: 0, targetIndex: 0 });
      const stepped = step(bossBlankSkillState, blankPlan.simInput, CONTENT_PACK);
      expect(stepped.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    }

    // Passive-only skillIds MUST still be rejected (previewSkillCast rejects passive skillIndex 0!)
    const passiveOnlyUnit = mkUnit('a0_passive', 'ember_brazier', 'front', {
      hp: 100,
      maxHp: 100,
      skillIds: ['ember_stoke'],
    });
    const bossPassiveOnlyState: RunState = {
      ...deepStalemateState,
      party: { activeIndex: 0, maxSize: 3, members: [passiveOnlyUnit] },
      battle: {
        ...deepStalemateState.battle!,
        isBoss: true,
        turn: 2,
      },
    };
    expect(getActiveSkillSlots(passiveOnlyUnit)).toEqual([]);
    expect(() => decideBattleAction(bossPassiveOnlyState, new BattleUiMirror())).toThrow(
      /No castable skill/,
    );

    // (c) computeRelicAndAffixPactBonusBp & Floor-1 elite tactical flee guard null/sparse state.relics
    const eliteEnc =
      base.dungeon.encounters.find((e) => e.tier === 'elite') ?? {
        ...base.dungeon.encounters[0]!,
        id: 'enc_audit3_f1_elite',
        tier: 'elite' as const,
      };
    const f1EliteBase: RunState = {
      ...base,
      floor: 1,
      floorHostility: 0,
      phase: 'battle',
      dungeon: {
        ...base.dungeon,
        encounters: [eliteEnc],
      },
      party: {
        activeIndex: 0,
        maxSize: 3,
        members: [
          mkUnit('a0_f1', 'corrode_moss', 'front', { hp: 40, maxHp: 100 }),
          mkUnit('a1_f1', 'echo_eave', 'back', { hp: 0, maxHp: 80 }),
        ],
      },
      battle: {
        encounterId: eliteEnc.id,
        isBoss: false,
        turn: 1,
        enemies: [
          mkUnit('e0_f1', 'ember_candle', 'front', { hp: 90, maxHp: 90 }),
          mkUnit('e1_f1', 'seal_ink', 'back', { hp: 80, maxHp: 80 }),
        ],
        enemyIntents: [],
        pactTargetUid: 'stale_uid_force_recompute',
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 0,
          chanceBp: 1500,
          breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 1000 },
          bondCondition: null,
          conditionMet: true,
        },
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        awaitingAction: 'player',
        skillCooldowns: {},
      },
    };
    expect(() =>
      decideBattleAction(
        { ...f1EliteBase, relics: null as unknown as RelicInstance[] },
        new BattleUiMirror(),
      ),
    ).not.toThrow();

    const sparseNightLanternPlan = decideBattleAction(
      {
        ...f1EliteBase,
        relics: [
          null as unknown as RelicInstance,
          {
            id: 'relic_night_lantern',
            active: true,
            charges: 0,
            maxCharges: null,
            triggeredCount: 0,
          },
        ],
      },
      new BattleUiMirror(),
    );
    expect(sparseNightLanternPlan.simInput).toEqual({ type: 'flee' });
    expect(sparseNightLanternPlan.reason).toBe('flee_floor1_elite_tactical');
  });

  it('Audit #5 [P2]: loadRunSave accepts valid Turn-2 flee & action_ignored saves when a 3-phase boss enters P3 via Turn-1 P2 hp_pct recoil (stats.damageDealt < maxHp - p3ThresholdHp)', () => {
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_spout' || sk.id === 'seal_frost_mark'
          ? {
              ...sk,
              cost: { type: 'hp_pct' as const, amount: 3500 },
            }
          : sk,
      ),
    };

    const start = enterF5Boss(20001, 'corrode_fume', ['seal_stele', 'seal_ink'], customPack);
    const bossBefore = start.battle!.enemies[0]!;
    const spec = getBossArchetypeSpec('f5_abyss_fume')!;
    const p2ThresholdHp = Math.max(
      1,
      Math.floor((bossBefore.maxHp * spec.phaseThresholdsBp[0]!) / 10000),
    );
    const p3ThresholdHp = Math.max(
      1,
      Math.floor((bossBefore.maxHp * spec.phaseThresholdsBp[1]!) / 10000),
    );

    // Boost lead seal_stele ATK & SPD so Turn-1 basic_strike pushes boss from 100% -> P2 (65% floor),
    // then boss acts in P2 and casts hp_pct recoil corrode_spout -> drops to P3 (35% floor) without
    // incrementing stats.damageDealt!
    const boosted: RunState = {
      ...start,
      party: {
        ...start.party,
        members: start.party.members.map((m, i) =>
          i === 0
            ? {
                ...m,
                atk: 400,
                spd: 60,
                maxHp: 500,
                hp: 500,
                skillIds: ['basic_strike'],
              }
            : m,
        ),
      },
    };

    const t2 = step(boosted, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, customPack);
    expect(t2.phase).toBe('battle');
    expect(t2.battle?.turn).toBe(2);
    expect(t2.battle?.bossState?.phase).toBe(3);
    expect(t2.stats.damageDealt).toBeGreaterThanOrEqual(bossBefore.maxHp - p2ThresholdHp);
    expect(t2.stats.damageDealt).toBeLessThan(bossBefore.maxHp - p3ThresholdHp);

    // Turn-2 flee (non-advancing) save MUST load as 'ok'
    const t2Flee = step(t2, { type: 'flee' }, customPack);
    expect(t2Flee.lastEvents).toEqual([{ type: 'fled', succeeded: false, hostilityDelta: 0 }]);
    const fleeStore = new MemoryStorage();
    writeHashValidSave(fleeStore, t2Flee);
    expect(loadRunSave(fleeStore, { content: customPack }).status).toBe('ok');

    // Turn-2 action_ignored save MUST also load as 'ok'
    const t2Ignored = step(t2, { type: 'switch_active', memberIndex: 0 }, customPack);
    expect(t2Ignored.lastEvents[0]?.type).toBe('action_ignored');
    const ignoredStore = new MemoryStorage();
    writeHashValidSave(ignoredStore, t2Ignored);
    expect(loadRunSave(ignoredStore, { content: customPack }).status).toBe('ok');

    // Negative control 1: forged damageDealt below P2 threshold MUST still be rejected as 'corrupted'
    const forgedLowDmg: RunState = {
      ...t2Flee,
      stats: {
        ...t2Flee.stats,
        damageDealt: Math.max(0, bossBefore.maxHp - p2ThresholdHp - 1),
      },
    };
    const forgedStore = new MemoryStorage();
    writeHashValidSave(forgedStore, forgedLowDmg);
    expect(loadRunSave(forgedStore, { content: customPack }).status).toBe('corrupted');

    // Negative control 2: forged boss.hp = 1 on P3 with NO P3 hp_pct skills MUST be rejected as 'corrupted'
    const forgedHp1: RunState = {
      ...t2Flee,
      battle: {
        ...t2Flee.battle!,
        enemies: t2Flee.battle!.enemies.map((e, i) => (i === 0 ? { ...e, hp: 1 } : e)),
      },
    };
    const forgedHp1Store = new MemoryStorage();
    writeHashValidSave(forgedHp1Store, forgedHp1);
    expect(loadRunSave(forgedHp1Store, { content: customPack }).status).toBe('corrupted');

    // Negative control 3: forged boss.hp = 0 (with living summon & charge: null) MUST be rejected as 'corrupted'
    const forgedHp0: RunState = {
      ...t2Flee,
      battle: {
        ...t2Flee.battle!,
        enemies: t2Flee.battle!.enemies.map((e, i) => (i === 0 ? { ...e, hp: 0, shield: 0 } : e)),
        bossState: {
          ...t2Flee.battle!.bossState!,
          charge: null,
        },
      },
    };
    const forgedHp0Store = new MemoryStorage();
    writeHashValidSave(forgedHp0Store, forgedHp0);
    expect(loadRunSave(forgedHp0Store, { content: customPack }).status).toBe('corrupted');

    // Negative controls 4-7: tiny P2 recoil (amount: 100), non-finite (Infinity), sub-1 (0.5),
    // and trigger: 'on_enter' hp_pct skill MUST NOT waive P3 damage/shield/multi-phase checks!
    const invalidRecoilPacks: readonly ContentPack[] = [
      {
        ...CONTENT_PACK,
        skills: CONTENT_PACK.skills.map((sk) =>
          sk.id === 'corrode_spout' || sk.id === 'seal_frost_mark'
            ? { ...sk, cost: { type: 'hp_pct' as const, amount: 100 } }
            : sk,
        ),
      },
      {
        ...CONTENT_PACK,
        skills: CONTENT_PACK.skills.map((sk) =>
          sk.id === 'corrode_spout' || sk.id === 'seal_frost_mark'
            ? { ...sk, cost: { type: 'hp_pct' as const, amount: Number.POSITIVE_INFINITY } }
            : sk,
        ),
      },
      {
        ...CONTENT_PACK,
        skills: CONTENT_PACK.skills.map((sk) =>
          sk.id === 'corrode_spout' || sk.id === 'seal_frost_mark'
            ? { ...sk, cost: { type: 'hp_pct' as const, amount: 0.5 } }
            : sk,
        ),
      },
      {
        ...CONTENT_PACK,
        skills: CONTENT_PACK.skills.map((sk) =>
          sk.id === 'corrode_spout' || sk.id === 'seal_frost_mark'
            ? { ...sk, trigger: 'on_enter' as const, cost: { type: 'hp_pct' as const, amount: 3500 } }
            : sk,
        ),
      },
    ];
    for (const invalidPack of invalidRecoilPacks) {
      const store = new MemoryStorage();
      writeHashValidSave(store, t2Flee);
      expect(loadRunSave(store, { content: invalidPack }).status).toBe('corrupted');
    }
  });

  it('Audit #6 [P2]: sparse party switch_active lookahead reads compacted active member across all 4 strategy sites', () => {
    const base = createShadowRun(42, 5);

    // Site 1 (findBenchPactSetupMember): sparse [activeNoSetup, null, mossSetup] -> switches to memberIndex 2
    const boundFront = mkUnit('f0', 'echo_eave', 'front', { element: 'earth', hp: 70, maxHp: 78, weakness: 0 });
    const unboundBack = mkUnit('f1', 'seal_ink', 'back', { element: 'water', hp: 80, maxHp: 80, weakness: 0, hostility: 45 });
    const activeNoSetup = mkUnit('a0_ns', 'ember_candle', 'front', {
      element: 'earth',
      hp: 120,
      maxHp: 120,
      skillIds: ['basic_strike'],
    });
    const mossSetup = mkUnit('a2_ms', 'corrode_moss', 'back', { element: 'wood', hp: 200, maxHp: 200 });
    const setupState: RunState = {
      ...base,
      floor: 1,
      phase: 'battle',
      party: {
        activeIndex: 0,
        maxSize: 3,
        members: [activeNoSetup, null, mossSetup] as unknown as CreatureInstance[],
      },
      battle: {
        encounterId: 'enc_audit6_setup',
        isBoss: false,
        turn: 1,
        enemies: [boundFront, unboundBack],
        enemyIntents: [],
        pactTargetUid: boundFront.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 0,
          chanceBp: 2500,
          breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: true,
        },
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        awaitingAction: 'player',
        skillCooldowns: {},
      },
    };
    const setupPlan = decideBattleAction(setupState, new BattleUiMirror());
    expect(setupPlan.simInput).toEqual({ type: 'switch_active', memberIndex: 2 });
    expect(setupPlan.reason).toBe('switch_pact_setup_to_slot_3');

    // Site 2 (evaluateBenchBossInterrupt): sparse [corrode_moss, null, echo_eave] vs charging P3 f5_abyss_fume
    const spec = getBossArchetypeSpec('f5_abyss_fume')!;
    const p3ChargeSpec = spec.phaseCharges[3]!;
    const p3Charge: BossChargeState = {
      ultimateId: p3ChargeSpec.ultimateId,
      element: p3ChargeSpec.element,
      remainingTurns: 2,
      totalTurns: p3ChargeSpec.chargeTurns,
      interruptKinds: [...p3ChargeSpec.interruptKinds],
      targetRow: p3ChargeSpec.targetRow,
      basePower: p3ChargeSpec.basePower,
      pierceShield: p3ChargeSpec.pierceShield,
      backlashDamageBp: p3ChargeSpec.backlashDamageBp,
      backlashWeakness: p3ChargeSpec.backlashWeakness,
      backlashVulnerable: p3ChargeSpec.backlashVulnerable,
    };
    const p3Boss = mkUnit('boss_f5_p3', 'corrode_fume', 'front', {
      element: 'wood',
      level: 5,
      maxHp: 220,
      hp: 70,
      atk: 24,
      def: 16,
      spd: 14,
      shield: 44,
      weakness: 4,
    });
    const bossInterruptState: RunState = {
      ...base,
      floor: 5,
      phase: 'battle',
      codex: { ...base.codex, entries: {}, pactedSpeciesCount: 0 },
      party: {
        activeIndex: 0,
        maxSize: 3,
        members: [
          mkUnit('p0_boss', 'corrode_moss', 'front', { level: 5, maxHp: 140, hp: 130, atk: 20, def: 16, spd: 12, charge: 2 }),
          null,
          mkUnit('p2_boss', 'echo_eave', 'back', { level: 5, maxHp: 140, hp: 140, atk: 26, def: 16, spd: 18, charge: 2 }),
        ] as unknown as CreatureInstance[],
      },
      battle: {
        encounterId: 'enc_audit6_boss_interrupt',
        isBoss: true,
        turn: 6,
        enemies: [p3Boss],
        enemyIntents: [],
        pactTargetUid: p3Boss.uid,
        pactFactors: {
          weakness: 4,
          sameClanCount: 1,
          hostility: 0,
          chanceBp: 5500,
          breakdown: { baseBp: 3000, weaknessBp: 2500, sameClanBp: 0, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: true,
        },
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        awaitingAction: 'player',
        skillCooldowns: {},
        bossState: {
          archetypeId: 'f5_abyss_fume',
          bossUid: p3Boss.uid,
          phase: 3,
          maxPhases: 3,
          phaseThresholdsBp: [6500, 3500],
          turnsSinceCharge: 0,
          summonCount: 1,
          charge: p3Charge,
        },
      },
    };
    const bossPlan = decideBattleAction(bossInterruptState, new BattleUiMirror());
    expect(bossPlan.simInput).toEqual({ type: 'switch_active', memberIndex: 2 });
    expect(bossPlan.keys).toEqual(['Digit3']);

    // Site 3 (low-HP switch): sparse [lowHpWood, null, healthyWater] vs Fire enemy
    const fireFoe = mkUnit('e0_fire', 'ember_candle', 'front', { element: 'fire', hp: 120, maxHp: 120, atk: 14 });
    const lowHpState: RunState = {
      ...base,
      floor: 2,
      phase: 'battle',
      party: {
        activeIndex: 0,
        maxSize: 3,
        members: [
          mkUnit('p0_low', 'corrode_moss', 'front', { element: 'wood', hp: 20, maxHp: 100, atk: 12 }),
          null,
          mkUnit('p2_water', 'seal_ink', 'back', { element: 'water', hp: 120, maxHp: 120, atk: 20 }),
        ] as unknown as CreatureInstance[],
      },
      battle: {
        encounterId: 'enc_audit6_low_hp',
        isBoss: false,
        turn: 3,
        enemies: [fireFoe],
        enemyIntents: [],
        pactTargetUid: fireFoe.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 20,
          chanceBp: 1500,
          breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 1000 },
          bondCondition: null,
          conditionMet: true,
        },
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        awaitingAction: 'player',
        skillCooldowns: {},
      },
    };
    const lowHpPlan = decideBattleAction(lowHpState, new BattleUiMirror());
    expect(lowHpPlan.simInput).toEqual({ type: 'switch_active', memberIndex: 2 });
    expect(lowHpPlan.reason).toBe('switch_low_hp_to_slot_3');

    // Site 4 (stalemate breaker, turn >= 12): sparse [lowAtkActive, null, highAtkBench]
    const tankFoe = mkUnit('e0_tank', 'seal_stele', 'front', { element: 'earth', hp: 150, maxHp: 150, atk: 10 });
    const stalemateState: RunState = {
      ...lowHpState,
      party: {
        activeIndex: 0,
        maxSize: 3,
        members: [
          mkUnit('p0_weak', 'seal_stele', 'front', { element: 'earth', hp: 100, maxHp: 100, atk: 6, skillIds: ['basic_strike'] }),
          null,
          mkUnit('p2_strong', 'corrode_moss', 'back', { element: 'wood', hp: 120, maxHp: 120, atk: 28 }),
        ] as unknown as CreatureInstance[],
      },
      battle: {
        ...lowHpState.battle!,
        encounterId: 'enc_audit6_stalemate',
        turn: 12,
        enemies: [tankFoe],
        pactTargetUid: tankFoe.uid,
      },
    };
    const stalematePlan = decideBattleAction(stalemateState, new BattleUiMirror());
    expect(stalematePlan.simInput).toEqual({ type: 'switch_active', memberIndex: 2 });
    expect(stalematePlan.reason).toBe('switch_stalemate_breaker_to_slot_3');

    // Guard against suicidal sparse switch: frail bench (hp=1) dies on switch-in and sim auto-promotes
    // active back to index 0 -> lookahead MUST NOT mistake auto-promoted active's HP for bench survival
    // (including with empty '' or duplicate uids!).
    for (const [activeUid, benchUid] of [
      ['p0_weak', 'p2_frail'],
      ['', ''],
      ['dup_uid', 'dup_uid'],
    ] as const) {
      const suicidalStalemateState: RunState = {
        ...stalemateState,
        party: {
          activeIndex: 0,
          maxSize: 3,
          members: [
            mkUnit(activeUid, 'seal_stele', 'front', { element: 'earth', hp: 100, maxHp: 100, atk: 6, skillIds: ['basic_strike'] }),
            null,
            mkUnit(benchUid, 'corrode_moss', 'back', { element: 'wood', hp: 1, maxHp: 1, atk: 35, def: 1 }),
          ] as unknown as CreatureInstance[],
        },
        battle: {
          ...stalemateState.battle!,
          enemies: [mkUnit('e0_hit', 'seal_stele', 'front', { element: 'earth', hp: 150, maxHp: 150, atk: 60 })],
        },
      };
      const suicidalPlan = decideBattleAction(suicidalStalemateState, new BattleUiMirror());
      expect(suicidalPlan.simInput.type).not.toBe('switch_active');
    }

    // Guard against faster-enemy KO skipping switch_active(2):
    // Party = [slow low-HP A (slot 0), living B (slot 1), Metal interrupter C (slot 2)].
    // A fast enemy escort KOs slow A before A's speed slot and auto-promotes B (slot 1),
    // silently skipping switch_active(2) while C remains untouched on bench at 100% HP!
    // Lookahead MUST NOT scan bench for C or treat switch_active(2) as having brought C active!
    const fastBossAdd = mkUnit('add_f5_fast', 'seal_stele', 'back', {
      element: 'earth',
      level: 5,
      maxHp: 120,
      hp: 120,
      atk: 90,
      def: 16,
      spd: 60,
      skillIds: ['basic_strike'],
    });
    const skippedSwitchBossState: RunState = {
      ...bossInterruptState,
      party: {
        activeIndex: 0,
        maxSize: 3,
        members: [
          mkUnit('p0_slow_low', 'corrode_moss', 'front', {
            level: 5,
            maxHp: 140,
            hp: 10,
            atk: 20,
            def: 1,
            spd: 2,
            charge: 2,
          }),
          // B (slot 1) has Metal basic_strike at index 0: if evaluateBenchBossInterrupt(2) wrongly scans
          // bench for C (echo_eave), previewSkillCast(switchPreview, C's slot 0) actually executes on B
          // and interrupts the boss, fooling strategy into thinking switch_active(2) brought in C!
          mkUnit('p1_promoted_b', 'echo_eave', 'back', {
            level: 5,
            maxHp: 140,
            hp: 60,
            atk: 26,
            def: 16,
            spd: 18,
            charge: 2,
            skillIds: ['basic_strike'],
          }),
          mkUnit('p2_untouched_c', 'echo_eave', 'back', {
            level: 5,
            maxHp: 140,
            hp: 140,
            atk: 40,
            def: 16,
            spd: 18,
            charge: 2,
          }),
        ],
      },
      battle: {
        ...bossInterruptState.battle!,
        enemies: [p3Boss, fastBossAdd],
      },
    };
    // Verify in real sim that switching to slot 2 is indeed skipped (fast add KOs slot 0 -> auto-promotes slot 1)!
    const rawSkippedPreview = step(
      skippedSwitchBossState,
      { type: 'switch_active', memberIndex: 2 },
      CONTENT_PACK,
    );
    expect(rawSkippedPreview.phase).toBe('battle');
    expect(rawSkippedPreview.party.activeIndex).toBe(1);
    expect(rawSkippedPreview.party.members[2]?.hp).toBeGreaterThan(100);
    const skippedBossPlan = decideBattleAction(skippedSwitchBossState, new BattleUiMirror());
    expect(skippedBossPlan.simInput).not.toEqual({ type: 'switch_active', memberIndex: 2 });

    // Also verify stalemate breaker on faster-enemy KO (B cannot beat stalemate, C has high atk):
    // switch_active(2) gets skipped and promotes B (activeIndex=1) instead of C (activeIndex=2) -> MUST reject!
    const fastEnemyStalemateState: RunState = {
      ...stalemateState,
      party: {
        activeIndex: 0,
        maxSize: 3,
        members: [
          mkUnit('p0_slow_low', 'seal_stele', 'front', {
            element: 'earth',
            hp: 10,
            maxHp: 100,
            atk: 6,
            def: 1,
            spd: 2,
            skillIds: ['basic_strike'],
          }),
          mkUnit('p1_weak_b', 'seal_stele', 'back', {
            element: 'earth',
            hp: 100,
            maxHp: 100,
            atk: 6,
            spd: 5,
            skillIds: ['basic_strike'],
          }),
          mkUnit('p2_strong_c', 'corrode_moss', 'back', {
            element: 'wood',
            hp: 120,
            maxHp: 120,
            atk: 35,
            spd: 10,
          }),
        ],
      },
      battle: {
        ...stalemateState.battle!,
        enemies: [
          mkUnit('e0_fast', 'seal_stele', 'front', {
            element: 'earth',
            hp: 150,
            maxHp: 150,
            atk: 60,
            spd: 50,
          }),
        ],
      },
    };
    const fastStalematePreview = step(
      fastEnemyStalemateState,
      { type: 'switch_active', memberIndex: 2 },
      CONTENT_PACK,
    );
    expect(fastStalematePreview.party.activeIndex).toBe(1);
    expect(fastStalematePreview.party.members[2]?.hp).toBe(120);
    const fastStalematePlan = decideBattleAction(fastEnemyStalemateState, new BattleUiMirror());
    expect(fastStalematePlan.simInput).not.toEqual({ type: 'switch_active', memberIndex: 2 });
  });

  it('Audit #7 [P2]: aggregateProbeTelemetry clamps non-finite/negative sole.resumeTimeoutCount to 0 on 1-segment snapshots', () => {
    expect(aggregateProbeTelemetry([mkTelemetrySeg(Number.NaN)]).resumeTimeoutCount).toBe(0);
    expect(aggregateProbeTelemetry([mkTelemetrySeg(-3)]).resumeTimeoutCount).toBe(0);
    expect(
      aggregateProbeTelemetry([mkTelemetrySeg(Number.POSITIVE_INFINITY)]).resumeTimeoutCount,
    ).toBe(0);
    expect(
      aggregateProbeTelemetry([mkTelemetrySeg(Number.NEGATIVE_INFINITY)]).resumeTimeoutCount,
    ).toBe(0);
    expect(aggregateProbeTelemetry([mkTelemetrySeg(undefined)]).resumeTimeoutCount).toBe(0);
    expect(aggregateProbeTelemetry([mkTelemetrySeg(2)]).resumeTimeoutCount).toBe(2);
  });
});
