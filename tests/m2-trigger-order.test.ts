import { describe, expect, it } from 'vitest';
import {
  createRun,
  stateHash,
  step,
  type BossBattleState,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type DungeonFloor,
  type Element,
  type Point,
  type RunState,
  type SpeciesDef,
} from '../src/sim/index';

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function makeSpecies(
  id: string,
  element: Element,
  clan: SpeciesDef['clan'],
  overrides: Partial<SpeciesDef> = {},
): SpeciesDef {
  return {
    id,
    name: id,
    title: id,
    description: id,
    clan,
    element,
    rarity: 'common',
    preferredRow: 'front',
    baseStats: { maxHp: 120, atk: 16, def: 10, spd: 12 },
    startingShield: 0,
    skillIds: ['ally_pass'],
    basePactBp: 2500,
    baseHostility: 30,
    bondCondition: { kind: 'min_weakness', value: 1 },
    visualSeed: 1,
    silhouetteId: 'candle',
    accentToken: 'amber',
    ...overrides,
  };
}

function findNextDirToward(floor: DungeonFloor, target: Point): Direction | null {
  const { width, height, tiles, playerPos } = floor;
  if (playerPos.x === target.x && playerPos.y === target.y) {
    return null;
  }
  const startIdx = playerPos.y * width + playerPos.x;
  const targetIdx = target.y * width + target.x;
  const total = width * height;
  const visited = new Uint8Array(total);
  const parent = new Int32Array(total).fill(-1);
  const queue: number[] = [startIdx];
  visited[startIdx] = 1;
  const deltas: readonly { readonly dx: number; readonly dy: number; readonly dir: Direction }[] = [
    { dx: 0, dy: -1, dir: 'up' },
    { dx: 1, dy: 0, dir: 'right' },
    { dx: 0, dy: 1, dir: 'down' },
    { dx: -1, dy: 0, dir: 'left' },
  ];
  let head = 0;
  let found = false;
  while (head < queue.length) {
    const curr = queue[head] ?? -1;
    head += 1;
    if (curr === targetIdx) {
      found = true;
      break;
    }
    const cx = curr % width;
    const cy = Math.floor(curr / width);
    for (const d of deltas) {
      const nx = cx + d.dx;
      const ny = cy + d.dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (visited[nIdx] === 1 || tiles[nIdx] === 'wall') continue;
      visited[nIdx] = 1;
      parent[nIdx] = curr;
      queue.push(nIdx);
    }
  }
  if (!found) {
    return null;
  }
  let stepIdx = targetIdx;
  while (parent[stepIdx] !== -1 && parent[stepIdx] !== startIdx) {
    stepIdx = parent[stepIdx] ?? startIdx;
  }
  const nx = stepIdx % width;
  const ny = Math.floor(stepIdx / width);
  const dx = nx - playerPos.x;
  const dy = ny - playerPos.y;
  if (dx === 0 && dy === -1) return 'up';
  if (dx === 1 && dy === 0) return 'right';
  if (dx === 0 && dy === 1) return 'down';
  if (dx === -1 && dy === 0) return 'left';
  return null;
}

function enterFirstBattle(initial: RunState, content: ContentPack): RunState {
  let state = initial;
  const target = state.dungeon.encounters.find((e) => !e.resolved);
  if (target === undefined) {
    throw new Error('No unresolved encounter found in test floor');
  }
  for (let i = 0; i < 400 && state.phase === 'explore'; i += 1) {
    const dir = findNextDirToward(state.dungeon, target.pos);
    if (dir === null) {
      break;
    }
    state = step(state, { type: 'move', dir }, content);
  }
  if (state.phase !== 'battle' || state.battle === null) {
    throw new Error(`Failed to enter battle (phase=${state.phase})`);
  }
  return state;
}

function attachBossUltReadyState(
  battleState: RunState,
  opts: {
    readonly targetRow: 'front' | 'back' | 'all';
    readonly basePower: number;
    readonly bossHp?: number;
    readonly bossShield?: number;
    readonly bossSkillIds?: readonly string[];
    readonly partyOverrides?: readonly Partial<CreatureInstance>[];
    readonly activeIndex?: number;
  },
): RunState {
  const battle = battleState.battle;
  if (battle === null) {
    throw new Error('Expected active battle state');
  }
  const leadBoss = battle.enemies[0];
  if (leadBoss === undefined) {
    throw new Error('Expected at least 1 enemy');
  }
  const bossHp = opts.bossHp ?? 500;
  const updatedBoss: CreatureInstance = {
    ...leadBoss,
    hp: bossHp,
    maxHp: Math.max(leadBoss.maxHp, bossHp),
    shield: opts.bossShield ?? 0,
    charge: 0,
    weakness: 0,
    statuses: [],
    ...(opts.bossSkillIds !== undefined ? { skillIds: [...opts.bossSkillIds] } : {}),
  };
  const bossState: BossBattleState = {
    archetypeId: 'f3_abyss',
    bossUid: updatedBoss.uid,
    phase: 2,
    maxPhases: 2,
    phaseThresholdsBp: [5000],
    turnsSinceCharge: 0,
    summonCount: 0,
    charge: {
      ultimateId: 'abyss_deluge',
      element: 'water',
      targetRow: opts.targetRow,
      basePower: opts.basePower,
      pierceShield: false,
      remainingTurns: 1,
      totalTurns: 2,
      interruptKinds: ['shield_break'],
      backlashDamageBp: 800,
      backlashWeakness: 2,
      backlashVulnerable: 1,
    },
  };
  const activeIdx = opts.activeIndex ?? battleState.party.activeIndex;
  const nextMembers = battleState.party.members.map((member, idx) => {
    const patch = opts.partyOverrides?.[idx];
    return {
      ...member,
      row: idx === activeIdx ? ('front' as const) : ('back' as const),
      weakness: 0,
      statuses: [],
      ...(patch ?? {}),
    };
  });
  return deepFreeze({
    ...battleState,
    party: {
      ...battleState.party,
      activeIndex: activeIdx,
      members: nextMembers,
    },
    battle: {
      ...battle,
      isBoss: true,
      enemies: [updatedBoss],
      bossState,
    },
  });
}

function buildM2APack(): ContentPack {
  return {
    version: 1,
    species: [
      makeSpecies('ally_chain_front', 'earth', 'seal', {
        baseStats: { maxHp: 200, atk: 24, def: 10, spd: 12 },
        skillIds: ['ally_pass', 'ally_hit_breaker', 'ally_break_depth3'],
      }),
      makeSpecies('ally_hit_front', 'earth', 'seal', {
        baseStats: { maxHp: 200, atk: 24, def: 10, spd: 12 },
        skillIds: ['ally_pass', 'ally0_hit_counter'],
      }),
      makeSpecies('ally_hit_bench', 'wood', 'echo', {
        baseStats: { maxHp: 200, atk: 24, def: 10, spd: 10 },
        skillIds: ['ally_pass', 'ally1_hit_depth3'],
      }),
      makeSpecies('ally_fragile', 'wood', 'echo', {
        baseStats: { maxHp: 120, atk: 14, def: 8, spd: 10 },
        skillIds: ['ally_pass'],
      }),
      makeSpecies('ally_replacement', 'earth', 'seal', {
        baseStats: { maxHp: 200, atk: 14, def: 10, spd: 10 },
        skillIds: ['ally_pass'],
      }),
      makeSpecies('ally_replacement_enter_shield', 'earth', 'seal', {
        baseStats: { maxHp: 200, atk: 14, def: 10, spd: 10 },
        skillIds: ['ally_pass', 'bench_enter_shield'],
      }),
      makeSpecies('boss_m2a', 'water', 'corrode', {
        baseStats: { maxHp: 500, atk: 26, def: 10, spd: 18 },
        skillIds: ['boss_pass'],
      }),
    ],
    skills: [
      {
        id: 'ally_pass',
        name: 'Pass',
        description: 'Gain 1 charge without touching boss or adding shield',
        element: 'earth',
        trigger: 'active',
        target: 'self',
        effect: 'shield',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'gain_charge', amount: 1 }],
      },
      {
        id: 'boss_pass',
        name: 'Boss Pass',
        description: 'No-op boss active skill',
        element: 'water',
        trigger: 'active',
        target: 'self',
        effect: 'shield',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'gain_charge', amount: 1 }],
      },
      {
        id: 'boss_break_strike',
        name: 'Boss Break Strike',
        description: 'on_break: hits active ally (Hop 1)',
        element: 'water',
        trigger: 'on_break',
        target: 'enemy_active',
        effect: 'damage',
        power: 100,
        basePower: 14,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 14 }],
      },
      {
        id: 'ally_hit_breaker',
        name: 'Ally Hit Breaker',
        description: 'on_hit: damages and breaks boss shield (Hop 2)',
        element: 'earth',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'damage',
        power: 100,
        basePower: 16,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 16 }],
      },
      {
        id: 'ally_break_depth3',
        name: 'Ally Break Depth3',
        description: 'on_break: MUST be blocked at depth 3 > MAX_PASSIVE_DEPTH=2',
        element: 'earth',
        trigger: 'on_break',
        target: 'enemy_active',
        effect: 'damage',
        power: 100,
        basePower: 12,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 12 }],
      },
      {
        id: 'boss_hit_depth3',
        name: 'Boss Hit Depth3',
        description: 'on_hit: MUST be blocked at depth 3 > MAX_PASSIVE_DEPTH=2',
        element: 'water',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'damage',
        power: 100,
        basePower: 12,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 12 }],
      },
      {
        id: 'ally0_hit_counter',
        name: 'Ally0 Hit Counter',
        description: 'on_hit: counters boss HP (Hop 1)',
        element: 'earth',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'damage',
        power: 100,
        basePower: 14,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 14 }],
      },
      {
        id: 'boss_hit_backline',
        name: 'Boss Hit Backline',
        description: 'on_hit: AoE counter strikes full party including backline ally (Hop 2)',
        element: 'water',
        trigger: 'on_hit',
        target: 'enemy_all',
        effect: 'damage',
        power: 100,
        basePower: 14,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 14 }],
      },
      {
        id: 'ally1_hit_depth3',
        name: 'Ally1 Hit Depth3',
        description: 'on_hit: MUST be blocked at depth 3 > MAX_PASSIVE_DEPTH=2',
        element: 'wood',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'damage',
        power: 100,
        basePower: 12,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 12 }],
      },
      {
        id: 'boss_break_followup',
        name: 'Boss Break Followup',
        description: 'on_break: strikes broken target, applies 1 vulnerable, gains 1 charge',
        element: 'water',
        trigger: 'on_break',
        target: 'enemy_active',
        effect: 'damage',
        power: 100,
        basePower: 10,
        chargeGain: 1,
        cost: { type: 'none', amount: 0 },
        effects: [
          { kind: 'damage', power: 10 },
          { kind: 'apply_status', statusId: 'vulnerable', stacks: 1, target: 'target' },
        ],
      },
      {
        id: 'bench_enter_shield',
        name: 'Bench Enter Shield',
        description: 'on_enter: grants 30 shield to promoted replacement',
        element: 'earth',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 30,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 30 }],
      },
    ],
    affixes: [],
    relics: [],
    encounters: [
      {
        floorMin: 1,
        floorMax: 5,
        speciesId: 'boss_m2a',
        weight: 10,
        tier: 'common',
        enemySlots: [{ speciesId: 'boss_m2a', row: 'front', levelScaleBp: 10000 }],
      },
    ],
  };
}

describe('M2-A (P1-5): Boss ultimate passive depth cap and effectiveUltBroken deduplication', () => {
  it('Scenario A1: enforces MAX_PASSIVE_DEPTH = 2 on boss ultimate on_break -> on_hit -> depth-3 chain (no depth: 0 bypass)', () => {
    const pack = buildM2APack();
    const run = createRun(202601, {
      starterParty: [{ speciesId: 'ally_chain_front' }],
      content: pack,
    });
    const battle0 = enterFirstBattle(run, pack);
    const setup = attachBossUltReadyState(battle0, {
      targetRow: 'front',
      basePower: 20,
      bossHp: 500,
      bossShield: 4,
      bossSkillIds: ['boss_pass', 'boss_break_strike', 'boss_hit_depth3'],
      partyOverrides: [{ hp: 200, maxHp: 200, shield: 4 }],
    });

    const after = step(setup, { type: 'use_skill', skillIndex: 0 }, pack);
    const ultEv = after.lastEvents.find((ev) => ev.type === 'boss_ultimate_unleashed');
    expect(ultEv).toBeDefined();

    // Hop 1 (depth 1): boss on_break triggers after ultimate breaks ally's 4 shield
    const hop1Events = after.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === 'boss_break_strike',
    );
    expect(hop1Events).toHaveLength(1);

    // Hop 2 (depth 2): ally on_hit triggers from boss_break_strike and breaks boss's 4 shield
    const bossUid = setup.battle!.enemies[0]!.uid;
    const hop2Events = after.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === 'ally_hit_breaker',
    );
    expect(hop2Events).toHaveLength(1);
    expect(
      after.lastEvents.some((ev) => ev.type === 'shield_broken' && ev.targetUid === bossUid),
    ).toBe(true);

    // Hop 3 (depth 3 > MAX_PASSIVE_DEPTH = 2): MUST NOT fire either ally on_break or boss on_hit!
    const hop3AllyBreak = after.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === 'ally_break_depth3',
    );
    const hop3BossHit = after.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === 'boss_hit_depth3',
    );
    expect(hop3AllyBreak).toHaveLength(0);
    expect(hop3BossHit).toHaveLength(0);
  });

  it('Scenario A2: enforces MAX_PASSIVE_DEPTH = 2 on pure on_hit chain triggered by boss ultimate (ally0 -> boss -> bench ally1)', () => {
    const pack = buildM2APack();
    const run = createRun(202602, {
      starterParty: [{ speciesId: 'ally_hit_front' }, { speciesId: 'ally_hit_bench' }],
      content: pack,
    });
    const battle0 = enterFirstBattle(run, pack);
    const setup = attachBossUltReadyState(battle0, {
      targetRow: 'front',
      basePower: 20,
      bossHp: 500,
      bossShield: 0,
      bossSkillIds: ['boss_pass', 'boss_hit_backline'],
      partyOverrides: [
        { hp: 200, maxHp: 200, shield: 0 },
        { hp: 200, maxHp: 200, shield: 0 },
      ],
    });

    const after = step(setup, { type: 'use_skill', skillIndex: 0 }, pack);
    expect(after.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(true);

    // Hop 1 (depth 1): ally0 counters boss HP
    expect(
      after.lastEvents.filter((ev) => ev.type === 'attack_resolved' && ev.skillId === 'ally0_hit_counter'),
    ).toHaveLength(1);
    // Hop 2 (depth 2): boss AoE counter damages both ally0 and backline ally1
    const benchAlly1 = after.party.members[1]!;
    expect(
      after.lastEvents.filter(
        (ev) =>
          ev.type === 'attack_resolved' &&
          ev.skillId === 'boss_hit_backline' &&
          ev.targetUid === benchAlly1.uid,
      ),
    ).toHaveLength(1);
    // Hop 3 (depth 3 > MAX_PASSIVE_DEPTH = 2): bench ally1 on_hit MUST be blocked!
    expect(
      after.lastEvents.filter((ev) => ev.type === 'attack_resolved' && ev.skillId === 'ally1_hit_depth3'),
    ).toHaveLength(0);
  });

  it('Scenario B1: deduplicates effectiveUltBroken when AoE boss ultimate breaks both fainted active ally and promoted replacement', () => {
    const pack = buildM2APack();
    const run = createRun(202603, {
      starterParty: [{ speciesId: 'ally_fragile' }, { speciesId: 'ally_replacement' }],
      content: pack,
    });
    const battle0 = enterFirstBattle(run, pack);
    const setup = attachBossUltReadyState(battle0, {
      targetRow: 'all',
      basePower: 25,
      bossHp: 500,
      bossShield: 0,
      bossSkillIds: ['boss_pass', 'boss_break_followup'],
      partyOverrides: [
        { hp: 5, maxHp: 120, shield: 4 },
        { hp: 200, maxHp: 200, shield: 4 },
      ],
    });

    const after = step(setup, { type: 'use_skill', skillIndex: 0 }, pack);
    const replacement = after.party.members[1]!;
    expect(after.party.activeIndex).toBe(1);
    expect(after.party.members[0]?.hp).toBe(0);
    expect(replacement.hp).toBeGreaterThan(0);

    const switchIdx = after.lastEvents.findIndex(
      (ev) => ev.type === 'active_switched' && ev.fromIndex === 0 && ev.toIndex === 1,
    );
    const onBreakEvents = after.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === 'boss_break_followup',
    );
    const firstOnBreakIdx = after.lastEvents.findIndex(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === 'boss_break_followup',
    );

    expect(switchIdx).toBeGreaterThanOrEqual(0);
    expect(firstOnBreakIdx).toBeGreaterThan(switchIdx);
    // Must trigger ONCE for the replacement uid (never twice due to [0, 1] -> [1, 1]!)
    expect(onBreakEvents).toHaveLength(1);
    if (onBreakEvents[0]?.type === 'attack_resolved') {
      expect(onBreakEvents[0].targetUid).toBe(replacement.uid);
    }
    const vulnApplied = after.lastEvents.filter(
      (ev) =>
        ev.type === 'status_applied' &&
        ev.targetUid === replacement.uid &&
        ev.statusId === 'vulnerable',
    );
    expect(vulnApplied).toHaveLength(1);
    expect(after.battle?.enemies[0]?.charge).toBe(1);

    // Strict determinism check
    const replay = step(setup, { type: 'use_skill', skillIndex: 0 }, pack);
    expect(stateHash(replay)).toBe(stateHash(after));
    expect(replay.lastEvents).toEqual(after.lastEvents);
  });

  it('Scenario B2: deduplicates effectiveUltBroken when multiple broken targets collapse onto one living target (double-faint or bench-faint)', () => {
    const pack = buildM2APack();

    // B2a: 3-ally party where active slot 0 AND bench slot 1 both break & faint, while slot 2 breaks & promotes
    const run3 = createRun(202604, {
      starterParty: [
        { speciesId: 'ally_fragile' },
        { speciesId: 'ally_fragile' },
        { speciesId: 'ally_replacement' },
      ],
      content: pack,
    });
    const battle3 = enterFirstBattle(run3, pack);
    const setupDoubleFaint = attachBossUltReadyState(battle3, {
      targetRow: 'all',
      basePower: 30,
      bossHp: 500,
      bossShield: 0,
      bossSkillIds: ['boss_pass', 'boss_break_followup'],
      partyOverrides: [
        { hp: 5, maxHp: 120, shield: 4 },
        { hp: 5, maxHp: 120, shield: 4 },
        { hp: 200, maxHp: 200, shield: 4 },
      ],
    });
    const afterDoubleFaint = step(setupDoubleFaint, { type: 'use_skill', skillIndex: 0 }, pack);
    const survivor2 = afterDoubleFaint.party.members[2]!;
    expect(afterDoubleFaint.party.activeIndex).toBe(2);
    expect(afterDoubleFaint.party.members[0]?.hp).toBe(0);
    expect(afterDoubleFaint.party.members[1]?.hp).toBe(0);
    const doubleFaintBreaks = afterDoubleFaint.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === 'boss_break_followup',
    );
    expect(doubleFaintBreaks).toHaveLength(1);
    if (doubleFaintBreaks[0]?.type === 'attack_resolved') {
      expect(doubleFaintBreaks[0].targetUid).toBe(survivor2.uid);
    }
    const doubleFaintVuln = afterDoubleFaint.lastEvents.filter(
      (ev) =>
        ev.type === 'status_applied' &&
        ev.targetUid === survivor2.uid &&
        ev.statusId === 'vulnerable',
    );
    expect(doubleFaintVuln).toHaveLength(1);
    expect(afterDoubleFaint.battle?.enemies[0]?.charge).toBe(1);

    // B2b: 2-ally party where active slot 0 survives (broken) and bench slot 1 breaks & faints (activeFainted = false)
    const run2 = createRun(202605, {
      starterParty: [{ speciesId: 'ally_replacement' }, { speciesId: 'ally_fragile' }],
      content: pack,
    });
    const battle2 = enterFirstBattle(run2, pack);
    const setupBenchFaint = attachBossUltReadyState(battle2, {
      targetRow: 'all',
      basePower: 30,
      bossHp: 500,
      bossShield: 0,
      bossSkillIds: ['boss_pass', 'boss_break_followup'],
      partyOverrides: [
        { hp: 200, maxHp: 200, shield: 4 },
        { hp: 5, maxHp: 120, shield: 4 },
      ],
    });
    const afterBenchFaint = step(setupBenchFaint, { type: 'use_skill', skillIndex: 0 }, pack);
    const active0 = afterBenchFaint.party.members[0]!;
    expect(afterBenchFaint.party.activeIndex).toBe(0);
    expect(afterBenchFaint.party.members[1]?.hp).toBe(0);
    const benchFaintBreaks = afterBenchFaint.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === 'boss_break_followup',
    );
    expect(benchFaintBreaks).toHaveLength(1);
    if (benchFaintBreaks[0]?.type === 'attack_resolved') {
      expect(benchFaintBreaks[0].targetUid).toBe(active0.uid);
    }
    const benchFaintVuln = afterBenchFaint.lastEvents.filter(
      (ev) =>
        ev.type === 'status_applied' &&
        ev.targetUid === active0.uid &&
        ev.statusId === 'vulnerable',
    );
    expect(benchFaintVuln).toHaveLength(1);
    expect(afterBenchFaint.battle?.enemies[0]?.charge).toBe(1);
  });

  it('Scenario B3: preserves distinct living broken targets and replacement on_enter shield order before single on_break', () => {
    const pack = buildM2APack();

    // B3a: Slot 0 breaks+faints -> Slot 1 (no shield) promotes; Slot 2 (bench) breaks+survives -> 2 distinct targets (slot 1 & slot 2)
    const runDistinct = createRun(202606, {
      starterParty: [
        { speciesId: 'ally_fragile' },
        { speciesId: 'ally_replacement' },
        { speciesId: 'ally_replacement' },
      ],
      content: pack,
    });
    const battleDistinct = enterFirstBattle(runDistinct, pack);
    const setupDistinct = attachBossUltReadyState(battleDistinct, {
      targetRow: 'all',
      basePower: 25,
      bossHp: 500,
      bossShield: 0,
      bossSkillIds: ['boss_pass', 'boss_break_followup'],
      partyOverrides: [
        { hp: 5, maxHp: 120, shield: 4 },
        { hp: 200, maxHp: 200, shield: 0 },
        { hp: 200, maxHp: 200, shield: 4 },
      ],
    });
    const afterDistinct = step(setupDistinct, { type: 'use_skill', skillIndex: 0 }, pack);
    expect(afterDistinct.party.activeIndex).toBe(1);
    const distinctBreaks = afterDistinct.lastEvents.filter(
      (ev): ev is Extract<typeof ev, { readonly type: 'attack_resolved' }> =>
        ev.type === 'attack_resolved' && ev.skillId === 'boss_break_followup',
    );
    expect(distinctBreaks.map((ev) => ev.targetUid)).toEqual([
      afterDistinct.party.members[1]!.uid,
      afterDistinct.party.members[2]!.uid,
    ]);

    // B3b: Slot 0 breaks+faints, Slot 1 promotes with on_enter +30 shield BEFORE single boss on_break strikes Slot 1
    const runEnterShield = createRun(202607, {
      starterParty: [
        { speciesId: 'ally_fragile' },
        { speciesId: 'ally_replacement_enter_shield' },
      ],
      content: pack,
    });
    const battleEnterShield = enterFirstBattle(runEnterShield, pack);
    const setupEnterShield = attachBossUltReadyState(battleEnterShield, {
      targetRow: 'all',
      basePower: 25,
      bossHp: 500,
      bossShield: 0,
      bossSkillIds: ['boss_pass', 'boss_break_followup'],
      partyOverrides: [
        { hp: 5, maxHp: 120, shield: 4 },
        { hp: 200, maxHp: 200, shield: 0 },
      ],
    });
    const afterEnterShield = step(setupEnterShield, { type: 'use_skill', skillIndex: 0 }, pack);
    const switchIdx = afterEnterShield.lastEvents.findIndex((ev) => ev.type === 'active_switched');
    const breakIdx = afterEnterShield.lastEvents.findIndex(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === 'boss_break_followup',
    );
    expect(switchIdx).toBeGreaterThanOrEqual(0);
    expect(breakIdx).toBeGreaterThan(switchIdx);
    const breakEv = afterEnterShield.lastEvents[breakIdx];
    expect(breakEv?.type).toBe('attack_resolved');
    if (breakEv?.type === 'attack_resolved') {
      expect(breakEv.targetUid).toBe(afterEnterShield.party.members[1]!.uid);
      expect(breakEv.blockedByShield).toBeGreaterThan(0);
    }
  });

  it('Scenario B4 [Audit b7a7ab7f P1-1]: deduplicates enemy legacy & structured AoE shield breaks across front promotion and dead backrow fallback', () => {
    const basePack = buildM2APack();
    const pack: ContentPack = {
      ...basePack,
      skills: [
        ...basePack.skills,
        {
          id: 'enemy_legacy_aoe',
          name: 'Enemy Legacy AoE',
          description: 'Legacy enemy_all damage skill without structured effects',
          element: 'water',
          trigger: 'active',
          target: 'enemy_all',
          effect: 'damage',
          power: 250,
          cost: { type: 'none', amount: 0 },
        },
        {
          id: 'enemy_struct_aoe',
          name: 'Enemy Structured AoE',
          description: 'Structured enemy_all damage skill',
          element: 'water',
          trigger: 'active',
          target: 'enemy_all',
          effect: 'damage',
          power: 250,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 28 }],
        },
      ],
    };

    const runScenario = (
      seed: number,
      aoeSkillId: string,
      partyOverrides: readonly [Partial<CreatureInstance>, Partial<CreatureInstance>],
    ): { readonly after: RunState; readonly breakFollowups: number } => {
      const run = createRun(seed, {
        starterParty: [{ speciesId: 'ally_fragile' }, { speciesId: 'ally_replacement' }],
        content: pack,
      });
      const b0 = enterFirstBattle(run, pack);
      const lead = b0.battle!.enemies[0]!;
      const setup: RunState = {
        ...b0,
        party: {
          ...b0.party,
          activeIndex: 0,
          members: [
            { ...b0.party.members[0]!, row: 'front', spd: 5, ...partyOverrides[0] },
            { ...b0.party.members[1]!, row: 'back', spd: 5, ...partyOverrides[1] },
          ],
        },
        battle: {
          ...b0.battle!,
          isBoss: false,
          bossState: undefined,
          enemies: [
            {
              ...lead,
              hp: 500,
              maxHp: 500,
              shield: 0,
              atk: 30,
              spd: 25,
              skillIds: [aoeSkillId, 'boss_break_followup'],
            },
          ],
        },
      };
      const after = step(setup, { type: 'use_skill', skillIndex: 0 }, pack);
      const breakFollowups = after.lastEvents.filter(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === 'boss_break_followup',
      ).length;
      return { after, breakFollowups };
    };

    // Path A (Legacy AoE): slot 0 breaks+faints -> promotes slot 1 (which also broke) => single on_break on slot 1
    const legacyPathA = runScenario(202611, 'enemy_legacy_aoe', [
      { hp: 5, maxHp: 120, shield: 4 },
      { hp: 200, maxHp: 200, shield: 4 },
    ]);
    expect(legacyPathA.after.party.activeIndex).toBe(1);
    expect(legacyPathA.breakFollowups).toBe(1);

    // Path B (Legacy AoE): slot 0 breaks+survives, slot 1 breaks+faints (activeFainted=false) => single on_break on slot 0
    const legacyPathB = runScenario(202612, 'enemy_legacy_aoe', [
      { hp: 200, maxHp: 200, shield: 4 },
      { hp: 4, maxHp: 120, shield: 4 },
    ]);
    expect(legacyPathB.after.party.activeIndex).toBe(0);
    expect(legacyPathB.breakFollowups).toBe(1);

    // Path B (Structured AoE): slot 0 breaks+survives, slot 1 breaks+faints (activeFainted=false) => single on_break on slot 0
    const structPathB = runScenario(202613, 'enemy_struct_aoe', [
      { hp: 200, maxHp: 200, shield: 4 },
      { hp: 4, maxHp: 120, shield: 4 },
    ]);
    expect(structPathB.after.party.activeIndex).toBe(0);
    expect(structPathB.breakFollowups).toBe(1);

    // Path A (Structured AoE): slot 0 breaks+faints -> AoE finishes hitting slot 1 (breaking slot 1's shield) -> promotes slot 1 => single deduped on_break on slot 1
    const structPathA = runScenario(202614, 'enemy_struct_aoe', [
      { hp: 5, maxHp: 120, shield: 4 },
      { hp: 200, maxHp: 200, shield: 4 },
    ]);
    expect(structPathA.after.party.activeIndex).toBe(1);
    expect(structPathA.after.party.members[1]?.shield).toBe(0);
    const hit2Idx = structPathA.after.lastEvents.findIndex(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.skillId === 'enemy_struct_aoe' &&
        ev.targetUid === structPathA.after.party.members[1]!.uid,
    );
    const switchIdx = structPathA.after.lastEvents.findIndex((ev) => ev.type === 'active_switched');
    expect(switchIdx).toBeGreaterThan(hit2Idx);
    expect(structPathA.breakFollowups).toBe(1);
  });
});
