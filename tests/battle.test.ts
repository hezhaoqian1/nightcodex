import { describe, expect, it } from 'vitest';
import {
  BACK_ROW_DAMAGE_BP,
  FRONT_ROW_DAMAGE_BP,
  WUXING_ADVANTAGE_BP,
  WUXING_DISADVANTAGE_BP,
  WUXING_NEUTRAL_BP,
  buildEnemyIntents,
  calculateAttackDamage,
  computePactFactors,
  createEnemyCreature,
  resolveFallbackSpeciesProfile,
  resolveWuXingRelation,
  rowDamageWeightBp,
  wuxingMultiplierBp,
} from '../src/sim/battle';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type DungeonFloor,
  type Element,
  type Input,
  type Point,
  type RelicInstance,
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

function walkIntoEncounter(
  initial: RunState,
  content?: ContentPack,
): { readonly state: RunState; readonly inputs: readonly Input[] } {
  let state = initial;
  const inputs: Input[] = [];
  const target = state.dungeon.encounters.find((e) => !e.resolved);
  expect(target).toBeDefined();
  const targetId = target?.id ?? '';

  for (let guard = 0; guard < 150 && state.phase === 'explore'; guard += 1) {
    const tracked = state.dungeon.encounters.find((e) => e.id === targetId && !e.resolved);
    if (tracked === undefined) break;
    const dir = findNextDirToward(state.dungeon, tracked.pos);
    if (dir === null) break;
    const input: Input = { type: 'move', dir };
    inputs.push(input);
    state = step(state, input, content);
  }
  return { state, inputs };
}

function makeSpecies(
  id: string,
  element: Element,
  clan: SpeciesDef['clan'],
  overrides?: Partial<SpeciesDef>,
): SpeciesDef {
  return {
    id,
    name: id,
    title: '夜墟异兽',
    description: '古庭夜兽测试样本。',
    element,
    clan,
    rarity: 'common',
    preferredRow: 'front',
    baseStats: { maxHp: 60, atk: 24, def: 8, spd: 10 },
    skillIds: ['basic_strike'],
    baseHostility: 10,
    visualSeed: 1,
    silhouetteId: 'ruin_beast',
    accentToken: 'jade',
    ...overrides,
  };
}

describe('sim/battle/wuxing (5-element cycle & row weights)', () => {
  it('enforces all 5 advantages (13500 bp), 5 disadvantages (7500 bp), and 15 neutral pairs (10000 bp)', () => {
    const elements: readonly Element[] = ['metal', 'wood', 'water', 'fire', 'earth'];
    const advantagePairs: readonly (readonly [Element, Element])[] = [
      ['metal', 'wood'],
      ['wood', 'earth'],
      ['earth', 'water'],
      ['water', 'fire'],
      ['fire', 'metal'],
    ];

    let advantageCount = 0;
    let disadvantageCount = 0;
    let neutralCount = 0;

    for (const atk of elements) {
      for (const def of elements) {
        const relation = resolveWuXingRelation(atk, def);
        const bp = wuxingMultiplierBp(relation);
        const isAdv = advantagePairs.some(([a, d]) => a === atk && d === def);
        const isDis = advantagePairs.some(([a, d]) => a === def && d === atk);

        if (isAdv) {
          expect(relation).toBe('advantage');
          expect(bp).toBe(WUXING_ADVANTAGE_BP);
          expect(bp).toBe(13500);
          advantageCount += 1;
        } else if (isDis) {
          expect(relation).toBe('disadvantage');
          expect(bp).toBe(WUXING_DISADVANTAGE_BP);
          expect(bp).toBe(7500);
          disadvantageCount += 1;
        } else {
          expect(relation).toBe('neutral');
          expect(bp).toBe(WUXING_NEUTRAL_BP);
          expect(bp).toBe(10000);
          neutralCount += 1;
        }
      }
    }

    expect(advantageCount).toBe(5);
    expect(disadvantageCount).toBe(5);
    expect(neutralCount).toBe(15);
  });

  it('produces exact integer combat damage ordering advantage (1.35x) > neutral (1.0x) > disadvantage (0.75x)', () => {
    const buildPack = (attackerElement: Element): ContentPack => ({
      version: 1,
      species: [
        makeSpecies('hero_beast', attackerElement, 'echo', {
          baseStats: { maxHp: 80, atk: 24, def: 8, spd: 10 },
        }),
        makeSpecies('target_wood', 'wood', 'corrode', {
          baseStats: { maxHp: 200, atk: 8, def: 8, spd: 6 },
        }),
      ],
      skills: [],
      affixes: [],
      relics: [],
      encounters: [
        { floorMin: 1, floorMax: 1, speciesId: 'target_wood', weight: 5, tier: 'common' },
      ],
    });

    const strikeOnce = (attackerElement: Element) => {
      const content = buildPack(attackerElement);
      const start = createRun(404, {
        starterParty: [{ speciesId: 'hero_beast' }],
        content,
      });
      const { state: battled } = walkIntoEncounter(start, content);
      expect(battled.phase).toBe('battle');
      const after = step(battled, { type: 'use_skill', skillIndex: 0 }, content);
      const playerHit = after.lastEvents.find(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === battled.party.members[0]?.uid,
      );
      expect(playerHit?.type).toBe('attack_resolved');
      return playerHit?.type === 'attack_resolved' ? playerHit : null;
    };

    // raw = floor(24 * 100 / 100) - floor(8 / 2) = 20
    // advantage (metal -> wood): floor(20 * 13500 * 10000 / 1e8) = 27
    // neutral   (wood  -> wood): floor(20 * 10000 * 10000 / 1e8) = 20
    // disadv    (fire  -> wood? wait: wood > earth, metal > wood, so earth -> wood is disadv):
    // earth -> wood: floor(20 * 7500 * 10000 / 1e8) = 15
    const advHit = strikeOnce('metal');
    const neuHit = strikeOnce('wood');
    const disHit = strikeOnce('earth');

    expect(advHit?.relation).toBe('advantage');
    expect(advHit?.damage).toBe(27);
    expect(neuHit?.relation).toBe('neutral');
    expect(neuHit?.damage).toBe(20);
    expect(disHit?.relation).toBe('disadvantage');
    expect(disHit?.damage).toBe(15);
    expect((advHit?.damage ?? 0) > (neuHit?.damage ?? 0)).toBe(true);
    expect((neuHit?.damage ?? 0) > (disHit?.damage ?? 0)).toBe(true);
  });
});

describe('3-beast party, front/back row weights, and fallback wild profiles', () => {
  it('assigns index 0 to front and indices 1..2 to back, applies 10000/6000 bp row weights, and targets front beast', () => {
    expect(rowDamageWeightBp('front')).toBe(FRONT_ROW_DAMAGE_BP);
    expect(rowDamageWeightBp('front')).toBe(10000);
    expect(rowDamageWeightBp('back')).toBe(BACK_ROW_DAMAGE_BP);
    expect(rowDamageWeightBp('back')).toBe(6000);

    const frontCalc = calculateAttackDamage(24, 100, 'water', 8, 'water', 'front');
    const backCalc = calculateAttackDamage(24, 100, 'water', 8, 'water', 'back');
    expect(frontCalc.totalDamage).toBe(20);
    expect(backCalc.totalDamage).toBe(12); // 20 * 6000 / 10000 = 12

    const run = createRun(777, {
      starterParty: [
        { speciesId: 'starter_a' },
        { speciesId: 'starter_b' },
        { speciesId: 'starter_c' },
      ],
    });
    expect(run.party.members.length).toBe(3);
    expect(run.party.activeIndex).toBe(0);
    expect(run.party.members[0]?.row).toBe('front');
    expect(run.party.members[1]?.row).toBe('back');
    expect(run.party.members[2]?.row).toBe('back');

    const { state: battled } = walkIntoEncounter(run);
    expect(battled.phase).toBe('battle');
    const frontHpBefore = battled.party.members[0]?.hp ?? 0;
    const back1HpBefore = battled.party.members[1]?.hp ?? 0;
    const back2HpBefore = battled.party.members[2]?.hp ?? 0;

    const afterTurn = step(battled, { type: 'use_skill', skillIndex: 0 });
    expect(afterTurn.phase).toBe('battle');
    expect((afterTurn.party.members[0]?.hp ?? 0) < frontHpBefore).toBe(true);
    expect(afterTurn.party.members[1]?.hp).toBe(back1HpBefore);
    expect(afterTurn.party.members[2]?.hp).toBe(back2HpBefore);
  });

  it('maps fallback wild and boss species IDs to canonical elements and clans', () => {
    const cases: readonly {
      readonly speciesId: string;
      readonly tier: 'common' | 'boss';
      readonly element: Element;
      readonly clan: SpeciesDef['clan'];
    }[] = [
      { speciesId: 'wild_corrode_01', tier: 'common', element: 'wood', clan: 'corrode' },
      { speciesId: 'wild_seal_01', tier: 'common', element: 'earth', clan: 'seal' },
      { speciesId: 'wild_echo_01', tier: 'common', element: 'water', clan: 'echo' },
      { speciesId: 'wild_ember_01', tier: 'common', element: 'fire', clan: 'ember' },
      { speciesId: 'boss_ruin_warden', tier: 'boss', element: 'metal', clan: 'seal' },
    ];

    for (const c of cases) {
      const unit = createEnemyCreature(
        {
          id: `enc_${c.speciesId}`,
          speciesId: c.speciesId,
          pos: { x: 1, y: 1 },
          tier: c.tier,
          aiState: 'idle',
          aggroRadius: 4,
          resolved: false,
        },
        1,
        1234,
      );
      expect(unit.element).toBe(c.element);
      expect(unit.clan).toBe(c.clan);
      expect(unit.maxCharge).toBe(4);
    }
  });
});

describe('in-battle switch turn consumption & validation', () => {
  it('swaps front/back rows, runs enemy counter-attack against new front beast, and increments turn; ignores invalid switches', () => {
    const run = createRun(2026, {
      starterParty: [
        { speciesId: 'starter_echo' },
        { speciesId: 'starter_seal' },
        { speciesId: 'starter_ember' },
      ],
    });
    const { state: battled } = walkIntoEncounter(run);
    expect(battled.phase).toBe('battle');
    expect(battled.battle?.turn).toBe(1);

    const oldFrontHp = battled.party.members[0]?.hp ?? 0;
    const newFrontHp = battled.party.members[1]?.hp ?? 0;
    const back2Hp = battled.party.members[2]?.hp ?? 0;

    const afterSwitch = step(deepFreeze(battled), { type: 'switch_active', memberIndex: 1 });
    expect(afterSwitch.phase).toBe('battle');
    expect(afterSwitch.party.activeIndex).toBe(1);
    expect(afterSwitch.party.members[0]?.row).toBe('back');
    expect(afterSwitch.party.members[1]?.row).toBe('front');
    expect(afterSwitch.party.members[2]?.row).toBe('back');
    expect(afterSwitch.battle?.turn).toBe(2);

    // Enemy counter-attacked the newly active member (index 1), leaving index 0 & 2 untouched.
    expect(afterSwitch.party.members[0]?.hp).toBe(oldFrontHp);
    expect((afterSwitch.party.members[1]?.hp ?? 0) < newFrontHp).toBe(true);
    expect(afterSwitch.party.members[2]?.hp).toBe(back2Hp);
    expect(afterSwitch.lastEvents[0]).toEqual({
      type: 'active_switched',
      fromIndex: 0,
      toIndex: 1,
    });
    expect(
      afterSwitch.lastEvents.some(
        (ev) =>
          ev.type === 'attack_resolved' && ev.targetUid === afterSwitch.party.members[1]?.uid,
      ),
    ).toBe(true);

    // Invalid switches (already active, out-of-bounds, fainted) do NOT consume turn or trigger counter-attack.
    const sameIdx = step(afterSwitch, { type: 'switch_active', memberIndex: 1 });
    expect(sameIdx.battle?.turn).toBe(2);
    expect(sameIdx.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'switch_active', reason: 'member_already_active' },
    ]);

    const oobIdx = step(afterSwitch, { type: 'switch_active', memberIndex: 5 });
    expect(oobIdx.battle?.turn).toBe(2);
    expect(oobIdx.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'switch_active', reason: 'member_index_out_of_bounds' },
    ]);

    const withFaintedBench: RunState = deepFreeze({
      ...afterSwitch,
      party: {
        ...afterSwitch.party,
        members: afterSwitch.party.members.map((m, i) => (i === 2 ? { ...m, hp: 0 } : m)),
      },
    });
    const faintedSwitch = step(withFaintedBench, { type: 'switch_active', memberIndex: 2 });
    expect(faintedSwitch.battle?.turn).toBe(2);
    expect(faintedSwitch.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'switch_active', reason: 'member_fainted' },
    ]);

    // Pact stays deferred with pact_module_pending; invalid skillIndex is ignored cleanly.
    const pactPending = step(afterSwitch, { type: 'attempt_pact' });
    expect(pactPending.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'attempt_pact', reason: 'pact_module_pending' },
    ]);

    const badSkill = step(afterSwitch, { type: 'use_skill', skillIndex: 2 });
    expect(badSkill.battle?.turn).toBe(2);
    expect(badSkill.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'use_skill', reason: 'skill_index_out_of_bounds' },
    ]);
  });
});

describe('attack, shield break, faint, victory, and Floor 3 boss stairs unlock', () => {
  it('absorbs shield first, breaks boss shield to fulfill bondCondition, resolves encounter, and unlocks boss stairs', () => {
    const content: ContentPack = {
      version: 1,
      species: [
        makeSpecies('iron_striker', 'fire', 'ember', {
          baseStats: { maxHp: 140, atk: 24, def: 12, spd: 12 },
          skillIds: ['flame_cleave'],
        }),
        makeSpecies('boss_iron_guard', 'metal', 'seal', {
          rarity: 'boss',
          baseStats: { maxHp: 65, atk: 12, def: 8, spd: 8 },
          startingShield: 20,
          basePactBp: 1800,
          bondCondition: { kind: 'shield_broken' },
        }),
      ],
      skills: [
        {
          id: 'flame_cleave',
          name: '焚斩',
          description: '火行斩击。',
          element: 'fire',
          clan: 'ember',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 100,
          cost: { type: 'none', amount: 0 },
        },
      ],
      affixes: [],
      relics: [],
      encounters: [
        { floorMin: 1, floorMax: 3, speciesId: 'boss_iron_guard', weight: 5, tier: 'boss' },
      ],
    };

    let state = createRun(9001, {
      starterParty: [{ speciesId: 'iron_striker' }],
      content,
    });

    // Descend cleanly to Floor 3 boss floor.
    for (let targetFloor = 2; targetFloor <= 3; targetFloor += 1) {
      const onStairs: RunState = deepFreeze({
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: state.dungeon.stairsPos,
          stairsUnlocked: true,
        },
      });
      state = step(onStairs, { type: 'descend' }, content);
    }

    expect(state.floor).toBe(3);
    expect(state.dungeon.isBossFloor).toBe(true);
    expect(state.dungeon.stairsUnlocked).toBe(false);

    const bossNode = state.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
    expect(bossNode).toBeDefined();
    if (bossNode === undefined) {
      throw new Error('Expected Floor 3 boss encounter');
    }

    // Approach and bump boss directly.
    const dirs: readonly { readonly dx: number; readonly dy: number; readonly dir: Direction }[] = [
      { dx: 0, dy: 1, dir: 'up' },
      { dx: 0, dy: -1, dir: 'down' },
      { dx: 1, dy: 0, dir: 'left' },
      { dx: -1, dy: 0, dir: 'right' },
    ];
    const spot = dirs.find((d) => {
      const x = bossNode.pos.x + d.dx;
      const y = bossNode.pos.y + d.dy;
      return (
        x >= 0 &&
        x < state.dungeon.width &&
        y >= 0 &&
        y < state.dungeon.height &&
        state.dungeon.tiles[y * state.dungeon.width + x] !== 'wall' &&
        !state.dungeon.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y)
      );
    });
    expect(spot).toBeDefined();
    if (spot === undefined) {
      throw new Error('Expected walkable tile adjacent to boss');
    }

    const beforeBoss: RunState = deepFreeze({
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: bossNode.pos.x + spot.dx, y: bossNode.pos.y + spot.dy },
      },
    });
    let battleState = step(beforeBoss, { type: 'move', dir: spot.dir }, content);
    expect(battleState.phase).toBe('battle');
    expect(battleState.battle?.isBoss).toBe(true);
    expect(battleState.battle?.enemies[0]?.shield).toBe(20);
    expect(battleState.battle?.pactFactors.conditionMet).toBe(false);
    expect(battleState.battle?.pactTargetUid).toBe(battleState.battle?.enemies[0]?.uid);

    // Check enemy intent estimatedDamage matches actual counter-attack damage!
    const expectedEnemyDmg = battleState.battle?.enemyIntents[0]?.estimatedDamage ?? -1;
    const playerHpBefore = battleState.party.members[0]?.hp ?? 0;

    // Turn 1: fire (atk 24) vs metal (def 8, shield 20) -> raw 20, 1.35x => 27 total dmg:
    // 20 blocked by shield -> shield breaks -> 7 HP damage!
    battleState = step(deepFreeze(battleState), { type: 'use_skill', skillIndex: 0 }, content);
    expect(battleState.phase).toBe('battle');
    expect(battleState.battle?.enemyShieldBroken).toBe(true);
    expect(battleState.battle?.enemies[0]?.shield).toBe(0);
    expect(battleState.battle?.enemies[0]?.hp).toBe(58);
    expect(battleState.battle?.pactFactors.conditionMet).toBe(true);
    expect(battleState.stats.damageDealt).toBe(7);

    const playerHit = battleState.lastEvents[0];
    expect(playerHit).toMatchObject({
      type: 'attack_resolved',
      skillId: 'flame_cleave',
      damage: 7,
      blockedByShield: 20,
      relation: 'advantage',
      isCrit: false,
    });
    expect(battleState.lastEvents[1]).toEqual({
      type: 'shield_broken',
      targetUid: battleState.battle?.enemies[0]?.uid,
    });
    expect(playerHpBefore - (battleState.party.members[0]?.hp ?? 0)).toBe(expectedEnemyDmg);

    // Finish the boss in subsequent turns -> victory returns to explore and unlocks Floor 3 stairs!
    for (let guard = 0; guard < 10 && battleState.phase === 'battle'; guard += 1) {
      battleState = step(deepFreeze(battleState), { type: 'use_skill', skillIndex: 0 }, content);
    }

    expect(battleState.phase).toBe('explore');
    expect(battleState.battle).toBeNull();
    expect(battleState.stats.battlesWon).toBe(1);
    expect(battleState.dungeon.encounters.find((e) => e.id === bossNode.id)?.resolved).toBe(true);
    expect(battleState.dungeon.stairsUnlocked).toBe(true);
    expect(
      battleState.lastEvents.some((ev) => ev.type === 'unit_fainted' && ev.side === 'enemy'),
    ).toBe(true);
    expect(battleState.lastEvents[battleState.lastEvents.length - 1]).toEqual({
      type: 'phase_changed',
      from: 'battle',
      to: 'explore',
    });
  });
});

describe('player faint, auto-switch, gameover, and restart', () => {
  it('auto-switches on front beast faint, transitions to gameover when party wipes, and restores party on restart preserving codex', () => {
    const content: ContentPack = {
      version: 1,
      species: [
        makeSpecies('glass_one', 'wood', 'corrode', {
          baseStats: { maxHp: 10, atk: 5, def: 2, spd: 8 },
        }),
        makeSpecies('glass_two', 'wood', 'corrode', {
          baseStats: { maxHp: 12, atk: 5, def: 2, spd: 8 },
        }),
        makeSpecies('iron_reaper', 'metal', 'seal', {
          baseStats: { maxHp: 120, atk: 40, def: 10, spd: 10 },
        }),
      ],
      skills: [],
      affixes: [],
      relics: [],
      encounters: [
        { floorMin: 1, floorMax: 1, speciesId: 'iron_reaper', weight: 5, tier: 'common' },
      ],
    };

    const start = createRun(31415, {
      starterParty: [{ speciesId: 'glass_one' }, { speciesId: 'glass_two' }],
      content,
    });
    const { state: battled } = walkIntoEncounter(start, content);
    expect(battled.phase).toBe('battle');
    expect(battled.codex.entries['iron_reaper']?.seenCount).toBe(1);

    // Turn 1: glass_one attacks and survives until iron_reaper one-shots it -> auto-switch to glass_two!
    const afterFirstFaint = step(
      deepFreeze(battled),
      { type: 'use_skill', skillIndex: 0 },
      content,
    );
    expect(afterFirstFaint.phase).toBe('battle');
    expect(afterFirstFaint.stats.creaturesLost).toBe(1);
    expect(afterFirstFaint.party.members[0]?.hp).toBe(0);
    expect(afterFirstFaint.party.members[0]?.row).toBe('back');
    expect(afterFirstFaint.party.activeIndex).toBe(1);
    expect(afterFirstFaint.party.members[1]?.row).toBe('front');
    expect(
      afterFirstFaint.lastEvents.some(
        (ev) =>
          ev.type === 'unit_fainted' &&
          ev.side === 'player' &&
          ev.uid === battled.party.members[0]?.uid,
      ),
    ).toBe(true);
    expect(
      afterFirstFaint.lastEvents.some(
        (ev) => ev.type === 'active_switched' && ev.fromIndex === 0 && ev.toIndex === 1,
      ),
    ).toBe(true);

    // Turn 2: glass_two is felled by iron_reaper -> gameover!
    const gameOver = step(
      deepFreeze(afterFirstFaint),
      { type: 'use_skill', skillIndex: 0 },
      content,
    );
    expect(gameOver.phase).toBe('gameover');
    expect(gameOver.battle).toBeNull();
    expect(gameOver.stats.creaturesLost).toBe(2);
    // Overkill damage is clamped to actual target HP (10 + 12 = 22), never exceeding target HP.
    expect(gameOver.stats.damageTaken).toBe(22);
    expect(gameOver.stats.deathFloor).toBe(1);
    expect(gameOver.stats.deathCause).toBe('iron_reaper');
    expect(gameOver.lastEvents[gameOver.lastEvents.length - 1]).toEqual({
      type: 'phase_changed',
      from: 'battle',
      to: 'gameover',
    });

    // Restart restores full-HP party on Floor 1 while preserving codex!
    const restarted = step(deepFreeze(gameOver), { type: 'restart', seed: 27182 }, content);
    expect(restarted.phase).toBe('explore');
    expect(restarted.floor).toBe(1);
    expect(restarted.battle).toBeNull();
    expect(restarted.party.activeIndex).toBe(0);
    expect(restarted.party.members[0]?.hp).toBe(10);
    expect(restarted.party.members[0]?.row).toBe('front');
    expect(restarted.party.members[1]?.hp).toBe(12);
    expect(restarted.party.members[1]?.row).toBe('back');
    expect(restarted.stats.deathFloor).toBeNull();
    expect(restarted.stats.deathCause).toBeNull();
    expect(restarted.stats.newlyPactedSpeciesIds).toEqual([]);
    expect(restarted.codex.entries['iron_reaper']?.seenCount).toBe(1);
  });
});

describe('v1.1 UI display fields, weaknessBp calibration, and ContentPack wiring', () => {
  it('populates maxCharge, pactTargetUid, newlyPactedSpeciesIds, RelicInstance fields, weaknessBp = 800, and custom ContentPack stats/skills', () => {
    const content: ContentPack = {
      version: 1,
      species: [
        makeSpecies('custom_hero', 'water', 'echo', {
          baseStats: { maxHp: 90, atk: 20, def: 10, spd: 12 },
          startingShield: 14,
          skillIds: ['heavy_surge'],
        }),
        makeSpecies('custom_foe', 'fire', 'ember', {
          baseStats: { maxHp: 110, atk: 11, def: 6, spd: 7 },
          startingShield: 8,
          basePactBp: 3200,
          baseHostility: 10,
        }),
      ],
      skills: [
        {
          id: 'heavy_surge',
          name: '潮涌重击',
          description: '水行高倍率技能。',
          element: 'water',
          clan: 'echo',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 150,
          cost: { type: 'none', amount: 0 },
        },
      ],
      affixes: [],
      relics: [],
      encounters: [
        { floorMin: 1, floorMax: 1, speciesId: 'custom_foe', weight: 5, tier: 'common' },
      ],
    };

    const run = createRun(5050, {
      starterParty: [{ speciesId: 'custom_hero' }],
      content,
    });
    expect(run.party.members[0]?.maxCharge).toBe(4);
    expect(run.party.members[0]?.shield).toBe(14);
    expect(run.stats.newlyPactedSpeciesIds).toEqual([]);

    const testRelics: readonly RelicInstance[] = [
      { id: 'relic_lantern', active: true, charges: 2, maxCharges: 3, triggeredCount: 1 },
      { id: 'relic_jade_charm', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
    ];
    const relicState: RunState = {
      ...run,
      relics: testRelics,
    };
    const roundTrippedRelicState = JSON.parse(JSON.stringify(relicState)) as RunState;
    expect(stateHash(roundTrippedRelicState)).toBe(stateHash(relicState));
    expect(roundTrippedRelicState.relics[1]?.maxCharges).toBeNull();

    const { state: battled } = walkIntoEncounter(run, content);
    expect(battled.phase).toBe('battle');
    const foe = battled.battle?.enemies[0] as CreatureInstance;
    expect(foe.element).toBe('fire');
    expect(foe.maxHp).toBe(110);
    expect(foe.shield).toBe(8);
    expect(foe.maxCharge).toBe(4);
    expect(battled.battle?.pactTargetUid).toBe(foe.uid);
    expect(battled.battle?.pactFactors.breakdown.baseBp).toBe(3200);

    // Calibrated weaknessBp = weakness * 800
    const withWeakness = computePactFactors(
      { ...foe, weakness: 3 },
      battled.party,
      battled.floorHostility,
      false,
      false,
      1,
      content,
    );
    expect(withWeakness.breakdown.weaknessBp).toBe(2400);
    expect(withWeakness.breakdown.baseBp).toBe(3200);

    // Custom skill power 150 & element water vs fire:
    // raw = floor(20 * 150 / 100) - floor(6 / 2) = 30 - 3 = 27
    // water > fire (13500 bp), front (10000 bp) => floor(27 * 13500 * 10000 / 1e8) = 36
    // shield 8 blocked => 28 HP damage!
    const afterStrike = step(deepFreeze(battled), { type: 'use_skill', skillIndex: 0 }, content);
    const attackEvent = afterStrike.lastEvents[0];
    expect(attackEvent).toMatchObject({
      type: 'attack_resolved',
      skillId: 'heavy_surge',
      relation: 'advantage',
      blockedByShield: 8,
      damage: 28,
    });
  });
});

describe('deep-freeze purity & deterministic full battle replay', () => {
  it('replays explore -> battle -> attack -> switch -> attack -> win with identical stateHash across JSON round-trip', () => {
    const loadout = {
      starterParty: [
        { speciesId: 'starter_echo' },
        { speciesId: 'starter_ember' },
        { speciesId: 'starter_seal' },
      ],
    };

    const initial = deepFreeze(createRun(20261129, loadout));
    const { state: enteredBattle, inputs: walkInputs } = walkIntoEncounter(initial);
    expect(enteredBattle.phase).toBe('battle');

    const battleInputs: Input[] = [];
    let current = deepFreeze(enteredBattle);

    // 1. Attack
    battleInputs.push({ type: 'use_skill', skillIndex: 0 });
    current = deepFreeze(step(current, { type: 'use_skill', skillIndex: 0 }));
    expect(current.phase).toBe('battle');

    // Capture mid-battle JSON snapshot!
    const midBattleIndex = walkInputs.length + battleInputs.length;
    const midBattleJson = JSON.stringify(current);

    // 2. Switch in battle (consumes turn)
    battleInputs.push({ type: 'switch_active', memberIndex: 1 });
    current = deepFreeze(step(current, { type: 'switch_active', memberIndex: 1 }));
    expect(current.phase).toBe('battle');

    // 3. Keep attacking until victory
    for (let guard = 0; guard < 15 && current.phase === 'battle'; guard += 1) {
      const atkInput: Input = { type: 'use_skill', skillIndex: 0 };
      battleInputs.push(atkInput);
      current = deepFreeze(step(current, atkInput));
    }
    expect(current.phase).toBe('explore');
    expect(current.stats.battlesWon).toBe(1);

    // Full replay from seed twice + JSON round-trip branch from mid-battle -> identical hashes every step!
    const allInputs: readonly Input[] = [...walkInputs, ...battleInputs];
    let replayA = deepFreeze(createRun(20261129, loadout));
    let replayB = deepFreeze(createRun(20261129, loadout));
    let restored: RunState | null = null;

    expect(stateHash(replayA)).toBe(stateHash(replayB));

    for (let i = 0; i < allInputs.length; i += 1) {
      const input = allInputs[i] as Input;
      replayA = deepFreeze(step(replayA, input));
      replayB = deepFreeze(step(replayB, input));
      expect(stateHash(replayA)).toBe(stateHash(replayB));

      if (i + 1 === midBattleIndex) {
        restored = deepFreeze(JSON.parse(midBattleJson) as RunState);
        expect(stateHash(restored)).toBe(stateHash(replayA));
      } else if (restored !== null) {
        restored = deepFreeze(step(restored, input));
        expect(stateHash(restored)).toBe(stateHash(replayA));
      }
    }

    expect(stateHash(replayA)).toBe(stateHash(current));
    expect(restored).not.toBeNull();
    if (restored !== null) {
      expect(stateHash(restored)).toBe(stateHash(current));
    }
  });

  it('isolates bondCondition from external ContentPack mutation and covers multi-enemy targeting, bond conditions, partial shields, and min-damage floor', () => {
    // 1. Minimum-damage-1 floor (def >> atk and raw = 1 with disadvantage + back row)
    expect(calculateAttackDamage(2, 50, 'wood', 100, 'metal', 'back')).toEqual({
      relation: 'disadvantage',
      totalDamage: 1,
    });

    // 2. ContentPack bondCondition mutation isolation + float value sanitization
    const mutableBond: { kind: 'min_weakness'; value: number } = { kind: 'min_weakness', value: 2.9 };
    const pack: ContentPack = {
      version: 1,
      species: [
        makeSpecies('hero_iso', 'water', 'echo', {
          baseStats: { maxHp: 60, atk: 12, def: 6, spd: 8 },
        }),
        makeSpecies('foe_iso', 'fire', 'ember', {
          baseStats: { maxHp: 40, atk: 8, def: 4, spd: 6 },
          startingShield: 30,
          bondCondition: mutableBond,
        }),
      ],
      skills: [],
      affixes: [],
      relics: [],
      encounters: [{ floorMin: 1, floorMax: 1, speciesId: 'foe_iso', weight: 5, tier: 'common' }],
    };

    const run = createRun(6060, { starterParty: [{ speciesId: 'hero_iso' }], content: pack });
    const { state: inBattle } = walkIntoEncounter(run, pack);
    expect(inBattle.battle?.pactFactors.bondCondition).toEqual({ kind: 'min_weakness', value: 2 });
    expect(inBattle.battle?.pactFactors.conditionMet).toBe(false);

    const hashBeforeExternalMutation = stateHash(inBattle);
    mutableBond.value = 999;
    expect(stateHash(inBattle)).toBe(hashBeforeExternalMutation);
    expect(inBattle.battle?.pactFactors.bondCondition).toEqual({ kind: 'min_weakness', value: 2 });

    // 3. Partial shield absorption without breaking (blockedByShield > 0, hpDamage === 0, no shield_broken)
    // atk 12, def 4 -> raw 10, water>fire 13500 bp -> 13 damage vs 30 shield -> 17 shield left, 0 HP damage.
    const afterPartial = step(deepFreeze(inBattle), { type: 'use_skill', skillIndex: 0 }, pack);
    const partialAtk = afterPartial.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === inBattle.party.members[0]?.uid,
    );
    expect(partialAtk).toMatchObject({
      type: 'attack_resolved',
      damage: 0,
      blockedByShield: 13,
      relation: 'advantage',
    });
    expect(afterPartial.lastEvents.some((ev) => ev.type === 'shield_broken')).toBe(false);
    expect(afterPartial.battle?.enemies[0]?.shield).toBe(17);
    expect(afterPartial.battle?.enemies[0]?.hp).toBe(40);

    // 4. Multi-enemy targetIndex validation, retargeting pactTargetUid, clear_adds, hp_below_pct, min_weakness
    const baseEnemy = inBattle.battle?.enemies[0] as CreatureInstance;
    const bossLead: CreatureInstance = {
      ...baseEnemy,
      uid: 'enemy_lead',
      speciesId: 'lead_clear_adds',
      element: 'earth',
      hp: 50,
      maxHp: 50,
      shield: 0,
      atk: 8,
      def: 2,
    };
    const fragileAdd: CreatureInstance = {
      ...baseEnemy,
      uid: 'enemy_add',
      speciesId: 'add_minion',
      element: 'fire',
      hp: 5,
      maxHp: 5,
      shield: 0,
      atk: 6,
      def: 0,
    };
    const multiPack: ContentPack = {
      version: 1,
      species: [
        makeSpecies('lead_clear_adds', 'earth', 'seal', {
          baseStats: { maxHp: 50, atk: 8, def: 2, spd: 6 },
          bondCondition: { kind: 'clear_adds' },
        }),
        makeSpecies('foe_hp_check', 'earth', 'seal', {
          baseStats: { maxHp: 40, atk: 8, def: 2, spd: 6 },
          bondCondition: { kind: 'hp_below_pct', value: 50 },
        }),
      ],
      skills: [],
      affixes: [],
      relics: [],
      encounters: [],
    };

    const multiBattleState: RunState = deepFreeze({
      ...inBattle,
      battle: {
        ...inBattle.battle!,
        enemies: [fragileAdd, bossLead],
        pactTargetUid: fragileAdd.uid,
      },
    });

    // Invalid targetIndex cases
    expect(
      step(multiBattleState, { type: 'use_skill', skillIndex: 0, targetIndex: -1 }, multiPack).lastEvents,
    ).toEqual([{ type: 'action_ignored', inputType: 'use_skill', reason: 'target_index_out_of_bounds' }]);
    expect(
      step(multiBattleState, { type: 'use_skill', skillIndex: 0, targetIndex: 1.5 }, multiPack).lastEvents,
    ).toEqual([{ type: 'action_ignored', inputType: 'use_skill', reason: 'target_index_out_of_bounds' }]);
    expect(
      step(multiBattleState, { type: 'use_skill', skillIndex: 0, targetIndex: 2 }, multiPack).lastEvents,
    ).toEqual([{ type: 'action_ignored', inputType: 'use_skill', reason: 'target_index_out_of_bounds' }]);

    // Defeat enemy 0 (fragileAdd) -> pactTargetUid retargets to enemy 1 (bossLead) & clear_adds flips true!
    const afterAddDown = step(
      multiBattleState,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      multiPack,
    );
    expect(afterAddDown.battle?.enemies[0]?.hp).toBe(0);
    expect(afterAddDown.battle?.enemies[1]?.hp).toBe(50);
    expect(afterAddDown.battle?.pactTargetUid).toBe(bossLead.uid);
    expect(afterAddDown.battle?.pactFactors.bondCondition).toEqual({ kind: 'clear_adds' });
    expect(afterAddDown.battle?.pactFactors.conditionMet).toBe(true);

    // Targeting the now-fainted enemy 0 returns target_fainted
    expect(
      step(deepFreeze(afterAddDown), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, multiPack).lastEvents,
    ).toEqual([{ type: 'action_ignored', inputType: 'use_skill', reason: 'target_fainted' }]);

    // Both clear_adds with 2 living enemies, hp_below_pct boundary (50% false vs 47.5% true), and min_weakness
    const twoAliveClear = computePactFactors(bossLead, inBattle.party, 0, false, false, 2, multiPack);
    expect(twoAliveClear.conditionMet).toBe(false);

    const hpAtExactHalf = computePactFactors(
      { ...bossLead, speciesId: 'foe_hp_check', hp: 20, maxHp: 40 },
      inBattle.party,
      0,
      false,
      false,
      1,
      multiPack,
    );
    expect(hpAtExactHalf.conditionMet).toBe(false);

    const hpBelowHalf = computePactFactors(
      { ...bossLead, speciesId: 'foe_hp_check', hp: 19, maxHp: 40 },
      inBattle.party,
      0,
      false,
      false,
      1,
      multiPack,
    );
    expect(hpBelowHalf.conditionMet).toBe(true);

    mutableBond.value = 2;
    const weaknessUnmet = computePactFactors(
      { ...baseEnemy, weakness: 1 },
      inBattle.party,
      0,
      false,
      false,
      1,
      pack,
    );
    expect(weaknessUnmet.conditionMet).toBe(false);

    const weaknessMet = computePactFactors(
      { ...baseEnemy, weakness: 2 },
      inBattle.party,
      0,
      false,
      false,
      1,
      pack,
    );
    expect(weaknessMet.conditionMet).toBe(true);
  });
});

describe('telegraphed back-row sweep intent (targetRow: front vs all) & canonical starter fallback profiles', () => {
  it('alternates targetRow between front (odd turns) and all (even turns), hitting front at 100% and back at 60% with per-target attack_resolved events', () => {
    const content: ContentPack = {
      version: 1,
      species: [
        makeSpecies('ally_a', 'water', 'echo', {
          baseStats: { maxHp: 100, atk: 10, def: 8, spd: 8 },
        }),
        makeSpecies('ally_b', 'water', 'echo', {
          baseStats: { maxHp: 100, atk: 10, def: 8, spd: 8 },
        }),
        makeSpecies('ally_c', 'water', 'echo', {
          baseStats: { maxHp: 100, atk: 10, def: 8, spd: 8 },
        }),
        makeSpecies('sweep_foe', 'water', 'echo', {
          baseStats: { maxHp: 300, atk: 24, def: 8, spd: 8 },
        }),
      ],
      skills: [],
      affixes: [],
      relics: [],
      encounters: [
        { floorMin: 1, floorMax: 1, speciesId: 'sweep_foe', weight: 5, tier: 'common' },
      ],
    };

    const start = createRun(8080, {
      starterParty: [{ speciesId: 'ally_a' }, { speciesId: 'ally_b' }, { speciesId: 'ally_c' }],
      content,
    });
    expect(start.party.members.map((m) => m.row)).toEqual(['front', 'back', 'back']);

    const { state: turn1State } = walkIntoEncounter(start, content);
    expect(turn1State.phase).toBe('battle');
    expect(turn1State.battle?.turn).toBe(1);
    expect(turn1State.battle?.enemyIntents[0]?.targetRow).toBe('front');
    // raw = 24 - 4 = 20; neutral water vs water, front 10000 bp -> 20
    expect(turn1State.battle?.enemyIntents[0]?.estimatedDamage).toBe(20);

    const foeUid = turn1State.battle?.enemies[0]?.uid ?? '';
    const m0Uid = turn1State.party.members[0]?.uid ?? '';
    const m1Uid = turn1State.party.members[1]?.uid ?? '';
    const m2Uid = turn1State.party.members[2]?.uid ?? '';

    // Direct buildEnemyIntents cadence check
    const directTurn1 = buildEnemyIntents(
      turn1State.battle?.enemies ?? [],
      turn1State.party.members[0],
      1,
      content,
    );
    const directTurn2 = buildEnemyIntents(
      turn1State.battle?.enemies ?? [],
      turn1State.party.members[0],
      2,
      content,
    );
    expect(directTurn1[0]?.targetRow).toBe('front');
    expect(directTurn2[0]?.targetRow).toBe('all');

    // Turn 1 (odd -> 'front'): only active front beast takes damage; back-row beasts keep full HP
    const turn2State = step(deepFreeze(turn1State), { type: 'use_skill', skillIndex: 0 }, content);
    expect(turn2State.phase).toBe('battle');
    expect(turn2State.party.members[0]?.hp).toBe(80);
    expect(turn2State.party.members[1]?.hp).toBe(100);
    expect(turn2State.party.members[2]?.hp).toBe(100);

    const turn1EnemyHits = turn2State.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === foeUid,
    );
    expect(turn1EnemyHits).toHaveLength(1);
    expect(turn1EnemyHits[0]).toMatchObject({ targetUid: m0Uid, damage: 20 });

    // Turn 2 intent telegraphs two-row sweep ('all') with front estimatedDamage = 20
    expect(turn2State.battle?.turn).toBe(2);
    expect(turn2State.battle?.enemyIntents[0]?.targetRow).toBe('all');
    expect(turn2State.battle?.enemyIntents[0]?.estimatedDamage).toBe(20);

    // Turn 2 (even -> 'all'): front takes 20 (100%), each back takes 12 (60%), separate attack_resolved each
    const turn3State = step(deepFreeze(turn2State), { type: 'use_skill', skillIndex: 0 }, content);
    expect(turn3State.phase).toBe('battle');
    expect(turn3State.party.members[0]?.hp).toBe(60);
    expect(turn3State.party.members[1]?.hp).toBe(88);
    expect(turn3State.party.members[2]?.hp).toBe(88);
    expect(turn3State.stats.damageTaken).toBe(20 + 20 + 12 + 12);

    const turn2EnemyHits = turn3State.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === foeUid,
    );
    expect(turn2EnemyHits).toHaveLength(3);
    expect(
      turn2EnemyHits.map((ev) =>
        ev.type === 'attack_resolved' ? { targetUid: ev.targetUid, damage: ev.damage } : null,
      ),
    ).toEqual([
      { targetUid: m0Uid, damage: 20 },
      { targetUid: m1Uid, damage: 12 },
      { targetUid: m2Uid, damage: 12 },
    ]);
    const frontHitDmg =
      turn2EnemyHits[0]?.type === 'attack_resolved' ? turn2EnemyHits[0].damage : 0;
    const backHitDmg =
      turn2EnemyHits[1]?.type === 'attack_resolved' ? turn2EnemyHits[1].damage : 0;
    expect(backHitDmg).toBeLessThan(frontHitDmg);

    // Turn 3 telegraphs 'front' again
    expect(turn3State.battle?.turn).toBe(3);
    expect(turn3State.battle?.enemyIntents[0]?.targetRow).toBe('front');

    const turn4State = step(deepFreeze(turn3State), { type: 'use_skill', skillIndex: 0 }, content);
    expect(turn4State.party.members[0]?.hp).toBe(40);
    expect(turn4State.party.members[1]?.hp).toBe(88);
    expect(turn4State.party.members[2]?.hp).toBe(88);
    expect(turn4State.battle?.turn).toBe(4);
    expect(turn4State.battle?.enemyIntents[0]?.targetRow).toBe('all');

    // Switching to index 1 on Turn 4 ('all'): hits new active front (index 1) first, then bench indices 0, 2
    const turn5State = step(
      deepFreeze(turn4State),
      { type: 'switch_active', memberIndex: 1 },
      content,
    );
    expect(turn5State.party.activeIndex).toBe(1);
    expect(turn5State.party.members[1]?.hp).toBe(68);
    expect(turn5State.party.members[0]?.hp).toBe(28);
    expect(turn5State.party.members[2]?.hp).toBe(76);
    const turn4EnemyHits = turn5State.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === foeUid,
    );
    expect(
      turn4EnemyHits.map((ev) =>
        ev.type === 'attack_resolved' ? { targetUid: ev.targetUid, damage: ev.damage } : null,
      ),
    ).toEqual([
      { targetUid: m1Uid, damage: 20 },
      { targetUid: m0Uid, damage: 12 },
      { targetUid: m2Uid, damage: 12 },
    ]);
  });

  it('handles back-row faint during Turn 2 sweep while front survives and keeps activeIndex unchanged', () => {
    const content: ContentPack = {
      version: 1,
      species: [
        makeSpecies('front_tank', 'water', 'echo', {
          baseStats: { maxHp: 100, atk: 10, def: 8, spd: 8 },
        }),
        makeSpecies('fragile_back', 'water', 'echo', {
          baseStats: { maxHp: 8, atk: 10, def: 8, spd: 8 },
        }),
        makeSpecies('steady_back', 'water', 'echo', {
          baseStats: { maxHp: 100, atk: 10, def: 8, spd: 8 },
        }),
        makeSpecies('sweep_hound', 'water', 'echo', {
          baseStats: { maxHp: 300, atk: 24, def: 8, spd: 8 },
        }),
      ],
      skills: [],
      affixes: [],
      relics: [],
      encounters: [
        { floorMin: 1, floorMax: 1, speciesId: 'sweep_hound', weight: 5, tier: 'common' },
      ],
    };

    const start = createRun(8081, {
      starterParty: [
        { speciesId: 'front_tank' },
        { speciesId: 'fragile_back' },
        { speciesId: 'steady_back' },
      ],
      content,
    });
    const { state: turn1 } = walkIntoEncounter(start, content);
    const turn2 = step(deepFreeze(turn1), { type: 'use_skill', skillIndex: 0 }, content);
    expect(turn2.party.members[1]?.hp).toBe(8);
    expect(turn2.battle?.enemyIntents[0]?.targetRow).toBe('all');

    const turn3 = step(deepFreeze(turn2), { type: 'use_skill', skillIndex: 0 }, content);
    expect(turn3.phase).toBe('battle');
    expect(turn3.party.activeIndex).toBe(0);
    expect(turn3.party.members[0]?.row).toBe('front');
    expect(turn3.party.members[0]?.hp).toBe(60);
    expect(turn3.party.members[1]?.hp).toBe(0);
    expect(turn3.party.members[2]?.hp).toBe(88);
    expect(turn3.stats.creaturesLost).toBe(1);
    expect(
      turn3.lastEvents.some(
        (ev) =>
          ev.type === 'unit_fainted' &&
          ev.side === 'player' &&
          ev.uid === turn1.party.members[1]?.uid,
      ),
    ).toBe(true);
    expect(turn3.lastEvents.some((ev) => ev.type === 'active_switched')).toBe(false);

    // Subsequent Turn 4 sweep skips the fainted back-row beast cleanly
    const foeUid = turn1.battle?.enemies[0]?.uid ?? '';
    const turn4 = step(deepFreeze(turn3), { type: 'use_skill', skillIndex: 0 }, content);
    const turn5 = step(deepFreeze(turn4), { type: 'use_skill', skillIndex: 0 }, content);
    const turn4Hits = turn5.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === foeUid,
    );
    expect(turn4Hits).toHaveLength(2);
    expect(
      turn4Hits.map((ev) => (ev.type === 'attack_resolved' ? ev.targetUid : '')),
    ).toEqual([turn1.party.members[0]?.uid, turn1.party.members[2]?.uid]);
  });

  it('resolves simultaneous front + back faint on Turn 2 sweep without double-hitting promoted bench beast, cleanly triggering auto-switch or gameover', () => {
    const content: ContentPack = {
      version: 1,
      species: [
        makeSpecies('front_fragile', 'water', 'echo', {
          baseStats: { maxHp: 30, atk: 10, def: 8, spd: 8 },
        }),
        makeSpecies('back_fragile', 'water', 'echo', {
          baseStats: { maxHp: 10, atk: 10, def: 8, spd: 8 },
        }),
        makeSpecies('back_survivor', 'water', 'echo', {
          baseStats: { maxHp: 100, atk: 10, def: 8, spd: 8 },
        }),
        makeSpecies('sweep_warden', 'water', 'echo', {
          baseStats: { maxHp: 300, atk: 24, def: 8, spd: 8 },
        }),
      ],
      skills: [],
      affixes: [],
      relics: [],
      encounters: [
        { floorMin: 1, floorMax: 1, speciesId: 'sweep_warden', weight: 5, tier: 'common' },
      ],
    };

    // Case A: Front + back_1 both faint on Turn 2 sweep; back_2 takes ONLY one 60% hit (12 dmg) and promotes cleanly
    const autoSwitchRun = createRun(8082, {
      starterParty: [
        { speciesId: 'front_fragile' },
        { speciesId: 'back_fragile' },
        { speciesId: 'back_survivor' },
      ],
      content,
    });
    const { state: asTurn1 } = walkIntoEncounter(autoSwitchRun, content);
    const foeUid = asTurn1.battle?.enemies[0]?.uid ?? '';
    const m0Uid = asTurn1.party.members[0]?.uid ?? '';
    const m1Uid = asTurn1.party.members[1]?.uid ?? '';
    const m2Uid = asTurn1.party.members[2]?.uid ?? '';

    const asTurn2 = step(deepFreeze(asTurn1), { type: 'use_skill', skillIndex: 0 }, content);
    expect(asTurn2.party.members[0]?.hp).toBe(10);
    expect(asTurn2.party.members[1]?.hp).toBe(10);
    expect(asTurn2.party.members[2]?.hp).toBe(100);
    expect(asTurn2.battle?.enemyIntents[0]?.targetRow).toBe('all');

    const asTurn3 = step(deepFreeze(asTurn2), { type: 'use_skill', skillIndex: 0 }, content);
    expect(asTurn3.phase).toBe('battle');
    expect(asTurn3.party.members[0]?.hp).toBe(0);
    expect(asTurn3.party.members[1]?.hp).toBe(0);
    expect(asTurn3.party.members[2]?.hp).toBe(88);
    expect(asTurn3.party.activeIndex).toBe(2);
    expect(asTurn3.party.members[0]?.row).toBe('back');
    expect(asTurn3.party.members[1]?.row).toBe('back');
    expect(asTurn3.party.members[2]?.row).toBe('front');
    expect(asTurn3.stats.creaturesLost).toBe(2);

    const survivorHits = asTurn3.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === foeUid && ev.targetUid === m2Uid,
    );
    expect(survivorHits).toHaveLength(1);
    expect(survivorHits[0]).toMatchObject({ damage: 12 });

    const faintIdx0 = asTurn3.lastEvents.findIndex(
      (ev) => ev.type === 'unit_fainted' && ev.uid === m0Uid,
    );
    const faintIdx1 = asTurn3.lastEvents.findIndex(
      (ev) => ev.type === 'unit_fainted' && ev.uid === m1Uid,
    );
    const switchIdx = asTurn3.lastEvents.findIndex(
      (ev) => ev.type === 'active_switched' && ev.fromIndex === 0 && ev.toIndex === 2,
    );
    expect(faintIdx0).toBeGreaterThan(-1);
    expect(faintIdx1).toBeGreaterThan(faintIdx0);
    expect(switchIdx).toBeGreaterThan(faintIdx1);

    // Case B: Simultaneous front + back wipe on Turn 2 sweep -> immediate gameover
    const wipeRun = createRun(8083, {
      starterParty: [{ speciesId: 'front_fragile' }, { speciesId: 'back_fragile' }],
      content,
    });
    const { state: wipeTurn1 } = walkIntoEncounter(wipeRun, content);
    const wipeTurn2 = step(deepFreeze(wipeTurn1), { type: 'use_skill', skillIndex: 0 }, content);
    expect(wipeTurn2.party.members[0]?.hp).toBe(10);
    expect(wipeTurn2.party.members[1]?.hp).toBe(10);

    const gameOver = step(deepFreeze(wipeTurn2), { type: 'use_skill', skillIndex: 0 }, content);
    expect(gameOver.phase).toBe('gameover');
    expect(gameOver.battle).toBeNull();
    expect(gameOver.stats.creaturesLost).toBe(2);
    expect(gameOver.stats.damageTaken).toBe(40);
    expect(gameOver.stats.deathFloor).toBe(1);
    expect(gameOver.stats.deathCause).toBe('sweep_warden');
    expect(
      gameOver.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.uid === wipeTurn1.party.members[0]?.uid,
      ),
    ).toBe(true);
    expect(
      gameOver.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.uid === wipeTurn1.party.members[1]?.uid,
      ),
    ).toBe(true);
    expect(gameOver.lastEvents.some((ev) => ev.type === 'active_switched')).toBe(false);
    expect(gameOver.lastEvents[gameOver.lastEvents.length - 1]).toEqual({
      type: 'phase_changed',
      from: 'battle',
      to: 'gameover',
    });
  });

  it('assigns canonical 3-element starter fallback profiles (starter_echo, starter_corrode, starter_ember, starter_seal) in createRun without ContentPack', () => {
    const trio = createRun(9090, {
      starterParty: [
        { speciesId: 'starter_echo' },
        { speciesId: 'starter_corrode' },
        { speciesId: 'starter_ember' },
      ],
    });
    expect(
      trio.party.members.map((m) => ({
        speciesId: m.speciesId,
        element: m.element,
        clan: m.clan,
        row: m.row,
      })),
    ).toEqual([
      { speciesId: 'starter_echo', element: 'water', clan: 'echo', row: 'front' },
      { speciesId: 'starter_corrode', element: 'wood', clan: 'corrode', row: 'back' },
      { speciesId: 'starter_ember', element: 'fire', clan: 'ember', row: 'back' },
    ]);

    const sealAndUnknown = createRun(9091, {
      starterParty: [{ speciesId: 'starter_seal' }, { speciesId: 'unknown_starter_id' }],
    });
    expect(sealAndUnknown.party.members[0]).toMatchObject({
      speciesId: 'starter_seal',
      element: 'earth',
      clan: 'seal',
      row: 'front',
    });
    expect(sealAndUnknown.party.members[1]).toMatchObject({
      speciesId: 'unknown_starter_id',
      element: 'water',
      clan: 'echo',
      row: 'back',
    });

    expect(resolveFallbackSpeciesProfile('starter_echo')).toEqual({
      element: 'water',
      clan: 'echo',
    });
    expect(resolveFallbackSpeciesProfile('starter_corrode')).toEqual({
      element: 'wood',
      clan: 'corrode',
    });
    expect(resolveFallbackSpeciesProfile('starter_ember')).toEqual({
      element: 'fire',
      clan: 'ember',
    });
    expect(resolveFallbackSpeciesProfile('starter_seal')).toEqual({
      element: 'earth',
      clan: 'seal',
    });
    expect(resolveFallbackSpeciesProfile('toString')).toBeUndefined();
  });
});
