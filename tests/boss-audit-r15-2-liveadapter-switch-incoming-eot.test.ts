import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { buildEnemyIntents } from '../src/sim/battle/combat';
import { getBossArchetypeSpec } from '../src/sim/boss/registry';
import {
  createRun,
  step,
  type BossArchetypeId,
  type BossChargeState,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type RunState,
  type SkillDef,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD|RNG|DPS|EOT)\b/;
const MODERN_ENG_SLANG_RE = /\b(?:DoT|KO|AoE|buff|debuff|DPS|RNG)\b/;

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label}: forbidden term`).toBeNull();
  expect(text, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label}: modern English slang`).not.toMatch(MODERN_ENG_SLANG_RE);
  expect(text, `${label}: leaked undefined`).not.toContain('undefined');
  expect(text, `${label}: leaked NaN`).not.toContain('NaN');
}

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function startRealBattle(
  seed: number,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
    { speciesId: 'ember_candle' },
  ],
  content: ContentPack = CONTENT_PACK,
): RunState {
  let state = createRun(seed, { starterParty, content, maxFloors: 5 });
  for (let steps = 0; steps < 100 && state.phase !== 'battle'; steps += 1) {
    const { width, height, tiles, playerPos, encounters } = state.dungeon;
    const targets = new Set(
      encounters.filter((e) => !e.resolved).map((e) => `${e.pos.x},${e.pos.y}`),
    );
    const visited = new Set<string>([`${playerPos.x},${playerPos.y}`]);
    const queue: Array<{ x: number; y: number; firstDir: Direction | null }> = [
      { x: playerPos.x, y: playerPos.y, firstDir: null },
    ];
    let chosenDir: Direction | null = null;
    while (queue.length > 0 && chosenDir === null) {
      const cur = queue.shift()!;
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
    if (chosenDir === null) break;
    state = step(state, { type: 'move', dir: chosenDir }, content);
  }
  if (state.phase !== 'battle' || state.battle === null) {
    throw new Error('Failed to enter battle');
  }
  return state;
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
    shield: 0,
    atk: sp.baseStats.atk,
    def: sp.baseStats.def,
    spd: sp.baseStats.spd,
    charge: 1,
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
  remainingTurns = 2,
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

function makeLiveBossBattle(
  base: RunState,
  opts: {
    readonly floor?: number;
    readonly turn?: number;
    readonly activeIndex: number;
    readonly members: readonly CreatureInstance[];
    readonly enemies: readonly CreatureInstance[];
    readonly bossState: NonNullable<NonNullable<RunState['battle']>['bossState']>;
    readonly encounterId?: string;
    readonly content?: ContentPack;
  },
): RunState {
  const content = opts.content ?? CONTENT_PACK;
  const turn = opts.turn ?? 3;
  const activePlayer = opts.members[opts.activeIndex];
  const livingPartyCount = opts.members.filter((m) => m.hp > 0).length;
  const enemyIntents = buildEnemyIntents(
    opts.enemies,
    activePlayer,
    turn,
    content,
    {},
    livingPartyCount,
    opts.members,
    10000,
    opts.bossState,
  );
  return {
    ...base,
    floor: opts.floor ?? 3,
    relics: [],
    party: {
      ...base.party,
      activeIndex: opts.activeIndex,
      members: opts.members,
    },
    battle: {
      ...base.battle!,
      turn,
      isBoss: true,
      encounterId: opts.encounterId ?? `enc_f${opts.floor ?? 3}_boss`,
      enemies: opts.enemies,
      enemyIntents,
      skillCooldowns: {},
      triggeredOnceKeys: [],
      pactTargetUid: opts.bossState.bossUid,
      bossState: opts.bossState,
    },
  };
}

function withExtraSkills(extraSkills: readonly SkillDef[]): ContentPack {
  return {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, ...extraSkills],
  };
}

const baseBattle = startRealBattle(15201);

describe('R15 #2 [P1]: simulateUnitSwitchIncoming EOT boss post-action sync & vulnerable protection', () => {
  it('1a (front active EOT corrode faint -> promote on_enter interrupts & kills boss): forecast matches live step() instead of false-lethal', () => {
    const m0 = makeCreature('seal_stele', 'ally_1a_m0', 'front', {
      element: 'earth',
      hp: 10,
      maxHp: 100,
      atk: 14,
      def: 10,
      spd: 6,
      skillIds: ['uni_stone_step'],
    });
    const m1 = makeCreature('corrode_moss', 'ally_1a_m1', 'back', {
      element: 'earth',
      hp: 2, // Faints from 1-stack EOT corrode (dot = floor((1*9+2)/4) = 2)
      maxHp: 100,
      atk: 14,
      def: 10,
      spd: 8,
      skillIds: ['uni_stone_step'],
      statuses: [{ id: 'corrode', stacks: 1, duration: 2 }],
    });
    const m2 = makeCreature('ember_candle', 'ally_1a_m2_bench', 'back', {
      element: 'water',
      hp: 15,
      maxHp: 100,
      atk: 20,
      def: 10,
      spd: 8,
      skillIds: ['ember_steam_surge', 'uni_stone_step'],
    });
    const boss = makeCreature('ember_kiln', 'boss_1a_kiln', 'front', {
      element: 'fire',
      hp: 10, // Survives ember_steam_surge (~6 dmg -> 4 left), killed by 11 backlash damage on counter_element interrupt
      maxHp: 140,
      shield: 0,
      atk: 14,
      def: 10,
      spd: 5, // Channeling kiln_inferno (remainingTurns: 2)
      skillIds: ['uni_moss_dew'],
      statuses: [{ id: 'pending_echo', stacks: 35, duration: 1 }],
    });
    const fastStriker = makeCreature('corrode_moss', 'escort_1a_fast', 'back', {
      element: 'wood',
      hp: 80,
      maxHp: 80,
      shield: 0,
      atk: 30,
      def: 10,
      spd: 20, // Acts before m0 (spd 6), KO'ing m0 -> promotes m1 -> skips switch to m2
      skillIds: ['corrode_spore'],
    });

    const state = makeLiveBossBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1, m2],
      enemies: [boss, fastStriker],
      bossState: {
        archetypeId: 'f3_kiln',
        bossUid: boss.uid,
        phase: 2,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 0,
        summonCount: 1,
        charge: makeBossChargeFromSpec('f3_kiln', 2, 2),
      },
    });

    const after = step(state, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    expect(after.phase).toBe('battle');
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'player' && ev.uid === m1.uid,
      ),
    ).toBe(true);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'counter_element',
      ),
    ).toBe(true);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid === boss.uid,
      ),
    ).toBe(true);
    expect(
      after.lastEvents.some(
        (ev) =>
          ev.type === 'attack_resolved' &&
          ev.skillId === 'echo_discharge' &&
          ev.targetUid === m2.uid,
      ),
    ).toBe(false);
    const actualHpLost = m2.hp - after.party.members[2]!.hp;
    expect(actualHpLost).toBe(0);

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const fc = vm.party[2]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc!.estimatedNetDamage).toBe(actualHpLost);
    expect(fc!.lethalRisk).toBe(false);
    if (fc!.badgeLabel) assertCleanPlayerCopy(fc!.badgeLabel, '1a badgeLabel');
  });

  it('1b (front active EOT corrode faint -> promote on_enter triggers Phase-2 selfEmberGain): forecast detects lethal ember_glimmer instead of false-safe', () => {
    const m0 = makeCreature('seal_stele', 'ally_1b_m0', 'front', {
      element: 'earth',
      hp: 10,
      maxHp: 100,
      atk: 14,
      def: 10,
      spd: 6,
      skillIds: ['uni_stone_step'],
    });
    const m1 = makeCreature('corrode_moss', 'ally_1b_m1', 'back', {
      element: 'earth',
      hp: 2,
      maxHp: 100,
      atk: 14,
      def: 10,
      spd: 8,
      skillIds: ['uni_stone_step'],
      statuses: [{ id: 'corrode', stacks: 1, duration: 2 }],
    });
    const m2 = makeCreature('seal_stele', 'ally_1b_m2_bench', 'back', {
      element: 'wood', // Weak to fire ember_glimmer (1.35x)
      hp: 9, // Phase-1 (0 ember) deals 10 - 2 shield = 8 net (survives at 1!); Phase-2 (+2 ember) deals 11 - 2 shield = 9 net (LETHAL!)
      maxHp: 100,
      atk: 20,
      def: 10,
      spd: 8,
      skillIds: ['ember_steam_surge', 'uni_stone_step'],
    });
    const boss = makeCreature('ember_kiln', 'boss_1b_kiln', 'front', {
      element: 'earth',
      hp: 71, // Phase-2 threshold = 70 (50% of 140); m2 ember_steam_surge drops boss to 70 -> Phase 2 grants +2 ember!
      maxHp: 140,
      shield: 0,
      atk: 45,
      def: 10,
      spd: 20, // Uses corrode_spore to KO m0 -> promotes m1 -> m1 faints in EOT corrode -> promotes m2!
      skillIds: ['corrode_spore', 'ember_glimmer'],
    });

    const state = makeLiveBossBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1, m2],
      enemies: [boss],
      bossState: {
        archetypeId: 'f3_kiln',
        bossUid: boss.uid,
        phase: 1,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 0,
        summonCount: 0,
        charge: null,
      },
    });

    const after = step(state, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    expect(
      after.lastEvents.some((ev) => ev.type === 'boss_phase_changed' && ev.toPhase === 2),
    ).toBe(true);
    expect(after.party.members[2]!.hp).toBe(0);

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const fc = vm.party[2]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc!.lethalRisk).toBe(true);
    expect(fc!.estimatedNetDamage).toBeGreaterThanOrEqual(m2.hp);
    if (fc!.badgeLabel) assertCleanPlayerCopy(fc!.badgeLabel, '1b badgeLabel');
  });

  it('1c (bench EOT corrode faint on promoted front -> second promotion on_enter kills boss): forecast matches live step()', () => {
    const m0 = makeCreature('seal_stele', 'ally_1c_m0', 'front', {
      element: 'earth',
      hp: 10,
      maxHp: 100,
      atk: 14,
      def: 10,
      spd: 6,
      skillIds: ['uni_stone_step'],
    });
    const m1 = makeCreature('corrode_moss', 'ally_1c_m1', 'back', {
      element: 'earth',
      hp: 2, // Promoted when fastStriker KOs m0; faints in active EOT corrode -> promotes m2
      maxHp: 100,
      atk: 14,
      def: 10,
      spd: 8,
      skillIds: ['uni_stone_step'],
      statuses: [{ id: 'corrode', stacks: 1, duration: 2 }],
    });
    const m2 = makeCreature('seal_stele', 'ally_1c_m2', 'back', {
      element: 'earth',
      hp: 2, // Promoted in active EOT; faints in bench EOT corrode -> promotes m3!
      maxHp: 100,
      atk: 14,
      def: 10,
      spd: 8,
      skillIds: ['uni_stone_step'],
      statuses: [{ id: 'corrode', stacks: 1, duration: 2 }],
    });
    const m3 = makeCreature('ember_candle', 'ally_1c_m3_bench', 'back', {
      element: 'water',
      hp: 15,
      maxHp: 100,
      atk: 20,
      def: 10,
      spd: 8,
      skillIds: ['ember_steam_surge', 'uni_stone_step'],
    });
    const boss = makeCreature('ember_kiln', 'boss_1c_kiln', 'front', {
      element: 'fire',
      hp: 10,
      maxHp: 140,
      shield: 0,
      atk: 14,
      def: 10,
      spd: 5,
      skillIds: ['uni_moss_dew'],
      statuses: [{ id: 'pending_echo', stacks: 35, duration: 1 }],
    });
    const fastStriker = makeCreature('corrode_moss', 'escort_1c_fast', 'back', {
      element: 'wood',
      hp: 80,
      maxHp: 80,
      shield: 0,
      atk: 30,
      def: 10,
      spd: 20,
      skillIds: ['corrode_spore'],
    });

    const state = makeLiveBossBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1, m2, m3],
      enemies: [boss, fastStriker],
      bossState: {
        archetypeId: 'f3_kiln',
        bossUid: boss.uid,
        phase: 2,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 0,
        summonCount: 1,
        charge: makeBossChargeFromSpec('f3_kiln', 2, 2),
      },
    });

    const after = step(state, { type: 'switch_active', memberIndex: 3 }, CONTENT_PACK);
    expect(after.phase).toBe('battle');
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'player' && ev.uid === m2.uid,
      ),
    ).toBe(true);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'counter_element',
      ),
    ).toBe(true);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid === boss.uid,
      ),
    ).toBe(true);
    expect(after.party.members[3]!.hp).toBe(m3.hp);

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const fc = vm.party[3]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc!.estimatedNetDamage).toBe(0);
    expect(fc!.lethalRisk).toBe(false);
  });

  it('1d (bossInterruptVulnProtected skips vulnerable decay on boss during enemy EOT): forecast matches live step() damage & survival', () => {
    const m0 = makeCreature('seal_stele', 'ally_1d_m0', 'front', {
      element: 'earth',
      hp: 10,
      maxHp: 100,
      atk: 14,
      def: 10,
      spd: 6,
      skillIds: ['uni_stone_step'],
    });
    const m1 = makeCreature('seal_stele', 'ally_1d_m1', 'back', {
      element: 'water',
      hp: 4,
      maxHp: 4, // 0% missing vitality -> ember_steam_surge deals exact 7 dmg (absorbed by boss's 7 shield -> 0 vitality dmg, preserves boss corrode_lime on_hit!)
      atk: 14,
      def: 10,
      spd: 8,
      skillIds: ['ember_steam_surge', 'uni_stone_step'],
    });
    const m2 = makeCreature('seal_stele', 'ally_1d_m2_bench', 'back', {
      element: 'fire',
      hp: 20, // Takes 7 back-row corrode_seep from Add1 (13 left), enters (+2 shield), deals 12 at vuln=2 (kills!) vs 11 at vuln=1 (survives & counters!)
      maxHp: 20,
      atk: 26,
      def: 10,
      spd: 8,
      skillIds: ['ember_steam_surge', 'uni_stone_step'],
    });
    const boss = makeCreature('ember_kiln', 'boss_1d_kiln', 'front', {
      element: 'fire',
      hp: 23, // After 11 backlash = 12; 1-hit ember_steam_surge deals 12 at vuln=2 (kills!) vs 11 at vuln=1 (survives & fires corrode_lime!)
      maxHp: 140,
      shield: 7,
      atk: 14,
      def: 10,
      spd: 5,
      skillIds: ['uni_moss_dew', 'corrode_lime'],
    });
    const add1 = makeCreature('corrode_moss', 'add_1d_1', 'back', {
      element: 'wood',
      hp: 80,
      maxHp: 80,
      atk: 24,
      def: 10,
      spd: 20,
      skillIds: ['corrode_spore', 'corrode_seep'],
    });
    const add2 = makeCreature('corrode_moss', 'add_1d_2', 'back', {
      element: 'water',
      hp: 80,
      maxHp: 80,
      atk: 40, // Deals 12 (10 net, m2 survives at 3!) without corrode_lime vs 15 (13 net, LETHAL!) with spurious corrode_lime
      def: 10,
      spd: 4,
      skillIds: ['uni_moss_dew', 'corrode_seep'],
    });

    const state = makeLiveBossBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1, m2],
      enemies: [boss, add1, add2],
      bossState: {
        archetypeId: 'f3_kiln',
        bossUid: boss.uid,
        phase: 2,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 0,
        summonCount: 2,
        charge: makeBossChargeFromSpec('f3_kiln', 2, 2),
      },
    });

    const after = step(state, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'counter_element',
      ),
    ).toBe(true);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid === boss.uid,
      ),
    ).toBe(true);
    expect(
      after.lastEvents.some(
        (ev) =>
          ev.type === 'status_applied' &&
          ev.targetUid === m2.uid &&
          ev.statusId === 'vulnerable',
      ),
    ).toBe(false);
    const actualHpAfter = after.party.members[2]!.hp;
    expect(actualHpAfter).toBeGreaterThan(0);
    const actualNetDamage = m2.hp - actualHpAfter;

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const fc = vm.party[2]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc!.estimatedNetDamage).toBe(actualNetDamage);
    expect(fc!.lethalRisk).toBe(false);
  });

  it('1e (non-first bossUid at enemies[1] mid-loop enemy EOT post-action parity): add0 on_turn_end promotion interrupts & kills boss before boss discharges pending_echo (both corrode=0 and corrode=1)', () => {
    const buildCase = (bossCorrode: number): RunState => {
      const m0 = makeCreature('seal_stele', 'ally_1e_m0', 'front', {
        element: 'earth',
        hp: 10,
        maxHp: 100,
        atk: 14,
        def: 10,
        spd: 6,
        skillIds: ['uni_stone_step'],
      });
      const m1 = makeCreature('corrode_moss', 'ally_1e_m1', 'back', {
        element: 'earth',
        hp: 4, // Survives into Enemy EOT; KO'd by add0's corrode_seep -> promotes m2!
        maxHp: 100,
        atk: 14,
        def: 10,
        spd: 8,
        skillIds: ['uni_stone_step'],
      });
      const m2 = makeCreature('ember_candle', 'ally_1e_m2_bench', 'back', {
        element: 'water',
        hp: 18,
        maxHp: 100,
        atk: 20,
        def: 10,
        spd: 8,
        skillIds: ['ember_steam_surge', 'uni_stone_step'],
      });
      const add0 = makeCreature('corrode_moss', 'add_1e_0', 'front', {
        element: 'wood',
        hp: 80,
        maxHp: 80,
        atk: 24,
        def: 10,
        spd: 20, // Faster than m0 -> KOs m0 -> promotes m1
        skillIds: ['uni_stone_step', 'corrode_seep'],
      });
      const boss = makeCreature('ember_kiln', 'boss_1e_kiln', 'back', {
        element: 'fire',
        hp: 14, // Survives m2 ember_steam_surge + 3 corrode -> killed by 11 backlash damage
        maxHp: 140,
        shield: 0,
        atk: 14,
        def: 10,
        spd: 5,
        skillIds: ['uni_moss_dew'],
        statuses: [
          { id: 'pending_echo', stacks: 35, duration: 1 },
          ...(bossCorrode > 0 ? [{ id: 'corrode', stacks: bossCorrode, duration: 2 }] : []),
        ],
      });
      return makeLiveBossBattle(baseBattle, {
        activeIndex: 0,
        members: [m0, m1, m2],
        enemies: [add0, boss],
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: boss.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 1,
          charge: makeBossChargeFromSpec('f3_kiln', 2, 2),
        },
      });
    };

    for (const bossCorrode of [1, 0]) {
      const state = buildCase(bossCorrode);
      const after = step(state, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
      expect(
        after.lastEvents.some(
          (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'counter_element',
        ),
        `bossCorrode=${bossCorrode}: charge interrupted`,
      ).toBe(true);
      expect(
        after.lastEvents.some(
          (ev) => ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid === 'boss_1e_kiln',
        ),
        `bossCorrode=${bossCorrode}: boss fainted before pending_echo`,
      ).toBe(true);
      expect(after.party.members[2]!.hp, `bossCorrode=${bossCorrode}: m2 survives`).toBeGreaterThan(
        0,
      );
      const actualNet = state.party.members[2]!.hp - after.party.members[2]!.hp;

      const fc = projectRunStateToViewModel(state, { content: CONTENT_PACK }).party[2]
        ?.switchForecast;
      expect(fc, `bossCorrode=${bossCorrode}: forecast defined`).toBeDefined();
      expect(fc!.estimatedNetDamage, `bossCorrode=${bossCorrode}: net dmg`).toBe(actualNet);
      expect(fc!.lethalRisk, `bossCorrode=${bossCorrode}: not lethal`).toBe(false);
    }
  });

  it('1f (enemy EOT escort corrode death triggers clear_adds interrupt before non-first boss discharges pending_echo): forecast matches live step()', () => {
    const idleCharge: SkillDef = {
      id: 'test_r15_2_idle_charge',
      name: '静息蓄势',
      description: '回复 1 点充能，不造成伤害也不施盾。',
      element: 'earth',
      trigger: 'active',
      target: 'self',
      effect: 'buff_atk',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'gain_charge', amount: 1 }],
    };
    const extContent = withExtraSkills([idleCharge]);
    const extBase = startRealBattle(
      15206,
      [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      extContent,
    );
    const m0 = makeCreature('seal_stele', 'ally_1f_m0', 'front', {
      element: 'earth',
      hp: 100,
      maxHp: 100,
      atk: 14,
      def: 10,
      spd: 20,
      skillIds: [idleCharge.id],
    });
    const m1 = makeCreature('ember_candle', 'ally_1f_m1_bench', 'back', {
      element: 'earth',
      hp: 20,
      maxHp: 100,
      atk: 14,
      def: 10,
      spd: 12,
      skillIds: [idleCharge.id],
    });
    const add0 = makeCreature('corrode_moss', 'add_1f_0', 'front', {
      element: 'wood',
      hp: 3, // Dies to 1-stack enemy corrode (dot = 3) at enemies[0] EOT -> triggers clear_adds immediately!
      maxHp: 60,
      shield: 0,
      atk: 10,
      def: 10,
      spd: 5,
      skillIds: [idleCharge.id],
      statuses: [{ id: 'corrode', stacks: 1, duration: 2 }],
    });
    const boss = makeCreature('corrode_fume', 'boss_1f_fume', 'back', {
      element: 'fire',
      hp: 16, // f3_fume P2 backlashDamageBp=1400 on maxHp=140 -> floor(140*1400/10000)=19 -> kills boss before pending_echo!
      maxHp: 140,
      shield: 0,
      atk: 12,
      def: 10,
      spd: 4,
      skillIds: [idleCharge.id],
      statuses: [{ id: 'pending_echo', stacks: 35, duration: 1 }],
    });

    const state = makeLiveBossBattle(extBase, {
      activeIndex: 0,
      members: [m0, m1],
      enemies: [add0, boss],
      bossState: {
        archetypeId: 'f3_fume',
        bossUid: boss.uid,
        phase: 2,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 0,
        summonCount: 1,
        charge: makeBossChargeFromSpec('f3_fume', 2, 2),
      },
      content: extContent,
    });

    const after = step(state, { type: 'switch_active', memberIndex: 1 }, extContent);
    expect(after.phase).toBe('explore');
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'clear_adds',
      ),
    ).toBe(true);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid === boss.uid,
      ),
    ).toBe(true);
    expect(
      after.lastEvents.some(
        (ev) =>
          ev.type === 'attack_resolved' &&
          ev.skillId === 'echo_discharge' &&
          ev.targetUid === m1.uid,
      ),
    ).toBe(false);

    const vm = projectRunStateToViewModel(state, { content: extContent });
    const fc = vm.party[1]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc!.estimatedNetDamage).toBe(0);
    expect(fc!.lethalRisk).toBe(false);
  });

  it('1g (negative control: unprotected boss vulnerable decays normally during enemy EOT when no charge interrupt occurs): forecast matches live step() lethal', () => {
    // Control A: Boss has vulnerable=2 (UNPROTECTED, charge=null) -> EOT decays 2->1 ->
    // m2 deals 11 (leaves boss at 1 -> fires corrode_lime -> add2 KOs m2!). Forecast MUST report lethalRisk=true!
    const buildControlA = (): RunState => {
      const m0 = makeCreature('seal_stele', 'ally_1gA_m0', 'front', {
        element: 'earth',
        hp: 10,
        maxHp: 100,
        atk: 14,
        def: 10,
        spd: 6,
        skillIds: ['uni_stone_step'],
      });
      const m1 = makeCreature('seal_stele', 'ally_1gA_m1', 'back', {
        element: 'earth',
        hp: 4,
        maxHp: 4,
        atk: 14,
        def: 10,
        spd: 8,
        skillIds: ['uni_stone_step'],
      });
      const m2 = makeCreature('seal_stele', 'ally_1gA_m2_bench', 'back', {
        element: 'fire',
        hp: 18, // Takes 18 net (LETHAL!) when boss survives at decayed vuln=1 & fires corrode_lime, vs 15 net if falsely protected!
        maxHp: 18,
        atk: 26,
        def: 10,
        spd: 8,
        skillIds: ['ember_steam_surge', 'uni_stone_step'],
      });
      const boss = makeCreature('ember_kiln', 'boss_1gA_kiln', 'front', {
        element: 'fire',
        hp: 12, // At decayed vuln=1: m2 deals 11 -> survives at 1 -> corrode_lime -> add2 KOs m2!
        maxHp: 140,
        shield: 0,
        atk: 14,
        def: 10,
        spd: 5,
        skillIds: ['uni_moss_dew', 'corrode_lime'],
        statuses: [{ id: 'vulnerable', stacks: 2, duration: 0 }],
      });
      const add1 = makeCreature('corrode_moss', 'add_1gA_1', 'back', {
        element: 'wood',
        hp: 80,
        maxHp: 80,
        atk: 24,
        def: 10,
        spd: 20,
        skillIds: ['corrode_spore', 'corrode_seep'],
      });
      const add2 = makeCreature('corrode_moss', 'add_1gA_2', 'back', {
        element: 'water',
        hp: 80,
        maxHp: 80,
        atk: 40,
        def: 10,
        spd: 4,
        skillIds: ['uni_moss_dew', 'corrode_seep'],
      });
      return makeLiveBossBattle(baseBattle, {
        activeIndex: 0,
        members: [m0, m1, m2],
        enemies: [boss, add1, add2],
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: boss.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 2,
          charge: null,
        },
      });
    };

    const stateA = buildControlA();
    const afterA = step(stateA, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    expect(afterA.party.members[2]!.hp).toBe(0);
    const fcA = projectRunStateToViewModel(stateA, { content: CONTENT_PACK }).party[2]
      ?.switchForecast;
    expect(fcA).toBeDefined();
    expect(fcA!.lethalRisk).toBe(true);
  });

  it('1h (cross-call phase-transition cleanseDebuffs preserves prior bossInterruptVulnProtected across cleanse & boss EOT decay): forecast matches live step()', () => {
    // Earlier in switch turn, m1 interrupts Phase-1 boss (+2 protected vuln); boss stays above Phase-2 threshold (40).
    // Later, active EOT pending_echo pushes boss to 40 -> Phase-2 cleanseDebuffs MUST preserve earlier +2 protected vuln
    // AND keep it through boss EOT decay!
    const customBossTap: SkillDef = {
      id: 'test_r15_2_on_enter_finisher',
      name: '入阵断炉',
      description: '入阵时对敌前排造成穿盾重击。',
      element: 'earth',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 37,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 37, pierceShield: true }],
    };
    const extContent = withExtraSkills([customBossTap]);
    const extBase = startRealBattle(
      15207,
      [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      extContent,
    );
    const bM0 = makeCreature('seal_stele', 'ally_1gB_m0', 'front', {
      element: 'earth',
      hp: 10,
      maxHp: 100,
      atk: 14,
      def: 10,
      spd: 6,
      skillIds: ['uni_stone_step'],
    });
    const bM1 = makeCreature('seal_stele', 'ally_1gB_m1', 'back', {
      element: 'water',
      hp: 4,
      maxHp: 4,
      atk: 14,
      def: 10,
      spd: 8,
      skillIds: ['ember_steam_surge', 'uni_stone_step'],
      // Discharges 10 pending_echo at player active EOT -> pushes boss from 42 -> 40 (Phase-2 cleanseDebuffs!)
      statuses: [{ id: 'pending_echo', stacks: 10, duration: 0 }],
    });
    const bM2 = makeCreature('seal_stele', 'ally_1gB_m2_bench', 'back', {
      element: 'fire',
      hp: 18,
      maxHp: 18,
      atk: 40, // Neutral power=37 vs P2 def=34 (10+24): 34 @ vuln=0, 38 @ vuln=1, 42 @ vuln=2 (>= 40 -> kills boss!)
      def: 10,
      spd: 8,
      skillIds: [customBossTap.id, 'uni_stone_step'],
    });
    // f3_kiln P1 (element='fire' for water counter_element, maxHp=80 -> threshold=40, backlash=6, backlashVuln=2)
    // Start boss at hp=48, shield=7 -> m1 water ember_steam_surge breaks exact 7 shield (0 vitality dmg -> no on_hit) ->
    // counter_element interrupt deals 6 backlash (48 -> 42, still > 40!) and applies +2 protected vulnerable!
    // Then player active EOT discharges m1's 10 pending_echo -> boss drops 42 -> 40 (Phase-2 cleanseDebuffs, +22 shield)!
    // Cross-call preserveVulnerableStacks MUST keep vulnerable=2 across cleanseDebuffs AND boss EOT decay!
    // Then add1 EOT corrode_seep KOs m1 -> promotes bM2 -> bM2 test_r15_2_on_enter_finisher deals 42 @ vuln=2 (kills 40-hp boss!)
    // vs 34 @ vuln=0 (cleanse wiped!) or 38 @ vuln=1 (EOT decayed!) -> boss survives & fires corrode_lime -> add2 KOs bM2!
    const bBossTuned = makeCreature('ember_kiln', 'boss_1gB_kiln', 'front', {
      element: 'fire',
      hp: 48,
      maxHp: 80,
      shield: 7,
      atk: 14,
      def: 10,
      spd: 5,
      skillIds: ['uni_moss_dew', 'corrode_lime'],
    });
    const bM2Tuned = bM2;
    const bAdd1 = makeCreature('corrode_moss', 'add_1gB_1', 'back', {
      element: 'wood',
      hp: 80,
      maxHp: 80,
      atk: 24,
      def: 10,
      spd: 20,
      skillIds: ['corrode_spore', 'corrode_seep'],
    });
    const bAdd2 = makeCreature('corrode_moss', 'add_1gB_2', 'back', {
      element: 'water',
      hp: 80,
      maxHp: 80,
      atk: 40,
      def: 10,
      spd: 4,
      skillIds: ['uni_moss_dew', 'corrode_seep'],
    });
    const stateB = makeLiveBossBattle(extBase, {
      activeIndex: 0,
      members: [bM0, bM1, bM2Tuned],
      enemies: [bBossTuned, bAdd1, bAdd2],
      bossState: {
        archetypeId: 'f3_kiln',
        bossUid: bBossTuned.uid,
        phase: 1,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 0,
        summonCount: 2,
        charge: makeBossChargeFromSpec('f3_kiln', 1, 2),
      },
      content: extContent,
    });

    const afterB = step(stateB, { type: 'switch_active', memberIndex: 2 }, extContent);
    expect(
      afterB.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'counter_element',
      ),
    ).toBe(true);
    expect(
      afterB.lastEvents.some((ev) => ev.type === 'boss_phase_changed' && ev.toPhase === 2),
    ).toBe(true);
    expect(
      afterB.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid === bBossTuned.uid,
      ),
    ).toBe(true);
    expect(afterB.party.members[2]!.hp).toBeGreaterThan(0);
    const actualNetB = bM2Tuned.hp - afterB.party.members[2]!.hp;

    const fcB = projectRunStateToViewModel(stateB, { content: extContent }).party[2]
      ?.switchForecast;
    expect(fcB).toBeDefined();
    expect(fcB!.estimatedNetDamage).toBe(actualNetB);
    expect(fcB!.lethalRisk).toBe(false);
  });

  it('1i (Commit 35 multi-promotion chain in simulateUnitSwitchIncoming): Ally A on_enter interrupts & kills boss while dying to boss on_hit counter -> bench Ally B survives at full vitality', () => {
    const bossCounterSkill: SkillDef = {
      id: 'test_r15_2_boss_on_hit_ko',
      name: '炽窑反灼',
      description: '受击扣血时对攻击者造成致命穿盾反击。',
      element: 'fire',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'damage',
      power: 45,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 45, pierceShield: true }],
    };
    const extContent = withExtraSkills([bossCounterSkill]);
    const extBase = startRealBattle(
      15208,
      [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      extContent,
    );

    const m0 = makeCreature('seal_stele', 'ally_1h_m0', 'front', {
      element: 'earth',
      hp: 10,
      maxHp: 100,
      atk: 14,
      def: 10,
      spd: 6,
      skillIds: ['uni_stone_step'],
    });
    const m1 = makeCreature('corrode_moss', 'ally_1h_m1', 'back', {
      element: 'earth',
      hp: 2, // Promoted by fastStriker, faints in active EOT corrode -> promotes m2 (Ally A)
      maxHp: 100,
      atk: 14,
      def: 10,
      spd: 8,
      skillIds: ['uni_stone_step'],
      statuses: [{ id: 'corrode', stacks: 1, duration: 2 }],
    });
    const m2AllyA = makeCreature('ember_candle', 'ally_1h_m2_allyA', 'back', {
      element: 'water',
      hp: 8, // 0% missing vitality -> ember_steam_surge deals ~7 dmg (boss 16 -> 9), then dies to boss on_hit counter!
      maxHp: 8,
      atk: 14,
      def: 10,
      spd: 8,
      skillIds: ['ember_steam_surge', 'uni_stone_step'],
    });
    const m3BenchB = makeCreature('ember_candle', 'ally_1h_m3_benchB', 'back', {
      element: 'water',
      hp: 12, // Promoted after m2 dies; per-iteration post-action already killed boss via 11 backlash so m3 must NOT eat counter or pending_echo!
      maxHp: 12,
      atk: 14,
      def: 10,
      spd: 8,
      skillIds: ['ember_steam_surge', 'uni_stone_step'],
    });
    const boss = makeCreature('ember_kiln', 'boss_1h_kiln', 'front', {
      element: 'fire',
      hp: 16,
      maxHp: 140,
      shield: 0,
      atk: 22,
      def: 10,
      spd: 5,
      skillIds: ['uni_moss_dew', bossCounterSkill.id],
      statuses: [{ id: 'pending_echo', stacks: 35, duration: 1 }],
    });
    const fastStriker = makeCreature('corrode_moss', 'escort_1h_fast', 'back', {
      element: 'wood',
      hp: 80,
      maxHp: 80,
      atk: 30,
      def: 10,
      spd: 20,
      skillIds: ['corrode_spore'],
    });

    const state = makeLiveBossBattle(extBase, {
      activeIndex: 0,
      members: [m0, m1, m2AllyA, m3BenchB],
      enemies: [boss, fastStriker],
      bossState: {
        archetypeId: 'f3_kiln',
        bossUid: boss.uid,
        phase: 2,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 0,
        summonCount: 1,
        charge: makeBossChargeFromSpec('f3_kiln', 2, 2),
      },
      content: extContent,
    });

    const after = step(state, { type: 'switch_active', memberIndex: 3 }, extContent);
    expect(after.phase).toBe('battle');
    expect(after.party.members[2]!.hp).toBe(0);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid === boss.uid,
      ),
    ).toBe(true);
    expect(after.party.members[3]!.hp).toBe(m3BenchB.hp);

    const vm = projectRunStateToViewModel(state, { content: extContent });
    const fc = vm.party[3]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc!.estimatedNetDamage).toBe(0);
    expect(fc!.lethalRisk).toBe(false);
  });

  it('1j (static redline audit): src/ui/liveAdapter.ts obeys all redlines and tracks bossInterruptVulnProtected in simulateUnitSwitchIncoming', () => {
    const adapterSrc = fs.readFileSync(
      path.resolve(WORKTREE_ROOT, 'src/ui/liveAdapter.ts'),
      'utf8',
    );
    expect(findForbiddenTerm(adapterSrc)).toBeNull();
    expect(adapterSrc).not.toMatch(SLANG_RE);
    expect(adapterSrc).not.toMatch(ENG_STAT_RE);
    expect(adapterSrc).not.toMatch(/\bMath\.random\b/);
    expect(adapterSrc).not.toMatch(/\bDate\.now\b/);
    expect(adapterSrc).not.toMatch(/from\s+['"]\.\.\/sim\/(?:battle|boss)\//);
    expect(adapterSrc).not.toMatch(/@ts-ignore|@ts-expect-error|eslint-disable/);
    expect(adapterSrc).toContain('bossInterruptVulnProtected');
  });
});
