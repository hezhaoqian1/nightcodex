import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  stateHash,
  step,
  type BossBattleState,
  type ContentPack,
  type CreatureInstance,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

// =============================================================================
// Deterministic Test Fixtures
// =============================================================================

function makeUnit(
  overrides: Partial<CreatureInstance> & Pick<CreatureInstance, 'uid' | 'speciesId'>,
): CreatureInstance {
  const species = CONTENT_PACK.species.find((s) => s.id === overrides.speciesId);
  return {
    uid: overrides.uid,
    speciesId: overrides.speciesId,
    element: overrides.element ?? species?.element ?? 'water',
    clan: overrides.clan ?? species?.clan ?? 'corrode',
    row: overrides.row ?? 'front',
    level: overrides.level ?? 1,
    hp: overrides.hp ?? 140,
    maxHp: overrides.maxHp ?? 140,
    shield: overrides.shield ?? 0,
    atk: overrides.atk ?? 18,
    def: overrides.def ?? 10,
    spd: overrides.spd ?? 25,
    charge: overrides.charge ?? 4,
    maxCharge: overrides.maxCharge ?? 4,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 20,
    skillIds: overrides.skillIds ?? species?.skillIds ?? ['basic_strike'],
    affixes: overrides.affixes ?? [],
    statuses: overrides.statuses ?? [],
    ...(overrides.powerScaleBp !== undefined ? { powerScaleBp: overrides.powerScaleBp } : {}),
  };
}

function makeBattleRun(opts: {
  readonly attacker: CreatureInstance;
  readonly enemies: readonly CreatureInstance[];
  readonly isBoss?: boolean;
  readonly bossState?: BossBattleState;
}): RunState {
  const base = createRun(20261210, {
    starterParty: [{ speciesId: 'echo_eave' }],
    content: CONTENT_PACK,
  });
  const firstLiving = opts.enemies.find((e) => e.hp > 0) ?? opts.enemies[0] ?? null;
  return {
    ...base,
    phase: 'battle',
    relics: [],
    party: {
      ...base.party,
      activeIndex: 0,
      members: [opts.attacker],
    },
    battle: {
      encounterId: opts.isBoss ? 'enc_f3_boss_abyss' : 'enc_m5_forecast_clarity',
      isBoss: opts.isBoss ?? false,
      turn: 1,
      enemies: opts.enemies,
      enemyIntents: [],
      enemyEnrageStacks: 0,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      skillCooldowns: {},
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactTargetUid: firstLiving?.uid ?? null,
      pactFactors: {
        weakness: 0,
        sameClanCount: 0,
        hostility: 20,
        chanceBp: 2500,
        breakdown: {
          baseBp: 3000,
          weaknessBp: 0,
          sameClanBp: 0,
          hostilityPenaltyBp: 500,
        },
        bondCondition: null,
        conditionMet: true,
      },
      awaitingAction: 'player',
      ...(opts.bossState !== undefined ? { bossState: opts.bossState } : {}),
    },
  };
}

function makeBossState(overrides: Partial<BossBattleState> = {}): BossBattleState {
  return {
    archetypeId: overrides.archetypeId ?? 'f3_abyss',
    bossUid: overrides.bossUid ?? 'boss_0',
    phase: overrides.phase ?? 1,
    maxPhases: overrides.maxPhases ?? 2,
    phaseThresholdsBp: overrides.phaseThresholdsBp ?? [5000],
    turnsSinceCharge: overrides.turnsSinceCharge ?? 0,
    summonCount: overrides.summonCount ?? 0,
    charge: overrides.charge ?? null,
  };
}

function parseSinglePreviewDamage(effectSummary: string): number {
  const match = /^约 (\d+) 伤/.exec(effectSummary);
  if (!match) {
    throw new Error(`Expected single-target damage summary, got: "${effectSummary}"`);
  }
  return Number.parseInt(match[1]!, 10);
}

function parseAoePreviewDamages(effectSummary: string): readonly number[] {
  const match = /^约 ([\d+]+) 伤/.exec(effectSummary);
  if (!match) {
    throw new Error(`Expected AoE damage summary, got: "${effectSummary}"`);
  }
  return match[1]!.split('+').map((part) => Number.parseInt(part, 10));
}

function sumActualDamageToTarget(
  nextState: RunState,
  actorUid: string,
  skillId: string,
  targetUid: string,
): number {
  let total = 0;
  for (const ev of nextState.lastEvents) {
    if (
      ev.type === 'attack_resolved' &&
      ev.actorUid === actorUid &&
      ev.skillId === skillId &&
      ev.targetUid === targetUid
    ) {
      total += ev.damage + ev.blockedByShield;
    }
  }
  return total;
}

// =============================================================================
// 1. Multi-hit tag (`×N段`) — Single-target, Shielded, AoE & Passive Exclusion
// =============================================================================

describe('M5-C Slice C1-A — 1. Multi-hit count tag (×N段)', () => {
  it('shows ×2段 for echo_bell (unshielded and shielded break) and ×3段 for echo_flute & echo_seven_chords while preserving exact damage and shield substrings', () => {
    // A. echo_bell (2 hits) unshielded
    const bellUnshieldedRun = makeBattleRun({
      attacker: makeUnit({
        uid: 'ally_echo',
        speciesId: 'echo_eave',
        clan: 'echo',
        element: 'metal',
        atk: 18,
        skillIds: ['echo_bell', 'echo_flute'],
      }),
      enemies: [
        makeUnit({
          uid: 'foe_front',
          speciesId: 'seal_stele',
          row: 'front',
          element: 'earth',
          def: 12,
          hp: 200,
          maxHp: 200,
          shield: 0,
          spd: 5,
        }),
        makeUnit({
          uid: 'foe_back',
          speciesId: 'seal_slip',
          row: 'back',
          element: 'wood',
          def: 10,
          hp: 200,
          maxHp: 200,
          shield: 0,
          spd: 5,
        }),
      ],
    });

    const hashBefore = stateHash(bellUnshieldedRun);
    const vmUnshielded = projectRunStateToViewModel(bellUnshieldedRun, { content: CONTENT_PACK });
    expect(stateHash(bellUnshieldedRun)).toBe(hashBefore);

    const bellSummary = vmUnshielded.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    const bellActual = sumActualDamageToTarget(
      step(bellUnshieldedRun, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK),
      'ally_echo',
      'echo_bell',
      'foe_back',
    );
    expect(parseSinglePreviewDamage(bellSummary)).toBe(bellActual);
    expect(bellSummary).toContain(`约 ${bellActual} 伤（×2段）`);
    expect(findForbiddenTerm(bellSummary)).toBeNull();

    // echo_flute (3 hits) unshielded
    const fluteSummary = vmUnshielded.battle!.activeSkills![1]!.impactPreview!.effectSummary;
    const fluteActual = sumActualDamageToTarget(
      step(bellUnshieldedRun, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK),
      'ally_echo',
      'echo_flute',
      'foe_front',
    );
    expect(parseSinglePreviewDamage(fluteSummary)).toBe(fluteActual);
    expect(fluteSummary).toContain(`约 ${fluteActual} 伤（×3段）`);

    // B. echo_bell (2 hits) breaking shield 13→0, echo_flute (3 hits), echo_seven_chords (2 pierce + 1 detonate = 3 hits)
    const bellShieldedRun = makeBattleRun({
      attacker: makeUnit({
        uid: 'ally_echo',
        speciesId: 'echo_eave',
        clan: 'echo',
        element: 'metal',
        atk: 18,
        skillIds: ['echo_bell', 'echo_flute', 'echo_seven_chords'],
      }),
      enemies: [
        makeUnit({
          uid: 'foe_front',
          speciesId: 'seal_stele',
          row: 'front',
          element: 'earth',
          def: 10,
          hp: 240,
          maxHp: 240,
          shield: 13,
          spd: 5,
          statuses: [{ id: 'echo', stacks: 2, duration: 3 }],
        }),
        makeUnit({
          uid: 'foe_back',
          speciesId: 'seal_slip',
          row: 'back',
          element: 'wood',
          def: 10,
          hp: 240,
          maxHp: 240,
          shield: 13,
          spd: 5,
          statuses: [{ id: 'echo', stacks: 2, duration: 3 }],
        }),
      ],
    });
    const vmShielded = projectRunStateToViewModel(bellShieldedRun, { content: CONTENT_PACK });
    const [slotBell, slotFlute, slotChords] = vmShielded.battle!.activeSkills!;

    const bellShieldSummary = slotBell!.impactPreview!.effectSummary;
    expect(bellShieldSummary).toContain('（×2段 · 破盾 13→0）');
    expect(bellShieldSummary).toContain('破盾 13→0');

    const fluteShieldSummary = slotFlute!.impactPreview!.effectSummary;
    expect(fluteShieldSummary).toContain('（×3段 · 破盾 13→0）');

    // echo_seven_chords (2 piercing hits + 1 echo detonate hit = 3 hits when enemy has echo stacks)
    const chordsSummary = slotChords!.impactPreview!.effectSummary;
    const chordsActual = sumActualDamageToTarget(
      step(bellShieldedRun, { type: 'use_skill', skillIndex: 2 }, CONTENT_PACK),
      'ally_echo',
      'echo_seven_chords',
      'foe_front',
    );
    expect(parseSinglePreviewDamage(chordsSummary)).toBe(chordsActual);
    expect(chordsSummary).toContain('×3段');
    expect(chordsSummary).toContain('破盾 13→0');

    // C. echo_snap (1 piercing hit + 1 echo detonate hit = 2 hits when enemy has echo >= 2)
    const snapRun = makeBattleRun({
      attacker: makeUnit({
        uid: 'ally_snap',
        speciesId: 'echo_eave',
        clan: 'echo',
        element: 'fire',
        atk: 18,
        skillIds: ['echo_snap'],
      }),
      enemies: bellShieldedRun.battle!.enemies,
    });
    const snapSummary =
      projectRunStateToViewModel(snapRun, { content: CONTENT_PACK }).battle!.activeSkills![0]!
        .impactPreview!.effectSummary;
    const snapActual = sumActualDamageToTarget(
      step(snapRun, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK),
      'ally_snap',
      'echo_snap',
      'foe_back',
    );
    expect(parseSinglePreviewDamage(snapSummary)).toBe(snapActual);
    expect(snapSummary).toContain('×2段');
    expect(snapSummary).toContain('破盾 13→0');
  });

  it('never displays ×1段 for single-hit active/legacy skills and never counts on_break passive hits toward main skill hitCount', () => {
    // Single-hit active skills + legacy fallback skills
    const singleRun = makeBattleRun({
      attacker: makeUnit({
        uid: 'ally_single',
        speciesId: 'corrode_moss',
        clan: 'corrode',
        element: 'wood',
        atk: 18,
        skillIds: ['corrode_spore', 'seal_etch'],
      }),
      enemies: [
        makeUnit({
          uid: 'foe_0',
          speciesId: 'seal_stele',
          row: 'front',
          element: 'earth',
          def: 12,
          hp: 200,
          maxHp: 200,
          shield: 10,
          spd: 5,
        }),
      ],
    });
    const vmSingle = projectRunStateToViewModel(singleRun, { content: CONTENT_PACK });
    for (const slot of vmSingle.battle!.activeSkills!) {
      expect(slot.impactPreview!.effectSummary).not.toContain('×1段');
      expect(slot.impactPreview!.effectSummary).not.toMatch(/×\d+段/);
    }

    const legacyRun = makeBattleRun({
      attacker: makeUnit({
        uid: 'ally_legacy',
        speciesId: 'echo_eave',
        atk: 18,
        skillIds: [],
      }),
      enemies: [
        makeUnit({
          uid: 'foe_0',
          speciesId: 'seal_stele',
          row: 'front',
          hp: 200,
          maxHp: 200,
          shield: 0,
        }),
      ],
    });
    const vmLegacy = projectRunStateToViewModel(legacyRun, { content: CONTENT_PACK });
    for (const slot of vmLegacy.battle!.activeSkills!) {
      expect(slot.impactPreview!.effectSummary).not.toMatch(/×\d+段/);
    }

    // on_break passive damage (depth >= 1) MUST NOT inflate hitCount:
    // 1) 1-hit corrode_rend + uni_root_crack (on_break damage) breaking shield -> NO ×2段
    const passiveSingleRun = makeBattleRun({
      attacker: makeUnit({
        uid: 'ally_break_1',
        speciesId: 'corrode_rust',
        clan: 'corrode',
        element: 'metal',
        atk: 20,
        skillIds: ['corrode_rend', 'uni_root_crack'],
      }),
      enemies: [
        makeUnit({
          uid: 'foe_shield',
          speciesId: 'seal_stele',
          row: 'front',
          element: 'earth',
          def: 12,
          hp: 240,
          maxHp: 240,
          shield: 10,
          spd: 5,
        }),
      ],
    });
    const passiveSingleSummary =
      projectRunStateToViewModel(passiveSingleRun, { content: CONTENT_PACK }).battle!
        .activeSkills![0]!.impactPreview!.effectSummary;
    expect(passiveSingleSummary).toContain('破盾 10→0');
    expect(passiveSingleSummary).not.toMatch(/×\d+段/);

    // 2) 2-hit echo_clapper + echo_knell_ring (on_break AoE damage) breaking shield -> stays ×2段 (NOT ×3段)
    const passiveMultiRun = makeBattleRun({
      attacker: makeUnit({
        uid: 'ally_break_2',
        speciesId: 'echo_knell',
        clan: 'echo',
        element: 'metal',
        atk: 20,
        skillIds: ['echo_clapper', 'echo_knell_ring'],
      }),
      enemies: [
        makeUnit({
          uid: 'foe_shield',
          speciesId: 'seal_stele',
          row: 'front',
          element: 'wood',
          def: 12,
          hp: 240,
          maxHp: 240,
          shield: 12,
          spd: 5,
        }),
      ],
    });
    const passiveMultiSummary =
      projectRunStateToViewModel(passiveMultiRun, { content: CONTENT_PACK }).battle!
        .activeSkills![0]!.impactPreview!.effectSummary;
    expect(passiveMultiSummary).toContain('（×2段 · 破盾 12→0）');
    expect(passiveMultiSummary).not.toContain('×3段');
  });

  it('shows ×N段 for multi-hit AoE skills (both unshielded and with 破盾) and omits it for single-hit AoE', () => {
    // Real CONTENT_PACK AoE 2-hit: ember_pyre (damage + detonate ember) vs single-hit corrode_miasma
    const aoeRun = makeBattleRun({
      attacker: makeUnit({
        uid: 'ally_aoe',
        speciesId: 'ember_hearth',
        clan: 'ember',
        element: 'fire',
        atk: 18,
        charge: 4,
        statuses: [{ id: 'ember', stacks: 3, duration: 3 }],
        skillIds: ['ember_pyre', 'corrode_miasma'],
      }),
      enemies: [
        makeUnit({
          uid: 'foe_0',
          speciesId: 'seal_stele',
          row: 'front',
          element: 'earth',
          def: 12,
          hp: 240,
          maxHp: 240,
          shield: 0,
          spd: 5,
        }),
        makeUnit({
          uid: 'foe_1',
          speciesId: 'seal_slip',
          row: 'back',
          element: 'wood',
          def: 10,
          hp: 240,
          maxHp: 240,
          shield: 0,
          spd: 5,
        }),
      ],
    });
    const vmAoe = projectRunStateToViewModel(aoeRun, { content: CONTENT_PACK });
    const pyreSummary = vmAoe.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    const miasmaSummary = vmAoe.battle!.activeSkills![1]!.impactPreview!.effectSummary;

    const afterPyre = step(aoeRun, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const pyreActuals = [
      sumActualDamageToTarget(afterPyre, 'ally_aoe', 'ember_pyre', 'foe_0'),
      sumActualDamageToTarget(afterPyre, 'ally_aoe', 'ember_pyre', 'foe_1'),
    ];
    expect(parseAoePreviewDamages(pyreSummary)).toEqual(pyreActuals);
    expect(pyreSummary).toContain(`约 ${pyreActuals[0]}+${pyreActuals[1]} 伤（×2段）`);
    expect(miasmaSummary).not.toMatch(/×\d+段/);

    // Shielded AoE break -> `（×2段 · 破盾）`
    const aoeShieldedRun = makeBattleRun({
      attacker: aoeRun.party.members[0]!,
      enemies: [
        { ...aoeRun.battle!.enemies[0]!, shield: 10 },
        { ...aoeRun.battle!.enemies[1]!, shield: 0 },
      ],
    });
    const pyreShieldSummary =
      projectRunStateToViewModel(aoeShieldedRun, { content: CONTENT_PACK }).battle!
        .activeSkills![0]!.impactPreview!.effectSummary;
    expect(pyreShieldSummary).toContain('（×2段 · 破盾）');
    expect(parseAoePreviewDamages(pyreShieldSummary).length).toBe(2);
  });
});

// =============================================================================
// 2. Boss Phase-Transition HP Floor Warning (`触转阶线`)
// =============================================================================

describe('M5-C Slice C1-A — 2. Boss phase transition lock-line warning (触转阶线)', () => {
  it('appends 触转阶线 when a skill pushes Boss P1 HP down to hpFloor (unshielded, shield-break, multi-hit, piercing, and AoE)', () => {
    // Boss f3_abyss P1 -> P2 threshold is 5000 bp (50% of 200 = 100 HP)
    const bossUnshielded = makeUnit({
      uid: 'boss_0',
      speciesId: 'corrode_abyss',
      row: 'front',
      element: 'water',
      def: 10,
      hp: 112,
      maxHp: 200,
      shield: 0,
      spd: 5,
    });
    const attacker = makeUnit({
      uid: 'ally_0',
      speciesId: 'seal_stele',
      clan: 'seal',
      element: 'earth',
      atk: 20,
      charge: 4,
      skillIds: ['seal_etch', 'echo_bell', 'uni_cinder_thrust'],
    });

    // A. Single-target unshielded crossing 112 -> 100
    const runSingle = makeBattleRun({
      attacker,
      enemies: [bossUnshielded],
      isBoss: true,
      bossState: makeBossState({ bossUid: 'boss_0', phase: 1, maxPhases: 2, phaseThresholdsBp: [5000] }),
    });
    const vmSingle = projectRunStateToViewModel(runSingle, { content: CONTENT_PACK });
    const etchSummary = vmSingle.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    expect(etchSummary).toMatch(/^约 \d+ 伤（触转阶线）/);
    expect(findForbiddenTerm(etchSummary)).toBeNull();

    // Verify real engine agrees: Boss transitions to phase 2!
    const afterEtch = step(runSingle, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(afterEtch.battle?.bossState?.phase).toBe(2);

    // B. Single-target shield-break + phase floor, and multi-hit shield-break + phase floor
    const runShieldBreak = makeBattleRun({
      attacker,
      enemies: [{ ...bossUnshielded, hp: 112, shield: 12 }],
      isBoss: true,
      bossState: makeBossState({ bossUid: 'boss_0', phase: 1, maxPhases: 2, phaseThresholdsBp: [5000] }),
    });
    const vmShieldBreak = projectRunStateToViewModel(runShieldBreak, { content: CONTENT_PACK });
    const etchBreakSummary = vmShieldBreak.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    expect(etchBreakSummary).toContain('（破盾 12→0 · 触转阶线）');
    expect(etchBreakSummary).toContain('破盾 12→0');

    const bellBreakSummary = vmShieldBreak.battle!.activeSkills![1]!.impactPreview!.effectSummary;
    expect(bellBreakSummary).toContain('（×2段 · 破盾 12→0 · 触转阶线）');

    // C. Thick shield (40): non-piercing seal_etch absorbed by shield (NO 触转阶线),
    //    while piercing uni_cinder_thrust bypasses shield and hits hpFloor (SHOWS 穿盾 + 触转阶线)!
    const runThickShield = makeBattleRun({
      attacker,
      enemies: [{ ...bossUnshielded, hp: 112, shield: 40 }],
      isBoss: true,
      bossState: makeBossState({ bossUid: 'boss_0', phase: 1, maxPhases: 2, phaseThresholdsBp: [5000] }),
    });
    const vmThick = projectRunStateToViewModel(runThickShield, { content: CONTENT_PACK });
    expect(vmThick.battle!.activeSkills![0]!.impactPreview!.effectSummary).not.toContain('触转阶线');
    const pierceSummary = vmThick.battle!.activeSkills![2]!.impactPreview!.effectSummary;
    expect(pierceSummary).toContain('穿盾');
    expect(pierceSummary).toContain('触转阶线');

    // D. AoE hitting [Boss (HP 112 -> 100), Escort] shows 触转阶线 in AoE parens
    const runAoeBoss = makeBattleRun({
      attacker: { ...attacker, skillIds: ['corrode_miasma'] },
      enemies: [
        bossUnshielded,
        makeUnit({
          uid: 'escort_0',
          speciesId: 'seal_slip',
          row: 'back',
          element: 'wood',
          hp: 120,
          maxHp: 120,
          shield: 0,
        }),
      ],
      isBoss: true,
      bossState: makeBossState({ bossUid: 'boss_0', phase: 1, maxPhases: 2, phaseThresholdsBp: [5000] }),
    });
    const miasmaBossSummary =
      projectRunStateToViewModel(runAoeBoss, { content: CONTENT_PACK }).battle!.activeSkills![0]!
        .impactPreview!.effectSummary;
    expect(miasmaBossSummary).toMatch(/^约 \d+\+\d+ 伤（触转阶线）/);
  });

  it('does NOT falsely tag 触转阶线 when Boss stays above floor, is already at/below floor, is in final phase, or target is non-boss', () => {
    const attacker = makeUnit({
      uid: 'ally_0',
      speciesId: 'seal_stele',
      clan: 'seal',
      element: 'earth',
      atk: 16,
      skillIds: ['seal_etch'],
    });

    // 1. Boss P1 HP well above floor (180 -> ~150 > 100)
    const runAbove = makeBattleRun({
      attacker,
      enemies: [makeUnit({ uid: 'boss_0', speciesId: 'corrode_abyss', hp: 180, maxHp: 200, shield: 0 })],
      isBoss: true,
      bossState: makeBossState({ bossUid: 'boss_0', phase: 1, maxPhases: 2, phaseThresholdsBp: [5000] }),
    });
    expect(
      projectRunStateToViewModel(runAbove, { content: CONTENT_PACK }).battle!.activeSkills![0]!
        .impactPreview!.effectSummary,
    ).not.toContain('触转阶线');

    // 2. Boss P1 already AT lock line (hp === 100 === hpFloor)
    const runAtFloor = makeBattleRun({
      attacker,
      enemies: [makeUnit({ uid: 'boss_0', speciesId: 'corrode_abyss', hp: 100, maxHp: 200, shield: 0 })],
      isBoss: true,
      bossState: makeBossState({ bossUid: 'boss_0', phase: 1, maxPhases: 2, phaseThresholdsBp: [5000] }),
    });
    expect(
      projectRunStateToViewModel(runAtFloor, { content: CONTENT_PACK }).battle!.activeSkills![0]!
        .impactPreview!.effectSummary,
    ).not.toContain('触转阶线');

    // 3. Boss in final phase (phase === maxPhases === 2 -> hpFloor === 0)
    const runFinalPhase = makeBattleRun({
      attacker,
      enemies: [makeUnit({ uid: 'boss_0', speciesId: 'corrode_abyss', hp: 40, maxHp: 200, shield: 0 })],
      isBoss: true,
      bossState: makeBossState({ bossUid: 'boss_0', phase: 2, maxPhases: 2, phaseThresholdsBp: [5000] }),
    });
    expect(
      projectRunStateToViewModel(runFinalPhase, { content: CONTENT_PACK }).battle!.activeSkills![0]!
        .impactPreview!.effectSummary,
    ).not.toContain('触转阶线');

    // 4. Non-boss regular enemy
    const runNonBoss = makeBattleRun({
      attacker,
      enemies: [makeUnit({ uid: 'foe_0', speciesId: 'corrode_abyss', hp: 105, maxHp: 200, shield: 0 })],
      isBoss: false,
    });
    expect(
      projectRunStateToViewModel(runNonBoss, { content: CONTENT_PACK }).battle!.activeSkills![0]!
        .impactPreview!.effectSummary,
    ).not.toContain('触转阶线');

    // 5. 3-phase Boss P2 -> P3 (f5_warden_brazier threshold [7000, 3500] -> 35% of 200 = 70) DOES warn when crossing 70
    const runP2ToP3 = makeBattleRun({
      attacker,
      enemies: [makeUnit({ uid: 'boss_f5', speciesId: 'ember_brazier', element: 'water', hp: 80, maxHp: 200, shield: 0 })],
      isBoss: true,
      bossState: makeBossState({
        archetypeId: 'f5_warden_brazier',
        bossUid: 'boss_f5',
        phase: 2,
        maxPhases: 3,
        phaseThresholdsBp: [7000, 3500],
      }),
    });
    expect(
      projectRunStateToViewModel(runP2ToP3, { content: CONTENT_PACK }).battle!.activeSkills![0]!
        .impactPreview!.effectSummary,
    ).toContain('触转阶线');
  });
});

// =============================================================================
// 3. Tactical Rider Budget (3 riders) & 封能 / 易伤 Priority Preservation
// =============================================================================

describe('M5-C Slice C1-A — 3. Tactical riders cap raised to 3 with 封能/易伤 protection', () => {
  it('surfaces 3rd rider 封能 / 易伤 on real CONTENT_PACK multi-effect skills instead of silently truncating at 2', () => {
    // 1) seal_carve_rift: damage + 1 weakness + 7 shield + 1 charge_lock + 3 seal
    // 2) echo_cresset_flare: damage + 6 shield + 4 heal + 2 vulnerable + 2 echo
    // 3) echo_undertow (with enemy echo stacks): damage + 1 weakness + calm -12 + 2 charge_lock
    const run = makeBattleRun({
      attacker: makeUnit({
        uid: 'ally_riders',
        speciesId: 'seal_stele',
        clan: 'seal',
        element: 'metal',
        atk: 18,
        charge: 4,
        skillIds: ['seal_carve_rift', 'echo_cresset_flare', 'echo_undertow'],
      }),
      enemies: [
        makeUnit({
          uid: 'foe_0',
          speciesId: 'seal_stele',
          row: 'front',
          element: 'earth',
          def: 12,
          hp: 240,
          maxHp: 240,
          shield: 0,
          statuses: [{ id: 'echo', stacks: 2, duration: 3 }],
        }),
      ],
    });

    const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
    const [carveSlot, flareSlot, undertowSlot] = vm.battle!.activeSkills!;

    const carveSummary = carveSlot!.impactPreview!.effectSummary;
    expect(carveSummary).toContain('+1 虚弱');
    expect(carveSummary).toContain('护盾 +7');
    expect(carveSummary).toContain('+1 封能');
    expect(carveSummary.indexOf('+1 虚弱')).toBeLessThan(carveSummary.indexOf('护盾 +7'));
    expect(findForbiddenTerm(carveSummary)).toBeNull();

    const flareSummary = flareSlot!.impactPreview!.effectSummary;
    expect(flareSummary).toContain('护盾 +6');
    expect(flareSummary).toContain('回血 +4');
    expect(flareSummary).toContain('+2 易伤');
    expect(flareSummary.indexOf('护盾 +6')).toBeLessThan(flareSummary.indexOf('回血 +4'));

    const undertowSummary = undertowSlot!.impactPreview!.effectSummary;
    expect(undertowSummary).toContain('虚弱');
    expect(undertowSummary).toContain('敌意 -12');
    expect(undertowSummary).toContain('+2 封能');
  });

  it('protects charge_lock (封能) and vulnerable (易伤) from being crowded out even when 3+ lower-priority riders are present', () => {
    const crowdedChargeLockSkill: SkillDef = {
      id: 'test_crowded_charge_lock',
      name: '多重封能测试',
      description: '伤害+虚弱+护盾+回血+降敌意+封能',
      element: 'metal',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 100,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'damage', power: 16 },
        { kind: 'shield', power: 8 },
        { kind: 'heal', power: 6 },
        { kind: 'calm_hostility', delta: -10 },
        { kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 1 },
        { kind: 'apply_status', target: 'target', statusId: 'charge_lock', stacks: 2 },
        { kind: 'apply_status', target: 'target', statusId: 'seal', stacks: 2 },
      ],
    };
    const crowdedBothPrioritySkill: SkillDef = {
      id: 'test_crowded_both_priority',
      name: '双核心破招测试',
      description: '伤害+虚弱+护盾+回血+封能+易伤',
      element: 'water',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 100,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'damage', power: 16 },
        { kind: 'shield', power: 8 },
        { kind: 'heal', power: 6 },
        { kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 1 },
        { kind: 'apply_status', target: 'target', statusId: 'charge_lock', stacks: 1 },
        { kind: 'apply_status', target: 'target', statusId: 'vulnerable', stacks: 2 },
      ],
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, crowdedChargeLockSkill, crowdedBothPrioritySkill],
    };

    const run = makeBattleRun({
      attacker: makeUnit({
        uid: 'ally_crowded',
        speciesId: 'seal_stele',
        atk: 18,
        skillIds: [crowdedChargeLockSkill.id, crowdedBothPrioritySkill.id],
      }),
      enemies: [
        makeUnit({
          uid: 'foe_0',
          speciesId: 'seal_stele',
          hp: 200,
          maxHp: 200,
          shield: 0,
        }),
      ],
    });

    const vm = projectRunStateToViewModel(run, { content: customPack });
    const [slotLock, slotBoth] = vm.battle!.activeSkills!;

    const lockSummary = slotLock!.impactPreview!.effectSummary;
    expect(lockSummary).toContain('+1 虚弱');
    expect(lockSummary).toContain('护盾 +8');
    expect(lockSummary).toContain('+2 封能');
    // Keeps total riders capped at 3 (1 damage part + 3 riders = 4 segments)
    expect(lockSummary.split(' · ').length).toBe(4);

    const bothSummary = slotBoth!.impactPreview!.effectSummary;
    expect(bothSummary).toContain('+1 虚弱');
    expect(bothSummary).toContain('+1 封能');
    expect(bothSummary).toContain('+2 易伤');
    expect(bothSummary.split(' · ').length).toBe(4);
  });

  it('8. [RedTeam 56ece27e P2-6 & P2-7] factors castable Boss interrupt backlash into phase-floor warning, distinguishes splashed Boss floor as 首领触转阶线, and shares single-pass BattleEventView refs between recentEvents and combatLogEvents', () => {
    // 8a. Boss P1 at 107/200 (hpFloor = 100) charging with 1000bp (20) backlash.
    // A castable counter-element light strike deals <7 direct damage (leaving simHp > 100),
    // yet its interrupt backlash immediately pushes Boss to 100 -> MUST show 触转阶线!
    const lowTapInterruptSkill: SkillDef = {
      id: 'test_low_tap_interrupt_backlash',
      name: '轻敲破蓄',
      description: '测试用低直伤克制打断反噬触转阶线技能',
      element: 'earth',
      clan: 'seal',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 2,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 2 }],
    };
    const pack8: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, lowTapInterruptSkill],
    };
    const boss = makeUnit({
      uid: 'boss_backlash',
      speciesId: 'corrode_silt',
      element: 'water',
      hp: 107,
      maxHp: 200,
      def: 20,
      shield: 0,
    });
    const runBacklash = makeBattleRun({
      attacker: makeUnit({
        uid: 'ally_int',
        speciesId: 'seal_stele',
        element: 'earth',
        atk: 12,
        skillIds: [lowTapInterruptSkill.id],
      }),
      enemies: [boss],
      isBoss: true,
      bossState: {
        bossUid: boss.uid,
        archetypeId: 'f3_abyss',
        phase: 1,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        charge: {
          ultimateId: 'abyss_deluge',
          remainingTurns: 1,
          element: 'water',
          targetRow: 'all',
          estimatedPower: 40,
          pierceShield: false,
          interruptKinds: ['counter_element'],
          backlashDamageBp: 1000,
          backlashWeakness: 1,
          backlashVulnerable: 1,
        },
        summonCount: 0,
      } as unknown as NonNullable<NonNullable<RunState['battle']>['bossState']>,
    });

    const vmBacklash = projectRunStateToViewModel(runBacklash, { content: pack8 });
    const tapSlot = vmBacklash.battle!.activeSkills![0]!;
    expect(tapSlot.interruptsBossCharge).toBe(true);
    expect(tapSlot.impactPreview!.effectSummary).toContain('触转阶线');

    // 8b. Single-target skill targeting escort whose on_break AoE passive splashes Boss down to phase floor
    // MUST say 首领触转阶线 rather than attributing 触转阶线 to the escort.
    const escortBreakSkill: SkillDef = {
      id: 'test_escort_break_hit',
      name: '碎盾点刺',
      description: '测试用单体破护卫盾触发溅射技能',
      element: 'metal',
      clan: 'seal',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 30,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 30 }],
    };
    const onBreakSplashPassive: SkillDef = {
      id: 'test_on_break_aoe_splash',
      name: '破盾震波',
      description: '测试用破盾群攻溅射首领转阶线被动',
      element: 'earth',
      clan: 'seal',
      trigger: 'on_break',
      target: 'enemy_all',
      effect: 'damage',
      power: 45,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 45 }],
    };
    const packSplash: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, escortBreakSkill, onBreakSplashPassive],
    };
    const escort = makeUnit({
      uid: 'escort_0',
      speciesId: 'corrode_moss',
      element: 'wood',
      hp: 150,
      maxHp: 150,
      shield: 5,
    });
    const splashedBoss = makeUnit({
      uid: 'boss_splashed',
      speciesId: 'corrode_silt',
      element: 'water',
      hp: 105,
      maxHp: 200,
      def: 8,
      shield: 0,
    });
    const runSplash = makeBattleRun({
      attacker: makeUnit({
        uid: 'ally_splash',
        speciesId: 'seal_stele',
        element: 'metal',
        atk: 26,
        skillIds: [escortBreakSkill.id, onBreakSplashPassive.id],
      }),
      enemies: [escort, splashedBoss],
      isBoss: true,
      bossState: {
        bossUid: splashedBoss.uid,
        archetypeId: 'f3_abyss',
        phase: 1,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        charge: null,
        summonCount: 0,
      } as unknown as NonNullable<NonNullable<RunState['battle']>['bossState']>,
    });
    const vmSplash = projectRunStateToViewModel(runSplash, {
      content: packSplash,
      selectedTargetIndex: 0,
    });
    const splashSummary = vmSplash.battle!.activeSkills![0]!.impactPreview!.effectSummary;
    expect(splashSummary).toContain('首领触转阶线');

    // 8c. [P2-7] Single-pass event projection shares identical BattleEventView object references
    // between recentEvents and combatLogEvents when a Boss milestone occurs.
    const runSharedEvents: RunState = {
      ...runBacklash,
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: 'ally_int',
          targetUid: boss.uid,
          skillId: lowTapInterruptSkill.id,
          damage: 6,
          effectiveness: 'advantage',
          isCrit: false,
        } as unknown as RunState['lastEvents'][number],
        {
          type: 'boss_charge_started',
          bossUid: boss.uid,
          archetypeId: 'f3_abyss',
          ultimateId: 'abyss_deluge',
          remainingTurns: 2,
          shieldGained: 40,
        } as unknown as RunState['lastEvents'][number],
      ],
    };
    const vmShared = projectRunStateToViewModel(runSharedEvents, { content: pack8 });
    expect(vmShared.battle!.recentEvents).toHaveLength(1);
    expect(vmShared.battle!.combatLogEvents).toHaveLength(2);
    expect(vmShared.battle!.combatLogEvents![0]).toBe(vmShared.battle!.recentEvents[0]);
  });

  it('9. [RedTeam 5640f7dd Bug 1] preserves 首领触转阶线 on zero-damage detonate-missing and self/ally_all Boss-interrupt skills, and guards castable===false', () => {
    const detonateMissingInterruptSkill: SkillDef = {
      id: 'test_zero_dmg_detonate_missing_interrupt',
      name: '空蚀封能',
      description: '测试用零伤引爆缺状态叠加封能打断技能',
      element: 'earth',
      clan: 'seal',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'apply_weakness',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        {
          kind: 'detonate_status',
          statusId: 'corrode',
          from: 'target',
          consumeAll: true,
          powerPerStack: 20,
          bonusEffect: 'damage',
        },
        { kind: 'apply_status', target: 'target', statusId: 'charge_lock', stacks: 1 },
      ],
    };
    const selfCrowdedInterruptSkill: SkillDef = {
      id: 'test_self_crowded_interrupt_backlash',
      name: '全队护壁封能',
      description: '测试用自身目标附带敌方全体封能打断技能',
      element: 'earth',
      clan: 'seal',
      trigger: 'active',
      target: 'self',
      effect: 'shield',
      power: 12,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'shield', power: 12 },
        { kind: 'heal', power: 10 },
        { kind: 'gain_charge', amount: 1 },
        { kind: 'calm_hostility', delta: -10 },
        { kind: 'apply_status', target: 'enemy_all', statusId: 'charge_lock', stacks: 1 },
      ],
    };
    const allyAllWeaknessInterruptSkill: SkillDef = {
      id: 'test_ally_all_weakness_interrupt_backlash',
      name: '全队凝势叠弱',
      description: '测试用我方全队目标附带敌方全体叠弱打断技能',
      element: 'earth',
      clan: 'seal',
      trigger: 'active',
      target: 'ally_all',
      effect: 'shield',
      power: 10,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'shield', power: 10 },
        { kind: 'apply_status', target: 'enemy_all', statusId: 'weakness', stacks: 2 },
      ],
    };
    const pureEnemyLockInterruptSkill: SkillDef = {
      id: 'test_pure_enemy_lock_interrupt',
      name: '纯粹封能',
      description: '测试用敌方单体零伤封能打断技能',
      element: 'earth',
      clan: 'seal',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'apply_weakness',
      power: 0,
      cost: { type: 'charge', amount: 2 },
      effects: [{ kind: 'apply_status', target: 'target', statusId: 'charge_lock', stacks: 1 }],
    };
    const pack9: ContentPack = {
      ...CONTENT_PACK,
      skills: [
        ...CONTENT_PACK.skills,
        detonateMissingInterruptSkill,
        selfCrowdedInterruptSkill,
        allyAllWeaknessInterruptSkill,
        pureEnemyLockInterruptSkill,
      ],
    };

    const boss9 = makeUnit({
      uid: 'boss_zero_dmg_backlash',
      speciesId: 'corrode_silt',
      element: 'water',
      hp: 112,
      maxHp: 200,
      def: 15,
      shield: 0,
      statuses: [],
    });
    const bossState9 = {
      bossUid: boss9.uid,
      archetypeId: 'f3_abyss',
      phase: 1,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      charge: {
        ultimateId: 'abyss_deluge',
        remainingTurns: 1,
        element: 'water',
        targetRow: 'all',
        estimatedPower: 40,
        pierceShield: false,
        interruptKinds: ['charge_lock', 'min_weakness'],
        interruptMinWeakness: 2,
        backlashDamageBp: 1000,
        backlashWeakness: 1,
        backlashVulnerable: 1,
      },
      summonCount: 0,
    } as unknown as NonNullable<NonNullable<RunState['battle']>['bossState']>;

    // 9a: castable checks (1) detonate-missing + backlash, (2a) self crowded + backlash, (2b) ally_all weakness + backlash
    const run9Castable = makeBattleRun({
      attacker: makeUnit({
        uid: 'ally_9',
        speciesId: 'seal_stele',
        element: 'earth',
        atk: 16,
        charge: 2,
        skillIds: [
          detonateMissingInterruptSkill.id,
          selfCrowdedInterruptSkill.id,
          allyAllWeaknessInterruptSkill.id,
        ],
      }),
      enemies: [boss9],
      isBoss: true,
      bossState: bossState9,
    });
    const vm9Castable = projectRunStateToViewModel(run9Castable, { content: pack9 });
    const [detMissSlot, selfSlot, allyAllSlot] = vm9Castable.battle!.activeSkills!;

    // (1) Zero-damage detonate-missing-status + Boss interrupt backlash hitting phase floor
    expect(detMissSlot!.interruptsBossCharge).toBe(true);
    expect(detMissSlot!.impactPreview!.effectSummary).toContain('零伤（无蚀可爆 · 首领触转阶线）');
    expect(detMissSlot!.impactPreview!.effectSummary).toContain('+1 封能');

    // (2a) self-targeted crowded skill with enemy_all charge_lock: keeps 首领触转阶线, does NOT truncate 封能, respects 3-rider + clause cap (<=4 segments)
    expect(selfSlot!.interruptsBossCharge).toBe(true);
    const selfSummary = selfSlot!.impactPreview!.effectSummary;
    expect(selfSummary).toContain('首领触转阶线');
    expect(selfSummary).toContain('+1 封能');
    expect(selfSummary.split(' · ').length).toBeLessThanOrEqual(4);

    // (2b) ally_all-targeted skill with enemy_all weakness interrupting Boss Charge to phase floor
    expect(allyAllSlot!.interruptsBossCharge).toBe(true);
    expect(allyAllSlot!.impactPreview!.effectSummary).toContain('首领触转阶线');
    expect(allyAllSlot!.impactPreview!.effectSummary).toContain('+2 虚弱');

    // (3b) Castable non-damage enemy-targeted interrupt skill DOES show 首领触转阶线
    const run9PureLockCastable = makeBattleRun({
      attacker: makeUnit({
        uid: 'ally_9_lock_ok',
        speciesId: 'seal_stele',
        element: 'earth',
        atk: 16,
        charge: 2,
        skillIds: [pureEnemyLockInterruptSkill.id],
      }),
      enemies: [boss9],
      isBoss: true,
      bossState: bossState9,
    });
    const vm9PureLockCastable = projectRunStateToViewModel(run9PureLockCastable, { content: pack9 });
    const pureLockSlot = vm9PureLockCastable.battle!.activeSkills![0]!;
    expect(pureLockSlot.castable).toBe(true);
    expect(pureLockSlot.interruptsBossCharge).toBe(true);
    expect(pureLockSlot.impactPreview!.effectSummary).toContain('零伤（首领触转阶线）');

    // (3a) castable === false (insufficient charge: 0 < 2, or cooldown) MUST NOT falsely predict Boss interrupt backlash phase floor
    const run9Blocked = makeBattleRun({
      attacker: makeUnit({
        uid: 'ally_9_blocked',
        speciesId: 'seal_stele',
        element: 'earth',
        atk: 16,
        charge: 0,
        skillIds: [pureEnemyLockInterruptSkill.id],
      }),
      enemies: [boss9],
      isBoss: true,
      bossState: bossState9,
    });
    const vm9Blocked = projectRunStateToViewModel(run9Blocked, { content: pack9 });
    const blockedSlot = vm9Blocked.battle!.activeSkills![0]!;
    expect(blockedSlot.castable).toBe(false);
    expect(blockedSlot.interruptsBossCharge).toBeUndefined();
    expect(blockedSlot.impactPreview!.effectSummary).not.toContain('触转阶线');
  });

  it('10. [RedTeam 4f88159d Issue #2] aligns SkillTarget=ally_active across simulateSkillImpact, pactSetupHint, Boss interrupt backlash, target label, and rider priority', () => {
    const pureAllyActiveSupport: SkillDef = {
      id: 'test_ally_active_pure_support',
      name: '护主凝息',
      description: '测试用我方主战纯防御回复技能',
      element: 'earth',
      clan: 'seal',
      trigger: 'active',
      target: 'ally_active',
      effect: 'shield',
      power: 14,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'shield', power: 14 },
        { kind: 'heal', power: 8 },
      ],
    };
    const allyActiveCalmSkill: SkillDef = {
      id: 'test_ally_active_calm',
      name: '安主息敌',
      description: '测试用我方主战护盾并安抚目标敌意技能',
      element: 'wood',
      clan: 'seal',
      trigger: 'active',
      target: 'ally_active',
      effect: 'shield',
      power: 10,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'shield', power: 10 },
        { kind: 'calm_hostility', delta: -15 },
      ],
    };
    const allyActiveBackCalmSkill: SkillDef = {
      id: 'test_ally_active_back_calm',
      name: '护主远安',
      description: '测试用我方主战附带后排敌意安抚技能',
      element: 'wood',
      clan: 'seal',
      trigger: 'active',
      target: 'ally_active',
      rowTarget: 'back',
      effect: 'shield',
      power: 8,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'shield', power: 8 },
        { kind: 'calm_hostility', delta: -15 },
      ],
    };
    const allyActiveRiderPrioritySkill: SkillDef = {
      id: 'test_ally_active_rider_priority',
      name: '御守镇弱',
      description: '测试用我方主战多辅效附带单体虚弱与安抚技能',
      element: 'earth',
      clan: 'seal',
      trigger: 'active',
      target: 'ally_active',
      effect: 'shield',
      power: 12,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'shield', power: 12 },
        { kind: 'heal', power: 10 },
        { kind: 'gain_charge', amount: 1 },
        { kind: 'apply_status', target: 'target', statusId: 'weakness', stacks: 2 },
        { kind: 'calm_hostility', delta: -10 },
      ],
    };
    const allyActiveBossLockSkill: SkillDef = {
      id: 'test_ally_active_boss_lock',
      name: '镇主封能',
      description: '测试用我方主战多辅效附带目标封能打断首领技能',
      element: 'earth',
      clan: 'seal',
      trigger: 'active',
      target: 'ally_active',
      effect: 'shield',
      power: 12,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'shield', power: 12 },
        { kind: 'heal', power: 10 },
        { kind: 'gain_charge', amount: 1 },
        { kind: 'apply_status', target: 'target', statusId: 'charge_lock', stacks: 1 },
      ],
    };
    const pack10: ContentPack = {
      ...CONTENT_PACK,
      skills: [
        ...CONTENT_PACK.skills,
        pureAllyActiveSupport,
        allyActiveCalmSkill,
        allyActiveBackCalmSkill,
        allyActiveRiderPrioritySkill,
        allyActiveBossLockSkill,
      ],
    };

    // 10a + 10c: Pure ally_active support does NOT predict offensive damage; target label is '作用于 我方主战';
    // apply_status(target:'target') is recorded and non-enemy rider priority keeps shield/heal/charge before weakness.
    const foeFront = makeUnit({
      uid: 'foe_front_10',
      speciesId: 'seal_stele',
      row: 'front',
      element: 'earth',
      hp: 160,
      maxHp: 160,
      shield: 0,
      spd: 5,
      hostility: 30,
    });
    const foeBack = makeUnit({
      uid: 'foe_back_10',
      speciesId: 'seal_slip',
      row: 'back',
      element: 'wood',
      hp: 160,
      maxHp: 160,
      shield: 0,
      spd: 5,
      hostility: 30,
    });
    const runSupportAndRiders = makeBattleRun({
      attacker: makeUnit({
        uid: 'ally_10',
        speciesId: 'seal_stele',
        element: 'earth',
        hp: 100,
        maxHp: 140,
        shield: 0,
        atk: 20,
        spd: 30,
        charge: 2,
        skillIds: [pureAllyActiveSupport.id, allyActiveRiderPrioritySkill.id],
      }),
      enemies: [foeFront, foeBack],
    });
    const vmSupport = projectRunStateToViewModel(runSupportAndRiders, {
      content: pack10,
      selectedTargetIndex: 0,
    });
    const [pureSlot, riderSlot] = vmSupport.battle!.activeSkills!;

    expect(pureSlot!.impactPreview!.targetSummary).toBe('作用于 我方主战');
    expect(pureSlot!.impactPreview!.matchupTag).toBeNull();
    expect(pureSlot!.impactPreview!.effectSummary).toBe('护盾 +14 · 回血 +8');
    expect(pureSlot!.impactPreview!.effectSummary).not.toContain('伤');
    expect(findForbiddenTerm(pureSlot!.impactPreview!.targetSummary)).toBeNull();
    expect(findForbiddenTerm(pureSlot!.impactPreview!.effectSummary)).toBeNull();

    // Verify sim parity for pure support: 0 damage to enemy, +8 heal resolved on caster.
    const afterPure = step(
      runSupportAndRiders,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      pack10,
    );
    expect(sumActualDamageToTarget(afterPure, 'ally_10', pureAllyActiveSupport.id, foeFront.uid)).toBe(0);
    expect(
      afterPure.lastEvents.some(
        (ev) => ev.type === 'heal_resolved' && ev.targetUid === 'ally_10' && ev.amount === 8,
      ),
    ).toBe(true);

    // Rider priority & apply_status(target: 'target') on ally_active
    expect(riderSlot!.impactPreview!.targetSummary).toBe('作用于 我方主战');
    expect(riderSlot!.impactPreview!.effectSummary).toBe('护盾 +12 · 回血 +10 · 充能 +1 · +2 虚弱');
    expect(riderSlot!.impactPreview!.effectSummary.indexOf('护盾 +12')).toBeLessThan(
      riderSlot!.impactPreview!.effectSummary.indexOf('+2 虚弱'),
    );
    const afterRider = step(
      runSupportAndRiders,
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
      pack10,
    );
    const foeFrontAfterRider = afterRider.battle!.enemies.find((e) => e.uid === foeFront.uid)!;
    const foeBackAfterRider = afterRider.battle!.enemies.find((e) => e.uid === foeBack.uid)!;
    expect(foeFrontAfterRider.weakness).toBe(2);
    expect(foeFrontAfterRider.hostility).toBe(20);
    expect(foeBackAfterRider.weakness).toBe(0);
    expect(foeBackAfterRider.hostility).toBe(30);

    // 10b: calm_hostility on ally_active records simCalmAmount on the resolved enemy target (driving pactSetupHint)
    // and ONLY on that target (matching effects.ts:1168-1174, NOT all enemies).
    const runCalm = makeBattleRun({
      attacker: makeUnit({
        uid: 'ally_calm_10',
        speciesId: 'echo_eave',
        element: 'wood',
        spd: 30,
        skillIds: [allyActiveCalmSkill.id],
      }),
      enemies: [foeFront, foeBack],
    });
    const vmCalmTarget0 = projectRunStateToViewModel(runCalm, {
      content: pack10,
      selectedTargetIndex: 0,
    });
    expect(vmCalmTarget0.battle!.binding!.pactSetupHint).toContain(allyActiveCalmSkill.name);
    expect(vmCalmTarget0.battle!.activeSkills![0]!.impactPreview!.targetSummary).toBe(
      '作用于 我方主战',
    );
    expect(vmCalmTarget0.battle!.activeSkills![0]!.impactPreview!.effectSummary).toBe(
      '护盾 +10 · 敌意 -15',
    );
    const afterCalm0 = step(runCalm, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack10);
    expect(afterCalm0.battle!.enemies.find((e) => e.uid === foeFront.uid)!.hostility).toBe(15);
    expect(afterCalm0.battle!.enemies.find((e) => e.uid === foeBack.uid)!.hostility).toBe(30);

    // With rowTarget: 'back' and no explicit target, calm_hostility hits foeBack (not foeFront),
    // so pactSetupHint for foeFront MUST remain null (proving ally_active calm does NOT spill to all enemies).
    const runBackCalm = makeBattleRun({
      attacker: makeUnit({
        uid: 'ally_back_calm_10',
        speciesId: 'echo_eave',
        element: 'wood',
        spd: 30,
        skillIds: [allyActiveBackCalmSkill.id],
      }),
      enemies: [foeFront, foeBack],
    });
    const vmBackCalmFrontPact = projectRunStateToViewModel(runBackCalm, { content: pack10 });
    expect(vmBackCalmFrontPact.battle!.binding!.targetInstanceId).toBe(foeFront.uid);
    expect(vmBackCalmFrontPact.battle!.binding!.pactSetupHint).toBeNull();
    const afterBackCalm = step(runBackCalm, { type: 'use_skill', skillIndex: 0 }, pack10);
    expect(afterBackCalm.battle!.enemies.find((e) => e.uid === foeFront.uid)!.hostility).toBe(30);
    expect(afterBackCalm.battle!.enemies.find((e) => e.uid === foeBack.uid)!.hostility).toBe(15);

    // 10d: ally_active with apply_status(target:'target', statusId:'charge_lock') interrupts charging Boss
    // and emits '首领触转阶线' when backlash reaches Boss phase floor, respecting the 3-rider + clause cap.
    const boss10 = makeUnit({
      uid: 'boss_ally_active_10',
      speciesId: 'corrode_silt',
      element: 'water',
      row: 'front',
      hp: 112,
      maxHp: 200,
      def: 15,
      shield: 0,
      spd: 5,
    });
    const escort10 = makeUnit({
      uid: 'escort_10',
      speciesId: 'seal_slip',
      element: 'wood',
      row: 'back',
      hp: 120,
      maxHp: 120,
      shield: 0,
      spd: 5,
    });
    const bossState10 = makeBossState({
      bossUid: boss10.uid,
      phase: 1,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      charge: {
        ultimateId: 'abyss_deluge',
        element: 'water',
        targetRow: 'all',
        basePower: 180,
        pierceShield: false,
        remainingTurns: 1,
        totalTurns: 2,
        interruptKinds: ['charge_lock'],
        backlashDamageBp: 1000,
        backlashWeakness: 1,
        backlashVulnerable: 1,
      },
    });
    const runBossInterrupt = makeBattleRun({
      attacker: makeUnit({
        uid: 'ally_lock_10',
        speciesId: 'seal_stele',
        element: 'earth',
        hp: 300,
        maxHp: 300,
        spd: 30,
        skillIds: [allyActiveBossLockSkill.id],
      }),
      enemies: [boss10, escort10],
      isBoss: true,
      bossState: bossState10,
    });

    // Targeting Boss (slot 0): interrupts Boss charge and emits '首领触转阶线'
    const vmBossTargeted = projectRunStateToViewModel(runBossInterrupt, {
      content: pack10,
      selectedTargetIndex: 0,
    });
    const bossLockSlot = vmBossTargeted.battle!.activeSkills![0]!;
    expect(bossLockSlot.interruptsBossCharge).toBe(true);
    expect(bossLockSlot.interruptReason).toBe('封能打断');
    expect(bossLockSlot.impactPreview!.targetSummary).toBe('作用于 我方主战');
    const lockSummary = bossLockSlot.impactPreview!.effectSummary;
    expect(lockSummary).toContain('首领触转阶线');
    expect(lockSummary).toContain('+1 封能');
    expect(lockSummary.startsWith('护盾 +12')).toBe(true);
    expect(lockSummary.split(' · ').length).toBeLessThanOrEqual(4);
    expect(findForbiddenTerm(lockSummary)).toBeNull();

    // Verify sim parity: actually casting onto Boss interrupts charge & triggers phase transition
    const afterBossLock = step(
      runBossInterrupt,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      pack10,
    );
    expect(
      afterBossLock.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.bossUid === boss10.uid,
      ),
    ).toBe(true);
    expect(afterBossLock.battle!.bossState!.phase).toBe(2);

    // Targeting escort (slot 1): apply_status(target:'target') hits escort, NOT Boss -> no false interrupt
    const vmEscortTargeted = projectRunStateToViewModel(runBossInterrupt, {
      content: pack10,
      selectedTargetIndex: 1,
    });
    const escortLockSlot = vmEscortTargeted.battle!.activeSkills![0]!;
    expect(escortLockSlot.interruptsBossCharge).toBeUndefined();
    expect(escortLockSlot.impactPreview!.effectSummary).not.toContain('触转阶线');
    const afterEscortLock = step(
      runBossInterrupt,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      pack10,
    );
    expect(afterEscortLock.battle!.bossState!.phase).toBe(1);
  });
});
