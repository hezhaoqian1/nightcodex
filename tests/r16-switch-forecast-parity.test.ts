import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { buildEnemyIntents } from '../src/sim/battle/combat';
import { computeRelicCombatProfile } from '../src/sim/battle/relics';
import {
  createRun,
  stateHash,
  step,
  type CreatureInstance,
  type Direction,
  type RelicInstance,
  type RunState,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function startRealBattle(
  seed: number,
  starterParty: readonly { readonly speciesId: string }[],
): RunState {
  let state = createRun(seed, { starterParty, content: CONTENT_PACK, maxFloors: 5 });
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
    state = step(state, { type: 'move', dir: chosenDir }, CONTENT_PACK);
  }
  if (state.phase !== 'battle' || state.battle === null) {
    throw new Error('Failed to enter battle');
  }
  return state;
}

function makeLiveBattle(
  base: RunState,
  opts: {
    readonly activeIndex: number;
    readonly members: readonly CreatureInstance[];
    readonly enemies: readonly CreatureInstance[];
    readonly relics?: readonly RelicInstance[];
    readonly turn?: number;
    readonly skillCooldowns?: Readonly<Record<string, number>>;
  },
): RunState {
  const turn = opts.turn ?? 1;
  const skillCooldowns = opts.skillCooldowns ?? {};
  const activePlayer = opts.members[opts.activeIndex];
  const livingPartyCount = opts.members.filter((m) => m.hp > 0).length;
  const enemyIntents = buildEnemyIntents(
    opts.enemies,
    activePlayer,
    turn,
    CONTENT_PACK,
    skillCooldowns,
    livingPartyCount,
    opts.members,
  );
  return {
    ...base,
    relics: opts.relics ?? [],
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
      skillCooldowns: { ...skillCooldowns },
      triggeredOnceKeys: [],
      pactTargetUid: opts.enemies.find((e) => e.hp > 0)?.uid ?? null,
    },
  };
}

function makeAlly(
  template: CreatureInstance,
  overrides: Partial<CreatureInstance>,
): CreatureInstance {
  return {
    ...template,
    element: 'earth',
    clan: 'seal',
    row: 'front',
    hp: 100,
    maxHp: 100,
    shield: 0,
    atk: 14,
    def: 10,
    spd: 16,
    charge: 1,
    maxCharge: 4,
    weakness: 0,
    skillIds: ['uni_stone_step'],
    affixes: [],
    statuses: [],
    ...overrides,
  };
}

function makeEnemy(
  template: CreatureInstance,
  overrides: Partial<CreatureInstance>,
): CreatureInstance {
  return {
    ...template,
    element: 'earth',
    clan: 'seal',
    row: 'front',
    hp: 80,
    maxHp: 80,
    shield: 0,
    atk: 16,
    def: 10,
    spd: 8,
    charge: 1,
    maxCharge: 4,
    weakness: 0,
    skillIds: ['uni_stone_step'],
    affixes: [],
    statuses: [],
    powerScaleBp: 10000,
    ...overrides,
  };
}

const baseBattle = startRealBattle(42, [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
]);

// =============================================================================
// R16 Bug 1.1 [P1]: Slower enemy honors turn-start telegraphed intent after switch_active
// =============================================================================

describe('R16 1.1 [P1]: slower enemy honors turn-start telegraphed intent after switch_active', () => {
  it('1.1a: slower enemy keeps telegraphed uni_stone_step instead of switching to corrode_rend strip_shield against shielded bench ally', () => {
    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_11_active',
      row: 'front',
      hp: 80,
      maxHp: 80,
      shield: 0,
      def: 10,
      spd: 16,
    });
    const m1 = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_11_bench',
      row: 'back',
      hp: 10,
      maxHp: 80,
      shield: 20, // Fully blocks uni_stone_step (~16 dmg), would be stripped & KO'd if enemy pivoted to corrode_rend!
      def: 10,
      spd: 10,
    });
    const foe = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_11_lock',
      element: 'earth',
      atk: 14,
      def: 10,
      spd: 8,
      skillIds: ['uni_stone_step', 'corrode_rend'],
    });

    const state = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1],
      enemies: [foe],
    });

    // At turn start against unshielded m0, enemy telegraphs uni_stone_step (not corrode_rend).
    expect(state.battle!.enemyIntents[0]?.skillId).toBe('uni_stone_step');

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const fc = vm.party[1]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc!.estimatedNetDamage).toBe(0);
    expect(fc!.lethalRisk).toBe(false);

    // Live step() MUST honor telegraphed uni_stone_step (NOT pivot to corrode_rend strip_shield + KO)!
    const after = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === foe.uid && ev.skillId === 'uni_stone_step',
      ),
    ).toBe(true);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === foe.uid && ev.skillId === 'corrode_rend',
      ),
    ).toBe(false);
    expect(after.party.members[1]!.hp).toBe(10);
  });

  it('1.1b: slower enemy cleanly falls back to selectEnemySkill when telegraphed stacks-cost skill becomes illegal on switched-in ally', () => {
    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_11b_active',
      row: 'front',
      hp: 80,
      maxHp: 80,
      spd: 16,
      statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
    });
    const m1 = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_11b_bench',
      row: 'back',
      hp: 80,
      maxHp: 80,
      spd: 10,
      statuses: [], // 0 corrode -> corrode_bloom (cost: 2 target corrode) is ILLEGAL!
    });
    const foe = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_11b_fallback',
      element: 'wood',
      clan: 'corrode',
      spd: 8,
      skillIds: ['corrode_bloom', 'uni_stone_step'],
    });

    const state = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1],
      enemies: [foe],
    });
    expect(state.battle!.enemyIntents[0]?.skillId).toBe('corrode_bloom');

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const after = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === foe.uid && ev.skillId === 'uni_stone_step',
      ),
    ).toBe(true);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === foe.uid && ev.skillId === 'corrode_bloom',
      ),
    ).toBe(false);
    const actualLoss = m1.hp - after.party.members[1]!.hp;
    expect(vm.party[1]?.switchForecast?.estimatedNetDamage).toBe(actualLoss);
    expect(vm.party[1]?.switchForecast?.lethalRisk).toBe(false);
  });

  it('1.1c: slower enemy falls back from hp_pct telegraphed intent when outgoing pending_echo drops enemy HP <= hpCost', () => {
    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_11c_active',
      row: 'front',
      hp: 80,
      maxHp: 80,
      spd: 16,
      statuses: [{ id: 'pending_echo', stacks: 12, duration: 1 }],
    });
    const m1 = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_11c_bench',
      row: 'back',
      hp: 80,
      maxHp: 80,
      spd: 10,
    });
    const foe = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_11c_hp_pct',
      element: 'fire',
      clan: 'ember',
      hp: 20,
      maxHp: 100, // ember_sear costs 10 HP; after 12 pending_echo -> 8 HP <= 10 -> illegal!
      spd: 8,
      skillIds: ['ember_sear', 'uni_stone_step'],
    });

    const state = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1],
      enemies: [foe],
    });
    expect(state.battle!.enemyIntents[0]?.skillId).toBe('ember_sear');

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const after = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === foe.uid && ev.skillId === 'uni_stone_step',
      ),
    ).toBe(true);
    expect(after.battle!.enemies[0]!.hp).toBe(8);
    const actualLoss = m1.hp - after.party.members[1]!.hp;
    expect(vm.party[1]?.switchForecast?.estimatedNetDamage).toBe(actualLoss);
    expect(vm.party[1]?.switchForecast?.lethalRisk).toBe(false);
  });
});

// =============================================================================
// R16 Bug 1.2 [P1]: Piercing vs shieldable split uses benchUnit's own statuses, not activeMember's
// =============================================================================

describe('R16 1.2 [P1]: mixed pierceShield + detonate_status split uses incoming bench unit stacks', () => {
  it('1.2a: active corrode:4 vs bench corrode:0 shield:20 hp:20 under corrode_gall predicts exact piercing KO matching step()', () => {
    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_12a_active',
      element: 'earth',
      row: 'front',
      hp: 100,
      maxHp: 100,
      shield: 0,
      def: 10,
      spd: 16,
      statuses: [{ id: 'corrode', stacks: 4, duration: 3 }],
    });
    const m1Probe = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_12a_bench',
      element: 'earth',
      row: 'back',
      hp: 100,
      maxHp: 100,
      shield: 20,
      def: 10,
      spd: 10,
      statuses: [],
    });
    const foe = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_12a_gall',
      speciesId: 'corrode_thorn',
      element: 'wood', // Wood counters Earth 1.35x -> piercing hit = exact 20!
      clan: 'corrode',
      atk: 17,
      def: 10,
      spd: 8,
      charge: 1,
      skillIds: ['corrode_gall'],
    });

    const probeState = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1Probe],
      enemies: [foe],
    });
    const afterProbe = step(probeState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const actualHpLoss = m1Probe.hp - afterProbe.party.members[1]!.hp;
    expect(actualHpLoss).toBe(20);
    expect(afterProbe.party.members[1]!.shield).toBe(20); // 100% pierced!

    const lethalState = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, { ...m1Probe, hp: actualHpLoss }],
      enemies: [foe],
    });
    const vm = projectRunStateToViewModel(lethalState, { content: CONTENT_PACK });
    const fc = vm.party[1]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc!.estimatedIncomingDamage).toBe(20);
    expect(fc!.estimatedNetDamage).toBe(20);
    expect(fc!.lethalRisk).toBe(true);
    expect(findForbiddenTerm(fc!.tooltip)).toBeNull();

    const afterLethal = step(lethalState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterLethal.party.members[1]!.hp).toBe(0);
  });

  it('1.2b: active corrode:0 vs bench corrode:4 shield:20 hp:80 under corrode_gall predicts exact net damage (including 3-stack EOT corrode) matching step()', () => {
    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_12b_active',
      element: 'earth',
      row: 'front',
      hp: 100,
      maxHp: 100,
      shield: 0,
      def: 10,
      spd: 16,
      statuses: [],
    });
    const m1 = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_12b_bench',
      element: 'earth',
      row: 'back',
      hp: 80,
      maxHp: 80,
      shield: 20,
      def: 10,
      spd: 10,
      statuses: [{ id: 'corrode', stacks: 4, duration: 3 }],
    });
    const foe = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_12b_gall',
      speciesId: 'corrode_thorn',
      element: 'wood',
      clan: 'corrode',
      atk: 17,
      def: 10,
      spd: 8,
      charge: 1,
      skillIds: ['corrode_gall'],
    });

    const state = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1],
      enemies: [foe],
    });
    const after = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const actualHpLoss = m1.hp - after.party.members[1]!.hp;
    const actualShieldBlocked = m1.shield - after.party.members[1]!.shield;
    expect(actualShieldBlocked).toBe(20);
    expect(actualHpLoss).toBeGreaterThan(20); // exact piercing + (detonate - 20 shield) + 7 EOT corrode (3 stacks)

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const fc = vm.party[1]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc!.estimatedNetDamage).toBe(actualHpLoss);
    expect(fc!.estimatedIncomingDamage).toBe(actualHpLoss + actualShieldBlocked);
    expect(fc!.lethalRisk).toBe(false);

    // Exact lethal HP threshold matches live step() KO!
    const lethalState = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, { ...m1, hp: actualHpLoss }],
      enemies: [foe],
    });
    const lethalVm = projectRunStateToViewModel(lethalState, { content: CONTENT_PACK });
    expect(lethalVm.party[1]?.switchForecast?.lethalRisk).toBe(true);
    const afterLethal = step(lethalState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterLethal.party.members[1]!.hp).toBe(0);
  });

  it('1.2c: corrode_gall with bench shield exceeding detonate damage (shield: 45) computes exact piercing damage & remaining shield for EOT corrode without proportional rounding drift', () => {
    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_12c_active',
      element: 'fire',
      row: 'front',
      hp: 100,
      maxHp: 100,
      def: 10,
      spd: 16,
      statuses: [],
    });
    const m1 = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_12c_bench',
      element: 'fire', // neutral vs wood
      row: 'back',
      hp: 80,
      maxHp: 80,
      shield: 45, // larger than detonate (~29) + EOT corrode (7) -> only piercing hits HP!
      def: 10,
      spd: 10,
      statuses: [{ id: 'corrode', stacks: 4, duration: 3 }],
    });
    const foe = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_12c_gall',
      element: 'wood',
      clan: 'corrode',
      atk: 20,
      def: 10,
      spd: 8,
      charge: 1,
      skillIds: ['corrode_gall'],
    });

    const state = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1],
      enemies: [foe],
    });
    const after = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const actualHpLoss = m1.hp - after.party.members[1]!.hp;
    const actualShieldBlocked = m1.shield - after.party.members[1]!.shield;

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const fc = vm.party[1]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc!.estimatedNetDamage).toBe(actualHpLoss);
    expect(fc!.estimatedIncomingDamage).toBe(actualHpLoss + actualShieldBlocked);
  });
});

// =============================================================================
// R16 Bug 1.3 [P1]: Multi-enemy mid-turn status application feeds slower enemy's detonate_status
// =============================================================================

describe('R16 1.3 [P1]: multi-enemy mid-turn status application feeds slower enemy detonate_status', () => {
  it('1.3a: Enemy 1 (spd 12, corrode_rend) applies corrode:1 before Enemy 2 (spd 8, corrode_gall) detonates it (both unshielded & shielded bench)', () => {
    for (const benchShield of [0, 35] as const) {
      const m0 = makeAlly(baseBattle.party.members[0]!, {
        uid: `ally_13a_active_${benchShield}`,
        element: 'fire',
        row: 'front',
        hp: 100,
        maxHp: 100,
        def: 10,
        spd: 16,
        statuses: [],
      });
      const m1 = makeAlly(baseBattle.party.members[1]!, {
        uid: `ally_13a_bench_${benchShield}`,
        element: 'fire',
        row: 'back',
        hp: 100,
        maxHp: 100,
        shield: benchShield,
        def: 10,
        spd: 10,
        statuses: [],
      });
      const foe1 = makeEnemy(baseBattle.battle!.enemies[0]!, {
        uid: `foe_13a_rend_${benchShield}`,
        element: 'metal',
        clan: 'corrode',
        row: 'front',
        atk: 16,
        def: 10,
        spd: 12,
        charge: 1,
        skillIds: ['corrode_rend'], // strip 14 + 13 metal dmg + corrode:1
      });
      const foe2 = makeEnemy(baseBattle.battle!.enemies[0]!, {
        uid: `foe_13a_gall_${benchShield}`,
        element: 'wood',
        clan: 'corrode',
        row: 'back',
        atk: 16,
        def: 10,
        spd: 8,
        charge: 1,
        skillIds: ['corrode_gall'], // 11 pierce + detonate corrode:1 (shieldable!)
      });

      const state = makeLiveBattle(baseBattle, {
        activeIndex: 0,
        members: [m0, m1],
        enemies: [foe1, foe2],
      });
      const after = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
      const actualHpLoss = m1.hp - after.party.members[1]!.hp;
      const actualAttackDamage = after.lastEvents.reduce(
        (sum, ev) =>
          ev.type === 'attack_resolved' && ev.targetUid === m1.uid
            ? sum + ev.damage + ev.blockedByShield
            : sum,
        0,
      );
      expect(actualHpLoss).toBeGreaterThan(0);

      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      const fc = vm.party[1]?.switchForecast;
      expect(fc).toBeDefined();
      expect(fc!.estimatedNetDamage).toBe(actualHpLoss);
      expect(fc!.estimatedIncomingDamage).toBe(actualAttackDamage);

      // Exact lethal threshold parity!
      const lethalState = makeLiveBattle(baseBattle, {
        activeIndex: 0,
        members: [m0, { ...m1, hp: actualHpLoss }],
        enemies: [foe1, foe2],
      });
      const lethalVm = projectRunStateToViewModel(lethalState, { content: CONTENT_PACK });
      expect(lethalVm.party[1]?.switchForecast?.lethalRisk).toBe(true);
      expect(step(lethalState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK).party.members[1]!.hp).toBe(0);
    }
  });

  it('1.3b: Enemy 1 (spd 12, echo_drip) applies echo:2 before Enemy 2 (spd 8, echo_shatter with 0 turn-start estimatedDamage) detonates echo:2 on switched-in bench', () => {
    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_13b_active',
      element: 'earth',
      row: 'front',
      hp: 100,
      maxHp: 100,
      def: 10,
      spd: 16,
      statuses: [],
    });
    const m1 = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_13b_bench',
      element: 'earth',
      row: 'back',
      hp: 100,
      maxHp: 100,
      shield: 0,
      def: 10,
      spd: 10,
      statuses: [],
    });
    const foe1 = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_13b_drip',
      element: 'water',
      clan: 'echo',
      row: 'front',
      atk: 14,
      def: 10,
      spd: 12,
      charge: 1,
      skillIds: ['echo_drip'], // 2x6 dmg + 40% echo + apply echo:2
    });
    const foe2 = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_13b_shatter',
      element: 'metal',
      clan: 'echo',
      row: 'back',
      atk: 16,
      def: 10,
      spd: 8,
      charge: 2,
      skillIds: ['echo_shatter'], // cost 2 charge, detonate echo (0 estimatedDamage on m0!)
    });

    const state = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1],
      enemies: [foe1, foe2],
    });
    expect(state.battle!.enemyIntents[1]?.skillId).toBe('echo_shatter');
    expect(state.battle!.enemyIntents[1]?.estimatedDamage).toBe(0);

    const after = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const actualHpLoss = m1.hp - after.party.members[1]!.hp;

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const fc = vm.party[1]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc!.estimatedNetDamage).toBe(actualHpLoss);
    expect(fc!.estimatedIncomingDamage).toBe(actualHpLoss);
  });
});

// =============================================================================
// R16 Bug 1.4 [P1]: Outgoing active's pending_echo discharge on switch_active
// =============================================================================

describe('R16 1.4 [P1]: outgoing active pending_echo discharge on switch_active KOs slower front enemy', () => {
  it('1.4a: outgoing active pending_echo KOs slower front enemy before its attack and EOT pending_echo discharge', () => {
    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_14a_active',
      clan: 'echo',
      element: 'metal',
      row: 'front',
      hp: 80,
      maxHp: 80,
      spd: 16,
      statuses: [{ id: 'pending_echo', stacks: 30, duration: 1 }],
    });
    const m1 = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_14a_bench',
      element: 'earth',
      row: 'back',
      hp: 15,
      maxHp: 80,
      shield: 0,
      spd: 10,
    });
    const foe = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_14a_doomed',
      element: 'earth',
      hp: 20,
      maxHp: 80,
      shield: 5, // 30 pending_echo breaks 5 shield + deals 25 >= 20 HP -> KO!
      atk: 20,
      spd: 8,
      skillIds: ['uni_stone_step'],
      statuses: [{ id: 'pending_echo', stacks: 10, duration: 1 }],
    });

    const state = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1],
      enemies: [foe],
    });

    const after = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(after.phase).toBe('explore'); // Battle won from switch-out echo KO!
    const actualHpLoss = m1.hp - after.party.members[1]!.hp;
    // Note: post-battle recovery heals +10% if wounded, so verify zero attack_resolved targeting m1!
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.targetUid === m1.uid,
      ),
    ).toBe(false);
    expect(actualHpLoss).toBeLessThanOrEqual(0);

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const fc = vm.party[1]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc!.estimatedIncomingDamage).toBe(0);
    expect(fc!.estimatedNetDamage).toBe(0);
    expect(fc!.lethalRisk).toBe(false);
  });

  it('1.4b: echo_ratio_bonus relic amplifies outgoing pending_echo to KO slower front enemy while second enemy still acts', () => {
    const echoRelic = CONTENT_PACK.relics.find((r) =>
      r.effects?.some((tr) => tr.hook === 'on_turn_end' && tr.op.op === 'add_damage_bp'),
    );
    expect(echoRelic).toBeDefined();

    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_14b_active',
      clan: 'echo',
      element: 'metal',
      row: 'front',
      hp: 80,
      maxHp: 80,
      spd: 16,
      statuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
    });
    const m1 = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_14b_bench',
      element: 'earth',
      row: 'back',
      hp: 80,
      maxHp: 80,
      shield: 0,
      spd: 10,
    });
    const foeFront = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_14b_front',
      element: 'earth',
      row: 'front',
      hp: 25, // Survives raw 20, dies to relic-amplified echo (>= 26)!
      maxHp: 80,
      shield: 0,
      atk: 20,
      spd: 8,
      skillIds: ['uni_stone_step'],
    });
    const foeBack = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_14b_back',
      element: 'earth',
      row: 'back',
      hp: 80,
      maxHp: 80,
      shield: 0,
      atk: 12,
      spd: 6,
      skillIds: ['uni_stone_step'],
    });

    const state = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1],
      enemies: [foeFront, foeBack],
      relics: [{ id: echoRelic!.id, active: true, charges: 0, maxCharges: 0, triggeredCount: 0 }],
    });

    const after = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(after.battle!.enemies[0]!.hp).toBe(0);
    const actualHpLoss = m1.hp - after.party.members[1]!.hp;

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const fc = vm.party[1]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc!.estimatedNetDamage).toBe(actualHpLoss);
    expect(fc!.estimatedIncomingDamage).toBe(actualHpLoss);
  });

  it('1.4c: outgoing pending_echo breaking enemy shield triggers outgoing on_break uni_root_crack and KOs slower front enemy', () => {
    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_14c_active',
      element: 'wood',
      row: 'front',
      hp: 80,
      maxHp: 80,
      atk: 16,
      spd: 16,
      skillIds: ['uni_stone_step', 'uni_root_crack'],
      statuses: [{ id: 'pending_echo', stacks: 10, duration: 1 }],
    });
    const m1 = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_14c_bench',
      element: 'earth',
      row: 'back',
      hp: 80,
      maxHp: 80,
      spd: 10,
    });
    const foeFront = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_14c_front',
      element: 'earth',
      row: 'front',
      hp: 8,
      maxHp: 80,
      shield: 10, // pending_echo:10 breaks shield -> uni_root_crack (10 wood dmg vs earth) KOs 8 HP foe!
      atk: 20,
      spd: 8,
      skillIds: ['uni_stone_step'],
    });
    const foeBack = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_14c_back',
      element: 'earth',
      row: 'back',
      hp: 80,
      maxHp: 80,
      shield: 0,
      atk: 12,
      spd: 6,
      skillIds: ['uni_stone_step'],
    });

    const state = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1],
      enemies: [foeFront, foeBack],
    });
    const after = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(after.battle!.enemies[0]!.hp).toBe(0);
    const actualHpLoss = m1.hp - after.party.members[1]!.hp;

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    expect(vm.party[1]?.switchForecast?.estimatedNetDamage).toBe(actualHpLoss);
  });
});

// =============================================================================
// R16 Bug 1.5 [P1]: Enemy mid-turn shield/heal/recoil before EOT corrode survival check
// =============================================================================

describe('R16 1.5 [P1]: enemy mid-turn shield, heal, and hp_pct recoil update EOT corrode survival check', () => {
  it('1.5a: enemy (hp:5, shield:0, corrode:4, pending_echo:20) casting uni_stone_step (+8 shield) survives EOT corrode (12 <= 5+8) and discharges pending_echo:20', () => {
    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_15a_active',
      element: 'earth',
      row: 'front',
      hp: 100,
      maxHp: 100,
      def: 10,
      spd: 16,
    });
    const m1Probe = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_15a_bench',
      element: 'water', // Earth counters Water 1.35x
      row: 'back',
      hp: 100,
      maxHp: 100,
      shield: 0,
      def: 8,
      spd: 10,
    });
    const foe = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_15a_shield_save',
      element: 'earth',
      hp: 5,
      maxHp: 80,
      shield: 0,
      atk: 20,
      def: 10,
      spd: 8,
      skillIds: ['uni_stone_step'], // +8 shield -> survives 4*3=12 corrode with 1 HP -> discharges pending_echo:20!
      statuses: [
        { id: 'corrode', stacks: 4, duration: 3 },
        { id: 'pending_echo', stacks: 20, duration: 1 },
      ],
    });

    const probeState = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1Probe],
      enemies: [foe],
    });
    const afterProbe = step(probeState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterProbe.battle!.enemies[0]!.hp).toBe(1);
    const actualHpLoss = m1Probe.hp - afterProbe.party.members[1]!.hp;
    expect(
      afterProbe.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === 'echo_discharge' && ev.damage === 20,
      ),
    ).toBe(true);

    const lethalState = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, { ...m1Probe, hp: actualHpLoss }],
      enemies: [foe],
    });
    const vm = projectRunStateToViewModel(lethalState, { content: CONTENT_PACK });
    const fc = vm.party[1]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc!.estimatedIncomingDamage).toBe(actualHpLoss);
    expect(fc!.estimatedNetDamage).toBe(actualHpLoss);
    expect(fc!.lethalRisk).toBe(true);

    const afterLethal = step(lethalState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterLethal.party.members[1]!.hp).toBe(0);
  });

  it('1.5b: enemy (hp:5, shield:0, corrode:4, pending_echo:20) casting targetSide:enemy heal (echo_lullaby +16 HP) survives EOT corrode and discharges pending_echo:20', () => {
    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_15b_active',
      row: 'front',
      hp: 100,
      maxHp: 100,
      spd: 16,
    });
    const m1 = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_15b_bench',
      row: 'back',
      hp: 20,
      maxHp: 100,
      shield: 0,
      spd: 10,
    });
    const foe = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_15b_heal_save',
      element: 'water',
      clan: 'echo',
      hp: 5,
      maxHp: 80,
      shield: 0,
      spd: 8,
      skillIds: ['echo_lullaby'], // targetSide: 'enemy', heal 16 -> 21 HP -> survives 12 corrode -> discharges 20 echo!
      statuses: [
        { id: 'corrode', stacks: 4, duration: 3 },
        { id: 'pending_echo', stacks: 20, duration: 1 },
      ],
    });

    const state = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1],
      enemies: [foe],
    });
    expect(state.battle!.enemyIntents[0]?.skillId).toBe('echo_lullaby');
    expect(state.battle!.enemyIntents[0]?.estimatedDamage).toBe(0);

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const fc = vm.party[1]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc!.estimatedIncomingDamage).toBe(20);
    expect(fc!.estimatedNetDamage).toBe(20);
    expect(fc!.lethalRisk).toBe(true);

    const after = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(after.party.members[1]!.hp).toBe(0);
  });

  it('1.5c: enemy hp_pct self-recoil (ember_furnace 11%) drops enemy HP below EOT corrode threshold so pending_echo does NOT discharge', () => {
    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_15c_active',
      element: 'earth',
      row: 'front',
      hp: 120,
      maxHp: 120,
      spd: 16,
    });
    const m1 = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_15c_bench',
      element: 'earth',
      row: 'back',
      hp: 120,
      maxHp: 120,
      shield: 0,
      def: 10,
      spd: 10,
    });
    const foe = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_15c_recoil_die',
      element: 'fire',
      clan: 'ember',
      hp: 20,
      maxHp: 100, // 11% recoil = 11 HP -> 9 HP left <= 12 EOT corrode -> dies before pending_echo:20!
      shield: 0,
      atk: 16,
      spd: 8,
      skillIds: ['ember_furnace'],
      statuses: [
        { id: 'corrode', stacks: 4, duration: 3 },
        { id: 'pending_echo', stacks: 20, duration: 1 },
      ],
    });
    const survivor = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_15c_survivor',
      row: 'back',
      hp: 80,
      maxHp: 80,
      spd: 5,
      skillIds: ['echo_lullaby'],
    });

    // Give survivor a non-healing skill so it doesn't heal foe_15c_recoil_die!
    const passiveSurvivor: CreatureInstance = {
      ...survivor,
      skillIds: ['seal_bulwark'],
    };

    const state = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1],
      enemies: [foe, passiveSurvivor],
    });
    const after = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(after.battle!.enemies[0]!.hp).toBe(0);
    expect(
      after.lastEvents.some((ev) => ev.type === 'attack_resolved' && ev.skillId === 'echo_discharge'),
    ).toBe(false);
    const actualHpLoss = m1.hp - after.party.members[1]!.hp;

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const fc = vm.party[1]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc!.estimatedNetDamage).toBe(actualHpLoss);
    expect(fc!.estimatedIncomingDamage).toBe(actualHpLoss);
  });
});

// =============================================================================
// R16 Bug 1.6 [P1]: Passives triggered during a switch turn (on_enter, enemy on_break, enemy on_turn_end)
// =============================================================================

describe('R16 1.6 [P1]: passives triggered during switch turn match live step() bit-for-bit', () => {
  it('1.6a: incoming bench ally on_enter passive seal_decree (+8 shield) absorbs slower enemy attack', () => {
    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_16a_active',
      element: 'earth',
      row: 'front',
      hp: 100,
      maxHp: 100,
      def: 10,
      spd: 16,
    });
    const m1Probe = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_16a_bench',
      element: 'earth',
      row: 'back',
      hp: 100,
      maxHp: 100,
      shield: 0, // Gains +8 shield from seal_decree on_enter!
      def: 10,
      spd: 10,
      skillIds: ['uni_stone_step', 'seal_decree'],
    });
    const foe = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_16a_attacker',
      element: 'earth',
      atk: 16,
      def: 10,
      spd: 8,
      skillIds: ['uni_stone_step'],
    });

    const probeState = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1Probe],
      enemies: [foe],
    });
    const afterProbe = step(probeState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const actualHpLoss = m1Probe.hp - afterProbe.party.members[1]!.hp;
    expect(actualHpLoss).toBeGreaterThan(0);

    // At HP = actualHpLoss + 1, seal_decree +8 shield keeps bench alive (without it, bench would die!)
    const safeState = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, { ...m1Probe, hp: actualHpLoss + 1 }],
      enemies: [foe],
    });
    const vm = projectRunStateToViewModel(safeState, { content: CONTENT_PACK });
    const fc = vm.party[1]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc!.estimatedNetDamage).toBe(actualHpLoss);
    expect(fc!.estimatedIncomingDamage).toBe(actualHpLoss + 8);
    expect(fc!.lethalRisk).toBe(false);
    expect(fc!.tooltip).toContain('护盾抵消 8');
    expect(findForbiddenTerm(fc!.tooltip)).toBeNull();

    const afterSafe = step(safeState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterSafe.party.members[1]!.hp).toBe(1);
  });

  it('1.6b: incoming bench ally on_enter damage passive echo_rustle KOs low-HP slower front enemy before it can attack', () => {
    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_16b_active',
      row: 'front',
      hp: 100,
      maxHp: 100,
      spd: 16,
    });
    const m1 = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_16b_bench',
      element: 'wood',
      clan: 'echo',
      row: 'back',
      hp: 15,
      maxHp: 100,
      atk: 16,
      spd: 10,
      skillIds: ['uni_stone_step', 'echo_rustle'], // 2x6 wood dmg on_enter to front enemy!
    });
    const foeFront = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_16b_front',
      element: 'earth',
      row: 'front',
      hp: 10, // KO'd by echo_rustle on switch-in!
      maxHp: 80,
      atk: 24,
      def: 10,
      spd: 8,
      skillIds: ['uni_stone_step'],
    });
    const foeBack = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_16b_back',
      element: 'earth',
      row: 'back',
      hp: 80,
      maxHp: 80,
      spd: 6,
      skillIds: ['seal_bulwark'],
    });

    const state = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1],
      enemies: [foeFront, foeBack],
    });
    const after = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(after.battle!.enemies[0]!.hp).toBe(0);
    expect(after.party.members[1]!.hp).toBe(15);

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const fc = vm.party[1]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc!.estimatedIncomingDamage).toBe(0);
    expect(fc!.estimatedNetDamage).toBe(0);
    expect(fc!.lethalRisk).toBe(false);
  });

  it('1.6c: enemy on_break passives (uni_root_crack, echo_knell_ring, seal_shatter_mark) trigger accurately on shield break during switch turn', () => {
    // Subcase 1: corrode_briar strips 12 shield -> uni_root_crack fires (10 wood dmg + 2 vuln) -> 2x5 hits see +24% vuln!
    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_16c_active',
      element: 'earth',
      row: 'front',
      hp: 120,
      maxHp: 120,
      def: 10,
      spd: 16,
    });
    const m1Root = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_16c_bench_root',
      element: 'earth',
      row: 'back',
      hp: 120,
      maxHp: 120,
      shield: 12,
      def: 10,
      spd: 10,
    });
    const foeRoot = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_16c_root',
      speciesId: 'corrode_thorn',
      element: 'wood',
      clan: 'corrode',
      atk: 20,
      def: 10,
      spd: 8,
      skillIds: ['corrode_briar', 'uni_root_crack'],
    });
    const rootState = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1Root],
      enemies: [foeRoot],
    });
    const afterRoot = step(rootState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const actualRootLoss = m1Root.hp - afterRoot.party.members[1]!.hp;
    const rootVm = projectRunStateToViewModel(rootState, { content: CONTENT_PACK });
    expect(rootVm.party[1]?.switchForecast?.estimatedNetDamage).toBe(actualRootLoss);

    // Exact lethal threshold under uni_root_crack cascade!
    const rootLethalState = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, { ...m1Root, hp: actualRootLoss }],
      enemies: [foeRoot],
    });
    const rootLethalVm = projectRunStateToViewModel(rootLethalState, { content: CONTENT_PACK });
    expect(rootLethalVm.party[1]?.switchForecast?.lethalRisk).toBe(true);
    expect(step(rootLethalState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK).party.members[1]!.hp).toBe(0);

    // Subcase 2: corrode_rend strips 14 shield -> echo_knell_ring fires (8 metal AoE + 45% EOT pending_echo)!
    const m1Knell = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_16c_bench_knell',
      element: 'wood',
      row: 'back',
      hp: 120,
      maxHp: 120,
      shield: 14,
      def: 10,
      spd: 10,
    });
    const foeKnell = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_16c_knell',
      element: 'metal',
      clan: 'echo',
      atk: 16,
      def: 10,
      spd: 8,
      skillIds: ['corrode_rend', 'echo_knell_ring'],
    });
    const knellState = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1Knell],
      enemies: [foeKnell],
    });
    const afterKnell = step(knellState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const actualKnellLoss = m1Knell.hp - afterKnell.party.members[1]!.hp;
    const knellVm = projectRunStateToViewModel(knellState, { content: CONTENT_PACK });
    expect(knellVm.party[1]?.switchForecast?.estimatedNetDamage).toBe(actualKnellLoss);

    // Subcase 3: corrode_rend strips 14 shield -> seal_shatter_mark gives enemy +4 shield -> enemy survives 4-stack EOT corrode (12 <= 10+4) and discharges pending_echo:15!
    const foeShatter = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_16c_shatter',
      element: 'metal',
      clan: 'seal',
      hp: 10,
      maxHp: 80,
      shield: 0,
      atk: 16,
      def: 10,
      spd: 8,
      skillIds: ['corrode_rend', 'seal_shatter_mark'],
      statuses: [
        { id: 'corrode', stacks: 4, duration: 3 },
        { id: 'pending_echo', stacks: 15, duration: 1 },
      ],
    });
    const shatterState = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1Knell],
      enemies: [foeShatter],
    });
    const afterShatter = step(shatterState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterShatter.battle!.enemies[0]!.hp).toBe(2); // 10 - (12 - 4) = 2 HP!
    const actualShatterLoss = m1Knell.hp - afterShatter.party.members[1]!.hp;
    const shatterVm = projectRunStateToViewModel(shatterState, { content: CONTENT_PACK });
    expect(shatterVm.party[1]?.switchForecast?.estimatedNetDamage).toBe(actualShatterLoss);
  });

  it('1.6d: surviving enemy on_turn_end damage passives (echo_wind, corrode_seep, seal_flutter) match live step() bit-for-bit', () => {
    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_16d_active',
      element: 'earth',
      row: 'front',
      hp: 120,
      maxHp: 120,
      def: 10,
      spd: 16,
    });
    const m1 = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_16d_bench',
      element: 'wood',
      row: 'back',
      hp: 120,
      maxHp: 120,
      shield: 0,
      def: 10,
      spd: 10,
    });

    // 1. echo_wind with living back ally (m0): echo_wind hits m0 in back + stores 35% pending_echo -> discharges onto front m1 at EOT!
    const foeEchoWind = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_16d_echowind',
      speciesId: 'echo_eave',
      element: 'metal',
      clan: 'echo',
      atk: 15,
      def: 9,
      spd: 8,
      skillIds: ['uni_stone_step', 'echo_wind'],
    });
    const ewState = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1],
      enemies: [foeEchoWind],
    });
    const afterEw = step(ewState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const actualEwLoss = m1.hp - afterEw.party.members[1]!.hp;
    expect(
      afterEw.lastEvents.some((ev) => ev.type === 'attack_resolved' && ev.skillId === 'echo_wind'),
    ).toBe(true);
    expect(
      afterEw.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === 'echo_discharge' && ev.targetUid === m1.uid,
      ),
    ).toBe(true);
    const ewVm = projectRunStateToViewModel(ewState, { content: CONTENT_PACK });
    expect(ewVm.party[1]?.switchForecast?.estimatedNetDamage).toBe(actualEwLoss);

    // 2. echo_wind when outgoing m0 is KO'd by faster enemy -> m1 is sole living ally -> echo_wind hits m1 directly AND discharges 35% echo onto m1!
    const foeFastKiller = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_16d_killer',
      element: 'earth',
      row: 'front',
      atk: 24,
      spd: 22,
      skillIds: ['uni_stone_step'],
    });
    const foeEchoWindBack = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_16d_ew_solo',
      speciesId: 'echo_eave',
      element: 'metal',
      clan: 'echo',
      row: 'back',
      atk: 15,
      spd: 8,
      skillIds: ['seal_bulwark', 'echo_wind'],
    });
    const ewSoloState = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [{ ...m0, hp: 5 }, m1],
      enemies: [foeFastKiller, foeEchoWindBack],
    });
    const afterEwSolo = step(ewSoloState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterEwSolo.party.members[0]!.hp).toBe(0);
    const actualEwSoloLoss = m1.hp - afterEwSolo.party.members[1]!.hp;
    const ewSoloVm = projectRunStateToViewModel(ewSoloState, { content: CONTENT_PACK });
    expect(ewSoloVm.party[1]?.switchForecast?.estimatedNetDamage).toBe(actualEwSoloLoss);

    // 3. corrode_seep (on_turn_end AoE: apply corrode:1 + 4 water dmg) hits switched-in m1!
    const foeSeep = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_16d_seep',
      element: 'water',
      clan: 'corrode',
      atk: 16,
      def: 10,
      spd: 8,
      skillIds: ['uni_stone_step', 'corrode_seep'],
    });
    const seepState = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1],
      enemies: [foeSeep],
    });
    const afterSeep = step(seepState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const actualSeepLoss = m1.hp - afterSeep.party.members[1]!.hp;
    const seepVm = projectRunStateToViewModel(seepState, { content: CONTENT_PACK });
    expect(seepVm.party[1]?.switchForecast?.estimatedNetDamage).toBe(actualSeepLoss);

    // 4. seal_flutter (on_turn_end back-snipe 7 wood dmg) when m1 is sole living survivor hits m1!
    const foeFlutter = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_16d_flutter',
      element: 'wood',
      clan: 'seal',
      row: 'back',
      atk: 16,
      spd: 8,
      skillIds: ['seal_bulwark', 'seal_flutter'],
    });
    const flutterState = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [{ ...m0, hp: 5 }, m1],
      enemies: [foeFastKiller, foeFlutter],
    });
    const afterFlutter = step(flutterState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const actualFlutterLoss = m1.hp - afterFlutter.party.members[1]!.hp;
    const flutterVm = projectRunStateToViewModel(flutterState, { content: CONTENT_PACK });
    expect(flutterVm.party[1]?.switchForecast?.estimatedNetDamage).toBe(actualFlutterLoss);
  });

  it('1.6e: switched-in bench on_turn_end seal_rebound (+10 shield) blocks enemy EOT pending_echo, and on_enter echo_rustle triggering enemy on_hit corrode_lime matches step()', () => {
    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_16e_active',
      element: 'earth',
      row: 'front',
      hp: 100,
      maxHp: 100,
      spd: 16,
    });
    // Subcase 1: bench with seal_rebound (+10 EOT shield) absorbs enemy pending_echo:10!
    const m1Rebound = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_16e_rebound',
      element: 'earth',
      clan: 'seal',
      row: 'back',
      hp: 10,
      maxHp: 100,
      shield: 0,
      spd: 10,
      skillIds: ['uni_stone_step', 'seal_rebound'],
    });
    const foeEchoOnly = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_16e_echo_only',
      element: 'earth',
      spd: 8,
      skillIds: ['seal_bulwark'],
      statuses: [{ id: 'pending_echo', stacks: 10, duration: 1 }],
    });
    const reboundState = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1Rebound],
      enemies: [foeEchoOnly],
    });
    const afterRebound = step(reboundState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterRebound.party.members[1]!.hp).toBe(10); // Fully blocked by seal_rebound +10 EOT shield!
    const reboundVm = projectRunStateToViewModel(reboundState, { content: CONTENT_PACK });
    expect(reboundVm.party[1]?.switchForecast?.estimatedNetDamage).toBe(0);
    expect(reboundVm.party[1]?.switchForecast?.lethalRisk).toBe(false);

    // Subcase 2: bench on_enter echo_rustle damages enemy with on_hit corrode_lime -> applies corrode:1 + vuln:2 to bench before slower enemy attacks!
    const m1Rustle = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_16e_rustle',
      element: 'wood',
      clan: 'echo',
      row: 'back',
      hp: 120,
      maxHp: 120,
      shield: 0,
      atk: 16,
      def: 10,
      spd: 10,
      skillIds: ['uni_stone_step', 'echo_rustle'],
    });
    const foeLime = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_16e_lime',
      element: 'earth',
      clan: 'corrode',
      hp: 100,
      maxHp: 100,
      atk: 16,
      def: 10,
      spd: 8,
      skillIds: ['uni_stone_step', 'corrode_lime'],
    });
    const limeState = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1Rustle],
      enemies: [foeLime],
    });
    const afterLime = step(limeState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const actualLimeLoss = m1Rustle.hp - afterLime.party.members[1]!.hp;
    const limeVm = projectRunStateToViewModel(limeState, { content: CONTENT_PACK });
    expect(limeVm.party[1]?.switchForecast?.estimatedNetDamage).toBe(actualLimeLoss);
  });

  it('1.4d (control): outgoing active KOed by faster enemy before switch slot does NOT discharge pending_echo', () => {
    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_14d_doomed_active',
      element: 'earth',
      row: 'front',
      hp: 5, // Dies to fast enemy before switch slot!
      maxHp: 100,
      spd: 8,
      statuses: [{ id: 'pending_echo', stacks: 50, duration: 1 }],
    });
    const m1 = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_14d_bench',
      element: 'earth',
      row: 'back',
      hp: 100,
      maxHp: 100,
      spd: 10,
    });
    const foeFast = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_14d_fast',
      element: 'earth',
      row: 'front',
      hp: 20, // Would die if m0 discharged pending_echo:50, but m0 dies first!
      maxHp: 80,
      atk: 16,
      spd: 20,
      skillIds: ['uni_stone_step'],
    });
    const foeSlow = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_14d_slow',
      element: 'earth',
      row: 'back',
      hp: 80,
      maxHp: 80,
      atk: 16,
      spd: 4,
      skillIds: ['uni_stone_step'],
    });

    const state = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1],
      enemies: [foeFast, foeSlow],
    });
    const after = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(after.battle!.enemies[0]!.hp).toBe(20); // m0 never discharged pending_echo!
    const actualLoss = m1.hp - after.party.members[1]!.hp;
    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    expect(vm.party[1]?.switchForecast?.estimatedNetDamage).toBe(actualLoss);
  });
});

// =============================================================================
// RedTeam R1 Parity Findings (3xP1 + 2xP2)
// =============================================================================

describe('R16 RedTeam R1: switchForecast parity edge cases (P1-1..P1-3, P2-4..P2-5)', () => {
  it('R1 P1-1a: switchForecast predicts selectEnemySkill fallback when telegraphed stacks-cost skill (corrode_bloom) becomes illegal on clean bench ally', () => {
    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_r1_1a_active',
      element: 'earth',
      row: 'front',
      hp: 100,
      maxHp: 100,
      def: 10,
      spd: 16,
      statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
    });
    const m1 = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_r1_1a_bench',
      element: 'earth',
      row: 'back',
      hp: 100,
      maxHp: 100,
      shield: 0,
      def: 10,
      spd: 10,
      statuses: [], // corrode_bloom (cost: 2 target corrode) becomes illegal -> falls back to corrode_spore!
    });
    const foe = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_r1_1a_bloom',
      element: 'wood',
      clan: 'corrode',
      atk: 16,
      def: 10,
      spd: 8,
      charge: 1,
      skillIds: ['corrode_bloom', 'corrode_spore'],
    });

    const state = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1],
      enemies: [foe],
    });
    expect(state.battle!.enemyIntents[0]?.skillId).toBe('corrode_bloom');

    const after = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === foe.uid && ev.skillId === 'corrode_spore',
      ),
    ).toBe(true);
    const actualHpLoss = m1.hp - after.party.members[1]!.hp;
    expect(actualHpLoss).toBeGreaterThan(0);

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    expect(vm.party[1]?.switchForecast?.estimatedNetDamage).toBe(actualHpLoss);
    expect(vm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(actualHpLoss);
  });

  it('R1 P1-1b: switchForecast predicts selectEnemySkill fallback when outgoing pending_echo drops enemy HP <= hp_pct cost (ember_furnace -> ember_kindle)', () => {
    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_r1_1b_active',
      element: 'earth',
      row: 'front',
      hp: 100,
      maxHp: 100,
      spd: 16,
      statuses: [{ id: 'pending_echo', stacks: 12, duration: 1 }],
    });
    const m1 = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_r1_1b_bench',
      element: 'earth',
      row: 'back',
      hp: 100,
      maxHp: 100,
      shield: 0,
      def: 10,
      spd: 10,
    });
    const foe = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_r1_1b_furnace',
      element: 'fire',
      clan: 'ember',
      hp: 20,
      maxHp: 100, // ember_furnace costs 11 HP; after 12 pending_echo -> 8 HP <= 11 -> falls back to ember_kindle!
      atk: 18,
      def: 10,
      spd: 8,
      skillIds: ['ember_furnace', 'ember_kindle'],
    });

    const state = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1],
      enemies: [foe],
    });
    expect(state.battle!.enemyIntents[0]?.skillId).toBe('ember_furnace');

    const after = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === foe.uid && ev.skillId === 'ember_kindle',
      ),
    ).toBe(true);
    const actualHpLoss = m1.hp - after.party.members[1]!.hp;

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    expect(vm.party[1]?.switchForecast?.estimatedNetDamage).toBe(actualHpLoss);
    expect(vm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(actualHpLoss);
  });

  it('R1 P1-1c: ally_all gain_charge (echo_lullaby) charges slower ally enemy so it upgrades from basic_strike fallback to corrode_gall', () => {
    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_r1_1c_active',
      element: 'earth',
      row: 'front',
      hp: 100,
      maxHp: 100,
      spd: 16,
    });
    const m1 = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_r1_1c_bench',
      element: 'earth',
      row: 'back',
      hp: 100,
      maxHp: 100,
      shield: 20, // corrode_gall pierces shield, whereas basic_strike would be blocked!
      def: 10,
      spd: 10,
    });
    const foe1 = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_r1_1c_lullaby',
      element: 'water',
      clan: 'echo',
      row: 'front',
      hp: 50, // < 72% maxHp so echo_lullaby is selected
      maxHp: 100,
      spd: 12,
      skillIds: ['echo_lullaby'], // ally_all heal 16 + gain_charge 1!
    });
    const foe2 = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_r1_1c_gall',
      element: 'wood',
      clan: 'corrode',
      row: 'back',
      atk: 17,
      def: 10,
      spd: 8,
      charge: 0, // At turn start, charge 0 -> basic_strike fallback; after echo_lullaby -> charge 1 -> corrode_gall!
      skillIds: ['corrode_gall'],
    });

    const state = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1],
      enemies: [foe1, foe2],
    });
    expect(state.battle!.enemyIntents[0]?.skillId).toBe('echo_lullaby');
    expect(state.battle!.enemyIntents[1]?.skillId).toBe('basic_strike');

    const after = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === foe2.uid && ev.skillId === 'corrode_gall',
      ),
    ).toBe(true);
    const actualHpLoss = m1.hp - after.party.members[1]!.hp;
    expect(actualHpLoss).toBeGreaterThan(0);

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    expect(vm.party[1]?.switchForecast?.estimatedNetDamage).toBe(actualHpLoss);
  });

  it('R1 P1-2: player transient vulnerable decays by 1 before enemy EOT on_turn_end passive (corrode_seep) damages switched-in ally', () => {
    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_r1_2_active',
      element: 'earth',
      row: 'front',
      hp: 100,
      maxHp: 100,
      spd: 16,
    });
    const m1 = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_r1_2_bench',
      element: 'fire', // Water corrode_seep counters Fire 1.35x -> amplifies vulnerable 2 (+24%) vs decayed 1 (+12%)!
      row: 'back',
      hp: 120,
      maxHp: 120,
      shield: 0,
      def: 6,
      spd: 10,
      statuses: [{ id: 'vulnerable', stacks: 2, duration: 2 }],
    });
    const foe = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_r1_2_seep',
      element: 'water',
      clan: 'corrode',
      atk: 28,
      def: 10,
      spd: 8,
      skillIds: ['seal_bulwark', 'corrode_seep'], // seal_bulwark deals 0 direct; at EOT m1 vuln decays 2->1 BEFORE corrode_seep fires!
    });

    const state = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1],
      enemies: [foe],
    });
    const after = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const actualHpLoss = m1.hp - after.party.members[1]!.hp;
    expect(actualHpLoss).toBeGreaterThan(0);

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    expect(vm.party[1]?.switchForecast?.estimatedNetDamage).toBe(actualHpLoss);
    expect(vm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(actualHpLoss);
  });

  it('R1 P1-3: enemy_all AoE KOing unshielded front ally does NOT prematurely promote bench (and fire seal_decree) before AoE hits bench', () => {
    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_r1_3_fragile_front',
      element: 'earth',
      row: 'front',
      hp: 5, // Unshielded! Dies to Hit 1 of enemy_all AoE without shieldBreak or survival -> NO mid-AoE promotion!
      maxHp: 100,
      shield: 0,
      spd: 8,
    });
    const m1 = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_r1_3_bench_decree',
      element: 'earth',
      clan: 'seal',
      row: 'back',
      hp: 100,
      maxHp: 100,
      shield: 0,
      def: 10,
      spd: 10,
      skillIds: ['uni_stone_step', 'seal_decree'], // on_enter +8 shield MUST NOT trigger before Hit 2 of ember_signal!
    });
    const foe = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_r1_3_fast_aoe',
      element: 'fire',
      clan: 'ember',
      atk: 20,
      def: 10,
      spd: 20, // Faster than m0 (spd 8) -> fires ember_signal AoE BEFORE switch_active!
      skillIds: ['ember_signal'],
    });

    const state = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1],
      enemies: [foe],
    });
    const after = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(after.party.members[0]!.hp).toBe(0);
    // seal_decree fired AFTER AoE ended (during deferred promotion), so bench still holds full 8 shield AND took full unblocked AoE dmg!
    expect(after.party.members[1]!.shield).toBe(8);
    const actualHpLoss = m1.hp - after.party.members[1]!.hp;
    expect(actualHpLoss).toBeGreaterThan(0);

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    expect(vm.party[1]?.switchForecast?.estimatedNetDamage).toBe(actualHpLoss);
    expect(vm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(actualHpLoss);
  });

  it('R1 P2-4: enemy on_turn_end enemy_all passive (corrode_seep) iterates party in ascending slot order [0, 1], applying slot-0 on_hit weakness before hitting slot-1 front', () => {
    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_r1_4_slot0_rubble',
      element: 'earth',
      row: 'front',
      hp: 100,
      maxHp: 100,
      shield: 0,
      def: 8,
      spd: 16,
      skillIds: ['uni_stone_step', 'uni_rubble_ward'], // on_hit: applies +1 weakness to attacker!
    });
    const m1 = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_r1_4_slot1_bench',
      element: 'fire', // Water corrode_seep counters Fire 1.35x -> makes -7% weakness delta visible!
      row: 'back',
      hp: 100,
      maxHp: 100,
      shield: 0,
      def: 6,
      spd: 10,
    });
    const foe = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_r1_4_seep',
      element: 'water',
      clan: 'corrode',
      atk: 30,
      def: 10,
      spd: 8,
      skillIds: ['seal_bulwark', 'corrode_seep'], // At EOT: corrode_seep hits slot 0 (m0 -> uni_rubble_ward +1 weakness) BEFORE slot 1 (m1)!
    });

    const state = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1],
      enemies: [foe],
    });
    const after = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(after.battle!.enemies[0]!.weakness).toBe(1);
    const actualHpLoss = m1.hp - after.party.members[1]!.hp;

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    expect(vm.party[1]?.switchForecast?.estimatedNetDamage).toBe(actualHpLoss);
    expect(vm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(actualHpLoss);
  });

  it('R1 P2-5: enemy forced into basic_strike fallback (0 legal active skills) still fires on_turn_end (echo_wind) and on_break (uni_root_crack) passives', () => {
    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_r1_5_active',
      element: 'earth',
      row: 'front',
      hp: 100,
      maxHp: 100,
      spd: 16,
    });
    // Subcase A: enemy with charge:0 -> corrode_gall illegal -> basic_strike fallback + echo_wind on_turn_end!
    const m1A = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_r1_5a_bench',
      element: 'earth',
      row: 'back',
      hp: 100,
      maxHp: 100,
      shield: 0,
      def: 10,
      spd: 10,
    });
    const foeA = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_r1_5a_fallback_wind',
      element: 'metal',
      clan: 'echo',
      atk: 16,
      def: 10,
      spd: 8,
      charge: 0, // corrode_gall requires charge:1 -> basic_strike fallback!
      skillIds: ['corrode_gall', 'echo_wind'],
    });
    const stateA = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1A],
      enemies: [foeA],
    });
    expect(stateA.battle!.enemyIntents[0]?.skillId).toBe('basic_strike');
    const afterA = step(stateA, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const actualLossA = m1A.hp - afterA.party.members[1]!.hp;
    const vmA = projectRunStateToViewModel(stateA, { content: CONTENT_PACK });
    expect(vmA.party[1]?.switchForecast?.estimatedNetDamage).toBe(actualLossA);

    // Subcase B: enemy with charge:0 -> basic_strike breaks bench shield -> triggers uni_root_crack on_break!
    const m1B = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_r1_5b_bench_shield',
      element: 'earth',
      row: 'back',
      hp: 100,
      maxHp: 100,
      shield: 5, // Broken by basic_strike -> triggers uni_root_crack (10 wood dmg + 2 vuln)!
      def: 10,
      spd: 10,
    });
    const foeB = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_r1_5b_fallback_break',
      element: 'wood',
      clan: 'corrode',
      atk: 16,
      def: 10,
      spd: 8,
      charge: 0,
      skillIds: ['corrode_gall', 'uni_root_crack'],
    });
    const stateB = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      members: [m0, m1B],
      enemies: [foeB],
    });
    expect(stateB.battle!.enemyIntents[0]?.skillId).toBe('basic_strike');
    const afterB = step(stateB, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(
      afterB.lastEvents.some((ev) => ev.type === 'attack_resolved' && ev.skillId === 'uni_root_crack'),
    ).toBe(true);
    const actualLossB = m1B.hp - afterB.party.members[1]!.hp;
    const vmB = projectRunStateToViewModel(stateB, { content: CONTENT_PACK });
    expect(vmB.party[1]?.switchForecast?.estimatedNetDamage).toBe(actualLossB);
  });

  it('R1 Fuzz Gate: 120-battle real-species deterministic switch_active forecast parity + zero-mutation check', () => {
    let seed = 20261130 >>> 0;
    const rand = (): number => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    const speciesList = CONTENT_PACK.species;
    const relicList = CONTENT_PACK.relics;
    const statusIds = [
      'corrode',
      'vulnerable',
      'seal',
      'echo',
      'ember',
      'weakness',
      'charge_lock',
      'pending_echo',
    ] as const;

    const makeFuzzUnit = (
      uid: string,
      row: 'front' | 'back',
      isEnemy: boolean,
    ): CreatureInstance => {
      const sp = speciesList[Math.floor(rand() * speciesList.length)]!;
      const maxHp = Math.max(15, sp.baseStats.maxHp + Math.floor(rand() * 25) - 10);
      const hp =
        rand() < 0.3
          ? 1 + Math.floor(rand() * 18)
          : Math.max(1, Math.floor(maxHp * (0.25 + rand() * 0.75)));
      const statuses: Array<{ readonly id: string; readonly stacks: number; readonly duration: number }> = [];
      let weakness = 0;
      for (const st of statusIds) {
        if (rand() < 0.35) {
          const stacks =
            st === 'pending_echo' ? Math.floor(rand() * 22) + 1 : Math.floor(rand() * 4) + 1;
          if (st === 'weakness') {
            weakness = Math.min(5, stacks);
          } else {
            statuses.push({ id: st, stacks, duration: st === 'pending_echo' ? 1 : 3 });
          }
        }
      }
      return {
        ...(isEnemy ? baseBattle.battle!.enemies[0]! : baseBattle.party.members[0]!),
        uid,
        speciesId: sp.id,
        element: sp.element,
        clan: sp.clan,
        level: 1 + Math.floor(rand() * 4),
        hp: Math.min(maxHp, hp),
        maxHp,
        atk: Math.max(6, sp.baseStats.atk + Math.floor(rand() * 10) - 3),
        def: Math.max(4, sp.baseStats.def + Math.floor(rand() * 8) - 2),
        spd: Math.max(4, sp.baseStats.spd + Math.floor(rand() * 16) - 6),
        shield: rand() < 0.55 ? 1 + Math.floor(rand() * 20) : 0,
        charge: rand() < 0.4 ? 0 : Math.floor(rand() * 4),
        maxCharge: 4,
        weakness,
        statuses,
        row,
        hostility: isEnemy ? 0 : Math.floor(rand() * 40),
        skillIds: [...sp.skillIds],
        affixes: [],
      };
    };

    for (let b = 0; b < 120; b += 1) {
      const partySize = rand() < 0.4 ? 2 : 3;
      const enemyCount = rand() < 0.3 ? 1 : rand() < 0.75 ? 2 : 3;
      const activeIdx = Math.floor(rand() * partySize);
      const members = Array.from({ length: partySize }, (_, i) =>
        makeFuzzUnit(`fuzz_p_${b}_${i}`, i === activeIdx ? 'front' : 'back', false),
      );
      const enemies = Array.from({ length: enemyCount }, (_, i) =>
        makeFuzzUnit(`fuzz_e_${b}_${i}`, i === 0 ? 'front' : 'back', true),
      );
      const turn = 1 + Math.floor(rand() * 6);
      const skillCooldowns: Record<string, number> = {};
      for (const foe of enemies) {
        for (const sk of foe.skillIds) {
          if (rand() < 0.2) {
            skillCooldowns[`${foe.uid}:${sk}`] = 1;
          }
        }
      }
      const relics: RelicInstance[] = [];
      if (rand() < 0.5) {
        const rel = relicList[Math.floor(rand() * relicList.length)]!;
        relics.push({ id: rel.id, active: true, charges: 0, maxCharges: 0, triggeredCount: 0 });
      }
      const party = { ...baseBattle.party, activeIndex: activeIdx, members };
      const defenseBp = computeRelicCombatProfile(relics, party, CONTENT_PACK).defenseBp;
      const intents = buildEnemyIntents(
        enemies,
        members[activeIdx],
        turn,
        CONTENT_PACK,
        skillCooldowns,
        members.length,
        members,
        defenseBp,
      );
      const state: RunState = {
        ...baseBattle,
        relics,
        party,
        battle: {
          ...baseBattle.battle!,
          turn,
          enemies,
          enemyIntents: intents,
          skillCooldowns,
          triggeredOnceKeys: [],
        },
      };

      const hashBefore = stateHash(state);
      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      expect(stateHash(state)).toBe(hashBefore);

      for (let benchIdx = 0; benchIdx < members.length; benchIdx += 1) {
        if (benchIdx === activeIdx) continue;
        const fc = vm.party[benchIdx]?.switchForecast;
        expect(fc, `b=${b} bench=${benchIdx}`).toBeDefined();
        const benchUnit = members[benchIdx]!;
        const after = step(state, { type: 'switch_active', memberIndex: benchIdx }, CONTENT_PACK);
        let eventHpDmg = 0;
        let eventBlocked = 0;
        let benchFainted = false;
        for (const ev of after.lastEvents) {
          if (ev.type === 'attack_resolved' && ev.targetUid === benchUnit.uid) {
            eventHpDmg += ev.damage;
            eventBlocked += ev.blockedByShield;
          } else if (ev.type === 'status_damage' && ev.targetUid === benchUnit.uid) {
            eventHpDmg += ev.damage;
            eventBlocked += ev.blockedByShield;
          } else if (ev.type === 'unit_fainted' && ev.uid === benchUnit.uid) {
            benchFainted = true;
          } else if (ev.type === 'phase_changed') {
            break;
          }
        }
        expect(fc!.lethalRisk, `b=${b} bench=${benchIdx} lethalRisk`).toBe(benchFainted);
        if (benchFainted) {
          expect(fc!.estimatedNetDamage, `b=${b} bench=${benchIdx} lethal net`).toBeGreaterThanOrEqual(
            eventHpDmg,
          );
        } else {
          expect(fc!.estimatedNetDamage, `b=${b} bench=${benchIdx} net`).toBe(eventHpDmg);
          expect(fc!.estimatedIncomingDamage, `b=${b} bench=${benchIdx} incoming`).toBe(
            eventHpDmg + eventBlocked,
          );
        }
      }
    }
  });
});

// =============================================================================
// R16 RedTeam R2 Regressions (P1-1, P1-2a/b, P2-3): Strict RED -> GREEN
// =============================================================================

describe('R16 RedTeam R2 parity regressions', () => {
  it('R2 P1-1: calm_hostility from faster echo_lullaby updates simMemberHostility so slower corrode_moss fallback shifts from uni_moss_dew to lethal corrode_spore', () => {
    const eaveSp = CONTENT_PACK.species.find((s) => s.id === 'echo_eave')!;
    const bronzeSp = CONTENT_PACK.species.find((s) => s.id === 'corrode_bronze')!;
    const wellSp = CONTENT_PACK.species.find((s) => s.id === 'echo_well')!;
    const mossSp = CONTENT_PACK.species.find((s) => s.id === 'corrode_moss')!;

    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_r2_1_eave',
      speciesId: eaveSp.id,
      element: eaveSp.element,
      clan: eaveSp.clan,
      row: 'front',
      hp: 80,
      maxHp: 80,
      shield: 0,
      def: 12,
      spd: 16,
      statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
      skillIds: [...eaveSp.skillIds],
    });
    const m1 = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_r2_1_bronze',
      speciesId: bronzeSp.id,
      element: bronzeSp.element, // Metal resists Wood 0.75x -> corrode_spore deals 11 (lethal score 520, between uni_moss_dew 448 and 538!)
      clan: bronzeSp.clan,
      row: 'back',
      hp: 10,
      maxHp: 80,
      shield: 0,
      def: 12,
      spd: 10,
      hostility: 28, // > 20 initially; echo_lullaby reduces 28 -> 14 <= 20!
      statuses: [],
      skillIds: [...bronzeSp.skillIds],
    });
    const foe0 = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_r2_1_well',
      speciesId: wellSp.id,
      element: wellSp.element,
      clan: wellSp.clan,
      row: 'front',
      hp: 30,
      maxHp: 80,
      shield: 0,
      atk: wellSp.baseStats.atk,
      def: wellSp.baseStats.def,
      spd: 12,
      charge: 1,
      skillIds: [...wellSp.skillIds],
    });
    const foe1 = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_r2_1_moss',
      speciesId: mossSp.id,
      element: mossSp.element,
      clan: mossSp.clan,
      row: 'back',
      hp: 40, // After echo_lullaby (+16) -> 56/80 (70% < 72% needsHeal!), so uni_moss_dew scores 538 (> 530) if hostility>20 vs 448 (< 530) once hostility drops 28->14!
      maxHp: 80,
      shield: 0,
      atk: mossSp.baseStats.atk,
      def: mossSp.baseStats.def,
      spd: 8,
      charge: 0,
      skillIds: [...mossSp.skillIds],
    });

    const skillCooldowns = { [`${foe0.uid}:uni_night_tide`]: 1 };
    const state = makeLiveBattle(baseBattle, {
      activeIndex: 0,
      turn: 2,
      members: [m0, m1],
      enemies: [foe0, foe1],
      skillCooldowns,
    });

    expect(state.battle!.enemyIntents[0]?.skillId).toBe('echo_lullaby');
    expect(state.battle!.enemyIntents[1]?.skillId).toBe('corrode_bloom');

    const after = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === foe1.uid && ev.skillId === 'corrode_spore',
      ),
    ).toBe(true);
    expect(after.party.members[1]!.hp).toBe(0);

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const fc = vm.party[1]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc!.lethalRisk).toBe(true);
    expect(fc!.estimatedNetDamage).toBeGreaterThanOrEqual(m1.hp);
  });

  it('R2 P1-2a: surviving ally on_hit (uni_rubble_ward) still fires when promoted ally on_enter KOs AoE caster while another enemy remains alive', () => {
    const bambooSp = CONTENT_PACK.species.find((s) => s.id === 'echo_bamboo')!;
    const steleSp = CONTENT_PACK.species.find((s) => s.id === 'seal_stele')!;
    const saltSp = CONTENT_PACK.species.find((s) => s.id === 'corrode_salt')!;
    const fumeSp = CONTENT_PACK.species.find((s) => s.id === 'corrode_fume')!;

    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_r2_2a_bamboo',
      speciesId: bambooSp.id,
      element: bambooSp.element,
      clan: bambooSp.clan,
      row: 'back',
      hp: 100,
      maxHp: 100,
      shield: 50,
      atk: 20,
      def: 10,
      spd: 12,
      skillIds: [...bambooSp.skillIds],
    });
    const m1 = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_r2_2a_stele',
      speciesId: steleSp.id,
      element: steleSp.element,
      clan: steleSp.clan,
      row: 'front',
      hp: 5,
      maxHp: 100,
      shield: 0,
      atk: 10,
      def: 10,
      spd: 8,
      skillIds: [...steleSp.skillIds],
    });
    const m2 = makeAlly(baseBattle.party.members[2]!, {
      uid: 'ally_r2_2a_salt',
      speciesId: saltSp.id,
      element: saltSp.element,
      clan: saltSp.clan,
      row: 'back',
      hp: 11,
      maxHp: 100,
      shield: 0,
      atk: 10,
      def: 10,
      spd: 10,
      skillIds: [...saltSp.skillIds],
    });
    const foe0 = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_r2_2a_fume0',
      speciesId: fumeSp.id,
      element: fumeSp.element,
      clan: fumeSp.clan,
      row: 'front',
      hp: 5,
      maxHp: 80,
      shield: 0,
      atk: 20,
      def: 10,
      spd: 20,
      charge: 0,
      skillIds: [...fumeSp.skillIds],
    });
    const foe1 = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_r2_2a_fume1',
      speciesId: fumeSp.id,
      element: fumeSp.element,
      clan: fumeSp.clan,
      row: 'back',
      hp: 80,
      maxHp: 80,
      shield: 0,
      atk: 24,
      def: 10,
      spd: 6,
      charge: 0,
      skillIds: [...fumeSp.skillIds],
    });

    const state = makeLiveBattle(baseBattle, {
      activeIndex: 1,
      turn: 1,
      members: [m0, m1, m2],
      enemies: [foe0, foe1],
    });

    const after = step(state, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    expect(after.party.members[2]!.hp).toBeGreaterThan(0);
    const actualHpLoss = m2.hp - after.party.members[2]!.hp;

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const fc = vm.party[2]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc!.lethalRisk).toBe(false);
    expect(fc!.estimatedNetDamage).toBe(actualHpLoss);
  });

  it('R2 P1-2b: surviving ally on_hit (uni_rubble_ward) still fires after even-turn basic_strike sweep when promoted ally on_enter KOs caster while another enemy lives', () => {
    const bambooSp = CONTENT_PACK.species.find((s) => s.id === 'echo_bamboo')!;
    const steleSp = CONTENT_PACK.species.find((s) => s.id === 'seal_stele')!;
    const saltSp = CONTENT_PACK.species.find((s) => s.id === 'corrode_salt')!;
    const fumeSp = CONTENT_PACK.species.find((s) => s.id === 'corrode_fume')!;

    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_r2_2b_bamboo',
      speciesId: bambooSp.id,
      element: bambooSp.element,
      clan: bambooSp.clan,
      row: 'back',
      hp: 100,
      maxHp: 100,
      shield: 50,
      atk: 20,
      def: 10,
      spd: 12,
      skillIds: [...bambooSp.skillIds],
    });
    const m1 = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_r2_2b_stele',
      speciesId: steleSp.id,
      element: steleSp.element,
      clan: steleSp.clan,
      row: 'front',
      hp: 5,
      maxHp: 100,
      shield: 0,
      atk: 10,
      def: 10,
      spd: 8,
      skillIds: [...steleSp.skillIds],
    });
    const m2 = makeAlly(baseBattle.party.members[2]!, {
      uid: 'ally_r2_2b_salt',
      speciesId: saltSp.id,
      element: saltSp.element,
      clan: saltSp.clan,
      row: 'back',
      hp: 18,
      maxHp: 100,
      shield: 0,
      atk: 10,
      def: 10,
      spd: 10,
      skillIds: [...saltSp.skillIds],
    });
    const foe0 = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_r2_2b_sweep_caster',
      speciesId: fumeSp.id,
      element: 'earth',
      clan: 'corrode',
      row: 'front',
      hp: 5,
      maxHp: 80,
      shield: 0,
      atk: 18,
      def: 10,
      spd: 20,
      charge: 0,
      skillIds: ['corrode_gall'], // 0 charge -> basic_strike even-turn sweep!
    });
    const foe1 = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_r2_2b_survivor',
      speciesId: fumeSp.id,
      element: fumeSp.element,
      clan: fumeSp.clan,
      row: 'back',
      hp: 80,
      maxHp: 80,
      shield: 0,
      atk: 24,
      def: 10,
      spd: 6,
      charge: 0,
      skillIds: [...fumeSp.skillIds],
    });

    const state = makeLiveBattle(baseBattle, {
      activeIndex: 1,
      turn: 2, // Even turn -> front foe0 basic_strike sweeps all living party members!
      members: [m0, m1, m2],
      enemies: [foe0, foe1],
    });

    expect(state.battle!.enemyIntents[0]?.skillId).toBe('basic_strike');
    expect(state.battle!.enemyIntents[0]?.targetRow).toBe('all');

    const after = step(state, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    expect(after.party.members[2]!.hp).toBeGreaterThan(0);
    const actualHpLoss = m2.hp - after.party.members[2]!.hp;

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const fc = vm.party[2]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc!.lethalRisk).toBe(false);
    expect(fc!.estimatedNetDamage).toBe(actualHpLoss);
  });

  it('R2 P2-3: legacy non-structured strip_shield skill uses 15000 bp (STRIP_SHIELD_MULT_BP_VIEW), not 16000', () => {
    const legacyStripSkill = {
      id: 'test_legacy_strip_shield',
      name: '破盾试招',
      description: '遗留破盾测试技能',
      element: 'earth' as const,
      trigger: 'active' as const,
      target: 'enemy_active' as const,
      effect: 'strip_shield' as const,
      power: 100,
      cost: { type: 'none' as const, amount: 0 },
    };
    const customPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, legacyStripSkill],
    };

    const m0 = makeAlly(baseBattle.party.members[0]!, {
      uid: 'ally_r2_3_active',
      element: 'earth',
      row: 'front',
      hp: 100,
      maxHp: 100,
      shield: 0,
      def: 10,
      spd: 16,
      skillIds: [],
    });
    // With atk=38, def=10, neutral: totalDamage = 30.
    // At 15000 bp: shieldBreakPower = floor(30 * 15000 / 10000) = 45 -> against shield=30, rem=15, overflow=floor(150000/15000)=10.
    // At 16000 bp (buggy): shieldBreakPower = 48 -> rem=18, overflow=floor(180000/16000)=11!
    const m1 = makeAlly(baseBattle.party.members[1]!, {
      uid: 'ally_r2_3_bench',
      element: 'earth',
      row: 'back',
      hp: 100,
      maxHp: 100,
      shield: 30,
      def: 10,
      spd: 10,
      skillIds: [],
    });
    const foe = makeEnemy(baseBattle.battle!.enemies[0]!, {
      uid: 'foe_r2_3_strip',
      element: 'earth',
      row: 'front',
      hp: 80,
      maxHp: 80,
      atk: 38,
      def: 10,
      spd: 8,
      skillIds: [legacyStripSkill.id],
    });

    const members = [m0, m1];
    const enemies = [foe];
    const intents = buildEnemyIntents(enemies, m0, 1, customPack, {}, members.length, members, 10000);
    const state: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members },
      battle: {
        ...baseBattle.battle!,
        turn: 1,
        enemies,
        enemyIntents: intents,
        skillCooldowns: {},
        triggeredOnceKeys: [],
      },
    };

    const after = step(state, { type: 'switch_active', memberIndex: 1 }, customPack);
    const actualHpLoss = m1.hp - after.party.members[1]!.hp;
    expect(actualHpLoss).toBe(10);

    const vm = projectRunStateToViewModel(state, { content: customPack });
    const fc = vm.party[1]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc!.estimatedNetDamage).toBe(actualHpLoss);
  });
});
