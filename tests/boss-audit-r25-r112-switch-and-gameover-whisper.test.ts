import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { getBossArchetypeSpec } from '../src/sim/boss/registry';
import {
  createRun,
  step,
  type BossArchetypeId,
  type BossChargeState,
  type CreatureInstance,
  type RunState,
  type SimEvent,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD|RNG|DPS|EOT)\b/;
const FALSE_OPTION_B_HP_RE = /(?:压低敌兽血量|血量压低|压低血量)/;

function measureCjkEm(text: string): number {
  let em = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x7f || ch === '·') {
      em += 0.55;
    } else {
      em += 1.0;
    }
  }
  return Math.round(em * 100) / 100;
}

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label}: forbidden term`).toBeNull();
  expect(text, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label}: false Option B claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
  expect(text, `${label}: leaked undefined`).not.toContain('undefined');
  expect(text, `${label}: leaked NaN`).not.toContain('NaN');
}

function enterFirstBattle(
  seed = 25112,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'seal_stele' },
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_silt' },
  ],
): RunState {
  let state = createRun(seed, {
    starterParty,
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  const d = state.dungeon;
  const enc = d.encounters.find((e) => !e.resolved);
  if (!enc) throw new Error('Expected at least one unresolved encounter');
  const dirs = [
    { dir: 'right' as const, dx: 1, dy: 0 },
    { dir: 'left' as const, dx: -1, dy: 0 },
    { dir: 'down' as const, dx: 0, dy: 1 },
    { dir: 'up' as const, dx: 0, dy: -1 },
  ];
  const q: Array<{ x: number; y: number; path: Array<'up' | 'down' | 'left' | 'right'> }> = [
    { x: d.playerPos.x, y: d.playerPos.y, path: [] },
  ];
  const seen = new Set<string>([`${d.playerPos.x},${d.playerPos.y}`]);
  let route: Array<'up' | 'down' | 'left' | 'right'> = [];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (cur.x === enc.pos.x && cur.y === enc.pos.y) {
      route = cur.path;
      break;
    }
    for (const stepDir of dirs) {
      const nx = cur.x + stepDir.dx;
      const ny = cur.y + stepDir.dy;
      const key = `${nx},${ny}`;
      if (
        nx >= 0 &&
        ny >= 0 &&
        nx < d.width &&
        ny < d.height &&
        d.tiles[ny * d.width + nx] !== 'wall' &&
        !seen.has(key)
      ) {
        seen.add(key);
        q.push({ x: nx, y: ny, path: [...cur.path, stepDir.dir] });
      }
    }
  }
  for (const dir of route) {
    const next = step(state, { type: 'move', dir }, CONTENT_PACK);
    if (next.phase === 'battle') return next;
    state = next;
  }
  throw new Error('Failed to enter battle');
}

function makeCreature(
  speciesId: string,
  uid: string,
  row: 'front' | 'back',
  overrides?: Partial<CreatureInstance>,
): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId);
  if (!sp) throw new Error(`Unknown species: ${speciesId}`);
  return {
    uid,
    speciesId: sp.id,
    element: sp.element,
    clan: sp.clan,
    row,
    level: 5,
    hp: sp.baseStats.maxHp,
    maxHp: sp.baseStats.maxHp,
    shield: sp.startingShield ?? 0,
    atk: sp.baseStats.atk,
    def: sp.baseStats.def,
    spd: sp.baseStats.spd,
    charge: 2,
    maxCharge: 4,
    weakness: 0,
    hostility: sp.baseHostility,
    skillIds: [...sp.skillIds],
    affixes: [],
    statuses: [],
    powerScaleBp: 10000,
    ...overrides,
  };
}

function makeBossChargeFromSpec(
  archetypeId: BossArchetypeId,
  phase: 1 | 2 | 3,
  remainingTurns = 1,
): BossChargeState {
  const spec = getBossArchetypeSpec(archetypeId)!;
  const ch = spec.phaseCharges[phase]!;
  return {
    ultimateId: ch.ultimateId,
    element: ch.element,
    targetRow: ch.targetRow,
    basePower: ch.basePower,
    pierceShield: ch.pierceShield,
    remainingTurns,
    totalTurns: ch.chargeTurns,
    interruptKinds: [...ch.interruptKinds],
    ...(ch.interruptMinWeakness !== undefined
      ? { interruptMinWeakness: ch.interruptMinWeakness }
      : {}),
    backlashDamageBp: ch.backlashDamageBp,
    backlashWeakness: ch.backlashWeakness,
    backlashVulnerable: ch.backlashVulnerable,
    ...(ch.applyCorrode !== undefined ? { applyCorrode: ch.applyCorrode } : {}),
    ...(ch.applySeal !== undefined ? { applySeal: ch.applySeal } : {}),
    ...(ch.applyWeakness !== undefined ? { applyWeakness: ch.applyWeakness } : {}),
    ...(ch.applyVulnerable !== undefined ? { applyVulnerable: ch.applyVulnerable } : {}),
    ...(ch.applySelfEmber !== undefined ? { applySelfEmber: ch.applySelfEmber } : {}),
  };
}

describe('Boss R25-4 [P1]: AoE boss ultimate on_break target deduplication parity (live step() vs switchForecast)', () => {
  function buildAoeUltBreakDedupState(p1Shield: number): RunState {
    const base = enterFirstBattle(25401, [
      { speciesId: 'seal_stele' },
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_silt' },
    ]);
    // p0 (active, spd 5, hp 5): KO'd by fast escort before player's speed slot -> promotes p1 to front,
    // skipping p0's switch_active(toIndex: 2) while leaving p2 alive in bench slot #2.
    const p0 = makeCreature('seal_stele', base.party.members[0]!.uid, 'front', {
      element: 'earth',
      hp: 5,
      maxHp: 120,
      shield: 0,
      def: 4,
      spd: 5,
      skillIds: ['basic_strike'],
    });
    // p1 (promoted to front before boss AoE ult): breaks shield (when p1Shield > 0) AND faints on AoE ult,
    // promoting p2 into front!
    const p1 = makeCreature('echo_eave', base.party.members[1]!.uid, 'back', {
      element: 'water',
      hp: 5,
      maxHp: 120,
      shield: p1Shield,
      def: 4,
      spd: 5,
      skillIds: ['basic_strike'],
    });
    // p2 (bench target of switch_active(toIndex: 2)): breaks 1 shield on AoE ult, survives, and gets
    // promoted to front. Without Set dedup on effectiveUltBroken, remapping prevUltActiveIdx (1) -> 2
    // produces [2, 2] and fires boss on_break (uni_root_crack) TWICE on p2 instead of ONCE!
    const p2 = makeCreature('corrode_silt', base.party.members[2]!.uid, 'back', {
      element: 'metal',
      hp: 500,
      maxHp: 500,
      shield: 1,
      def: 10,
      spd: 5,
      skillIds: ['basic_strike'],
    });

    const bossUid = 'boss_f5_r25_4';
    const addUid = 'add_fast_r25_4';
    const boss = makeCreature('corrode_fume', bossUid, 'front', {
      element: 'water',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 14,
      def: 16,
      spd: 4,
      skillIds: ['basic_strike', 'uni_root_crack'],
    });
    const fastAdd = makeCreature('corrode_moss', addUid, 'back', {
      element: 'wood',
      hp: 80,
      maxHp: 80,
      shield: 0,
      atk: 30,
      def: 8,
      spd: 25,
      skillIds: ['basic_strike'],
    });

    const p2Charge = makeBossChargeFromSpec('f5_abyss_fume', 2, 1);

    return {
      ...base,
      floor: 5,
      maxFloors: 5,
      relics: [],
      party: {
        ...base.party,
        activeIndex: 0,
        members: [p0, p1, p2],
      },
      battle: {
        ...base.battle!,
        turn: 5,
        isBoss: true,
        encounterId: 'enc_f5_boss_r25_4',
        pactTargetUid: bossUid,
        enemies: [boss, fastAdd],
        enemyIntents: [
          {
            actorUid: addUid,
            skillId: 'basic_strike',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 24,
          },
          {
            actorUid: bossUid,
            skillId: p2Charge.ultimateId,
            targetSide: 'player',
            targetRow: 'all',
            estimatedDamage: 30,
          },
        ],
        bossState: {
          archetypeId: 'f5_abyss_fume',
          bossUid,
          phase: 2,
          maxPhases: 3,
          phaseThresholdsBp: [6600, 3300],
          turnsSinceCharge: 2,
          charge: p2Charge,
          summonCount: 1,
        },
      },
    };
  }

  it('matches live step() damage exactly when AoE boss ult breaks both fainting front and promoted bench shields (no double on_break)', () => {
    const state = buildAoeUltBreakDedupState(1);
    const p2Before = state.party.members[2]!;

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const forecast = vm.party.find((m) => m.instanceId === p2Before.uid)?.switchForecast;
    expect(forecast).toBeDefined();

    const next = step(state, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    expect(next.phase).toBe('battle');
    expect(next.party.activeIndex).toBe(2);
    expect(next.party.members[0]!.hp).toBe(0);
    expect(next.party.members[1]!.hp).toBe(0);

    const ultEv = next.lastEvents.find((ev) => ev.type === 'boss_ultimate_unleashed');
    expect(ultEv?.type).toBe('boss_ultimate_unleashed');

    const rootCrackHitsOnP2 = next.lastEvents.filter(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.skillId === 'uni_root_crack' &&
        ev.targetUid === p2Before.uid,
    );
    expect(rootCrackHitsOnP2).toHaveLength(1);

    const p2After = next.party.members[2]!;
    const actualNetLoss = p2Before.hp - p2After.hp;
    const actualShieldAbsorbed = p2Before.shield - p2After.shield;
    expect(actualNetLoss).toBeGreaterThan(0);
    expect(actualShieldAbsorbed).toBe(1);

    expect(forecast!.estimatedNetDamage).toBe(actualNetLoss);
    expect(forecast!.estimatedIncomingDamage).toBe(actualNetLoss + actualShieldAbsorbed);
    expect(forecast!.lethalRisk).toBe(false);
  });

  it('control: preserves exact parity when fainting front had no shield (single shield break on promoted bench)', () => {
    const state = buildAoeUltBreakDedupState(0);
    const p2Before = state.party.members[2]!;

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const forecast = vm.party.find((m) => m.instanceId === p2Before.uid)?.switchForecast;
    expect(forecast).toBeDefined();

    const next = step(state, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    expect(next.phase).toBe('battle');
    expect(next.party.activeIndex).toBe(2);

    const p2After = next.party.members[2]!;
    const actualNetLoss = p2Before.hp - p2After.hp;
    const actualShieldAbsorbed = p2Before.shield - p2After.shield;

    expect(forecast!.estimatedNetDamage).toBe(actualNetLoss);
    expect(forecast!.estimatedIncomingDamage).toBe(actualNetLoss + actualShieldAbsorbed);
  });
});

describe('Boss R25-5 [P2]: charge_lock 99-stack cap interrupt parity (live step() vs switchForecast)', () => {
  function buildChargeLockCapSwitchState(params: {
    readonly initialChargeLock: number;
    readonly initialWeakness?: number;
    readonly benchSkillIds?: readonly string[];
  }): RunState {
    const base = enterFirstBattle(25501, [
      { speciesId: 'seal_stele' },
      { speciesId: 'corrode_silt' },
    ]);
    const p0 = makeCreature('seal_stele', base.party.members[0]!.uid, 'front', {
      element: 'metal',
      hp: 160,
      maxHp: 160,
      shield: 0,
      spd: 24,
      skillIds: ['basic_strike'],
    });
    // metal on_enter ember_quench strips boss shield (5) -> triggers seal_shatter_mark (on_break)
    // which attempts to apply charge_lock: 1. Phase-2 f5_warden_brazier is fire (metal is NOT
    // counter_element) and interruptKinds is ['counter_element', 'min_weakness', 'charge_lock']
    // (shield_break is NOT an interrupt kind!), isolating charge_lock & min_weakness cleanly.
    const p1 = makeCreature('corrode_silt', base.party.members[1]!.uid, 'back', {
      element: 'metal',
      hp: 400,
      maxHp: 400,
      shield: 0,
      def: 10,
      spd: 20,
      skillIds: [...(params.benchSkillIds ?? ['ember_quench', 'seal_shatter_mark'])],
    });

    const bossUid = 'boss_f5_r25_5';
    const statuses: Array<{ readonly id: string; readonly stacks: number; readonly duration: number }> =
      [];
    if (params.initialChargeLock > 0) {
      statuses.push({ id: 'charge_lock', stacks: params.initialChargeLock, duration: 0 });
    }
    const boss = makeCreature('ember_kiln', bossUid, 'front', {
      element: 'fire',
      hp: 400,
      maxHp: 400,
      shield: 5,
      atk: 16,
      def: 14,
      spd: 6,
      weakness: params.initialWeakness ?? 0,
      statuses,
      skillIds: ['basic_strike'],
    });

    const p2Charge = makeBossChargeFromSpec('f5_warden_brazier', 2, 1);

    return {
      ...base,
      floor: 5,
      maxFloors: 5,
      relics: [],
      party: {
        ...base.party,
        activeIndex: 0,
        members: [p0, p1],
      },
      battle: {
        ...base.battle!,
        turn: 6,
        isBoss: true,
        encounterId: 'enc_f5_boss_r25_5',
        pactTargetUid: bossUid,
        enemies: [boss],
        enemyIntents: [
          {
            actorUid: bossUid,
            skillId: p2Charge.ultimateId,
            targetSide: 'player',
            targetRow: 'all',
            estimatedDamage: 28,
          },
        ],
        bossState: {
          archetypeId: 'f5_warden_brazier',
          bossUid,
          phase: 2,
          maxPhases: 3,
          phaseThresholdsBp: [6600, 3300],
          turnsSinceCharge: 2,
          charge: p2Charge,
          summonCount: 0,
        },
      },
    };
  }

  it('does NOT falsely predict charge_lock interrupt when boss is already capped at charge_lock = 99', () => {
    const state = buildChargeLockCapSwitchState({ initialChargeLock: 99 });
    const p1Before = state.party.members[1]!;

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const forecast = vm.party.find((m) => m.instanceId === p1Before.uid)?.switchForecast;
    expect(forecast).toBeDefined();

    const next = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(next.phase).toBe('battle');

    const lockApplied = next.lastEvents.find(
      (ev) => ev.type === 'status_applied' && ev.statusId === 'charge_lock',
    );
    expect(lockApplied).toBeUndefined();
    expect(next.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
    expect(next.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(true);

    const p1After = next.party.members[1]!;
    const actualNetLoss = p1Before.hp - p1After.hp;
    const actualShieldAbsorbed = next.lastEvents.reduce(
      (sum, ev) =>
        (ev.type === 'attack_resolved' || ev.type === 'status_damage') &&
        ev.targetUid === p1Before.uid
          ? sum + ev.blockedByShield
          : sum,
      0,
    );
    expect(actualNetLoss).toBeGreaterThan(0);

    expect(forecast!.estimatedNetDamage).toBe(actualNetLoss);
    expect(forecast!.estimatedIncomingDamage).toBe(actualNetLoss + actualShieldAbsorbed);
  });

  it('positive control: DOES predict charge_lock interrupt and matches live step() at charge_lock = 1', () => {
    const state = buildChargeLockCapSwitchState({ initialChargeLock: 1 });
    const p1Before = state.party.members[1]!;

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const forecast = vm.party.find((m) => m.instanceId === p1Before.uid)?.switchForecast;
    expect(forecast).toBeDefined();

    const next = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(next.phase).toBe('battle');

    expect(
      next.lastEvents.some((ev) => ev.type === 'status_applied' && ev.statusId === 'charge_lock'),
    ).toBe(true);
    expect(next.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(true);
    expect(next.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(false);

    const p1After = next.party.members[1]!;
    const actualNetLoss = p1Before.hp - p1After.hp;
    const actualShieldAbsorbed = next.lastEvents.reduce(
      (sum, ev) =>
        (ev.type === 'attack_resolved' || ev.type === 'status_damage') &&
        ev.targetUid === p1Before.uid
          ? sum + ev.blockedByShield
          : sum,
      0,
    );
    expect(actualNetLoss).toBe(0);

    expect(forecast!.estimatedNetDamage).toBe(actualNetLoss);
    expect(forecast!.estimatedIncomingDamage).toBe(actualNetLoss + actualShieldAbsorbed);
  });

  it('control: keeps weakness interrupt unconditional at 5-stack cap (matching combat.ts weaknessAttemptedUids)', () => {
    // Relic 'crack_seal_pin' or passive applying weakness on break; here we give a custom extra skill
    // or verify via weakness-at-5 with a break relic? Even cleaner: extend CONTENT_PACK with an on_enter
    // weakness skill (pure data, zero mocks).
    const extraContent = {
      ...CONTENT_PACK,
      skills: [
        ...CONTENT_PACK.skills,
        {
          id: 'test_r25_5_enter_weak',
          name: '试炼虚印',
          clan: 'seal' as const,
          element: 'metal' as const,
          trigger: 'on_enter' as const,
          target: 'enemy_active' as const,
          effect: 'apply_weakness' as const,
          power: 0,
          cost: { type: 'none' as const, amount: 0 },
          effects: [
            {
              kind: 'apply_status' as const,
              statusId: 'weakness' as const,
              stacks: 1,
              target: 'target' as const,
            },
          ],
          description: '登场向敌前排施加 1 层虚弱。',
        },
      ],
    };
    const state = buildChargeLockCapSwitchState({
      initialChargeLock: 0,
      initialWeakness: 5,
      benchSkillIds: ['test_r25_5_enter_weak'],
    });
    const p1Before = state.party.members[1]!;

    const vm = projectRunStateToViewModel(state, { content: extraContent });
    const forecast = vm.party.find((m) => m.instanceId === p1Before.uid)?.switchForecast;
    expect(forecast).toBeDefined();

    const next = step(state, { type: 'switch_active', memberIndex: 1 }, extraContent);
    expect(next.phase).toBe('battle');
    expect(next.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(true);
    expect(next.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(false);

    const actualNetLoss = p1Before.hp - next.party.members[1]!.hp;
    expect(actualNetLoss).toBe(0);
    expect(forecast!.estimatedNetDamage).toBe(actualNetLoss);
    expect(forecast!.estimatedIncomingDamage).toBe(0);
  });
});

describe('Boss R112-Play-3 [P2]: formatLatestWhisper gameover lethal attribution after earlier boss_charge_interrupted', () => {
  function buildFloor5InterruptWipeState(params: {
    readonly playerHp: number;
    readonly playerCorrode?: number;
    readonly addSkillId?: string;
    readonly addAtk?: number;
    readonly includeAdd?: boolean;
  }): RunState {
    const base = enterFirstBattle(11203, [{ speciesId: 'echo_well' }]);
    const ally = makeCreature('echo_well', base.party.members[0]!.uid, 'front', {
      element: 'water',
      hp: params.playerHp,
      maxHp: 120,
      shield: 0,
      atk: 14,
      def: 6,
      spd: 26,
      charge: 4,
      skillIds: ['basic_strike', 'probe_weakness', 'uni_night_tide'],
      statuses:
        params.playerCorrode && params.playerCorrode > 0
          ? [{ id: 'corrode', stacks: params.playerCorrode, duration: 0 }]
          : [],
    });

    const bossUid = 'boss_f5_r112_3';
    const addUid = 'add_f5_r112_3';
    const p1Charge = makeBossChargeFromSpec('f5_abyss_fume', 1, 2);

    const boss = makeCreature('corrode_fume', bossUid, 'front', {
      element: 'fire',
      hp: 400,
      maxHp: 400,
      shield: 40,
      atk: 20,
      def: 12,
      spd: 8,
      skillIds: ['basic_strike'],
    });
    const add = makeCreature('corrode_moss', addUid, 'back', {
      element: 'wood',
      hp: 100,
      maxHp: 100,
      shield: 0,
      atk: params.addAtk ?? 35,
      def: 8,
      spd: 12,
      skillIds: [params.addSkillId ?? 'corrode_spore'],
    });

    const enemies = params.includeAdd === false ? [boss] : [boss, add];
    const enemyIntents =
      params.includeAdd === false
        ? [
            {
              actorUid: bossUid,
              skillId: p1Charge.ultimateId,
              targetSide: 'player' as const,
              targetRow: 'back' as const,
              estimatedDamage: 0,
            },
          ]
        : [
            {
              actorUid: bossUid,
              skillId: p1Charge.ultimateId,
              targetSide: 'player' as const,
              targetRow: 'back' as const,
              estimatedDamage: 0,
            },
            {
              actorUid: addUid,
              skillId: params.addSkillId ?? 'corrode_spore',
              targetSide: 'player' as const,
              targetRow: 'front' as const,
              estimatedDamage: 24,
            },
          ];

    return {
      ...base,
      floor: 5,
      maxFloors: 5,
      relics: [],
      party: {
        ...base.party,
        activeIndex: 0,
        members: [ally],
      },
      battle: {
        ...base.battle!,
        turn: 4,
        isBoss: true,
        encounterId: 'enc_f5_boss_r112_3',
        pactTargetUid: bossUid,
        enemies,
        enemyIntents,
        bossState: {
          archetypeId: 'f5_abyss_fume',
          bossUid,
          phase: 1,
          maxPhases: 3,
          phaseThresholdsBp: [6600, 3300],
          turnsSinceCharge: 1,
          charge: p1Charge,
          summonCount: params.includeAdd === false ? 0 : 1,
        },
      },
    };
  }

  it('real step() 5F wipeout via attack_resolved after boss_charge_interrupted attributes lethal skill & damage (never stuck on 打断成功)', () => {
    const start = buildFloor5InterruptWipeState({
      playerHp: 6,
      addSkillId: 'corrode_spore',
      addAtk: 35,
      includeAdd: true,
    });
    const next = step(start, { type: 'use_skill', skillIndex: 2 }, CONTENT_PACK);
    expect(next.phase).toBe('gameover');
    expect(next.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(true);
    const lethalAttack = [...next.lastEvents]
      .reverse()
      .find(
        (ev): ev is Extract<SimEvent, { readonly type: 'attack_resolved' }> =>
          ev.type === 'attack_resolved' &&
          ev.targetUid === start.party.members[0]!.uid &&
          ev.damage > 0,
      );
    expect(lethalAttack).toBeDefined();

    const vm = projectRunStateToViewModel(next, { content: CONTENT_PACK });
    const line = vm.latestEventLine ?? '';
    expect(line).toContain('全队力竭');
    expect(line).toContain('双瘴狙渊');
    expect(line).toContain(String(lethalAttack!.damage));
    const skillName =
      CONTENT_PACK.skills.find((s) => s.id === lethalAttack!.skillId)?.name ?? '基础击';
    expect(line).toContain(skillName);
    expect(line).not.toContain('打断成功');
    expect(line).not.toContain('蓄力溃散');
    expect(measureCjkEm(line), `line too wide: ${line}`).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(line, 'R112-Play-3 attack_resolved wipe after interrupt');
  });

  it('real step() 5F wipeout via lethal corrode status_damage after boss_charge_interrupted attributes corrode damage', () => {
    const start = buildFloor5InterruptWipeState({
      playerHp: 5,
      playerCorrode: 6,
      includeAdd: false,
    });
    const next = step(start, { type: 'use_skill', skillIndex: 2 }, CONTENT_PACK);
    expect(next.phase).toBe('gameover');
    expect(next.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(true);
    const lethalDot = next.lastEvents.find(
      (ev): ev is Extract<SimEvent, { readonly type: 'status_damage' }> =>
        ev.type === 'status_damage' &&
        ev.statusId === 'corrode' &&
        ev.targetUid === start.party.members[0]!.uid,
    );
    expect(lethalDot).toBeDefined();

    const vm = projectRunStateToViewModel(next, { content: CONTENT_PACK });
    const line = vm.latestEventLine ?? '';
    expect(line).toContain('全队力竭');
    expect(line).toContain('蚀毒侵蚀');
    expect(line).toContain(String(lethalDot!.damage));
    expect(line).toContain('双瘴狙渊');
    expect(line).not.toContain('打断成功');
    expect(line).not.toContain('蓄力溃散');
    expect(measureCjkEm(line), `line too wide: ${line}`).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(line, 'R112-Play-3 corrode wipe after interrupt');
  });

  it('attributes boss_ultimate_unleashed, ember_recoil status_damage, and deathCause fallback cleanly after earlier boss_charge_interrupted', () => {
    const base = buildFloor5InterruptWipeState({ playerHp: 1, includeAdd: false });
    const allyUid = base.party.members[0]!.uid;
    const bossUid = base.battle!.enemies[0]!.uid;

    // 1. boss_ultimate_unleashed wipeout after earlier boss_charge_interrupted
    const ultWipeState: RunState = {
      ...base,
      tick: 88,
      phase: 'gameover',
      battle: null,
      party: { ...base.party, members: base.party.members.map((m) => ({ ...m, hp: 0 })) },
      stats: { ...base.stats, deathFloor: 5, deathCause: 'corrode_fume' },
      lastEvents: [
        {
          type: 'boss_charge_interrupted',
          bossUid,
          ultimateId: 'abyss_fume_cataclysm',
          reason: 'charge_lock',
          selfDamage: 24,
          weaknessApplied: 2,
          vulnerableApplied: 2,
          phase: 1,
        },
        {
          type: 'unit_fainted',
          uid: allyUid,
          side: 'player',
        },
        {
          type: 'boss_ultimate_unleashed',
          bossUid,
          ultimateId: 'abyss_fume_cataclysm',
          element: 'wood',
          totalDamage: 96,
          targetsHit: 1,
          phase: 3,
          targetRow: 'all',
        },
        { type: 'phase_changed', from: 'battle', to: 'gameover' },
      ],
    };
    const ultLine =
      projectRunStateToViewModel(ultWipeState, { content: CONTENT_PACK }).latestEventLine ?? '';
    expect(ultLine).toContain('全队力竭');
    expect(ultLine).toContain('破晓毒渊');
    expect(ultLine).toContain('96');
    expect(ultLine).toContain('双瘴狙渊');
    expect(ultLine).not.toContain('打断成功');
    expect(measureCjkEm(ultLine), `ultLine too wide: ${ultLine}`).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(ultLine, 'R112-Play-3 ult wipe after interrupt');

    // 2. ember_recoil lethal status_damage after earlier boss_charge_interrupted
    const recoilWipeState: RunState = {
      ...ultWipeState,
      tick: 89,
      stats: { ...base.stats, deathFloor: 5, deathCause: 'ember_recoil' },
      lastEvents: [
        {
          type: 'boss_charge_interrupted',
          bossUid,
          ultimateId: 'abyss_fume_cataclysm',
          reason: 'charge_lock',
          selfDamage: 20,
          weaknessApplied: 2,
          vulnerableApplied: 2,
          phase: 1,
        },
        {
          type: 'status_damage',
          targetUid: allyUid,
          statusId: 'ember_recoil',
          damage: 14,
          blockedByShield: 0,
          remainingHp: 0,
          stacks: 3,
        },
        { type: 'unit_fainted', uid: allyUid, side: 'player' },
        { type: 'phase_changed', from: 'battle', to: 'gameover' },
      ],
    };
    const recoilLine =
      projectRunStateToViewModel(recoilWipeState, { content: CONTENT_PACK }).latestEventLine ?? '';
    expect(recoilLine).toContain('全队力竭');
    expect(recoilLine).toContain('残薪燃血反噬');
    expect(recoilLine).toContain('14');
    expect(recoilLine).not.toContain('打断成功');
    expect(measureCjkEm(recoilLine), `recoilLine too wide: ${recoilLine}`).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(recoilLine, 'R112-Play-3 ember_recoil wipe after interrupt');

    // 3. Fallback via resolveDeathCauseLabel when no lethal attack/status event exists
    const fallbackWipeState: RunState = {
      ...ultWipeState,
      tick: 90,
      stats: { ...base.stats, deathFloor: 5, deathCause: 'boss_ultimate' },
      lastEvents: [
        {
          type: 'boss_charge_interrupted',
          bossUid,
          ultimateId: 'abyss_fume_cataclysm',
          reason: 'charge_lock',
          selfDamage: 20,
          weaknessApplied: 2,
          vulnerableApplied: 2,
          phase: 1,
        },
        { type: 'phase_changed', from: 'battle', to: 'gameover' },
      ],
    };
    const fallbackLine =
      projectRunStateToViewModel(fallbackWipeState, { content: CONTENT_PACK }).latestEventLine ??
      '';
    expect(fallbackLine).toContain('全队力竭');
    expect(fallbackLine).toContain('镇守绝技');
    expect(fallbackLine).not.toContain('boss_ultimate');
    expect(fallbackLine).not.toContain('打断成功');
    expect(measureCjkEm(fallbackLine), `fallbackLine too wide: ${fallbackLine}`).toBeLessThanOrEqual(
      55,
    );
    assertCleanPlayerCopy(fallbackLine, 'R112-Play-3 fallback wipe after interrupt');
  });

  it('R2 audit hardening: empty party.members never blames player attack, omitted .phase follows latest boss_phase_changed ordering, and lethal scan stays strictly after latestInterruptIdx', () => {
    const base = buildFloor5InterruptWipeState({ playerHp: 1, includeAdd: false });
    const allyUid = base.party.members[0]!.uid;
    const bossUid = base.battle!.enemies[0]!.uid;

    // 1. Empty party.members must NOT attribute player's interrupting attack on bossUid as lethal blow;
    //    must fall back to resolveDeathCauseLabel (and also accept unit_fainted player UIDs when present).
    const emptyPartyState: RunState = {
      ...base,
      tick: 50,
      phase: 'gameover',
      battle: null,
      party: { ...base.party, members: [] },
      stats: { ...base.stats, deathFloor: 5, deathCause: 'boss_ultimate' },
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: allyUid,
          targetUid: bossUid,
          skillId: 'uni_night_tide',
          damage: 42,
          blockedByShield: 0,
          relation: 'advantage',
          isCrit: false,
        },
        {
          type: 'boss_charge_interrupted',
          bossUid,
          ultimateId: 'abyss_fume_cataclysm',
          reason: 'charge_lock',
          selfDamage: 20,
          weaknessApplied: 2,
          vulnerableApplied: 2,
          phase: 1,
        },
        { type: 'phase_changed', from: 'battle', to: 'gameover' },
      ],
    };
    const emptyPartyLine =
      projectRunStateToViewModel(emptyPartyState, { content: CONTENT_PACK }).latestEventLine ?? '';
    expect(emptyPartyLine).toContain('全队力竭');
    expect(emptyPartyLine).toContain('镇守绝技');
    expect(emptyPartyLine).not.toContain('夜泉敛气');
    expect(emptyPartyLine).not.toContain('42');

    // 2a. Omitted .phase on boss_charge_interrupted after P1->P2 + boss_charge_started -> Phase 2 冥渊覆潮
    const omittedIntPhaseState: RunState = {
      ...base,
      tick: 51,
      phase: 'gameover',
      battle: null,
      party: { ...base.party, members: base.party.members.map((m) => ({ ...m, hp: 0 })) },
      stats: { ...base.stats, deathFloor: 5, deathCause: 'corrode_moss' },
      lastEvents: [
        {
          type: 'boss_phase_changed',
          bossUid,
          archetypeId: 'f5_abyss_fume',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 40,
          spdDelta: 2,
        },
        {
          type: 'boss_charge_started',
          bossUid,
          ultimateId: 'abyss_fume_cataclysm',
          element: 'water',
          remainingTurns: 2,
          shieldGained: 30,
          interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
        },
        {
          type: 'boss_charge_interrupted',
          bossUid,
          ultimateId: 'abyss_fume_cataclysm',
          reason: 'charge_lock',
          selfDamage: 20,
          weaknessApplied: 2,
          vulnerableApplied: 2,
        },
        {
          type: 'attack_resolved',
          actorUid: 'add_f5_r112_3',
          targetUid: allyUid,
          skillId: 'corrode_spore',
          damage: 19,
          blockedByShield: 0,
          relation: 'neutral',
          isCrit: false,
        },
        { type: 'phase_changed', from: 'battle', to: 'gameover' },
      ],
    };
    const omittedIntLine =
      projectRunStateToViewModel(omittedIntPhaseState, { content: CONTENT_PACK }).latestEventLine ??
      '';
    expect(omittedIntLine).toContain('冥渊覆潮');
    expect(omittedIntLine).not.toContain('双瘴狙渊');
    expect(omittedIntLine).toContain('全队力竭');

    // 2b. Omitted .phase on boss_ultimate_unleashed after double boss_phase_changed (1->2, 2->3) -> Phase 3 破晓熔灾
    const omittedUltPhaseState: RunState = {
      ...base,
      tick: 52,
      phase: 'gameover',
      battle: null,
      party: { ...base.party, members: base.party.members.map((m) => ({ ...m, hp: 0 })) },
      stats: { ...base.stats, deathFloor: 5, deathCause: 'boss_ultimate' },
      lastEvents: [
        {
          type: 'boss_charge_interrupted',
          bossUid,
          ultimateId: 'brazier_cataclysm',
          reason: 'charge_lock',
          selfDamage: 20,
          weaknessApplied: 2,
          vulnerableApplied: 2,
          phase: 1,
        },
        {
          type: 'boss_phase_changed',
          bossUid,
          archetypeId: 'f5_warden_brazier',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 30,
          spdDelta: 1,
        },
        {
          type: 'boss_phase_changed',
          bossUid,
          archetypeId: 'f5_warden_brazier',
          fromPhase: 2,
          toPhase: 3,
          shieldGained: 40,
          spdDelta: 2,
        },
        {
          type: 'boss_ultimate_unleashed',
          bossUid,
          ultimateId: 'brazier_cataclysm',
          element: 'earth',
          totalDamage: 108,
          targetsHit: 1,
          targetRow: 'all',
        },
        { type: 'phase_changed', from: 'battle', to: 'gameover' },
      ],
    };
    const omittedUltLine =
      projectRunStateToViewModel(omittedUltPhaseState, { content: CONTENT_PACK }).latestEventLine ??
      '';
    expect(omittedUltLine).toContain('破晓熔灾');
    expect(omittedUltLine).not.toContain('焚渊赤炉');
    expect(omittedUltLine).toContain('108');
    expect(omittedUltLine).toContain('全队力竭');

    // 3. Pre-interrupt chip hit must NOT be blamed when no lethal hit exists after latestInterruptIdx
    const preInterruptChipState: RunState = {
      ...base,
      tick: 53,
      phase: 'gameover',
      battle: null,
      party: { ...base.party, members: base.party.members.map((m) => ({ ...m, hp: 0 })) },
      stats: { ...base.stats, deathFloor: 5, deathCause: 'boss_ultimate' },
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: 'add_f5_r112_3',
          targetUid: allyUid,
          skillId: 'basic_strike',
          damage: 5,
          blockedByShield: 0,
          relation: 'neutral',
          isCrit: false,
        },
        {
          type: 'boss_charge_interrupted',
          bossUid,
          ultimateId: 'abyss_fume_cataclysm',
          reason: 'charge_lock',
          selfDamage: 20,
          weaknessApplied: 2,
          vulnerableApplied: 2,
          phase: 1,
        },
        { type: 'phase_changed', from: 'battle', to: 'gameover' },
      ],
    };
    const preChipLine =
      projectRunStateToViewModel(preInterruptChipState, { content: CONTENT_PACK })
        .latestEventLine ?? '';
    expect(preChipLine).toContain('全队力竭');
    expect(preChipLine).toContain('镇守绝技');
    expect(preChipLine).not.toContain('基础击');
    expect(preChipLine).not.toContain('5伤');
  });

  it('negative control: non-gameover boss_charge_interrupted still formats 打断成功！「双瘴狙渊」蓄力溃散', () => {
    const start = buildFloor5InterruptWipeState({
      playerHp: 120,
      includeAdd: false,
    });
    const next = step(start, { type: 'use_skill', skillIndex: 2 }, CONTENT_PACK);
    expect(next.phase).toBe('battle');
    expect(next.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(true);

    const vm = projectRunStateToViewModel(next, { content: CONTENT_PACK });
    const line = vm.latestEventLine ?? '';
    expect(line).toContain('打断成功！');
    expect(line).toContain('「双瘴狙渊」蓄力溃散');
    expect(line).not.toContain('全队力竭');
    assertCleanPlayerCopy(line, 'R112-Play-3 non-gameover interrupt negative control');
  });

  it('static redline guard: src/ui/liveAdapter.ts obeys all strict redlines', () => {
    const src = fs.readFileSync(path.join(WORKTREE_ROOT, 'src/ui/liveAdapter.ts'), 'utf8');
    expect(src).not.toMatch(ENG_STAT_RE);
    expect(src).not.toMatch(/:\s*any\b|\bas\s+any\b|@ts-ignore|eslint-disable/);
    expect(src).not.toContain('Math.random');
    expect(src).not.toMatch(/from\s+['"]\.\.\/sim\/(?:battle|boss)\//);
    expect(findForbiddenTerm(src)).toBeNull();
  });
});
