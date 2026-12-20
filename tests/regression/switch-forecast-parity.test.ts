import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../../src/data/content-pack';
import { buildEnemyIntents } from '../../src/sim/battle/combat';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type RunState,
  type SkillDef,
  type StarterCreatureSpec,
} from '../../src/sim/index';
import { projectRunStateToViewModel } from '../../src/ui/liveAdapter';

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

const ROSTERS: readonly (readonly StarterCreatureSpec[])[] = [
  [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }],
  [{ speciesId: 'seal_stele' }, { speciesId: 'corrode_rust' }, { speciesId: 'echo_well' }],
  [{ speciesId: 'seal_vermilion' }, { speciesId: 'ember_shrine' }, { speciesId: 'echo_eave' }],
];

function walkIntoNearestEncounter(state: RunState): RunState | null {
  let current = state;
  for (let steps = 0; steps < 90 && current.phase === 'explore'; steps += 1) {
    const { width, height, tiles, playerPos, encounters } = current.dungeon;
    const targets = new Set(
      encounters.filter((e) => !e.resolved).map((e) => `${e.pos.x},${e.pos.y}`),
    );
    if (targets.size === 0) {
      return null;
    }
    const visited = new Set<string>([`${playerPos.x},${playerPos.y}`]);
    const queue: Array<{ x: number; y: number; firstDir: Direction | null }> = [
      { x: playerPos.x, y: playerPos.y, firstDir: null },
    ];
    let chosenDir: Direction | null = null;
    while (queue.length > 0 && chosenDir === null) {
      const cur = queue.shift();
      if (cur === undefined) break;
      for (const d of DIRS) {
        const nx = cur.x + d.dx;
        const ny = cur.y + d.dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const key = `${nx},${ny}`;
        if (visited.has(key) || tiles[ny * width + nx] === 'wall') continue;
        visited.add(key);
        const firstDir = cur.firstDir ?? d.dir;
        if (targets.has(key)) {
          chosenDir = firstDir;
          break;
        }
        queue.push({ x: nx, y: ny, firstDir });
      }
    }
    if (chosenDir === null) {
      return null;
    }
    current = step(current, { type: 'move', dir: chosenDir }, CONTENT_PACK);
  }
  return current.phase === 'battle' && current.battle !== null ? current : null;
}

function assertSwitchForecastParity(
  state: RunState,
  label: string,
  pack: ContentPack = CONTENT_PACK,
): {
  readonly checkedCount: number;
  readonly sawShieldAbsorbed: boolean;
  readonly sawStatusDamage: boolean;
  readonly sawMultiEnemy: boolean;
} {
  if (state.phase !== 'battle' || state.battle === null) {
    return {
      checkedCount: 0,
      sawShieldAbsorbed: false,
      sawStatusDamage: false,
      sawMultiEnemy: false,
    };
  }
  const activeMember = state.party.members[state.party.activeIndex];
  if (activeMember === undefined || activeMember.hp <= 0) {
    return {
      checkedCount: 0,
      sawShieldAbsorbed: false,
      sawStatusDamage: false,
      sawMultiEnemy: false,
    };
  }

  const hashBefore = stateHash(state);
  const vm = projectRunStateToViewModel(state, { content: pack });
  expect(stateHash(state), `${label}: projectRunStateToViewModel must not mutate RunState`).toBe(
    hashBefore,
  );

  let checkedCount = 0;
  let sawShieldAbsorbed = false;
  let sawStatusDamage = false;
  const sawMultiEnemy = state.battle.enemies.filter((e) => e.hp > 0).length >= 2;

  for (let memberIndex = 0; memberIndex < state.party.members.length; memberIndex += 1) {
    if (memberIndex === state.party.activeIndex) continue;
    const benchUnit = state.party.members[memberIndex];
    if (benchUnit === undefined || benchUnit.hp <= 0) continue;

    const forecast = vm.party[memberIndex]?.switchForecast;
    expect(forecast, `${label} bench=${memberIndex} forecast defined`).toBeDefined();
    if (forecast === undefined) continue;

    const after = step(state, { type: 'switch_active', memberIndex }, pack);
    const afterMember = after.party.members[memberIndex];
    expect(afterMember, `${label} bench=${memberIndex} after member`).toBeDefined();
    if (afterMember === undefined) continue;

    let eventHpDmg = 0;
    let eventBlocked = 0;
    let eventHealed = 0;
    let benchFainted = false;

    for (const ev of after.lastEvents) {
      if (ev.type === 'attack_resolved' && ev.targetUid === benchUnit.uid) {
        eventHpDmg += ev.damage;
        eventBlocked += ev.blockedByShield;
      } else if (ev.type === 'status_damage' && ev.targetUid === benchUnit.uid) {
        eventHpDmg += ev.damage;
        eventBlocked += ev.blockedByShield;
        sawStatusDamage = true;
      } else if (ev.type === 'heal_resolved' && ev.targetUid === benchUnit.uid) {
        eventHealed += ev.amount;
      } else if (ev.type === 'unit_fainted' && ev.uid === benchUnit.uid) {
        benchFainted = true;
      } else if (ev.type === 'phase_changed') {
        break;
      }
    }
    if (eventBlocked > 0) {
      sawShieldAbsorbed = true;
    }

    const actualDead = afterMember.hp === 0;
    expect(benchFainted, `${label} bench=${memberIndex} faint event vs hp===0`).toBe(actualDead);
    expect(forecast.lethalRisk, `${label} bench=${memberIndex} lethalRisk`).toBe(actualDead);

    if (actualDead) {
      expect(afterMember.hp).toBe(0);
      expect(
        forecast.estimatedNetDamage,
        `${label} bench=${memberIndex} lethal estimatedNetDamage`,
      ).toBeGreaterThanOrEqual(eventHpDmg);
    } else {
      expect(
        forecast.estimatedNetDamage,
        `${label} bench=${memberIndex} estimatedNetDamage`,
      ).toBe(eventHpDmg);
      expect(
        forecast.estimatedIncomingDamage,
        `${label} bench=${memberIndex} estimatedIncomingDamage`,
      ).toBe(eventHpDmg + eventBlocked);
      if (eventHealed === 0) {
        expect(
          afterMember.hp,
          `${label} bench=${memberIndex} projected HP`,
        ).toBe(Math.max(0, benchUnit.hp - forecast.estimatedNetDamage));
      }
    }

    checkedCount += 1;
  }

  return { checkedCount, sawShieldAbsorbed, sawStatusDamage, sawMultiEnemy };
}

function buildControlledBattle(
  base: RunState,
  opts: {
    readonly activeIndex: number;
    readonly members: readonly CreatureInstance[];
    readonly enemies: readonly CreatureInstance[];
    readonly turn?: number;
    readonly content?: ContentPack;
  },
): RunState {
  const turn = opts.turn ?? 1;
  const pack = opts.content ?? CONTENT_PACK;
  const activePlayer = opts.members[opts.activeIndex];
  const livingPartyCount = opts.members.filter((m) => m.hp > 0).length;
  const enemyIntents = buildEnemyIntents(
    opts.enemies,
    activePlayer,
    turn,
    pack,
    {},
    livingPartyCount,
    opts.members,
  );
  return {
    ...base,
    relics: [],
    party: {
      ...base.party,
      activeIndex: opts.activeIndex,
      members: opts.members,
    },
    battle: {
      ...base.battle!,
      turn,
      enemies: opts.enemies,
      enemyIntents,
      skillCooldowns: {},
      triggeredOnceKeys: [],
      pactTargetUid: opts.enemies.find((e) => e.hp > 0)?.uid ?? null,
    },
  };
}

function makeUnit(
  template: CreatureInstance,
  overrides: Partial<CreatureInstance>,
): CreatureInstance {
  return {
    ...template,
    element: 'earth',
    clan: 'seal',
    row: 'front',
    hp: 90,
    maxHp: 90,
    shield: 0,
    atk: 14,
    def: 10,
    spd: 14,
    charge: 1,
    maxCharge: 4,
    weakness: 0,
    skillIds: ['uni_stone_step'],
    affixes: [],
    statuses: [],
    ...overrides,
  };
}

describe('Regression Guard #4: Switch-turn intent lock & switchForecast parity vs real step(switch_active) (0745ccc, ecade59, d538020)', () => {
  it('maintains zero discrepancies across a 15-seed multi-floor live battle sweep (shields, corrode/EOT statuses, multi-enemy, and forced-switch)', () => {
    const seeds = [42, 101, 202, 303, 404, 505, 606, 707, 808, 909, 1010, 1234, 2026, 7777, 20261128] as const;

    let totalSwitchesChecked = 0;
    let totalShieldChecks = 0;
    let totalStatusChecks = 0;
    let totalMultiEnemyBattles = 0;
    let sawTurnAdvanced = false;

    for (let sIdx = 0; sIdx < seeds.length; sIdx += 1) {
      const seed = seeds[sIdx]!;
      const roster = ROSTERS[sIdx % ROSTERS.length]!;
      const runStart = createRun(seed, {
        starterParty: roster,
        content: CONTENT_PACK,
        maxFloors: 5,
      });

      // Floor 1 battle + up to 2 combat turns so shields, corrode statuses, and cooldowns develop naturally.
      const f1Battle = walkIntoNearestEncounter(runStart);
      expect(f1Battle, `seed=${seed} Floor 1 battle`).not.toBeNull();
      let current = f1Battle!;
      for (let turnStep = 0; turnStep < 3 && current.phase === 'battle'; turnStep += 1) {
        if ((current.battle?.turn ?? 1) > 1) sawTurnAdvanced = true;
        const res = assertSwitchForecastParity(current, `seed=${seed} F1 turn=${turnStep}`);
        totalSwitchesChecked += res.checkedCount;
        if (res.sawShieldAbsorbed) totalShieldChecks += 1;
        if (res.sawStatusDamage) totalStatusChecks += 1;
        if (res.sawMultiEnemy) totalMultiEnemyBattles += 1;

        const active = current.party.members[current.party.activeIndex];
        if (active === undefined || active.hp <= 0 || active.skillIds.length === 0) break;
        current = step(current, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
        expect(
          current.lastEvents.some((ev) => ev.type === 'action_ignored'),
          `seed=${seed} F1 turn=${turnStep} use_skill should auto-target a living enemy without action_ignored`,
        ).toBe(false);
      }

      // Floor 2 battle for deeper multi-enemy formations (corrode/echo/seal mixes).
      const toFloor2: RunState = {
        ...runStart,
        dungeon: { ...runStart.dungeon, playerPos: runStart.dungeon.stairsPos },
      };
      const floor2 = step(toFloor2, { type: 'interact' }, CONTENT_PACK);
      const f2Battle = walkIntoNearestEncounter(floor2);
      if (f2Battle !== null) {
        let f2Cur = f2Battle;
        for (let turnStep = 0; turnStep < 2 && f2Cur.phase === 'battle'; turnStep += 1) {
          if ((f2Cur.battle?.turn ?? 1) > 1) sawTurnAdvanced = true;
          const res = assertSwitchForecastParity(f2Cur, `seed=${seed} F2 turn=${turnStep}`);
          totalSwitchesChecked += res.checkedCount;
          if (res.sawShieldAbsorbed) totalShieldChecks += 1;
          if (res.sawStatusDamage) totalStatusChecks += 1;
          if (res.sawMultiEnemy) totalMultiEnemyBattles += 1;

          const active = f2Cur.party.members[f2Cur.party.activeIndex];
          if (active === undefined || active.hp <= 0 || active.skillIds.length === 0) break;
          f2Cur = step(f2Cur, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
          expect(
            f2Cur.lastEvents.some((ev) => ev.type === 'action_ignored'),
            `seed=${seed} F2 turn=${turnStep} use_skill should auto-target a living enemy without action_ignored`,
          ).toBe(false);
        }
      }
    }

    expect(totalSwitchesChecked).toBeGreaterThanOrEqual(60);
    expect(totalShieldChecks).toBeGreaterThan(0);
    expect(totalStatusChecks).toBeGreaterThan(0);
    expect(totalMultiEnemyBattles).toBeGreaterThan(0);
    expect(sawTurnAdvanced).toBe(true);

    // Forced-switch parity (active.hp === 0): free switch deals 0 damage and does not advance turn.
    const forcedBase = walkIntoNearestEncounter(
      createRun(20261128, { starterParty: ROSTERS[0]!, content: CONTENT_PACK, maxFloors: 5 }),
    )!;
    const forcedState: RunState = {
      ...forcedBase,
      party: {
        ...forcedBase.party,
        activeIndex: 0,
        members: forcedBase.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: 0, row: 'front' } : { ...m, row: 'back' },
        ),
      },
    };
    const forcedVm = projectRunStateToViewModel(forcedState, { content: CONTENT_PACK });
    for (const benchIdx of [1, 2] as const) {
      const fc = forcedVm.party[benchIdx]?.switchForecast;
      expect(fc?.isForcedSwitch).toBe(true);
      expect(fc?.estimatedIncomingDamage).toBe(0);
      expect(fc?.estimatedNetDamage).toBe(0);
      expect(fc?.lethalRisk).toBe(false);
      const afterForced = step(
        forcedState,
        { type: 'switch_active', memberIndex: benchIdx },
        CONTENT_PACK,
      );
      expect(afterForced.battle?.turn).toBe(forcedState.battle?.turn);
      expect(afterForced.party.activeIndex).toBe(benchIdx);
      expect(afterForced.party.members[benchIdx]?.hp).toBe(forcedState.party.members[benchIdx]?.hp);
    }
  });

  it('honors locked enemy intent on switch_active instead of pivoting to strip_shield against a shielded bench ally', () => {
    const baseBattle = walkIntoNearestEncounter(
      createRun(42, { starterParty: ROSTERS[0]!, content: CONTENT_PACK, maxFloors: 5 }),
    )!;

    // Synthetic SkillDefs decouple locked-intent guard from live CONTENT_PACK skill power tuning:
    // synthLightHit (power 12 + shield 8) outscores synthHeavyBreak (power 13 + strip_shield 25) against
    // unshielded activeAlly, so AI locks synthLightHit; against shieldedBench (shield 20, hp 10), locked
    // synthLightHit deals 0 net HP whereas pivoting to synthHeavyBreak would break shield and KO!
    const synthLightHit: SkillDef = {
      id: 'reg_lock_light_hit',
      name: '试探稳击',
      description: '盾攻锁意图回归技能',
      element: 'earth',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 12,
      effects: [
        { kind: 'damage', power: 12 },
        { kind: 'shield', power: 8 },
      ],
      cost: { type: 'none', amount: 0 },
    };
    const synthHeavyBreak: SkillDef = {
      id: 'reg_lock_heavy_break',
      name: '破盾重裂',
      description: '破盾回归技能',
      element: 'earth',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'strip_shield',
      power: 13,
      effects: [
        { kind: 'strip_shield', power: 25 },
        { kind: 'damage', power: 13 },
      ],
      cost: { type: 'none', amount: 0 },
    };
    const lockPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, synthLightHit, synthHeavyBreak],
    };

    const activeAlly = makeUnit(baseBattle.party.members[0]!, {
      uid: 'reg_lock_active',
      element: 'earth',
      row: 'front',
      hp: 80,
      maxHp: 80,
      shield: 0,
      spd: 16,
    });
    const shieldedBench = makeUnit(baseBattle.party.members[1]!, {
      uid: 'reg_lock_bench',
      element: 'earth',
      row: 'back',
      hp: 10,
      maxHp: 80,
      shield: 20, // Absorbs locked synthLightHit completely; would be broken & KO'd if enemy pivoted to synthHeavyBreak!
      spd: 10,
    });
    const slowerFoe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'reg_lock_foe',
      element: 'earth',
      row: 'front',
      hp: 80,
      maxHp: 80,
      atk: 14,
      def: 10,
      spd: 8,
      powerScaleBp: 10000,
      skillIds: [synthLightHit.id, synthHeavyBreak.id],
    });

    const state = buildControlledBattle(baseBattle, {
      activeIndex: 0,
      content: lockPack,
      members: [activeAlly, shieldedBench],
      enemies: [slowerFoe],
    });

    expect(state.battle?.enemyIntents[0]?.skillId).toBe(synthLightHit.id);
    const vm = projectRunStateToViewModel(state, { content: lockPack });
    const fc = vm.party[1]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc?.estimatedNetDamage).toBe(0);
    expect(fc?.lethalRisk).toBe(false);

    const after = step(state, { type: 'switch_active', memberIndex: 1 }, lockPack);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === slowerFoe.uid && ev.skillId === synthLightHit.id,
      ),
    ).toBe(true);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === slowerFoe.uid && ev.skillId === synthHeavyBreak.id,
      ),
    ).toBe(false);
    expect(after.party.members[1]?.hp).toBe(10);
  });

  it('matches step(switch_active) on strip_shield (structured & legacy 1.5x 15000bp break), back-row echo snipe, and lethal corrode + pending_echo EOT', () => {
    const baseBattle = walkIntoNearestEncounter(
      createRun(101, { starterParty: ROSTERS[0]!, content: CONTENT_PACK, maxFloors: 5 }),
    )!;

    // Synthetic SkillDefs keep all three parity scenarios immune to live CONTENT_PACK skill rebalances.
    const synthStructuredStrip: SkillDef = {
      id: 'reg_structured_strip',
      name: '构式破盾',
      description: '结构化破盾回归技能',
      element: 'metal',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'strip_shield',
      power: 20,
      effects: [
        { kind: 'strip_shield', power: 14 },
        { kind: 'damage', power: 20 },
      ],
      cost: { type: 'none', amount: 0 },
    };
    const synthBackEchoSnipe: SkillDef = {
      id: 'reg_back_echo_snipe',
      name: '后排余响',
      description: '越排触发余响回归技能',
      element: 'metal',
      trigger: 'active',
      target: 'enemy_active',
      rowTarget: 'back',
      effect: 'damage',
      power: 16,
      effects: [
        { kind: 'damage', power: 8, hits: 2, echoRatioBp: 4000 },
        { kind: 'apply_status', statusId: 'echo', stacks: 1, target: 'target' },
      ],
      cost: { type: 'none', amount: 0 },
    };
    const synthCorrodeApply: SkillDef = {
      id: 'reg_corrode_apply',
      name: '叠蚀重触',
      description: '叠蚀回归技能',
      element: 'wood',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 14,
      effects: [
        { kind: 'damage', power: 14 },
        { kind: 'apply_status', statusId: 'corrode', stacks: 2, target: 'target' },
      ],
      cost: { type: 'none', amount: 0 },
    };
    const synthPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [
        ...CONTENT_PACK.skills,
        synthStructuredStrip,
        synthBackEchoSnipe,
        synthCorrodeApply,
      ],
    };

    // Scenario A1: structured strip_shield strips shield and deals exact forecasted net HP damage.
    const structuredStripState = buildControlledBattle(baseBattle, {
      activeIndex: 0,
      content: synthPack,
      members: [
        makeUnit(baseBattle.party.members[0]!, {
          uid: 'reg_strip_active',
          element: 'earth',
          row: 'front',
          hp: 80,
          maxHp: 80,
          shield: 15,
          spd: 16,
        }),
        makeUnit(baseBattle.party.members[1]!, {
          uid: 'reg_strip_bench',
          element: 'earth',
          row: 'back',
          hp: 40,
          maxHp: 80,
          shield: 18,
          def: 10,
          spd: 10,
        }),
      ],
      enemies: [
        makeUnit(baseBattle.battle!.enemies[0]!, {
          uid: 'reg_strip_foe',
          element: 'metal',
          clan: 'corrode',
          row: 'front',
          atk: 16,
          def: 10,
          spd: 8,
          powerScaleBp: 10000,
          skillIds: [synthStructuredStrip.id],
        }),
      ],
    });
    expect(structuredStripState.battle?.enemyIntents[0]?.skillId).toBe(synthStructuredStrip.id);
    const structuredStripRes = assertSwitchForecastParity(
      structuredStripState,
      'structured strip_shield',
      synthPack,
    );
    expect(structuredStripRes.checkedCount).toBe(1);
    expect(structuredStripRes.sawShieldAbsorbed).toBe(true);

    // Scenario A2: legacy non-structured `effect: 'strip_shield'` 1.5x (15000 bp) shield break (d538020).
    // With atk=38, def=10, neutral: totalDamage=30.
    // At 15000 bp (1.5x): shieldBreakPower=45 -> vs shield=30, rem=15, overflow=floor(150000/15000)=10!
    // Under the old buggy 16000 bp (1.6x): shieldBreakPower=48 -> rem=18, overflow=floor(180000/16000)=11!
    const legacyStripSkill: SkillDef = {
      id: 'reg_legacy_strip_15x',
      name: '破盾试招',
      description: '遗留 1.5x 破盾回归守卫技能',
      element: 'earth',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'strip_shield',
      power: 100,
      cost: { type: 'none', amount: 0 },
    };
    const packWithLegacyStrip: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, legacyStripSkill],
    };
    const legacyStripState = buildControlledBattle(baseBattle, {
      activeIndex: 0,
      content: packWithLegacyStrip,
      members: [
        makeUnit(baseBattle.party.members[0]!, {
          uid: 'reg_legacy_strip_active',
          element: 'earth',
          row: 'front',
          hp: 100,
          maxHp: 100,
          shield: 20,
          spd: 16,
          skillIds: [],
        }),
        makeUnit(baseBattle.party.members[1]!, {
          uid: 'reg_legacy_strip_bench',
          element: 'earth',
          row: 'back',
          hp: 100,
          maxHp: 100,
          shield: 30,
          def: 10,
          spd: 10,
          skillIds: [],
        }),
      ],
      enemies: [
        makeUnit(baseBattle.battle!.enemies[0]!, {
          uid: 'reg_legacy_strip_foe',
          element: 'earth',
          clan: 'corrode',
          row: 'front',
          atk: 38,
          def: 10,
          spd: 8,
          powerScaleBp: 10000,
          skillIds: ['reg_legacy_strip_15x'],
        }),
      ],
    });
    expect(legacyStripState.battle?.enemyIntents[0]?.skillId).toBe('reg_legacy_strip_15x');
    const legacyVm = projectRunStateToViewModel(legacyStripState, { content: packWithLegacyStrip });
    const legacyFc = legacyVm.party[1]?.switchForecast;
    expect(legacyFc?.estimatedNetDamage).toBe(10);
    expect(legacyFc?.lethalRisk).toBe(false);
    const legacyAfter = step(
      legacyStripState,
      { type: 'switch_active', memberIndex: 1 },
      packWithLegacyStrip,
    );
    expect(legacyAfter.party.members[1]?.shield).toBe(0);
    expect(legacyAfter.party.members[1]?.hp).toBe(90);
    const legacyRes = assertSwitchForecastParity(
      legacyStripState,
      'legacy strip_shield 1.5x (15000bp)',
      packWithLegacyStrip,
    );
    expect(legacyRes.checkedCount).toBe(1);
    expect(legacyRes.sawShieldAbsorbed).toBe(true);

    // Scenario B: Multi-enemy back-row snipe (synthBackEchoSnipe -> pending_echo) + synthCorrodeApply EOT
    // kills a bench ally that survives the direct hits -> forecast MUST flag lethalRisk: true!
    const foeEcho = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'reg_eot_echo',
      element: 'metal',
      clan: 'echo',
      row: 'front',
      atk: 15,
      def: 10,
      spd: 20, // Faster than active -> snipes back-row bench BEFORE switch AND stores pending_echo!
      powerScaleBp: 10000,
      skillIds: [synthBackEchoSnipe.id],
    });
    const foeCorrode = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'reg_eot_corrode',
      element: 'wood',
      clan: 'corrode',
      row: 'back',
      atk: 14,
      def: 10,
      spd: 8, // Slower -> hits switched-in front bench and applies corrode:2!
      powerScaleBp: 10000,
      skillIds: [synthCorrodeApply.id],
    });

    // First run with high HP to verify exact direct + pending_echo + corrode EOT breakdown.
    const probeState = buildControlledBattle(baseBattle, {
      activeIndex: 0,
      content: synthPack,
      members: [
        makeUnit(baseBattle.party.members[0]!, {
          uid: 'reg_eot_active',
          element: 'earth',
          row: 'front',
          hp: 100,
          maxHp: 100,
          spd: 14,
        }),
        makeUnit(baseBattle.party.members[1]!, {
          uid: 'reg_eot_bench',
          element: 'earth',
          row: 'back',
          hp: 100,
          maxHp: 100,
          shield: 0,
          def: 10,
          spd: 10,
          statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
        }),
        makeUnit(baseBattle.party.members[2]!, {
          uid: 'reg_eot_bench2',
          element: 'earth',
          row: 'back',
          hp: 100,
          maxHp: 100,
          spd: 9,
        }),
      ],
      enemies: [foeEcho, foeCorrode],
    });
    const probeRes = assertSwitchForecastParity(
      probeState,
      'back-snipe + corrode + pending_echo non-lethal',
      synthPack,
    );
    expect(probeRes.checkedCount).toBe(2);
    expect(probeRes.sawStatusDamage).toBe(true);

    const probeAfter = step(probeState, { type: 'switch_active', memberIndex: 1 }, synthPack);
    const directAttackDmg = probeAfter.lastEvents
      .filter(
        (ev) =>
          ev.type === 'attack_resolved' &&
          ev.targetUid === 'reg_eot_bench' &&
          ev.skillId !== 'echo_discharge',
      )
      .reduce((sum, ev) => sum + (ev.type === 'attack_resolved' ? ev.damage : 0), 0);
    const pendingEchoDmg = probeAfter.lastEvents
      .filter(
        (ev) =>
          ev.type === 'attack_resolved' &&
          ev.targetUid === 'reg_eot_bench' &&
          ev.skillId === 'echo_discharge',
      )
      .reduce((sum, ev) => sum + (ev.type === 'attack_resolved' ? ev.damage : 0), 0);
    const corrodeEotDmg = probeAfter.lastEvents
      .filter(
        (ev) =>
          ev.type === 'status_damage' &&
          ev.targetUid === 'reg_eot_bench' &&
          ev.statusId === 'corrode',
      )
      .reduce((sum, ev) => sum + (ev.type === 'status_damage' ? ev.damage : 0), 0);

    // Prove direct attacks, `echo_discharge` (pending_echo EOT), AND `corrode` EOT all fired on the bench ally!
    expect(directAttackDmg).toBeGreaterThan(0);
    expect(pendingEchoDmg).toBeGreaterThan(0);
    expect(corrodeEotDmg).toBeGreaterThan(0);

    const probeVm = projectRunStateToViewModel(probeState, { content: synthPack });
    const exactTotalDmg = probeVm.party[1]?.switchForecast?.estimatedNetDamage ?? 0;
    expect(exactTotalDmg).toBe(directAttackDmg + pendingEchoDmg + corrodeEotDmg);
    expect(directAttackDmg).toBeLessThan(exactTotalDmg);

    // Pin bench HP right at exactTotalDmg (survives direct hits, dies specifically on EOT tick)
    // and at exactTotalDmg + 1 (survives with 1 HP).
    const lethalBoundaryState = buildControlledBattle(baseBattle, {
      activeIndex: 0,
      content: synthPack,
      members: probeState.party.members.map((m, idx) =>
        idx === 1 ? { ...m, hp: exactTotalDmg } : m,
      ),
      enemies: [foeEcho, foeCorrode],
    });
    const lethalVm = projectRunStateToViewModel(lethalBoundaryState, { content: synthPack });
    expect(lethalVm.party[1]?.switchForecast?.lethalRisk).toBe(true);
    const lethalAfter = step(lethalBoundaryState, { type: 'switch_active', memberIndex: 1 }, synthPack);
    expect(lethalAfter.party.members[1]?.hp).toBe(0);
    expect(
      lethalAfter.lastEvents.some(
        (ev) =>
          (ev.type === 'status_damage' &&
            ev.targetUid === 'reg_eot_bench' &&
            ev.statusId === 'corrode') ||
          (ev.type === 'attack_resolved' &&
            ev.targetUid === 'reg_eot_bench' &&
            ev.skillId === 'echo_discharge'),
      ),
    ).toBe(true);

    const surviveBoundaryState = buildControlledBattle(baseBattle, {
      activeIndex: 0,
      content: synthPack,
      members: probeState.party.members.map((m, idx) =>
        idx === 1 ? { ...m, hp: exactTotalDmg + 1 } : m,
      ),
      enemies: [foeEcho, foeCorrode],
    });
    const surviveVm = projectRunStateToViewModel(surviveBoundaryState, { content: synthPack });
    expect(surviveVm.party[1]?.switchForecast?.lethalRisk).toBe(false);
    const surviveAfter = step(
      surviveBoundaryState,
      { type: 'switch_active', memberIndex: 1 },
      synthPack,
    );
    expect(surviveAfter.party.members[1]?.hp).toBe(1);
  });

  it('Wave R141 on_enter passive parity: voluntary/forced switchForecast 入场 summary and affordability match real step(switch_active) execution', () => {
    const readStatusStacks = (unit: CreatureInstance, statusId: string): number =>
      unit.statuses
        .filter((st) => st.id === statusId)
        .reduce((sum, st) => sum + st.stacks, 0);
    const readShieldAbsorbed = (after: RunState, targetUid: string): number =>
      after.lastEvents.reduce((sum, ev) => {
        if (
          (ev.type === 'attack_resolved' || ev.type === 'status_damage') &&
          ev.targetUid === targetUid
        ) {
          return sum + ev.blockedByShield;
        }
        return sum;
      }, 0);

    const onEnterCases: ReadonlyArray<{
      readonly speciesId: string;
      readonly expectedSummary: string;
      readonly checkEffect: (before: RunState, after: RunState) => void;
    }> = [
      {
        speciesId: 'seal_edict',
        expectedSummary: '入场「敕令镇殿」(获盾/+2印/降敌意8)',
        checkEffect: (before, after) => {
          const beforeBench = before.party.members[1]!;
          const afterBench = after.party.members[1]!;
          const beforeEnemy = before.battle!.enemies[0]!;
          const afterEnemy = after.battle!.enemies[0]!;
          expect(afterBench.shield + readShieldAbsorbed(after, beforeBench.uid)).toBeGreaterThan(
            beforeBench.shield,
          );
          expect(readStatusStacks(afterEnemy, 'seal')).toBeGreaterThan(
            readStatusStacks(beforeEnemy, 'seal'),
          );
        },
      },
      {
        speciesId: 'echo_chime',
        expectedSummary: '入场「石磬沉响」(群伤/+1鸣)',
        checkEffect: (before, after) => {
          const beforeBench = before.party.members[1]!;
          const beforeEnemy = before.battle!.enemies[0]!;
          const afterEnemy = after.battle!.enemies[0]!;
          expect(readStatusStacks(afterEnemy, 'echo')).toBeGreaterThan(
            readStatusStacks(beforeEnemy, 'echo'),
          );
          expect(
            after.lastEvents.some(
              (ev) => ev.type === 'attack_resolved' && ev.actorUid === beforeBench.uid,
            ),
          ).toBe(true);
        },
      },
      {
        speciesId: 'ember_billow',
        expectedSummary: '入场「沧澜炙涛」(群伤/获盾/+1烬)',
        checkEffect: (before, after) => {
          const beforeBench = before.party.members[1]!;
          const afterBench = after.party.members[1]!;
          expect(afterBench.shield + readShieldAbsorbed(after, beforeBench.uid)).toBeGreaterThan(
            beforeBench.shield,
          );
          expect(readStatusStacks(afterBench, 'ember')).toBeGreaterThan(
            readStatusStacks(beforeBench, 'ember'),
          );
          expect(
            after.lastEvents.some(
              (ev) => ev.type === 'attack_resolved' && ev.actorUid === beforeBench.uid,
            ),
          ).toBe(true);
        },
      },
    ];

    for (const tc of onEnterCases) {
      const run = createRun(14101, {
        maxFloors: 5,
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: tc.speciesId },
          { speciesId: 'corrode_moss' },
        ],
        content: CONTENT_PACK,
      });
      const battle = walkIntoNearestEncounter(run);
      expect(battle, `expected battle for ${tc.speciesId}`).not.toBeNull();
      if (battle === null) continue;

      // Keep enemies tanky so on_enter damage does not end battle before verifying passive delta
      const tankyBattle: RunState = {
        ...battle,
        battle: {
          ...battle.battle!,
          enemies: battle.battle!.enemies.map((e) => ({ ...e, hp: 200, maxHp: 200 })),
        },
      };

      // (a) Voluntary switch: tooltip surfaces exact on_enter summary, incoming/net damage parity holds,
      //     AND real step executes the on_enter passive
      const parityRes = assertSwitchForecastParity(tankyBattle, `r141:${tc.speciesId}`, CONTENT_PACK);
      expect(parityRes.checkedCount).toBeGreaterThanOrEqual(2);
      const voluntaryHashBefore = stateHash(tankyBattle);
      const voluntaryVm = projectRunStateToViewModel(tankyBattle, { content: CONTENT_PACK });
      expect(stateHash(tankyBattle)).toBe(voluntaryHashBefore);
      const voluntaryForecast = voluntaryVm.party[1]?.switchForecast;
      expect(voluntaryForecast?.isForcedSwitch).toBe(false);
      expect(voluntaryForecast?.tooltip).toContain(tc.expectedSummary);
      const voluntaryAfter = step(
        tankyBattle,
        { type: 'switch_active', memberIndex: 1 },
        CONTENT_PACK,
      );
      expect(voluntaryAfter.party.activeIndex).toBe(1);
      tc.checkEffect(tankyBattle, voluntaryAfter);

      // (b) Forced switch (active HP=0): forecast reports 0 incoming / non-lethal + on_enter summary,
      //     AND real step switches in with zero enemy attacks while executing on_enter passive!
      const forcedBattle: RunState = {
        ...tankyBattle,
        party: {
          ...tankyBattle.party,
          activeIndex: 0,
          members: tankyBattle.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 0 } : m)),
        },
      };
      const forcedHashBefore = stateHash(forcedBattle);
      const forcedVm = projectRunStateToViewModel(forcedBattle, { content: CONTENT_PACK });
      expect(stateHash(forcedBattle)).toBe(forcedHashBefore);
      const forcedForecast = forcedVm.party[1]?.switchForecast;
      expect(forcedForecast?.isForcedSwitch).toBe(true);
      expect(forcedForecast?.estimatedNetDamage).toBe(0);
      expect(forcedForecast?.lethalRisk).toBe(false);
      expect(forcedForecast?.tooltip).toContain(tc.expectedSummary);
      const forcedAfter = step(
        forcedBattle,
        { type: 'switch_active', memberIndex: 1 },
        CONTENT_PACK,
      );
      expect(forcedAfter.party.activeIndex).toBe(1);
      expect(
        forcedAfter.lastEvents.some(
          (ev) => ev.type === 'attack_resolved' && ev.targetUid === forcedBattle.party.members[1]!.uid,
        ),
      ).toBe(false);
      tc.checkEffect(forcedBattle, forcedAfter);
    }

    // (c) Unaffordable charge-gated on_enter passive: omitted in forecast AND skipped by real step()
    const chargeGatedPassive: SkillDef = {
      id: 'reg_r141_charge_enter',
      name: '雷纹入阵',
      description: '消耗2充能对敌造成伤害',
      element: 'metal',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 80,
      basePower: 14,
      cost: { type: 'charge', amount: 2 },
      effects: [{ kind: 'damage', power: 14 }],
    };
    const gatedPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, chargeGatedPassive],
    };
    const baseBattle = walkIntoNearestEncounter(
      createRun(42, { maxFloors: 5, starterParty: ROSTERS[0]!, content: gatedPack }),
    );
    expect(baseBattle).not.toBeNull();
    const foe = makeUnit(baseBattle!.battle!.enemies[0]!, {
      uid: 'r141_foe',
      hp: 200,
      maxHp: 200,
      spd: 5,
    });
    const benchTemplate = makeUnit(baseBattle!.party.members[1]!, {
      uid: 'r141_gated_bench',
      hp: 100,
      maxHp: 100,
      charge: 1,
      maxCharge: 4,
      skillIds: ['uni_stone_step', chargeGatedPassive.id],
    });
    const unmetState = buildControlledBattle(baseBattle!, {
      activeIndex: 0,
      content: gatedPack,
      members: [
        makeUnit(baseBattle!.party.members[0]!, { uid: 'r141_active', hp: 0, maxHp: 100 }),
        benchTemplate,
        makeUnit(baseBattle!.party.members[2]!, { uid: 'r141_b2', hp: 100, maxHp: 100 }),
      ],
      enemies: [foe],
    });
    const unmetVm = projectRunStateToViewModel(unmetState, { content: gatedPack });
    expect(unmetVm.party[1]?.switchForecast?.tooltip).not.toContain('入场「雷纹入阵」');
    const unmetAfter = step(unmetState, { type: 'switch_active', memberIndex: 1 }, gatedPack);
    expect(
      unmetAfter.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === 'r141_gated_bench',
      ),
    ).toBe(false);

    const metState = buildControlledBattle(baseBattle!, {
      activeIndex: 0,
      content: gatedPack,
      members: [
        unmetState.party.members[0]!,
        { ...benchTemplate, charge: 2 },
        unmetState.party.members[2]!,
      ],
      enemies: [foe],
    });
    const metVm = projectRunStateToViewModel(metState, { content: gatedPack });
    expect(metVm.party[1]?.switchForecast?.tooltip).toContain('入场「雷纹入阵」');
    const metAfter = step(metState, { type: 'switch_active', memberIndex: 1 }, gatedPack);
    expect(
      metAfter.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === 'r141_gated_bench',
      ),
    ).toBe(true);
  });
});
