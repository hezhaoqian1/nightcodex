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
      totalFrames: 3,
      medianMs: 16.7,
      effectiveHz: 60,
      maxFrameMs: 16.7,
      p95Ms: 16.7,
      p99Ms: 16.7,
      over20ms: 0,
      over33ms: 0,
      over50ms: 0,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 0,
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

  it('Audit #7 [P2] + [QA-R44-1]: aggregateProbeTelemetry preserves invalid sole.resumeTimeoutCount as NaN fail-closed on 1-segment snapshots', () => {
    expect(Number.isNaN(aggregateProbeTelemetry([mkTelemetrySeg(Number.NaN)]).resumeTimeoutCount)).toBe(true);
    expect(Number.isNaN(aggregateProbeTelemetry([mkTelemetrySeg(-3)]).resumeTimeoutCount)).toBe(true);
    expect(
      Number.isNaN(
        aggregateProbeTelemetry([mkTelemetrySeg(Number.POSITIVE_INFINITY)]).resumeTimeoutCount,
      ),
    ).toBe(true);
    expect(
      Number.isNaN(
        aggregateProbeTelemetry([mkTelemetrySeg(Number.NEGATIVE_INFINITY)]).resumeTimeoutCount,
      ),
    ).toBe(true);
    expect(aggregateProbeTelemetry([mkTelemetrySeg(undefined)]).resumeTimeoutCount).toBe(0);
    expect(aggregateProbeTelemetry([mkTelemetrySeg(2)]).resumeTimeoutCount).toBe(2);
  });
});

describe('Storage Anti-Tamper Audit Fixes (Findings #1, #2, #3, #6)', () => {
  function runP2ActiveRecoilTurn2FleeSave(pack: ContentPack): {
    readonly bossBefore: CreatureInstance;
    readonly p2ThresholdHp: number;
    readonly p3ThresholdHp: number;
    readonly t2Flee: RunState;
  } {
    const start = enterF5Boss(20001, 'corrode_fume', ['seal_stele', 'seal_ink'], pack);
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
    const boosted: RunState = {
      ...start,
      party: {
        ...start.party,
        members: start.party.members.map((m, i) =>
          i === 0
            ? { ...m, atk: 400, spd: 60, maxHp: 500, hp: 500, skillIds: ['basic_strike'] }
            : m,
        ),
      },
    };
    const t2 = step(boosted, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    expect(t2.phase).toBe('battle');
    expect(t2.battle?.turn).toBe(2);
    expect(t2.battle?.bossState?.phase).toBe(3);
    const t2Flee = step(t2, { type: 'flee' }, pack);
    expect(t2Flee.lastEvents).toEqual([{ type: 'fled', succeeded: false, hostilityDelta: 0 }]);
    return { bossBefore, p2ThresholdHp, p3ThresholdHp, t2Flee };
  }

  it('Finding #1 [P1]: rejects dual-active P2+P3 hp_pct recoil double-counting (forged boss.hp drop below p3ThresholdHp)', () => {
    const dualActivePack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) => {
        if (sk.id === 'corrode_spout' || sk.id === 'seal_frost_mark' || sk.id === 'corrode_miasma') {
          return { ...sk, cost: { type: 'hp_pct' as const, amount: 3500 } };
        }
        if (sk.id === 'corrode_briar') {
          return { ...sk, cost: { type: 'hp_pct' as const, amount: 3000 } };
        }
        return sk;
      }),
    };

    const { bossBefore, p2ThresholdHp, p3ThresholdHp, t2Flee } =
      runP2ActiveRecoilTurn2FleeSave(dualActivePack);
    expect(t2Flee.battle!.enemies[0]!.hp).toBe(p3ThresholdHp);

    // Genuine save (P2 active recoil only, boss remains at p3ThresholdHp) MUST load as 'ok'
    const genuineStore = new MemoryStorage();
    writeHashValidSave(genuineStore, t2Flee);
    expect(loadRunSave(genuineStore, { content: dualActivePack }).status).toBe('ok');

    // Forged save claiming BOTH P2 active recoil (65%->35%) AND P3 active recoil (35%->10 HP)
    // on a single Turn 1 MUST be rejected as 'corrupted'
    const forgedHp = Math.max(1, Math.min(10, p3ThresholdHp - 1));
    const forgedDualActive: RunState = {
      ...t2Flee,
      battle: {
        ...t2Flee.battle!,
        enemies: t2Flee.battle!.enemies.map((e, i) => (i === 0 ? { ...e, hp: forgedHp } : e)),
      },
    };
    const forgedStore = new MemoryStorage();
    writeHashValidSave(forgedStore, forgedDualActive);
    expect(loadRunSave(forgedStore, { content: dualActivePack }).status).toBe('corrupted');

    // Even with a multi-phase party (echo_well) and broken P2 shield, keeping damageDealt at
    // only P1->P2 gap while forging boss.hp = 10 MUST STILL be rejected (cannot spend active slot twice!)
    const multiStart = enterF5Boss(
      20001,
      'corrode_fume',
      ['echo_well', 'seal_ink'],
      dualActivePack,
    );
    const forgedDualMulti: RunState = {
      ...forgedDualActive,
      stats: {
        ...forgedDualActive.stats,
        damageDealt: bossBefore.maxHp - p2ThresholdHp,
      },
      party: {
        ...multiStart.party,
        members: multiStart.party.members.map((m, i) =>
          i === 0 ? { ...m, maxHp: 500, hp: 500 } : m,
        ),
      },
      battle: {
        ...forgedDualActive.battle!,
        enemyShieldBroken: true,
        brokenEnemyUids: [bossBefore.uid],
      },
    };
    const forgedMultiStore = new MemoryStorage();
    writeHashValidSave(forgedMultiStore, forgedDualMulti);
    expect(loadRunSave(forgedMultiStore, { content: dualActivePack }).status).toBe('corrupted');

    // Positive control: multi-phase party with FULL maxHp - p3ThresholdHp damageDealt and broken
    // P2 shield CAN legally enter P3 before a slow boss casts affordable P3 active hp_pct (30% < 35%)
    const p3ActiveCost = Math.max(1, Math.floor((bossBefore.maxHp * 3000) / 10000));
    const legalP3ActiveSave: RunState = {
      ...forgedDualMulti,
      stats: {
        ...forgedDualMulti.stats,
        damageDealt: bossBefore.maxHp - p3ThresholdHp,
      },
      battle: {
        ...forgedDualMulti.battle!,
        enemies: forgedDualMulti.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, hp: Math.max(1, p3ThresholdHp - p3ActiveCost) } : e,
        ),
      },
    };
    const legalP3Store = new MemoryStorage();
    writeHashValidSave(legalP3Store, legalP3ActiveSave);
    expect(loadRunSave(legalP3Store, { content: dualActivePack }).status).toBe('ok');
  });

  it('Finding #2 [P1]: rejects unaffordable hp_pct skills (amount: 10000, hpCost >= p2ThresholdHp, hpCost >= p3ThresholdHp)', () => {
    const validP2Pack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_spout' || sk.id === 'seal_frost_mark'
          ? { ...sk, cost: { type: 'hp_pct' as const, amount: 3500 } }
          : sk,
      ),
    };
    const { bossBefore, p3ThresholdHp, t2Flee } = runP2ActiveRecoilTurn2FleeSave(validP2Pack);

    // (a) amount: 10000 (100% maxHp, strictly unaffordable: actor.hp <= hpCost always)
    const pack10000: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_spout' || sk.id === 'seal_frost_mark'
          ? { ...sk, cost: { type: 'hp_pct' as const, amount: 10000 } }
          : sk,
      ),
    };
    const store10000 = new MemoryStorage();
    writeHashValidSave(store10000, t2Flee);
    expect(loadRunSave(store10000, { content: pack10000 }).status).toBe('corrupted');

    const f5Spec = getBossArchetypeSpec('f5_abyss_fume')!;
    const p2ThresholdBp = f5Spec.phaseThresholdsBp[0]!;
    const p3ThresholdBp = f5Spec.phaseThresholdsBp[1]!;

    // (b) P2 active amount === p2ThresholdBp (hpCost === p2ThresholdHp, unaffordable in P2 without enemy heal)
    const packP2ExactThreshold: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_spout' || sk.id === 'seal_frost_mark'
          ? { ...sk, cost: { type: 'hp_pct' as const, amount: p2ThresholdBp } }
          : sk,
      ),
    };
    const storeP2Threshold = new MemoryStorage();
    writeHashValidSave(storeP2Threshold, t2Flee);
    expect(loadRunSave(storeP2Threshold, { content: packP2ExactThreshold }).status).toBe(
      'corrupted',
    );

    // (c) P3 active amount === p3ThresholdBp (hpCost === p3ThresholdHp, unaffordable in P3 without enemy heal)
    //     forging boss.hp = 1 on a multi-phase party with damageDealt = maxHp - p3ThresholdHp
    const packP3Unaffordable: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_briar'
          ? { ...sk, cost: { type: 'hp_pct' as const, amount: p3ThresholdBp } }
          : sk,
      ),
    };
    const echoStart = enterF5Boss(
      20001,
      'corrode_fume',
      ['echo_well', 'seal_ink'],
      packP3Unaffordable,
    );
    const echoBoosted: RunState = {
      ...echoStart,
      party: {
        ...echoStart.party,
        members: echoStart.party.members.map((m, i) =>
          i === 0 ? { ...m, atk: 500, maxHp: 500, hp: 500 } : m,
        ),
      },
    };
    const echoT2 = step(
      echoBoosted,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      packP3Unaffordable,
    );
    const echoT2Flee = step(echoT2, { type: 'flee' }, packP3Unaffordable);
    expect(echoT2Flee.battle?.bossState?.phase).toBe(3);
    expect(echoT2Flee.battle!.enemies[0]!.hp).toBe(p3ThresholdHp);
    const forgedP3Drop: RunState = {
      ...echoT2Flee,
      stats: {
        ...echoT2Flee.stats,
        damageDealt: bossBefore.maxHp - p3ThresholdHp,
      },
      battle: {
        ...echoT2Flee.battle!,
        enemies: echoT2Flee.battle!.enemies.map((e, i) => (i === 0 ? { ...e, hp: 1 } : e)),
      },
    };
    const storeP3Unaffordable = new MemoryStorage();
    writeHashValidSave(storeP3Unaffordable, forgedP3Drop);
    expect(loadRunSave(storeP3Unaffordable, { content: packP3Unaffordable }).status).toBe(
      'corrupted',
    );
  });

  it('Finding #3 [P1]: rejects empty-effects passives and unbounded 1% passive hp_pct recoil (on_turn_end, on_hit, on_break)', () => {
    const validP2Pack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_spout' || sk.id === 'seal_frost_mark'
          ? { ...sk, cost: { type: 'hp_pct' as const, amount: 3500 } }
          : sk,
      ),
    };
    const { bossBefore, p3ThresholdHp, t2Flee } = runP2ActiveRecoilTurn2FleeSave(validP2Pack);

    // (a) Empty-effects P2 passive with 35% hp_pct NEVER triggers (passives.ts:176-177)
    const emptyEffectsPassivePack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_spout'
          ? {
              ...sk,
              trigger: 'on_turn_end' as const,
              cost: { type: 'hp_pct' as const, amount: 3500 },
              effects: [],
            }
          : sk,
      ),
    };
    const emptyEffStore = new MemoryStorage();
    writeHashValidSave(emptyEffStore, t2Flee);
    expect(loadRunSave(emptyEffStore, { content: emptyEffectsPassivePack }).status).toBe(
      'corrupted',
    );

    // (b) Tiny 1% (amount: 100) P2 passive (on_turn_end / on_hit / on_break) MUST NOT waive full p2ToP3Gap
    for (const trig of ['on_turn_end', 'on_hit', 'on_break'] as const) {
      const tinyP2PassivePack: ContentPack = {
        ...CONTENT_PACK,
        skills: CONTENT_PACK.skills.map((sk) =>
          sk.id === 'corrode_spout'
            ? {
                ...sk,
                trigger: trig,
                cost: { type: 'hp_pct' as const, amount: 100 },
                effects: [{ kind: 'shield' as const, power: 5 }],
              }
            : sk,
        ),
      };
      const store = new MemoryStorage();
      writeHashValidSave(store, t2Flee);
      expect(loadRunSave(store, { content: tinyP2PassivePack }).status).toBe('corrupted');
    }

    // (c) Tiny 1% (amount: 100) P3 passive (on_turn_end / on_hit / on_break) MUST NOT allow forged boss.hp = 1
    const echoStart = enterF5Boss(20001, 'corrode_fume', ['echo_well', 'seal_ink']);
    const echoBoosted: RunState = {
      ...echoStart,
      party: {
        ...echoStart.party,
        members: echoStart.party.members.map((m, i) =>
          i === 0 ? { ...m, atk: 500, maxHp: 500, hp: 500 } : m,
        ),
      },
    };
    const echoT2Flee = step(
      step(echoBoosted, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK),
      { type: 'flee' },
      CONTENT_PACK,
    );
    const forgedP3Hp1: RunState = {
      ...echoT2Flee,
      stats: {
        ...echoT2Flee.stats,
        damageDealt: bossBefore.maxHp - p3ThresholdHp,
      },
      battle: {
        ...echoT2Flee.battle!,
        enemies: echoT2Flee.battle!.enemies.map((e, i) => (i === 0 ? { ...e, hp: 1 } : e)),
      },
    };
    for (const trig of ['on_turn_end', 'on_hit', 'on_break'] as const) {
      const tinyP3PassivePack: ContentPack = {
        ...CONTENT_PACK,
        skills: CONTENT_PACK.skills.map((sk) =>
          sk.id === 'corrode_briar'
            ? {
                ...sk,
                trigger: trig,
                cost: { type: 'hp_pct' as const, amount: 100 },
                effects: [{ kind: 'shield' as const, power: 5 }],
              }
            : sk,
        ),
      };
      const store = new MemoryStorage();
      writeHashValidSave(store, forgedP3Hp1);
      expect(loadRunSave(store, { content: tinyP3PassivePack }).status).toBe('corrupted');
    }

    // (d) Positive control: genuine P2 on_turn_end 35% hp_pct passive pushing P2->P3 at EOT MUST load as 'ok'
    const validEotPassivePack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_miasma'
          ? {
              ...sk,
              trigger: 'on_turn_end' as const,
              cost: { type: 'hp_pct' as const, amount: 3500 },
              effects: [{ kind: 'shield' as const, power: 5 }],
            }
          : sk,
      ),
    };
    const eotStart = enterF5Boss(
      20001,
      'corrode_fume',
      ['seal_stele', 'seal_ink'],
      validEotPassivePack,
    );
    const eotBoosted: RunState = {
      ...eotStart,
      party: {
        ...eotStart.party,
        members: eotStart.party.members.map((m, i) =>
          i === 0
            ? { ...m, atk: 400, spd: 60, maxHp: 500, hp: 500, skillIds: ['basic_strike'] }
            : m,
        ),
      },
    };
    const eotT2 = step(
      eotBoosted,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      validEotPassivePack,
    );
    expect(eotT2.battle?.turn).toBe(2);
    expect(eotT2.battle?.bossState?.phase).toBe(3);
    const eotT2Flee = step(eotT2, { type: 'flee' }, validEotPassivePack);
    const validEotStore = new MemoryStorage();
    writeHashValidSave(validEotStore, eotT2Flee);
    expect(loadRunSave(validEotStore, { content: validEotPassivePack }).status).toBe('ok');

    // (e) Negative control: P2 on_hit 35% passive CANNOT waive P2 shield break or multi-phase requirement
    const p2OnHitPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_miasma'
          ? {
              ...sk,
              trigger: 'on_hit' as const,
              cost: { type: 'hp_pct' as const, amount: 3500 },
              effects: [{ kind: 'shield' as const, power: 5 }],
            }
          : sk,
      ),
    };
    const p2OnHitStore = new MemoryStorage();
    writeHashValidSave(p2OnHitStore, eotT2Flee);
    expect(loadRunSave(p2OnHitStore, { content: p2OnHitPack }).status).toBe('corrupted');
  });

  it('Finding #6 [P2]: accepts genuine Turn-1 P1 active hp_pct recoil + single-hit player P2->P3 save and enforces P2 shield-break / damage bounds', () => {
    const p1RecoilPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_haze' || sk.id === 'corrode_sulfur'
          ? { ...sk, cost: { type: 'hp_pct' as const, amount: 3600 } }
          : sk,
      ),
    };

    const start = enterF5Boss(20001, 'corrode_fume', ['seal_stele', 'seal_ink'], p1RecoilPack);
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
    const p2ToP3Gap = p2ThresholdHp - p3ThresholdHp;

    // Make single-hit player SLOWER than boss (spd: 1) so fast boss acts first in P1, recoils
    // maxHp -> p2ThresholdHp (P1->P2 with 0 damageDealt), then slower player breaks P2 shield
    // and deals p2ToP3Gap (< maxHp - p2ThresholdHp!) to push boss P2->P3!
    const slowerPlayerState: RunState = {
      ...start,
      party: {
        ...start.party,
        members: start.party.members.map((m, i) =>
          i === 0
            ? { ...m, atk: 500, spd: 1, maxHp: 600, hp: 600, skillIds: ['basic_strike'] }
            : m,
        ),
      },
    };
    const t2 = step(
      slowerPlayerState,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      p1RecoilPack,
    );
    expect(t2.phase).toBe('battle');
    expect(t2.battle?.turn).toBe(2);
    expect(t2.battle?.bossState?.phase).toBe(3);
    expect(t2.stats.damageDealt).toBeGreaterThanOrEqual(p2ToP3Gap);
    expect(t2.stats.damageDealt).toBeLessThan(bossBefore.maxHp - p2ThresholdHp);

    // Genuine Turn-2 flee & action_ignored saves MUST load as 'ok'
    const t2Flee = step(t2, { type: 'flee' }, p1RecoilPack);
    expect(t2Flee.lastEvents).toEqual([{ type: 'fled', succeeded: false, hostilityDelta: 0 }]);
    const fleeStore = new MemoryStorage();
    writeHashValidSave(fleeStore, t2Flee);
    expect(loadRunSave(fleeStore, { content: p1RecoilPack }).status).toBe('ok');

    const t2Ignored = step(t2, { type: 'switch_active', memberIndex: 0 }, p1RecoilPack);
    expect(t2Ignored.lastEvents[0]?.type).toBe('action_ignored');
    const ignoredStore = new MemoryStorage();
    writeHashValidSave(ignoredStore, t2Ignored);
    expect(loadRunSave(ignoredStore, { content: p1RecoilPack }).status).toBe('ok');

    // Negative control 1: forged damageDealt below p2ToP3Gap MUST be rejected
    const forgedLowDmg: RunState = {
      ...t2Flee,
      stats: { ...t2Flee.stats, damageDealt: Math.max(0, p2ToP3Gap - 1) },
    };
    const lowDmgStore = new MemoryStorage();
    writeHashValidSave(lowDmgStore, forgedLowDmg);
    expect(loadRunSave(lowDmgStore, { content: p1RecoilPack }).status).toBe('corrupted');

    // Negative control 2: unbroken P2 shield on P1-recoil save MUST be rejected
    const forgedUnbroken: RunState = {
      ...t2Flee,
      battle: { ...t2Flee.battle!, enemyShieldBroken: false, brokenEnemyUids: [] },
    };
    const unbrokenStore = new MemoryStorage();
    writeHashValidSave(unbrokenStore, forgedUnbroken);
    expect(loadRunSave(unbrokenStore, { content: p1RecoilPack }).status).toBe('corrupted');

    // Negative control 3: P1 active recoil + P2 active recoil cannot BOTH fire on Turn 1 (0 damageDealt!)
    const dualP1P2Pack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_haze' || sk.id === 'corrode_spout'
          ? { ...sk, cost: { type: 'hp_pct' as const, amount: 3500 } }
          : sk,
      ),
    };
    const forgedZeroDmg: RunState = {
      ...t2Flee,
      stats: { ...t2Flee.stats, damageDealt: 0 },
    };
    const zeroDmgStore = new MemoryStorage();
    writeHashValidSave(zeroDmgStore, forgedZeroDmg);
    expect(loadRunSave(zeroDmgStore, { content: dualP1P2Pack }).status).toBe('corrupted');
  });

  it('Finding A [P1]: bounds heal ceiling to concrete heal power (f5_warden_brazier ember_kindle +8 vs ember_stoke 9000) and prevents cross-skill activeHeals conflation', () => {
    // (a) f5_warden_brazier built-in ember_kindle heals only +8 HP (scaled by powerScaleBp <= 10000):
    //     an unaffordable P2 ember_stoke (amount: 9000 -> hpCost ~90% maxHp >> p2ThresholdHp + 8)
    //     MUST NOT be accepted via an unbounded jump to safeBossMaxHp!
    const legalBrazierP2Pack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'ember_stoke'
          ? {
              ...sk,
              trigger: 'on_turn_end' as const,
              cost: { type: 'hp_pct' as const, amount: 4500 },
              effects: [{ kind: 'shield' as const, power: 7 }],
            }
          : sk,
      ),
    };
    const brazierStart = enterF5Boss(
      20002,
      'ember_brazier',
      ['seal_stele', 'seal_ink'],
      legalBrazierP2Pack,
    );
    const brazierBoosted: RunState = {
      ...brazierStart,
      party: {
        ...brazierStart.party,
        members: brazierStart.party.members.map((m, i) =>
          i === 0
            ? { ...m, atk: 500, spd: 60, maxHp: 600, hp: 600, skillIds: ['basic_strike'] }
            : m,
        ),
      },
    };
    const brazierT2 = step(
      brazierBoosted,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      legalBrazierP2Pack,
    );
    expect(brazierT2.phase).toBe('battle');
    expect(brazierT2.battle?.turn).toBe(2);
    expect(brazierT2.battle?.bossState?.phase).toBe(3);
    const brazierT2Flee = step(brazierT2, { type: 'flee' }, legalBrazierP2Pack);
    expect(brazierT2Flee.lastEvents).toEqual([
      { type: 'fled', succeeded: false, hostilityDelta: 0 },
    ]);

    // Genuine legal save (45% overcomes ember_kindle +5 heal to cross 65%->30% P2->P3) loads 'ok'
    const legalBrazierStore = new MemoryStorage();
    writeHashValidSave(legalBrazierStore, brazierT2Flee);
    expect(loadRunSave(legalBrazierStore, { content: legalBrazierP2Pack }).status).toBe('ok');

    // Exact bounded-heal positive control: ember_stoke cost = 6700 (hpCost = 50 > p2ThresholdHp=49,
    // but 50 < 49 + 5 ember_kindle scaled heal = 54) MUST load 'ok'
    const boundedHealOkPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'ember_stoke'
          ? {
              ...sk,
              trigger: 'on_turn_end' as const,
              cost: { type: 'hp_pct' as const, amount: 6700 },
              effects: [{ kind: 'shield' as const, power: 7 }],
            }
          : sk,
      ),
    };
    const boundedHealOkStore = new MemoryStorage();
    writeHashValidSave(boundedHealOkStore, brazierT2Flee);
    expect(loadRunSave(boundedHealOkStore, { content: boundedHealOkPack }).status).toBe('ok');

    // Exact bounded-heal negative control: ember_stoke cost = 7200 (hpCost = 54 >= 49 + 5)
    // and cost = 9000 (90% maxHp >> 65% + 8 HP heal): MUST both be 'corrupted'
    for (const amount of [7200, 9000] as const) {
      const unaffordableStokePack: ContentPack = {
        ...CONTENT_PACK,
        skills: CONTENT_PACK.skills.map((sk) =>
          sk.id === 'ember_stoke'
            ? {
                ...sk,
                trigger: 'on_turn_end' as const,
                cost: { type: 'hp_pct' as const, amount },
                effects: [{ kind: 'shield' as const, power: 7 }],
              }
            : sk,
        ),
      };
      const stokeStore = new MemoryStorage();
      writeHashValidSave(stokeStore, brazierT2Flee);
      expect(loadRunSave(stokeStore, { content: unaffordableStokePack }).status).toBe('corrupted');
    }

    // (b) Cross-skill activeHeals conflation: P3 has Skill A (active, 30% hp_pct, NO heal),
    //     Skill B (active, 1% hp_pct, +1 HP heal), and Passive C (on_turn_end, 20% hp_pct).
    //     Neither Skill A (35%-30%=5% <= 20% -> C unaffordable) nor Skill B (35%-1%+1-20%=15%)
    //     can drop boss from p3ThresholdHp (35%) to boss.hp = 1!
    const conflationPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) => {
        if (sk.id === 'corrode_briar') {
          return {
            ...sk,
            trigger: 'active' as const,
            cost: { type: 'hp_pct' as const, amount: 3000 },
            effects: [{ kind: 'damage' as const, power: 10 }],
          };
        }
        if (sk.id === 'corrode_gall') {
          return {
            ...sk,
            trigger: 'active' as const,
            cost: { type: 'hp_pct' as const, amount: 100 },
            effects: [{ kind: 'heal' as const, power: 1 }],
          };
        }
        if (sk.id === 'corrode_bloom') {
          return {
            ...sk,
            trigger: 'on_turn_end' as const,
            cost: { type: 'hp_pct' as const, amount: 2000 },
            effects: [{ kind: 'shield' as const, power: 5 }],
          };
        }
        return sk;
      }),
    };
    const echoStart = enterF5Boss(
      20001,
      'corrode_fume',
      ['echo_well', 'seal_ink'],
      conflationPack,
    );
    const boss0 = echoStart.battle!.enemies[0]!;
    const spec = getBossArchetypeSpec('f5_abyss_fume')!;
    const p3ThresholdHp = Math.max(
      1,
      Math.floor((boss0.maxHp * spec.phaseThresholdsBp[1]!) / 10000),
    );
    const echoBoosted: RunState = {
      ...echoStart,
      party: {
        ...echoStart.party,
        members: echoStart.party.members.map((m, i) =>
          i === 0 ? { ...m, atk: 500, maxHp: 500, hp: 500 } : m,
        ),
      },
    };
    const echoT2Flee = step(
      step(echoBoosted, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, conflationPack),
      { type: 'flee' },
      conflationPack,
    );
    const forgedConflatedHp1: RunState = {
      ...echoT2Flee,
      stats: { ...echoT2Flee.stats, damageDealt: boss0.maxHp - p3ThresholdHp },
      battle: {
        ...echoT2Flee.battle!,
        enemies: echoT2Flee.battle!.enemies.map((e, i) => (i === 0 ? { ...e, hp: 1 } : e)),
      },
    };
    const conflationStore = new MemoryStorage();
    writeHashValidSave(conflationStore, forgedConflatedHp1);
    expect(loadRunSave(conflationStore, { content: conflationPack }).status).toBe('corrupted');
  });

  it('Finding B [P1]: rejects zero-shield party on_break recoil, single-target multi-break overcounting, and non-sequential P3 hp > hpCost stacking (amount: 1800 -> hp = 1)', () => {
    // (a) Zero-shield party (corrode_moss + seal_ink, startingShield = 0, basic_strike only, no relics/affixes):
    //     boss P2 has 35% on_break passive ONLY -> cannot trigger on_break when party has 0 shields!
    const validP2Pack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_spout' || sk.id === 'seal_frost_mark'
          ? { ...sk, cost: { type: 'hp_pct' as const, amount: 3500 } }
          : sk,
      ),
    };
    const zeroStart = enterF5Boss(
      20001,
      'corrode_fume',
      ['corrode_moss', 'seal_ink'],
      validP2Pack,
    );
    const zeroBoosted: RunState = {
      ...zeroStart,
      party: {
        ...zeroStart.party,
        members: zeroStart.party.members.map((m, i) =>
          i === 0
            ? { ...m, atk: 400, spd: 60, maxHp: 500, hp: 500, shield: 0, skillIds: ['basic_strike'] }
            : { ...m, shield: 0, skillIds: ['basic_strike'] },
        ),
      },
    };
    const zeroT2Flee = step(
      step(zeroBoosted, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, validP2Pack),
      { type: 'flee' },
      validP2Pack,
    );
    expect(zeroT2Flee.battle?.bossState?.phase).toBe(3);

    const p2OnBreakOnlyPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_miasma'
          ? {
              ...sk,
              trigger: 'on_break' as const,
              cost: { type: 'hp_pct' as const, amount: 3500 },
              effects: [{ kind: 'shield' as const, power: 5 }],
            }
          : sk,
      ),
    };
    const zeroShieldStore = new MemoryStorage();
    writeHashValidSave(zeroShieldStore, zeroT2Flee);
    expect(loadRunSave(zeroShieldStore, { content: p2OnBreakOnlyPack }).status).toBe('corrupted');

    // (b) Single-target break cap: 2 shielded party units (seal_stele + corrode_rust, basic_strike only),
    //     boss P2 has ONLY single-target active attacks + 18% on_break passive (1 * 18% < 30% p2ToP3Gap,
    //     while buggy 2 * 18% = 36% >= 30%): MUST reject on odd Turn 1!
    const twoShieldStart = enterF5Boss(
      20001,
      'corrode_fume',
      ['seal_stele', 'corrode_rust'],
      validP2Pack,
    );
    const twoShieldBoosted: RunState = {
      ...twoShieldStart,
      party: {
        ...twoShieldStart.party,
        members: twoShieldStart.party.members.map((m, i) =>
          i === 0
            ? { ...m, atk: 400, spd: 60, maxHp: 500, hp: 500, skillIds: ['basic_strike'] }
            : { ...m, skillIds: ['basic_strike'] },
        ),
      },
    };
    const twoShieldT2Flee = step(
      step(twoShieldBoosted, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, validP2Pack),
      { type: 'flee' },
      validP2Pack,
    );
    const singleTargetOnBreak18Pack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_miasma'
          ? {
              ...sk,
              trigger: 'on_break' as const,
              cost: { type: 'hp_pct' as const, amount: 1800 },
              effects: [{ kind: 'shield' as const, power: 5 }],
            }
          : sk,
      ),
    };
    const singleTargetBreakStore = new MemoryStorage();
    writeHashValidSave(singleTargetBreakStore, twoShieldT2Flee);
    expect(
      loadRunSave(singleTargetBreakStore, { content: singleTargetOnBreak18Pack }).status,
    ).toBe('corrupted');

    // (c) Sequential P3 hp > hpCost stacking: two P3 on_turn_end skills each costing amount: 1800
    //     (hpCost = 18% maxHp) on p3ThresholdHp = 35% maxHp -> only ONE can fire (35% - 18% = 17% <= 18%),
    //     so forged boss.hp = 1 MUST be rejected as 'corrupted', while boss.hp = p3ThresholdHp - hpCost18 loads 'ok'!
    const dualP3Eot18Pack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_briar' || sk.id === 'corrode_gall'
          ? {
              ...sk,
              trigger: 'on_turn_end' as const,
              cost: { type: 'hp_pct' as const, amount: 1800 },
              effects: [{ kind: 'shield' as const, power: 5 }],
            }
          : sk,
      ),
    };
    const echoStart = enterF5Boss(
      20001,
      'corrode_fume',
      ['echo_well', 'seal_ink'],
      dualP3Eot18Pack,
    );
    const boss0 = echoStart.battle!.enemies[0]!;
    const spec = getBossArchetypeSpec('f5_abyss_fume')!;
    const p3ThresholdHp = Math.max(
      1,
      Math.floor((boss0.maxHp * spec.phaseThresholdsBp[1]!) / 10000),
    );
    const hpCost18 = Math.max(1, Math.floor((boss0.maxHp * 1800) / 10000));
    const echoBoosted: RunState = {
      ...echoStart,
      party: {
        ...echoStart.party,
        members: echoStart.party.members.map((m, i) =>
          i === 0 ? { ...m, atk: 500, maxHp: 500, hp: 500 } : m,
        ),
      },
    };
    const echoT2Flee = step(
      step(echoBoosted, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, dualP3Eot18Pack),
      { type: 'flee' },
      dualP3Eot18Pack,
    );
    const forgedSeqHp1: RunState = {
      ...echoT2Flee,
      stats: { ...echoT2Flee.stats, damageDealt: boss0.maxHp - p3ThresholdHp },
      battle: {
        ...echoT2Flee.battle!,
        enemies: echoT2Flee.battle!.enemies.map((e, i) => (i === 0 ? { ...e, hp: 1 } : e)),
      },
    };
    const forgedSeqStore = new MemoryStorage();
    writeHashValidSave(forgedSeqStore, forgedSeqHp1);
    expect(loadRunSave(forgedSeqStore, { content: dualP3Eot18Pack }).status).toBe('corrupted');

    // Positive control: single sequential trigger (p3ThresholdHp - hpCost18) MUST load as 'ok'
    const legalSingleEotSave: RunState = {
      ...echoT2Flee,
      stats: { ...echoT2Flee.stats, damageDealt: boss0.maxHp - p3ThresholdHp },
      battle: {
        ...echoT2Flee.battle!,
        enemies: echoT2Flee.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, hp: Math.max(1, p3ThresholdHp - hpCost18) } : e,
        ),
      },
    };
    const legalSeqStore = new MemoryStorage();
    writeHashValidSave(legalSeqStore, legalSingleEotSave);
    expect(loadRunSave(legalSeqStore, { content: dualP3Eot18Pack }).status).toBe('ok');
  });

  it('Finding C1 [P1]: propagates remaining party shield breaks monotonically across P1->P2->P3 (no double-consuming a 1-shield party across P2 & P3)', () => {
    // 1-shield party (seal_stele startingShield > 0 + corrode_moss startingShield = 0, basic_strike only -> maxBreaks === 1):
    // Boss P2 breaks the 1 shield to trigger P2 on_break (35%) pushing P2->P3, so P3 starts with 0 shields left
    // and CANNOT trigger P3 EOT damage + P3 on_break (34%) to drop boss.hp to 1!
    const validP2ActivePack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_spout' || sk.id === 'seal_frost_mark'
          ? { ...sk, cost: { type: 'hp_pct' as const, amount: 3500 } }
          : sk,
      ),
    };
    const start = enterF5Boss(
      20001,
      'corrode_fume',
      ['seal_stele', 'corrode_moss'],
      validP2ActivePack,
    );
    const boss0 = start.battle!.enemies[0]!;
    const spec = getBossArchetypeSpec('f5_abyss_fume')!;
    const p2ThresholdHp = Math.max(
      1,
      Math.floor((boss0.maxHp * spec.phaseThresholdsBp[0]!) / 10000),
    );
    const p3ThresholdHp = Math.max(
      1,
      Math.floor((boss0.maxHp * spec.phaseThresholdsBp[1]!) / 10000),
    );
    const boosted: RunState = {
      ...start,
      party: {
        ...start.party,
        members: start.party.members.map((m, i) =>
          i === 0
            ? { ...m, atk: 400, spd: 60, maxHp: 500, hp: 500, skillIds: ['basic_strike'] }
            : { ...m, skillIds: ['basic_strike'] },
        ),
      },
    };
    const t2Flee = step(
      step(boosted, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, validP2ActivePack),
      { type: 'flee' },
      validP2ActivePack,
    );
    expect(t2Flee.battle?.bossState?.phase).toBe(3);

    const crossPhaseBreakPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) => {
        if (sk.id === 'corrode_miasma') {
          return {
            ...sk,
            trigger: 'on_break' as const,
            cost: { type: 'hp_pct' as const, amount: 3500 },
            effects: [{ kind: 'shield' as const, power: 5 }],
          };
        }
        if (sk.id === 'corrode_briar') {
          return {
            ...sk,
            trigger: 'on_turn_end' as const,
            cost: { type: 'none' as const, amount: 0 },
            effects: [{ kind: 'damage' as const, power: 10 }],
          };
        }
        if (sk.id === 'corrode_bloom') {
          return {
            ...sk,
            trigger: 'on_break' as const,
            cost: { type: 'hp_pct' as const, amount: 3300 },
            effects: [{ kind: 'shield' as const, power: 5 }],
          };
        }
        return sk;
      }),
    };

    // Forged boss.hp = 1 claiming the single shield broke in BOTH P2 and P3 MUST be 'corrupted'
    const hpCost33C1 = Math.max(1, Math.floor((boss0.maxHp * 3300) / 10000));
    const forgedDoubleBreakHp: RunState = {
      ...t2Flee,
      stats: { ...t2Flee.stats, damageDealt: boss0.maxHp - p2ThresholdHp },
      battle: {
        ...t2Flee.battle!,
        enemies: t2Flee.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, hp: Math.max(1, p3ThresholdHp - hpCost33C1) } : e,
        ),
      },
    };
    const forgedStore = new MemoryStorage();
    writeHashValidSave(forgedStore, forgedDoubleBreakHp);
    expect(loadRunSave(forgedStore, { content: crossPhaseBreakPack }).status).toBe('corrupted');

    // Positive control: single break in P2 (boss stays at p3ThresholdHp) MUST load as 'ok'
    const legalP2BreakSave: RunState = {
      ...t2Flee,
      stats: { ...t2Flee.stats, damageDealt: boss0.maxHp - p2ThresholdHp },
      battle: {
        ...t2Flee.battle!,
        enemies: t2Flee.battle!.enemies.map((e, i) => (i === 0 ? { ...e, hp: p3ThresholdHp } : e)),
      },
    };
    const legalStore = new MemoryStorage();
    writeHashValidSave(legalStore, legalP2BreakSave);
    expect(loadRunSave(legalStore, { content: crossPhaseBreakPack }).status).toBe('ok');
  });

  it('Finding C2 [P1]: rejects single-hit (!partyCanMulti) timelines spanning player hits across 2 phases (P1 on_hit echo + P2 damage -> P3 on_break hp = 1)', () => {
    const p1RecoilPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_haze' || sk.id === 'corrode_sulfur'
          ? { ...sk, cost: { type: 'hp_pct' as const, amount: 3600 } }
          : sk,
      ),
    };
    const start = enterF5Boss(20001, 'corrode_fume', ['seal_stele', 'seal_ink'], p1RecoilPack);
    const boss0 = start.battle!.enemies[0]!;
    const spec = getBossArchetypeSpec('f5_abyss_fume')!;
    const p2ThresholdHp = Math.max(
      1,
      Math.floor((boss0.maxHp * spec.phaseThresholdsBp[0]!) / 10000),
    );
    const p3ThresholdHp = Math.max(
      1,
      Math.floor((boss0.maxHp * spec.phaseThresholdsBp[1]!) / 10000),
    );
    const p2ToP3Gap = p2ThresholdHp - p3ThresholdHp;

    const slowSingleHit: RunState = {
      ...start,
      party: {
        ...start.party,
        members: start.party.members.map((m, i) =>
          i === 0
            ? { ...m, atk: 500, spd: 1, maxHp: 600, hp: 600, skillIds: ['basic_strike'] }
            : { ...m, skillIds: ['basic_strike'] },
        ),
      },
    };
    const t2Flee = step(
      step(slowSingleHit, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, p1RecoilPack),
      { type: 'flee' },
      p1RecoilPack,
    );
    expect(t2Flee.battle?.bossState?.phase).toBe(3);

    const dualPhaseHitPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) => {
        if (sk.id === 'corrode_haze' || sk.id === 'corrode_sulfur') {
          return { ...sk, cost: { type: 'hp_pct' as const, amount: 3600 } };
        }
        if (sk.id === 'corrode_seep') {
          return {
            ...sk,
            trigger: 'on_hit' as const,
            cost: { type: 'none' as const, amount: 0 },
            effects: [
              {
                kind: 'apply_status' as const,
                statusId: 'pending_echo',
                stacks: 10,
                target: 'self' as const,
              },
            ],
          };
        }
        if (sk.id === 'corrode_bloom') {
          return {
            ...sk,
            trigger: 'on_break' as const,
            cost: { type: 'hp_pct' as const, amount: 3300 },
            effects: [{ kind: 'shield' as const, power: 5 }],
          };
        }
        return sk;
      }),
    };

    // Forged single-hit save claiming P1 on_hit echo (d1=1) AND P2 damage (d2=p2ToP3Gap) -> P3 on_break hp=1 MUST be 'corrupted'
    const hpCost33C2 = Math.max(1, Math.floor((boss0.maxHp * 3300) / 10000));
    const forgedDualHitHp: RunState = {
      ...t2Flee,
      stats: { ...t2Flee.stats, damageDealt: 1 + p2ToP3Gap },
      battle: {
        ...t2Flee.battle!,
        enemyShieldBroken: true,
        brokenEnemyUids: [boss0.uid],
        enemies: t2Flee.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, hp: Math.max(1, p3ThresholdHp - hpCost33C2) } : e,
        ),
      },
    };
    const forgedStore = new MemoryStorage();
    writeHashValidSave(forgedStore, forgedDualHitHp);
    expect(loadRunSave(forgedStore, { content: dualPhaseHitPack }).status).toBe('corrupted');

    // Positive control: genuine single-hit save (P1 solo recoil -> player P2 damage, boss stays at p3ThresholdHp) MUST load as 'ok'
    const legalStore = new MemoryStorage();
    writeHashValidSave(legalStore, t2Flee);
    expect(loadRunSave(legalStore, { content: dualPhaseHitPack }).status).toBe('ok');
  });

  it('Audit P1-4 [P1]: honors Boss P1 on_enter hp_pct recoil (real enterBattle + step Turn-2 P3 save loads ok, unaffordable/tiny/empty on_enter rejected)', () => {
    const p1OnEnterRecoilPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_seep'
          ? {
              ...sk,
              trigger: 'on_enter' as const,
              cost: { type: 'hp_pct' as const, amount: 3600 },
              effects: [{ kind: 'shield' as const, power: 5 }],
            }
          : sk,
      ),
    };

    // Real enterBattle triggers Boss P1 on_enter 36% hp_pct recoil -> P1->P2 at 0 damageDealt
    const start = enterF5Boss(
      20001,
      'corrode_fume',
      ['seal_stele', 'seal_ink'],
      p1OnEnterRecoilPack,
    );
    const bossAtStart = start.battle!.enemies[0]!;
    const spec = getBossArchetypeSpec('f5_abyss_fume')!;
    const p2ThresholdHp = Math.max(
      1,
      Math.floor((bossAtStart.maxHp * spec.phaseThresholdsBp[0]!) / 10000),
    );
    const p3ThresholdHp = Math.max(
      1,
      Math.floor((bossAtStart.maxHp * spec.phaseThresholdsBp[1]!) / 10000),
    );
    const p2ToP3Gap = p2ThresholdHp - p3ThresholdHp;

    expect(start.battle?.turn).toBe(1);
    expect(start.battle?.bossState?.phase).toBe(2);
    expect(bossAtStart.hp).toBe(p2ThresholdHp);
    expect(start.stats.damageDealt).toBe(0);

    // Single-hit party (!partyCanMulti, !partyCanEnterDmg) deals p2ToP3Gap in P2 -> Turn-2 P3
    const boosted: RunState = {
      ...start,
      party: {
        ...start.party,
        members: start.party.members.map((m, i) =>
          i === 0
            ? { ...m, atk: 500, spd: 60, maxHp: 600, hp: 600, skillIds: ['basic_strike'] }
            : { ...m, skillIds: ['basic_strike'] },
        ),
      },
    };
    const t2 = step(
      boosted,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      p1OnEnterRecoilPack,
    );
    expect(t2.phase).toBe('battle');
    expect(t2.battle?.turn).toBe(2);
    expect(t2.battle?.bossState?.phase).toBe(3);
    expect(t2.stats.damageDealt).toBeGreaterThanOrEqual(p2ToP3Gap);
    expect(t2.stats.damageDealt).toBeLessThan(bossAtStart.maxHp - p2ThresholdHp);

    const t2Flee = step(t2, { type: 'flee' }, p1OnEnterRecoilPack);
    expect(t2Flee.lastEvents).toEqual([{ type: 'fled', succeeded: false, hostilityDelta: 0 }]);

    // Genuine Turn-2 P3 flee save produced by real enterBattle + step MUST load as 'ok'
    const legalStore = new MemoryStorage();
    writeHashValidSave(legalStore, t2Flee);
    expect(loadRunSave(legalStore, { content: p1OnEnterRecoilPack }).status).toBe('ok');

    // Also verify real enterBattle P1 on_enter recoil + fast single-hit player P2->P3 + Boss P3 active recoil
    const p1EnterPlusP3ActPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) => {
        if (sk.id === 'corrode_seep') {
          return {
            ...sk,
            trigger: 'on_enter' as const,
            cost: { type: 'hp_pct' as const, amount: 3600 },
            effects: [{ kind: 'shield' as const, power: 5 }],
          };
        }
        if (sk.id === 'corrode_briar' || sk.id === 'corrode_gall') {
          return {
            ...sk,
            trigger: 'active' as const,
            cost: { type: 'hp_pct' as const, amount: 2000 },
          };
        }
        return sk;
      }),
    };
    const startP3Act = enterF5Boss(
      20001,
      'corrode_fume',
      ['seal_stele', 'seal_ink'],
      p1EnterPlusP3ActPack,
    );
    const boostedP3Act: RunState = {
      ...startP3Act,
      party: {
        ...startP3Act.party,
        members: startP3Act.party.members.map((m, i) =>
          i === 0
            ? { ...m, atk: 500, spd: 60, maxHp: 600, hp: 600, skillIds: ['basic_strike'] }
            : { ...m, skillIds: ['basic_strike'] },
        ),
      },
    };
    const t2P3Act = step(
      boostedP3Act,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      p1EnterPlusP3ActPack,
    );
    expect(t2P3Act.battle?.turn).toBe(2);
    expect(t2P3Act.battle?.bossState?.phase).toBe(3);
    expect(t2P3Act.battle!.enemies[0]!.hp).toBeLessThan(p3ThresholdHp);
    const t2P3ActFlee = step(t2P3Act, { type: 'flee' }, p1EnterPlusP3ActPack);
    const p3ActStore = new MemoryStorage();
    writeHashValidSave(p3ActStore, t2P3ActFlee);
    expect(loadRunSave(p3ActStore, { content: p1EnterPlusP3ActPack }).status).toBe('ok');

    // Negative controls: unaffordable (10000), tiny (100), or empty-effects P1 on_enter MUST reject
    for (const badOverride of [
      { cost: { type: 'hp_pct' as const, amount: 10000 }, effects: [{ kind: 'shield' as const, power: 5 }] },
      { cost: { type: 'hp_pct' as const, amount: 100 }, effects: [{ kind: 'shield' as const, power: 5 }] },
      { cost: { type: 'hp_pct' as const, amount: 3600 }, effects: [] },
    ]) {
      const badPack: ContentPack = {
        ...CONTENT_PACK,
        skills: CONTENT_PACK.skills.map((sk) =>
          sk.id === 'corrode_seep'
            ? { ...sk, trigger: 'on_enter' as const, ...badOverride }
            : sk,
        ),
      };
      const badStore = new MemoryStorage();
      writeHashValidSave(badStore, t2Flee);
      expect(loadRunSave(badStore, { content: badPack }).status).toBe('corrupted');
    }
  });

  it('Audit P1-5 [P1]: excludes mid-Turn-1 P2 summon (enemy_summon_*) active/on_enter/post-boss-EOT heals from Turn-1 heal budget while allowing genuine enterBattle-summoned active heals', () => {
    // Build a genuine f5_warden_brazier Turn-2 P3 flee save containing P2 summon enemy_summon_* (ember_candle)
    // with a single-hit party (!partyCanEnterDmg, !partyHasOnHitDamage)
    const legalBrazierPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'ember_stoke'
          ? {
              ...sk,
              trigger: 'on_turn_end' as const,
              cost: { type: 'hp_pct' as const, amount: 4500 },
              effects: [{ kind: 'shield' as const, power: 7 }],
            }
          : sk,
      ),
    };
    const brazierStart = enterF5Boss(
      20002,
      'ember_brazier',
      ['seal_stele', 'seal_ink'],
      legalBrazierPack,
    );
    const brazierBoosted: RunState = {
      ...brazierStart,
      party: {
        ...brazierStart.party,
        members: brazierStart.party.members.map((m, i) =>
          i === 0
            ? { ...m, atk: 500, spd: 60, maxHp: 600, hp: 600, skillIds: ['basic_strike'] }
            : { ...m, skillIds: ['basic_strike'] },
        ),
      },
    };
    const brazierT2 = step(
      brazierBoosted,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      legalBrazierPack,
    );
    expect(brazierT2.battle?.turn).toBe(2);
    expect(brazierT2.battle?.bossState?.phase).toBe(3);
    expect(brazierT2.battle!.enemies.some((e) => e.uid.startsWith('enemy_summon_'))).toBe(true);
    const brazierT2Flee = step(brazierT2, { type: 'flee' }, legalBrazierPack);
    expect(brazierT2Flee.lastEvents).toEqual([
      { type: 'fled', succeeded: false, hostilityDelta: 0 },
    ]);

    // Forged packs: boss P2 ember_stoke costs 80% hp_pct (unaffordable from 65% + ember_kindle +5),
    // while P2 summon ember_candle's exclusive skill `ember_sear` has +80 ally_all heal on
    // `active` / `on_enter` / `on_turn_end`. None of these can pre-heal boss before boss's Turn-1 EOT!
    for (const trig of ['active', 'on_enter', 'on_turn_end'] as const) {
      const forgedSummonHealPack: ContentPack = {
        ...CONTENT_PACK,
        skills: CONTENT_PACK.skills.map((sk) => {
          if (sk.id === 'ember_stoke') {
            return {
              ...sk,
              trigger: 'on_turn_end' as const,
              cost: { type: 'hp_pct' as const, amount: 8000 },
              effects: [{ kind: 'shield' as const, power: 7 }],
            };
          }
          if (sk.id === 'ember_sear') {
            return {
              ...sk,
              trigger: trig,
              target: 'ally_all' as const,
              cost: { type: 'none' as const, amount: 0 },
              effects: [{ kind: 'heal' as const, power: 80 }],
            };
          }
          return sk;
        }),
      };
      const forgedStore = new MemoryStorage();
      writeHashValidSave(forgedStore, brazierT2Flee);
      expect(loadRunSave(forgedStore, { content: forgedSummonHealPack }).status).toBe('corrupted');
    }

    // Positive control 1: when P1->P2 happens DURING enterBattle (via real echo_chime on_enter damage),
    // ember_candle IS spawned before Turn-1 turnQueue (index.ts:5406 + combat.ts:2022) and genuinely
    // casts its active ally_all heal on Turn 1, enabling ember_stoke (8000)!
    const enterSummonActiveHealPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) => {
        if (sk.id === 'echo_toll') {
          return {
            ...sk,
            target: 'enemy_active' as const,
            effects: [{ kind: 'damage' as const, power: 300, hits: 1 }],
          };
        }
        if (sk.id === 'ember_stoke') {
          return {
            ...sk,
            trigger: 'on_turn_end' as const,
            cost: { type: 'hp_pct' as const, amount: 8000 },
            effects: [{ kind: 'shield' as const, power: 7 }],
          };
        }
        if (sk.id === 'ember_sear' || sk.id === 'ember_pyre') {
          return {
            ...sk,
            trigger: 'active' as const,
            target: 'ally_all' as const,
            cost: { type: 'none' as const, amount: 0 },
            effects: [{ kind: 'heal' as const, power: 80 }],
          };
        }
        return sk;
      }),
    };
    const enterRealStart = enterF5Boss(
      20002,
      'ember_brazier',
      ['echo_chime', 'seal_ink'],
      enterSummonActiveHealPack,
    );
    expect(enterRealStart.battle?.turn).toBe(1);
    expect(enterRealStart.battle?.bossState?.phase).toBe(2);
    expect(enterRealStart.battle!.enemies.some((e) => e.uid.startsWith('enemy_summon_'))).toBe(
      true,
    );
    // Player uses non-damaging switch_active on Turn 1 so ember_candle casts active ally_all heal
    // in Turn-1 turnQueue and ember_brazier genuinely affords ember_stoke (8000) -> P3!
    const enterRealT2 = step(
      {
        ...enterRealStart,
        party: {
          ...enterRealStart.party,
          members: enterRealStart.party.members.map((m) => ({ ...m, maxHp: 600, hp: 600 })),
        },
      },
      { type: 'switch_active', memberIndex: 1 },
      enterSummonActiveHealPack,
    );
    expect(enterRealT2.battle?.turn).toBe(2);
    expect(enterRealT2.battle?.bossState?.phase).toBe(3);
    const enterRealT2Flee = step(enterRealT2, { type: 'flee' }, enterSummonActiveHealPack);
    const enterActStore = new MemoryStorage();
    writeHashValidSave(enterActStore, enterRealT2Flee);
    expect(loadRunSave(enterActStore, { content: enterSummonActiveHealPack }).status).toBe('ok');

    // Even with echo_chime (enterBattle P1->P2), summon's `on_enter` NEVER triggers -> MUST still be 'corrupted'
    const enterSummonOnEnterHealPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) => {
        if (sk.id === 'echo_toll') {
          return {
            ...sk,
            target: 'enemy_active' as const,
            effects: [{ kind: 'damage' as const, power: 300, hits: 1 }],
          };
        }
        if (sk.id === 'ember_stoke') {
          return {
            ...sk,
            trigger: 'on_turn_end' as const,
            cost: { type: 'hp_pct' as const, amount: 8000 },
            effects: [{ kind: 'shield' as const, power: 7 }],
          };
        }
        if (sk.id === 'ember_sear') {
          return {
            ...sk,
            trigger: 'on_enter' as const,
            target: 'ally_all' as const,
            cost: { type: 'none' as const, amount: 0 },
            effects: [{ kind: 'heal' as const, power: 80 }],
          };
        }
        return sk;
      }),
    };
    const enterOnEnterStore = new MemoryStorage();
    writeHashValidSave(enterOnEnterStore, enterRealT2Flee);
    expect(loadRunSave(enterOnEnterStore, { content: enterSummonOnEnterHealPack }).status).toBe(
      'corrupted',
    );

    // Positive control 2: real enterBattle + step where summon's on_turn_end heal runs at i >= 1
    // AFTER Boss (i = 0) finishes its own affordable P3 on_turn_end (2000) -> genuine save loads 'ok'
    const legalSummonEotHealPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) => {
        if (sk.id === 'ember_stoke') {
          return {
            ...sk,
            trigger: 'on_turn_end' as const,
            cost: { type: 'hp_pct' as const, amount: 2000 },
            effects: [{ kind: 'shield' as const, power: 7 }],
          };
        }
        if (sk.id === 'ember_sear') {
          return {
            ...sk,
            trigger: 'on_turn_end' as const,
            target: 'ally_all' as const,
            cost: { type: 'none' as const, amount: 0 },
            effects: [{ kind: 'heal' as const, power: 10 }],
          };
        }
        return sk;
      }),
    };
    const eotHealStart = enterF5Boss(
      20002,
      'ember_brazier',
      ['echo_well', 'seal_ink'],
      legalSummonEotHealPack,
    );
    const eotHealT2 = step(
      {
        ...eotHealStart,
        party: {
          ...eotHealStart.party,
          members: eotHealStart.party.members.map((m, i) =>
            i === 0 ? { ...m, atk: 500, spd: 60, maxHp: 600, hp: 600 } : m,
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      legalSummonEotHealPack,
    );
    expect(eotHealT2.battle?.turn).toBe(2);
    expect(eotHealT2.battle?.bossState?.phase).toBe(3);
    const eotHealT2Flee = step(eotHealT2, { type: 'flee' }, legalSummonEotHealPack);
    const eotHealStore = new MemoryStorage();
    writeHashValidSave(eotHealStore, eotHealT2Flee);
    expect(loadRunSave(eotHealStore, { content: legalSummonEotHealPack }).status).toBe('ok');
  });

  it('Audit P2-2 [P2]: includes enterHitOpt.hasEcho inside enterHitOpt loop so P1 on_hit pending_echo triggered by party on_enter unlocks legal EOT break branch', () => {
    const enterHitEchoPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) => {
        if (
          sk.id === 'corrode_haze' ||
          sk.id === 'corrode_sulfur' ||
          sk.id === 'corrode_spout' ||
          sk.id === 'seal_frost_mark' ||
          sk.id === 'corrode_briar' ||
          sk.id === 'corrode_gall'
        ) {
          return {
            ...sk,
            trigger: 'active' as const,
            cost: { type: 'none' as const, amount: 0 },
            effects: [{ kind: 'shield' as const, power: 5 }],
          };
        }
        if (sk.id === 'corrode_seep') {
          return {
            ...sk,
            trigger: 'on_hit' as const,
            cost: { type: 'none' as const, amount: 0 },
            effects: [
              {
                kind: 'apply_status' as const,
                statusId: 'pending_echo',
                stacks: 10,
                target: 'self' as const,
              },
            ],
          };
        }
        if (sk.id === 'corrode_miasma') {
          return {
            ...sk,
            trigger: 'on_hit' as const,
            cost: { type: 'hp_pct' as const, amount: 3500 },
            effects: [{ kind: 'shield' as const, power: 5 }],
          };
        }
        if (sk.id === 'corrode_bloom') {
          return {
            ...sk,
            trigger: 'on_break' as const,
            cost: { type: 'hp_pct' as const, amount: 3300 },
            effects: [{ kind: 'shield' as const, power: 5 }],
          };
        }
        return sk;
      }),
    };

    // Build a valid Turn-2 P3 flee baseline, then construct the exact enterHitOpt.hasEcho timeline:
    // - party ['echo_chime', 'seal_stele']: echo_chime damages boss on_enter (triggering P1 on_hit
    //   `corrode_seep` pending_echo), then hits P2 boss (triggering P2 on_hit `corrode_miasma` 35%
    //   recoil -> P2->P3 with d2 = 1), then EOT pending_echo breaks seal_stele's shield and triggers
    //   P3 on_break `corrode_bloom` (33% recoil -> boss.hp = p3ThresholdHp - hpCost33).
    const validP2ActivePack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_spout' || sk.id === 'seal_frost_mark'
          ? { ...sk, cost: { type: 'hp_pct' as const, amount: 3500 } }
          : sk,
      ),
    };
    const { bossBefore, p2ThresholdHp, p3ThresholdHp, t2Flee } =
      runP2ActiveRecoilTurn2FleeSave(validP2ActivePack);
    const p1ToP2Gap = bossBefore.maxHp - p2ThresholdHp;
    const hpCost33 = Math.max(1, Math.floor((bossBefore.maxHp * 3300) / 10000));

    const chimeStart = enterF5Boss(
      20001,
      'corrode_fume',
      ['echo_chime', 'seal_stele'],
      enterHitEchoPack,
    );
    const enterHitEchoSave: RunState = {
      ...t2Flee,
      stats: { ...t2Flee.stats, damageDealt: p1ToP2Gap + 1 },
      party: {
        ...chimeStart.party,
        members: chimeStart.party.members.map((m) => ({ ...m, maxHp: 500, hp: 500 })),
      },
      battle: {
        ...t2Flee.battle!,
        enemyShieldBroken: true,
        brokenEnemyUids: [bossBefore.uid],
        enemies: t2Flee.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, hp: Math.max(1, p3ThresholdHp - hpCost33) } : e,
        ),
      },
    };
    const okStore = new MemoryStorage();
    writeHashValidSave(okStore, enterHitEchoSave);
    expect(loadRunSave(okStore, { content: enterHitEchoPack }).status).toBe('ok');

    // Negative control: without party on_enter damage (echo_well + seal_stele: partyCanEnterDmg === false),
    // enterHitOpt cannot trigger, so the exact same save MUST be rejected as 'corrupted'
    const noEnterDmgStart = enterF5Boss(
      20001,
      'corrode_fume',
      ['echo_well', 'seal_stele'],
      enterHitEchoPack,
    );
    const noEnterDmgSave: RunState = {
      ...enterHitEchoSave,
      party: {
        ...noEnterDmgStart.party,
        members: noEnterDmgStart.party.members.map((m) => ({ ...m, maxHp: 500, hp: 500 })),
      },
    };
    const badStore = new MemoryStorage();
    writeHashValidSave(badStore, noEnterDmgSave);
    expect(loadRunSave(badStore, { content: enterHitEchoPack }).status).toBe('corrupted');
  });

  it('Audit Round-2 Finding 1 [P1]: accepts genuine p1EnterSoloP2 + Boss P2 active recoil -> slow single-hit party hits P3 (with and without P3 on_hit)', () => {
    const enterAndP2ActivePack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) => {
        if (sk.id === 'corrode_seep') {
          return {
            ...sk,
            trigger: 'on_enter' as const,
            cost: { type: 'hp_pct' as const, amount: 3600 },
            effects: [{ kind: 'shield' as const, power: 5 }],
          };
        }
        if (sk.id === 'corrode_spout' || sk.id === 'seal_frost_mark' || sk.id === 'corrode_miasma') {
          return { ...sk, cost: { type: 'hp_pct' as const, amount: 3500 } };
        }
        return sk;
      }),
    };

    const start = enterF5Boss(
      20001,
      'corrode_fume',
      ['seal_stele', 'seal_ink'],
      enterAndP2ActivePack,
    );
    const boss0 = start.battle!.enemies[0]!;
    const spec = getBossArchetypeSpec('f5_abyss_fume')!;
    const p2ThresholdHp = Math.max(
      1,
      Math.floor((boss0.maxHp * spec.phaseThresholdsBp[0]!) / 10000),
    );
    const p3ThresholdHp = Math.max(
      1,
      Math.floor((boss0.maxHp * spec.phaseThresholdsBp[1]!) / 10000),
    );
    expect(start.battle?.bossState?.phase).toBe(2);
    expect(boss0.hp).toBe(p2ThresholdHp);
    expect(start.stats.damageDealt).toBe(0);

    // Slow single-hit party (spd: 1 < boss spd, basic_strike only): Boss acts first in P2
    // (35% recoil -> P2->P3 with +24 shield), then slow player breaks P3 shield & deals HP dmg to P3 Boss!
    const slowState: RunState = {
      ...start,
      party: {
        ...start.party,
        members: start.party.members.map((m, i) =>
          i === 0
            ? { ...m, atk: 115, spd: 1, maxHp: 600, hp: 600, skillIds: ['basic_strike'] }
            : { ...m, skillIds: ['basic_strike'] },
        ),
      },
    };
    const t2 = step(
      slowState,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      enterAndP2ActivePack,
    );
    expect(t2.phase).toBe('battle');
    expect(t2.battle?.turn).toBe(2);
    expect(t2.battle?.bossState?.phase).toBe(3);
    expect(t2.battle!.enemies[0]!.hp).toBeGreaterThan(0);
    expect(t2.battle!.enemies[0]!.hp).toBeLessThan(p3ThresholdHp);
    expect(t2.stats.damageDealt).toBeGreaterThan(0);
    expect(t2.stats.damageDealt).toBeLessThan(p2ThresholdHp - p3ThresholdHp);

    const t2Flee = step(t2, { type: 'flee' }, enterAndP2ActivePack);
    expect(t2Flee.lastEvents).toEqual([{ type: 'fled', succeeded: false, hostilityDelta: 0 }]);
    const legalStore = new MemoryStorage();
    writeHashValidSave(legalStore, t2Flee);
    expect(loadRunSave(legalStore, { content: enterAndP2ActivePack }).status).toBe('ok');

    // (b) Same flow with Boss P3 `on_hit` recoil (15% hp_pct) triggered by slow single-hit party's P3 hit (`hitP === 3`)
    const withP3OnHitPack: ContentPack = {
      ...enterAndP2ActivePack,
      skills: enterAndP2ActivePack.skills.map((sk) =>
        sk.id === 'corrode_bloom'
          ? {
              ...sk,
              trigger: 'on_hit' as const,
              cost: { type: 'hp_pct' as const, amount: 1500 },
              effects: [{ kind: 'shield' as const, power: 5 }],
            }
          : sk,
      ),
    };
    const startP3Hit = enterF5Boss(
      20001,
      'corrode_fume',
      ['seal_stele', 'seal_ink'],
      withP3OnHitPack,
    );
    const t2P3Hit = step(
      {
        ...startP3Hit,
        party: {
          ...startP3Hit.party,
          members: startP3Hit.party.members.map((m, i) =>
            i === 0
              ? { ...m, atk: 115, spd: 1, maxHp: 600, hp: 600, skillIds: ['basic_strike'] }
              : { ...m, skillIds: ['basic_strike'] },
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      withP3OnHitPack,
    );
    expect(t2P3Hit.battle?.turn).toBe(2);
    expect(t2P3Hit.battle?.bossState?.phase).toBe(3);
    expect(t2P3Hit.battle!.enemies[0]!.hp).toBeGreaterThan(0);
    const t2P3HitFlee = step(t2P3Hit, { type: 'flee' }, withP3OnHitPack);
    const p3HitStore = new MemoryStorage();
    writeHashValidSave(p3HitStore, t2P3HitFlee);
    expect(loadRunSave(p3HitStore, { content: withP3OnHitPack }).status).toBe('ok');

    // (c) Negative control: without P1 on_enter solo transition (using P1 active recoil instead),
    // Boss cannot ALSO spend its active slot in P2, so slow single-hit P3 damage MUST still be rejected!
    const noEnterSoloPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) => {
        if (sk.id === 'corrode_haze' || sk.id === 'corrode_sulfur') {
          return { ...sk, cost: { type: 'hp_pct' as const, amount: 3600 } };
        }
        if (sk.id === 'corrode_spout' || sk.id === 'seal_frost_mark' || sk.id === 'corrode_miasma') {
          return { ...sk, cost: { type: 'hp_pct' as const, amount: 3500 } };
        }
        return sk;
      }),
    };
    const badStore = new MemoryStorage();
    writeHashValidSave(badStore, t2Flee);
    expect(loadRunSave(badStore, { content: noEnterSoloPack }).status).toBe('corrupted');
  });

  it('Audit Round-2 Finding 2 [P1]: blocks pre-spending summon i>=1 on_turn_end heal in Boss active/i=0 EOT while still allowing post-EOT depth-2 Boss on_hit', () => {
    const validP2Pack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_spout' || sk.id === 'seal_frost_mark'
          ? { ...sk, cost: { type: 'hp_pct' as const, amount: 3500 } }
          : sk,
      ),
    };
    const { bossBefore, p2ThresholdHp, t2Flee } = runP2ActiveRecoilTurn2FleeSave(validP2Pack);
    expect(t2Flee.battle!.enemies.some((e) => e.uid.startsWith('enemy_summon_'))).toBe(true);
    const p1ToP2Gap = bossBefore.maxHp - p2ThresholdHp;

    // Forged save with damageDealt = p1ToP2Gap + 1 (cannot pay p2ToP3Gap via player dmg).
    // Party has damaging `on_hit` (`seal_rebound`), P2 summon (`corrode_moss`) has damaging+healing
    // `on_turn_end` (`uni_moss_dew` +80 heal, `corrode_spore` dmg), Boss P2-only `corrode_miasma` has
    // tiny 1% `on_hit`, and Boss P2-only `corrode_spout` has UNAFFORDABLE 80% `on_turn_end` or `active`.
    // Because summon runs `on_turn_end` at i>=1 AFTER Boss (i=0) active & on_turn_end, BOTH MUST be 'corrupted'!
    const forgedSave: RunState = {
      ...t2Flee,
      stats: { ...t2Flee.stats, damageDealt: p1ToP2Gap + 1 },
      party: {
        ...t2Flee.party,
        members: t2Flee.party.members.map((m, i) =>
          i === 0 ? { ...m, skillIds: ['basic_strike', 'seal_rebound'] } : m,
        ),
      },
      battle: {
        ...t2Flee.battle!,
        enemyShieldBroken: true,
        brokenEnemyUids: [bossBefore.uid],
      },
    };
    for (const spoutTrigger of ['on_turn_end', 'active'] as const) {
      const preSpendExploitPack: ContentPack = {
        ...CONTENT_PACK,
        skills: CONTENT_PACK.skills.map((sk) => {
          if (sk.id === 'seal_rebound') {
            return {
              ...sk,
              trigger: 'on_hit' as const,
              cost: { type: 'none' as const, amount: 0 },
              effects: [{ kind: 'damage' as const, power: 5 }],
            };
          }
          if (sk.id === 'corrode_spout') {
            return {
              ...sk,
              trigger: spoutTrigger,
              cost: { type: 'hp_pct' as const, amount: 8000 },
              effects: [{ kind: 'shield' as const, power: 7 }],
            };
          }
          if (sk.id === 'corrode_miasma') {
            return {
              ...sk,
              trigger: 'on_hit' as const,
              cost: { type: 'hp_pct' as const, amount: 100 },
              effects: [{ kind: 'shield' as const, power: 5 }],
            };
          }
          if (sk.id === 'uni_moss_dew') {
            return {
              ...sk,
              trigger: 'on_turn_end' as const,
              target: 'ally_all' as const,
              cost: { type: 'none' as const, amount: 0 },
              effects: [{ kind: 'heal' as const, power: 80 }],
            };
          }
          if (sk.id === 'corrode_spore') {
            return {
              ...sk,
              trigger: 'on_turn_end' as const,
              target: 'enemy_active' as const,
              cost: { type: 'none' as const, amount: 0 },
              effects: [{ kind: 'damage' as const, power: 5 }],
            };
          }
          return sk;
        }),
      };
      const exploitStore = new MemoryStorage();
      writeHashValidSave(exploitStore, forgedSave);
      expect(loadRunSave(exploitStore, { content: preSpendExploitPack }).status).toBe('corrupted');
    }

    // Positive control: when Boss P2's OWN depth-2 `on_hit` (`corrode_miasma`) is the 80% hp_pct skill
    // triggered AFTER summon's i>=1 on_turn_end heals Boss (+80) and damages party -> party on_hit hits Boss,
    // the `'eot_then_hit'` branch legitimately unlocks postEotSummonHeal and loads as 'ok'!
    const legalDepth2CounterPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) => {
        if (sk.id === 'seal_rebound') {
          return {
            ...sk,
            trigger: 'on_hit' as const,
            cost: { type: 'none' as const, amount: 0 },
            effects: [{ kind: 'damage' as const, power: 5 }],
          };
        }
        if (sk.id === 'corrode_miasma') {
          return {
            ...sk,
            trigger: 'on_hit' as const,
            cost: { type: 'hp_pct' as const, amount: 8000 },
            effects: [{ kind: 'shield' as const, power: 5 }],
          };
        }
        if (sk.id === 'uni_moss_dew') {
          return {
            ...sk,
            trigger: 'on_turn_end' as const,
            target: 'ally_all' as const,
            cost: { type: 'none' as const, amount: 0 },
            effects: [{ kind: 'heal' as const, power: 80 }],
          };
        }
        if (sk.id === 'corrode_spore') {
          return {
            ...sk,
            trigger: 'on_turn_end' as const,
            target: 'enemy_active' as const,
            cost: { type: 'none' as const, amount: 0 },
            effects: [{ kind: 'damage' as const, power: 5 }],
          };
        }
        return sk;
      }),
    };
    const legalDepth2Store = new MemoryStorage();
    writeHashValidSave(legalDepth2Store, forgedSave);
    expect(loadRunSave(legalDepth2Store, { content: legalDepth2CounterPack }).status).toBe('ok');
  });

  it('Audit Round-2 Finding 3 [P1]: prevents single-target single-hit party from double-spending Turn-1 attack on both summon on_hit heal and Boss hit/damage', () => {
    // Build a genuine Turn-2 P3 baseline with f5_abyss_fume + P2 summon corrode_moss
    const p1EnterPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) =>
        sk.id === 'corrode_seep'
          ? {
              ...sk,
              trigger: 'on_enter' as const,
              cost: { type: 'hp_pct' as const, amount: 3600 },
              effects: [{ kind: 'shield' as const, power: 5 }],
            }
          : sk,
      ),
    };
    const start = enterF5Boss(20001, 'corrode_fume', ['seal_stele', 'seal_ink'], p1EnterPack);
    const boss0 = start.battle!.enemies[0]!;
    const spec = getBossArchetypeSpec('f5_abyss_fume')!;
    const p3ThresholdHp = Math.max(
      1,
      Math.floor((boss0.maxHp * spec.phaseThresholdsBp[1]!) / 10000),
    );
    const t2 = step(
      {
        ...start,
        party: {
          ...start.party,
          members: start.party.members.map((m, i) =>
            i === 0
              ? { ...m, atk: 500, spd: 60, maxHp: 600, hp: 600, skillIds: ['basic_strike'] }
              : { ...m, skillIds: ['basic_strike'] },
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      p1EnterPack,
    );
    expect(t2.battle?.bossState?.phase).toBe(3);
    expect(t2.battle!.enemies.some((e) => e.uid.startsWith('enemy_summon_'))).toBe(true);
    const t2Flee = step(t2, { type: 'flee' }, p1EnterPack);

    // Exploit A: Single-target single-hit party (`basic_strike` only) cannot hit summon `corrode_moss`
    // (`uni_moss_dew` on_hit +80 heal) AND ALSO hit P2 Boss to trigger Boss P2 `on_hit` (75% hp_pct)!
    const doubleSpendP2OnHitPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) => {
        if (sk.id === 'corrode_seep') {
          return {
            ...sk,
            trigger: 'on_enter' as const,
            cost: { type: 'hp_pct' as const, amount: 3600 },
            effects: [{ kind: 'shield' as const, power: 5 }],
          };
        }
        if (sk.id === 'corrode_miasma') {
          return {
            ...sk,
            trigger: 'on_hit' as const,
            cost: { type: 'hp_pct' as const, amount: 7500 },
            effects: [{ kind: 'shield' as const, power: 5 }],
          };
        }
        if (sk.id === 'uni_moss_dew') {
          return {
            ...sk,
            trigger: 'on_hit' as const,
            target: 'ally_all' as const,
            cost: { type: 'none' as const, amount: 0 },
            effects: [{ kind: 'heal' as const, power: 80 }],
          };
        }
        return sk;
      }),
    };
    const forgedDoubleHitP2: RunState = {
      ...t2Flee,
      stats: { ...t2Flee.stats, damageDealt: 1 },
      battle: {
        ...t2Flee.battle!,
        enemyShieldBroken: true,
        brokenEnemyUids: [boss0.uid],
        enemies: t2Flee.battle!.enemies.map((e, i) => (i === 0 ? { ...e, hp: p3ThresholdHp } : e)),
      },
    };
    const exploitAStore = new MemoryStorage();
    writeHashValidSave(exploitAStore, forgedDoubleHitP2);
    expect(loadRunSave(exploitAStore, { content: doubleSpendP2OnHitPack }).status).toBe(
      'corrupted',
    );

    // Exploit B: Single-target single-hit party cannot hit summon for +80 heal (enabling Boss P2 active
    // 80% recoil -> P2->P3) AND ALSO deal 10 damage to P3 Boss (`boss.hp = p3ThresholdHp - 10`)!
    const doubleSpendP3DmgPack: ContentPack = {
      ...CONTENT_PACK,
      skills: CONTENT_PACK.skills.map((sk) => {
        if (sk.id === 'corrode_seep') {
          return {
            ...sk,
            trigger: 'on_enter' as const,
            cost: { type: 'hp_pct' as const, amount: 3600 },
            effects: [{ kind: 'shield' as const, power: 5 }],
          };
        }
        if (sk.id === 'corrode_spout' || sk.id === 'seal_frost_mark') {
          return {
            ...sk,
            trigger: 'active' as const,
            cost: { type: 'hp_pct' as const, amount: 8000 },
          };
        }
        if (sk.id === 'uni_moss_dew') {
          return {
            ...sk,
            trigger: 'on_hit' as const,
            target: 'ally_all' as const,
            cost: { type: 'none' as const, amount: 0 },
            effects: [{ kind: 'heal' as const, power: 80 }],
          };
        }
        return sk;
      }),
    };
    const forgedDoubleHitP3: RunState = {
      ...t2Flee,
      stats: { ...t2Flee.stats, damageDealt: 11 },
      battle: {
        ...t2Flee.battle!,
        enemyShieldBroken: true,
        brokenEnemyUids: [boss0.uid],
        enemies: t2Flee.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, hp: Math.max(1, p3ThresholdHp - 10) } : e,
        ),
      },
    };
    const exploitBStore = new MemoryStorage();
    writeHashValidSave(exploitBStore, forgedDoubleHitP3);
    expect(loadRunSave(exploitBStore, { content: doubleSpendP3DmgPack }).status).toBe('corrupted');

    // Positive control: real enterBattle + step where single-target party spends its ONLY Turn-1
    // attack on the P2 SUMMON (`enemy_summon_*`), dealing >= 1 dmg to summon (0 dmg to Boss),
    // triggering summon `on_hit` +80 heal so Boss affords P2 active 80% recoil -> P2->P3!
    // MUST load as 'ok' (and forging damageDealt=0 -> 'corrupted').
    const realSummonHitStart = enterF5Boss(
      20001,
      'corrode_fume',
      ['seal_stele', 'seal_ink'],
      doubleSpendP3DmgPack,
    );
    const summonIdx = realSummonHitStart.battle!.enemies.findIndex((e) =>
      e.uid.startsWith('enemy_summon_'),
    );
    expect(summonIdx).toBeGreaterThan(0);
    const realSummonHitT2 = step(
      {
        ...realSummonHitStart,
        party: {
          ...realSummonHitStart.party,
          members: realSummonHitStart.party.members.map((m, i) =>
            i === 0
              ? { ...m, atk: 20, spd: 60, maxHp: 600, hp: 600, skillIds: ['basic_strike'] }
              : { ...m, skillIds: ['basic_strike'] },
          ),
        },
      },
      { type: 'use_skill', skillIndex: 0, targetIndex: summonIdx },
      doubleSpendP3DmgPack,
    );
    expect(realSummonHitT2.battle?.turn).toBe(2);
    expect(realSummonHitT2.battle?.bossState?.phase).toBe(3);
    expect(realSummonHitT2.battle!.enemies[0]!.hp).toBe(p3ThresholdHp);
    expect(realSummonHitT2.stats.damageDealt).toBeGreaterThan(0);
    const genuineHitSummonSave = step(realSummonHitT2, { type: 'flee' }, doubleSpendP3DmgPack);
    const okSummonHitStore = new MemoryStorage();
    writeHashValidSave(okSummonHitStore, genuineHitSummonSave);
    expect(loadRunSave(okSummonHitStore, { content: doubleSpendP3DmgPack }).status).toBe('ok');

    const zeroDmgSummonStore = new MemoryStorage();
    writeHashValidSave(zeroDmgSummonStore, {
      ...genuineHitSummonSave,
      stats: { ...genuineHitSummonSave.stats, damageDealt: 0 },
    });
    expect(loadRunSave(zeroDmgSummonStore, { content: doubleSpendP3DmgPack }).status).toBe(
      'corrupted',
    );
  });
});
