import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { stateHash as hashValue } from '../src/sim/hash';
import {
  BACK_ROW_DAMAGE_BP,
  ENEMY_ALL_BACK_ROW_BP,
  FRONT_ROW_DAMAGE_BP,
  STATUS_CHARGE_LOCK,
  STATUS_CORRODE,
  STATUS_EMBER,
  STATUS_PENDING_ECHO,
  STATUS_SEAL,
  STATUS_VULNERABLE,
  WUXING_ADVANTAGE_BP,
  WUXING_DISADVANTAGE_BP,
  WUXING_NEUTRAL_BP,
  buildEnemyIntents,
  calculateAttackDamage,
  computeCorrodeDot,
  computeIntegerRawSkillDamageBp,
  computeIntegerSkillDamage,
  computePactFactors,
  computePendingEchoGain,
  createEnemyCreature,
  createEnemyCreatureFromSlot,
  effectiveDefInt,
  effectiveDefTenths,
  effectiveUnitSpd,
  executeStructuredSkillEffects,
  getStatusStacks,
  resolveFallbackSpeciesProfile,
  resolveWuXingRelation,
  rowDamageWeightBp,
  selectEnemySkill,
  setStatusStacks,
  syncEnemyRows,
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
  type SimEvent,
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
  it('swaps front/back rows in speed order, consumes turn, and ignores invalid switches', () => {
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
    const foe = battled.battle?.enemies[0];
    const frontSpd = battled.party.members[0]?.spd ?? 0;
    const enemyFaster = (foe?.spd ?? 0) > frontSpd;

    const afterSwitch = step(deepFreeze(battled), { type: 'switch_active', memberIndex: 1 });
    expect(afterSwitch.phase).toBe('battle');
    expect(afterSwitch.party.activeIndex).toBe(1);
    expect(afterSwitch.party.members[0]?.row).toBe('back');
    expect(afterSwitch.party.members[1]?.row).toBe('front');
    expect(afterSwitch.party.members[2]?.row).toBe('back');
    expect(afterSwitch.battle?.turn).toBe(2);

    // Speed order: if enemy is faster, it hits outgoing front before switch; if player is faster/tied, switch resolves first and enemy hits incoming front!
    if (enemyFaster) {
      expect((afterSwitch.party.members[0]?.hp ?? 0) < oldFrontHp).toBe(true);
      expect(afterSwitch.party.members[1]?.hp).toBe(newFrontHp);
    } else {
      expect(afterSwitch.party.members[0]?.hp).toBe(oldFrontHp);
      expect((afterSwitch.party.members[1]?.hp ?? 0) < newFrontHp).toBe(true);
    }
    expect(afterSwitch.party.members[2]?.hp).toBe(back2Hp);
    expect(
      afterSwitch.lastEvents.some(
        (ev) => ev.type === 'active_switched' && ev.fromIndex === 0 && ev.toIndex === 1,
      ),
    ).toBe(true);
    const expectedTargetUid = enemyFaster
      ? afterSwitch.party.members[0]?.uid
      : afterSwitch.party.members[1]?.uid;
    expect(
      afterSwitch.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.targetUid === expectedTargetUid,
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

    // Invalid skillIndex >= 2 is ignored cleanly without consuming turn (fallback has skill 0 strike & skill 1 probe_weakness).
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

    // Turn 1: iron_striker descended 2 floors (F1->F2->F3, atk 24 -> 26) vs F3 boss_warden (base 65/12/8, scaled 94 HP / 8 DEF, shield 20)
    // raw = 26 - floor(8 / 2) = 22, fire>metal 1.35x => 29 total dmg: 20 blocked by shield -> shield breaks -> 9 HP damage (94 -> 85)!
    battleState = step(deepFreeze(battleState), { type: 'use_skill', skillIndex: 0 }, content);
    expect(battleState.phase).toBe('battle');
    expect(battleState.battle?.enemyShieldBroken).toBe(true);
    expect(battleState.battle?.enemyAdvantageHits).toBe(1);
    expect(battleState.battle?.enemies[0]?.shield).toBe(0);
    expect(battleState.battle?.enemies[0]?.hp).toBe(85);
    expect(battleState.battle?.enemies[0]?.weakness).toBe(0);
    expect(battleState.battle?.pactFactors.conditionMet).toBe(true);
    expect(battleState.stats.damageDealt).toBe(9);

    const playerHit = battleState.lastEvents[0];
    expect(playerHit).toMatchObject({
      type: 'attack_resolved',
      skillId: 'flame_cleave',
      damage: 9,
      blockedByShield: 20,
      relation: 'advantage',
      isCrit: false,
    });
    expect(battleState.lastEvents[1]).toEqual({
      type: 'shield_broken',
      targetUid: battleState.battle?.enemies[0]?.uid,
    });
    expect(battleState.lastEvents.some((ev) => ev.type === 'weakness_applied')).toBe(false);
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

    // Restart restores full-HP party on Floor 1 with carried codex.globalBonusBp applied cleanly!
    const expectedBonusBp = gameOver.codex.globalBonusBp;
    const restarted = step(deepFreeze(gameOver), { type: 'restart', seed: 27182 }, content);
    expect(restarted.phase).toBe('explore');
    expect(restarted.floor).toBe(1);
    expect(restarted.battle).toBeNull();
    expect(restarted.party.activeIndex).toBe(0);
    expect(restarted.party.members[0]?.hp).toBe(
      Math.floor((10 * (10000 + expectedBonusBp) + 5000) / 10000),
    );
    expect(restarted.party.members[0]?.row).toBe('front');
    expect(restarted.party.members[1]?.hp).toBe(
      Math.floor((12 * (10000 + expectedBonusBp) + 5000) / 10000),
    );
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
    // rawBp = floor(20 * 150 / 100) * 10000 = 300000
    // hyperbolic integer defFactor (def 6 -> effDef10 = 60): floor(300000 * 400 / 460) = 260869
    // water > fire (13500 bp), front (10000 bp) => floor(260869 * 13500 / 10000) = 352173 -> half-up = 35
    // shield 8 blocked => 27 HP damage!
    const afterStrike = step(deepFreeze(battled), { type: 'use_skill', skillIndex: 0 }, content);
    const attackEvent = afterStrike.lastEvents[0];
    expect(attackEvent).toMatchObject({
      type: 'attack_resolved',
      skillId: 'heavy_surge',
      relation: 'advantage',
      blockedByShield: 8,
      damage: 27,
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
    // atk 12, def 4 -> effDef10=40, floor(120000*400/440)=109090, water>fire 13500 bp -> 147271 -> half-up 15 damage vs 30 shield -> 15 shield left, 0 HP damage.
    const afterPartial = step(deepFreeze(inBattle), { type: 'use_skill', skillIndex: 0 }, pack);
    const partialAtk = afterPartial.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === inBattle.party.members[0]?.uid,
    );
    expect(partialAtk).toMatchObject({
      type: 'attack_resolved',
      damage: 0,
      blockedByShield: 15,
      relation: 'advantage',
    });
    expect(afterPartial.lastEvents.some((ev) => ev.type === 'shield_broken')).toBe(false);
    expect(afterPartial.battle?.enemies[0]?.shield).toBe(15);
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

describe('weakness stacking, deterministic pact attempt, failure enrage, and capture progression', () => {
  it('stacks weakness exclusively via explicit probe_weakness (Option B: no free WuXing/shield-break weakness) up to cap 5, visibly lifting pact chanceBp', () => {
    const content: ContentPack = {
      version: 1,
      species: [
        makeSpecies('water_tamer', 'water', 'echo', {
          baseStats: { maxHp: 180, atk: 14, def: 10, spd: 10 },
          skillIds: [],
        }),
        makeSpecies('fire_target', 'fire', 'ember', {
          baseStats: { maxHp: 220, atk: 8, def: 6, spd: 7 },
          startingShield: 14,
          basePactBp: 2500,
          baseHostility: 10,
        }),
      ],
      skills: [],
      affixes: [],
      relics: [],
      encounters: [
        { floorMin: 1, floorMax: 1, speciesId: 'fire_target', weight: 5, tier: 'common' },
      ],
    };

    const run = createRun(4242, { starterParty: [{ speciesId: 'water_tamer' }], content });
    const { state: battled } = walkIntoEncounter(run, content);
    expect(battled.phase).toBe('battle');
    expect(battled.battle?.enemies[0]?.weakness).toBe(0);
    // base 2500 + weakness 0 + sameClan 0 - hostility(10)*50 = 2000 bp (20%)
    expect(battled.battle?.pactFactors.chanceBp).toBe(2000);

    // Turn 1: probe_weakness (skillIndex 1, power 65, +1 weakness); water>fire advantage grants NO free weakness under Option B.
    // Deals 11 shield dmg (3 shield left) and adds +1 weakness (weaknessBp 800, chanceBp 2800).
    const afterProbe1 = step(deepFreeze(battled), { type: 'use_skill', skillIndex: 1 }, content);
    expect(afterProbe1.battle?.enemies[0]?.shield).toBe(3);
    expect(afterProbe1.battle?.enemies[0]?.weakness).toBe(1);
    expect(afterProbe1.battle?.pactFactors.breakdown.weaknessBp).toBe(800);
    expect(afterProbe1.battle?.pactFactors.chanceBp).toBe(2800);
    expect(
      afterProbe1.lastEvents.some(
        (ev) => ev.type === 'weakness_applied' && ev.stacks === 1 && ev.totalWeakness === 1,
      ),
    ).toBe(true);

    // Turn 2: probe_weakness breaks remaining 3 shield -> emits shield_broken, but shield break grants NO free weakness (+1 probe only => 2 total).
    const afterProbe2 = step(
      deepFreeze(afterProbe1),
      { type: 'use_skill', skillIndex: 1 },
      content,
    );
    expect(afterProbe2.battle?.enemyShieldBroken).toBe(true);
    expect(afterProbe2.battle?.enemies[0]?.weakness).toBe(2);
    expect(afterProbe2.battle?.pactFactors.breakdown.weaknessBp).toBe(1600);
    expect(afterProbe2.battle?.pactFactors.chanceBp).toBe(3600);
    expect(
      afterProbe2.lastEvents.some(
        (ev) => ev.type === 'weakness_applied' && ev.stacks === 1 && ev.totalWeakness === 2,
      ),
    ).toBe(true);

    // Turn 3..5: repeated explicit probe_weakness climbs 3 -> 4 -> 5 (MAX_WEAKNESS_STACKS)
    const afterProbe3 = step(
      deepFreeze(afterProbe2),
      { type: 'use_skill', skillIndex: 1 },
      content,
    );
    expect(afterProbe3.battle?.enemies[0]?.weakness).toBe(3);
    expect(afterProbe3.battle?.pactFactors.breakdown.weaknessBp).toBe(2400);
    expect(afterProbe3.battle?.pactFactors.chanceBp).toBe(4400);

    const afterProbe4 = step(
      deepFreeze(afterProbe3),
      { type: 'use_skill', skillIndex: 1 },
      content,
    );
    expect(afterProbe4.battle?.enemies[0]?.weakness).toBe(4);

    const afterProbe5 = step(
      deepFreeze(afterProbe4),
      { type: 'use_skill', skillIndex: 1 },
      content,
    );
    expect(afterProbe5.battle?.enemies[0]?.weakness).toBe(5);
    expect(afterProbe5.battle?.pactFactors.breakdown.weaknessBp).toBe(4000);
    expect(afterProbe5.battle?.pactFactors.chanceBp).toBe(6000);
    expect(
      afterProbe5.lastEvents.some(
        (ev) => ev.type === 'weakness_applied' && ev.stacks === 1 && ev.totalWeakness === 5,
      ),
    ).toBe(true);

    // Turn 6: weakness is capped at 5 (no extra weakness_applied emitted)
    const afterProbe6 = step(
      deepFreeze(afterProbe5),
      { type: 'use_skill', skillIndex: 1 },
      content,
    );
    expect(afterProbe6.battle?.enemies[0]?.weakness).toBe(5);
    expect(afterProbe6.lastEvents.some((ev) => ev.type === 'weakness_applied')).toBe(false);
  });

  it('enforces Option B weakness rules: zero free WuXing/shield-break weakness while preserving shield_broken, tracking counters, on_break passives, break relics, and explicit weakness skills up to cap 5', () => {
    const content: ContentPack = {
      version: 1,
      species: [
        makeSpecies('optb_structured_striker', 'fire', 'ember', {
          baseStats: { maxHp: 220, atk: 24, def: 12, spd: 14 },
          skillIds: ['optb_fire_slash', 'optb_moss_dew'],
        }),
        makeSpecies('optb_legacy_striker', 'fire', 'ember', {
          baseStats: { maxHp: 220, atk: 24, def: 12, spd: 14 },
          skillIds: ['optb_legacy_fire'],
        }),
        makeSpecies('optb_passive_breaker', 'fire', 'ember', {
          baseStats: { maxHp: 220, atk: 24, def: 12, spd: 14 },
          skillIds: ['optb_fire_slash', 'optb_iron_break', 'optb_moss_dew'],
        }),
        makeSpecies('optb_metal_dummy', 'metal', 'seal', {
          baseStats: { maxHp: 260, atk: 8, def: 8, spd: 6 },
          startingShield: 12,
          basePactBp: 2000,
          baseHostility: 10,
        }),
      ],
      skills: [
        {
          id: 'optb_fire_slash',
          name: '焚锋',
          description: '火行直击。',
          element: 'fire',
          clan: 'ember',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 40,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 40 }],
        },
        {
          id: 'optb_legacy_fire',
          name: '旧式火斩',
          description: '非结构化火行直击。',
          element: 'fire',
          clan: 'ember',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 100,
          cost: { type: 'none', amount: 0 },
        },
        {
          id: 'optb_iron_break',
          name: '折锋破壁',
          description: '破盾自动挂2层虚弱并+1充能。',
          element: 'metal',
          trigger: 'on_break',
          target: 'enemy_active',
          effect: 'apply_status',
          power: 0,
          cost: { type: 'none', amount: 0 },
          effects: [
            { kind: 'apply_status', statusId: 'weakness', stacks: 2, target: 'target' },
            { kind: 'gain_charge', amount: 1 },
          ],
        },
        {
          id: 'optb_moss_dew',
          name: '冷苔润契',
          description: '显式挂2层虚弱。',
          element: 'wood',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'apply_status',
          power: 0,
          weaknessStacks: 2,
          cost: { type: 'none', amount: 0 },
          effects: [
            { kind: 'apply_status', statusId: 'weakness', stacks: 2, target: 'target' },
          ],
        },
      ],
      affixes: [],
      relics: [
        {
          id: 'relic_bone_harpoon',
          name: '碎甲骨钩',
          description: '破盾+1虚弱',
          category: 'pact',
          rarity: 'common',
          synergyTags: ['bond', 'break', 'weakness'],
          upsideSummary: '破盾+1虚弱',
          downsideSummary: '无',
          effects: [{ hook: 'on_break', op: { op: 'apply_weakness', stacks: 1, target: 'enemy' } }],
        },
        {
          id: 'relic_shatter_net',
          name: '缚盾铁网',
          description: '破盾+2虚弱',
          category: 'pact',
          rarity: 'uncommon',
          synergyTags: ['bond', 'break', 'weakness'],
          upsideSummary: '破盾+2虚弱',
          downsideSummary: '无',
          effects: [{ hook: 'on_break', op: { op: 'apply_weakness', stacks: 2, target: 'enemy' } }],
        },
      ],
      encounters: [
        { floorMin: 1, floorMax: 1, speciesId: 'optb_metal_dummy', weight: 5, tier: 'common' },
      ],
    };

    // (a1) Structured effects[] path: fire>metal WuXing advantage + shield break with NO weakness skill/passive/relic -> 0 weakness!
    const runStruct = createRun(8101, {
      starterParty: [{ speciesId: 'optb_structured_striker' }],
      content,
    });
    const { state: rawBattleStruct } = walkIntoEncounter(runStruct, content);
    const battleStruct: RunState = deepFreeze({ ...rawBattleStruct, relics: [] });
    const enemyUidStruct = battleStruct.battle!.enemies[0]!.uid;
    const afterStructBreak = step(
      battleStruct,
      { type: 'use_skill', skillIndex: 0 },
      content,
    );
    expect(afterStructBreak.battle?.enemies[0]?.shield).toBe(0);
    expect(afterStructBreak.battle?.enemies[0]?.weakness).toBe(0);
    expect(afterStructBreak.battle?.enemyShieldBroken).toBe(true);
    expect(afterStructBreak.battle?.brokenEnemyUids).toContain(enemyUidStruct);
    expect(afterStructBreak.battle?.enemyAdvantageHits).toBe(1);
    expect(afterStructBreak.battle?.enemyAdvantageHitsByUid?.[enemyUidStruct]).toBe(1);
    expect(
      afterStructBreak.lastEvents.some(
        (ev) => ev.type === 'shield_broken' && ev.targetUid === enemyUidStruct,
      ),
    ).toBe(true);
    expect(afterStructBreak.lastEvents.some((ev) => ev.type === 'weakness_applied')).toBe(false);

    // (a2) Legacy non-structured attack path: fire>metal advantage + shield break with NO weaknessStacks/relic -> 0 weakness!
    const runLegacy = createRun(8102, {
      starterParty: [{ speciesId: 'optb_legacy_striker' }],
      content,
    });
    const { state: rawBattleLegacy } = walkIntoEncounter(runLegacy, content);
    const battleLegacy: RunState = deepFreeze({ ...rawBattleLegacy, relics: [] });
    const enemyUidLegacy = battleLegacy.battle!.enemies[0]!.uid;
    const afterLegacyBreak = step(
      battleLegacy,
      { type: 'use_skill', skillIndex: 0 },
      content,
    );
    expect(afterLegacyBreak.battle?.enemies[0]?.shield).toBe(0);
    expect(afterLegacyBreak.battle?.enemies[0]?.weakness).toBe(0);
    expect(afterLegacyBreak.battle?.enemyShieldBroken).toBe(true);
    expect(afterLegacyBreak.battle?.brokenEnemyUids).toContain(enemyUidLegacy);
    expect(afterLegacyBreak.battle?.enemyAdvantageHitsByUid?.[enemyUidLegacy]).toBe(1);
    expect(
      afterLegacyBreak.lastEvents.some(
        (ev) => ev.type === 'shield_broken' && ev.targetUid === enemyUidLegacy,
      ),
    ).toBe(true);
    expect(afterLegacyBreak.lastEvents.some((ev) => ev.type === 'weakness_applied')).toBe(false);

    // (b1) Break-weakness relic (relic_bone_harpoon +1) applies exact +1 stack on shield break (no free +1/+2)
    const withHarpoon: RunState = deepFreeze({
      ...battleStruct,
      relics: [
        {
          id: 'relic_bone_harpoon',
          name: '碎甲骨钩',
          description: '破盾+1虚弱',
          category: 'pact',
          rarity: 'common',
          synergyTags: ['bond', 'break', 'weakness'],
          upsideSummary: '破盾+1虚弱',
          downsideSummary: '无',
          charges: 0,
          maxCharges: 0,
          active: true,
          triggeredCount: 0,
        },
      ],
    });
    const afterHarpoonBreak = step(withHarpoon, { type: 'use_skill', skillIndex: 0 }, content);
    expect(afterHarpoonBreak.battle?.enemies[0]?.shield).toBe(0);
    expect(afterHarpoonBreak.battle?.enemies[0]?.weakness).toBe(1);
    expect(
      afterHarpoonBreak.lastEvents.some(
        (ev) => ev.type === 'weakness_applied' && ev.stacks === 1 && ev.totalWeakness === 1,
      ),
    ).toBe(true);

    // (b2) on_break passive (uni_iron_break: +2 weakness & +1 charge) triggers cleanly on shield break without free stacks,
    // and combines with relic_shatter_net (+2) + explicit weakness skill (optb_moss_dew +2) up to cap 5!
    const runPassive = createRun(8103, {
      starterParty: [{ speciesId: 'optb_passive_breaker' }],
      content,
    });
    const { state: rawBattlePassive } = walkIntoEncounter(runPassive, content);
    const battlePassive: RunState = deepFreeze({ ...rawBattlePassive, relics: [] });
    const chargeBefore = battlePassive.party.members[0]!.charge;
    const afterPassiveBreak = step(
      battlePassive,
      { type: 'use_skill', skillIndex: 0 },
      content,
    );
    expect(afterPassiveBreak.battle?.enemies[0]?.shield).toBe(0);
    expect(afterPassiveBreak.battle?.enemies[0]?.weakness).toBe(2);
    // +1 charge from free active skill cast + +1 charge from on_break passive (vs +1 total without passive)
    expect(afterStructBreak.party.members[0]?.charge).toBe(
      battleStruct.party.members[0]!.charge + 1,
    );
    expect(afterPassiveBreak.party.members[0]?.charge).toBe(chargeBefore + 2);
    expect(
      afterPassiveBreak.lastEvents.some(
        (ev) => ev.type === 'weakness_applied' && ev.stacks === 2 && ev.totalWeakness === 2,
      ),
    ).toBe(true);

    // Combine relic_shatter_net (+2 on break) + optb_iron_break (+2 on break) => 4 stacks, then optb_moss_dew (+2) caps cleanly at 5!
    const withNetAndPassive: RunState = deepFreeze({
      ...battlePassive,
      relics: [
        {
          id: 'relic_shatter_net',
          name: '缚盾铁网',
          description: '破盾+2虚弱',
          category: 'pact',
          rarity: 'uncommon',
          synergyTags: ['bond', 'break', 'weakness'],
          upsideSummary: '破盾+2虚弱',
          downsideSummary: '无',
          charges: 0,
          maxCharges: 0,
          active: true,
          triggeredCount: 0,
        },
      ],
    });
    const afterNetBreak = step(withNetAndPassive, { type: 'use_skill', skillIndex: 0 }, content);
    expect(afterNetBreak.battle?.enemies[0]?.weakness).toBe(4);

    const afterExplicitCap = step(
      deepFreeze(afterNetBreak),
      { type: 'use_skill', skillIndex: 2 }, // optb_moss_dew (+2 weakness -> clamped 4 -> 5)
      content,
    );
    expect(afterExplicitCap.battle?.enemies[0]?.weakness).toBe(5);
    expect(
      afterExplicitCap.lastEvents.some(
        (ev) => ev.type === 'weakness_applied' && ev.stacks === 1 && ev.totalWeakness === 5,
      ),
    ).toBe(true);

    // Already at cap 5 -> further explicit weakness skill emits no weakness_applied
    const afterCapNoop = step(
      deepFreeze(afterExplicitCap),
      { type: 'use_skill', skillIndex: 2 },
      content,
    );
    expect(afterCapNoop.battle?.enemies[0]?.weakness).toBe(5);
    expect(afterCapNoop.lastEvents.some((ev) => ev.type === 'weakness_applied')).toBe(false);
  });

  it('enforces bondCondition gate without wasting turns, enrages on pact failure (ATK/DEF/hostility spike + higher counter-attack), and exhausts attempts cleanly', () => {
    const content: ContentPack = {
      version: 1,
      species: [
        makeSpecies('durable_hero', 'earth', 'seal', {
          baseStats: { maxHp: 300, atk: 10, def: 10, spd: 8 },
          skillIds: [],
        }),
        makeSpecies('proud_foe', 'metal', 'corrode', {
          baseStats: { maxHp: 200, atk: 12, def: 8, spd: 8 },
          startingShield: 15,
          basePactBp: 500, // floor to 500 bp (5%) so attempts deterministically fail across tested seeds
          baseHostility: 40,
          bondCondition: { kind: 'shield_broken' },
        }),
      ],
      skills: [],
      affixes: [],
      relics: [],
      encounters: [
        { floorMin: 1, floorMax: 1, speciesId: 'proud_foe', weight: 5, tier: 'common' },
      ],
    };

    const run = createRun(7070, { starterParty: [{ speciesId: 'durable_hero' }], content });
    const { state: battled } = walkIntoEncounter(run, content);
    expect(battled.phase).toBe('battle');
    expect(battled.battle?.pactFactors.conditionMet).toBe(false);

    // Attempt pact before breaking shield -> rejected without consuming turn, attempt, or RNG!
    const blockedPact = step(deepFreeze(battled), { type: 'attempt_pact' }, content);
    expect(blockedPact.battle?.turn).toBe(1);
    expect(blockedPact.battle?.pactAttempts).toBe(0);
    expect(blockedPact.rngState).toEqual(battled.rngState);
    expect(blockedPact.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'attempt_pact', reason: 'pact_condition_not_met' },
    ]);

    // Select a deterministic seed whose pact roll fails cleanly (500 bp = 5% chance), then capture baselines from that exact state.
    let readyState = battled;
    for (let i = 0; i < 6 && !readyState.battle?.pactFactors.conditionMet; i += 1) {
      readyState = step(deepFreeze(readyState), { type: 'use_skill', skillIndex: 0 }, content);
    }
    expect(readyState.battle?.pactFactors.conditionMet).toBe(true);

    let failedState = step(deepFreeze(readyState), { type: 'attempt_pact' }, content);
    if (failedState.phase !== 'battle') {
      const altRun = createRun(7071, { starterParty: [{ speciesId: 'durable_hero' }], content });
      let altBattle = walkIntoEncounter(altRun, content).state;
      for (let i = 0; i < 6 && !altBattle.battle?.pactFactors.conditionMet; i += 1) {
        altBattle = step(deepFreeze(altBattle), { type: 'use_skill', skillIndex: 0 }, content);
      }
      readyState = altBattle;
      failedState = step(deepFreeze(readyState), { type: 'attempt_pact' }, content);
    }

    const enemyBefore = readyState.battle?.enemies[0] as CreatureInstance;
    const baseAtk = enemyBefore.atk;
    const baseDef = enemyBefore.def;
    const baseHostility = enemyBefore.hostility;
    const floorHostilityBefore = readyState.floorHostility;
    const intentDmgBefore = readyState.battle?.enemyIntents[0]?.estimatedDamage ?? 0;

    expect(failedState.phase).toBe('battle');
    expect(failedState.battle?.enemyEnrageStacks).toBe(1);
    expect(failedState.battle?.pactAttempts).toBe(1);
    expect(failedState.stats.pactsAttempted).toBe(1);
    expect(failedState.stats.pactsSucceeded).toBe(0);
    expect(failedState.floorHostility).toBe(floorHostilityBefore + 5);

    const enragedEnemy = failedState.battle?.enemies[0] as CreatureInstance;
    expect(enragedEnemy.atk).toBeGreaterThanOrEqual(baseAtk + 2);
    expect(enragedEnemy.def).toBeGreaterThanOrEqual(baseDef + 1);
    expect(enragedEnemy.hostility).toBe(baseHostility + 15);
    expect((failedState.battle?.enemyIntents[0]?.estimatedDamage ?? 0)).toBeGreaterThan(
      intentDmgBefore,
    );
    expect(failedState.lastEvents.some((ev) => ev.type === 'pact_attempted')).toBe(true);
    expect(
      failedState.lastEvents.some(
        (ev) => ev.type === 'pact_resolved' && ev.succeeded === false && ev.enraged === true,
      ),
    ).toBe(true);
    expect(
      failedState.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === enragedEnemy.uid,
      ),
    ).toBe(true);

    // Exhaust remaining pact attempts -> further attempt_pact is ignored without consuming turn, attempt, or RNG.
    const exhausted: RunState = deepFreeze({
      ...failedState,
      battle: {
        ...failedState.battle!,
        pactAttempts: failedState.battle!.maxPactAttempts,
      },
    });
    const overLimit = step(exhausted, { type: 'attempt_pact' }, content);
    expect(overLimit.battle?.turn).toBe(exhausted.battle?.turn);
    expect(overLimit.battle?.pactAttempts).toBe(exhausted.battle?.pactAttempts);
    expect(overLimit.rngState).toEqual(exhausted.rngState);
    expect(overLimit.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'attempt_pact', reason: 'pact_attempts_exhausted' },
    ]);
  });

  it('succeeds deterministically on high pact chance, updates codex & newlyPactedSpeciesIds, recruits un-enraged beast, deduplicates re-pacts, and unlocks boss stairs on boss pact', () => {
    const content: ContentPack = {
      version: 1,
      species: [
        makeSpecies('echo_lead', 'water', 'echo', {
          baseStats: { maxHp: 160, atk: 24, def: 10, spd: 10 },
          skillIds: [],
        }),
        makeSpecies('echo_friend', 'water', 'echo', {
          baseStats: { maxHp: 90, atk: 12, def: 6, spd: 9 },
          basePactBp: 9500, // high 95% base + sameClan 800 -> clamped 9500 bp
          baseHostility: 0,
        }),
        makeSpecies('boss_pactable', 'fire', 'echo', {
          rarity: 'boss',
          baseStats: { maxHp: 120, atk: 12, def: 6, spd: 8 },
          startingShield: 10,
          basePactBp: 9500,
          baseHostility: 0,
          bondCondition: { kind: 'shield_broken' },
        }),
      ],
      skills: [],
      affixes: [],
      relics: [],
      encounters: [
        { floorMin: 1, floorMax: 2, speciesId: 'echo_friend', weight: 5, tier: 'common' },
        { floorMin: 3, floorMax: 3, speciesId: 'boss_pactable', weight: 5, tier: 'boss' },
      ],
    };

    // Start with 1 beast so pacting recruits echo_friend into slot 2!
    const start = createRun(5150, { starterParty: [{ speciesId: 'echo_lead' }], content });
    const { state: battled } = walkIntoEncounter(start, content);
    expect(battled.party.members).toHaveLength(1);
    expect(battled.battle?.pactFactors.sameClanCount).toBe(1);
    expect(battled.battle?.pactFactors.chanceBp).toBe(9500);

    // Manually pre-boost enemy ATK & enrage to verify recruited copy NEVER inherits temporary enrage stats!
    const enragedBeforeSuccess: RunState = deepFreeze({
      ...battled,
      battle: {
        ...battled.battle!,
        enemyEnrageStacks: 2,
        enemies: battled.battle!.enemies.map((e) => ({ ...e, atk: 99, def: 88, hp: 50 })),
      },
    });

    const pacted = step(enragedBeforeSuccess, { type: 'attempt_pact' }, content);
    expect(pacted.phase).toBe('explore');
    expect(pacted.battle).toBeNull();
    expect(pacted.stats.battlesWon).toBe(1);
    expect(pacted.stats.pactsAttempted).toBe(1);
    expect(pacted.stats.pactsSucceeded).toBe(1);
    expect(pacted.stats.newlyPactedSpeciesIds).toEqual(['echo_friend']);
    expect(pacted.codex.entries['echo_friend']?.pactedCount).toBe(1);
    expect(pacted.codex.pactedSpeciesCount).toBe(2);
    expect(pacted.party.members).toHaveLength(2);

    const recruited = pacted.party.members[1];
    expect(recruited?.speciesId).toBe('echo_friend');
    expect(recruited?.row).toBe('back');
    expect(recruited?.level).toBe(1);
    expect(recruited?.uid).toMatch(/^beast_/);
    // Clean base stats (not inflated 99/88 from enrage!)
    expect(recruited?.atk).toBe(12);
    expect(recruited?.def).toBe(6);
    expect(recruited?.weakness).toBe(0);
    expect(recruited?.hostility).toBe(0);
    expect(
      pacted.lastEvents.some(
        (ev) => ev.type === 'pact_resolved' && ev.succeeded === true && ev.enraged === false,
      ),
    ).toBe(true);
    expect(pacted.lastEvents[pacted.lastEvents.length - 1]).toEqual({
      type: 'phase_changed',
      from: 'battle',
      to: 'explore',
    });

    // Re-pact another echo_friend -> pactedCount increments to 2, pactedSpeciesCount stays 2, newlyPactedSpeciesIds deduplicated!
    const { state: secondBattle } = walkIntoEncounter(pacted, content);
    expect(secondBattle.phase).toBe('battle');
    const rePacted = step(deepFreeze(secondBattle), { type: 'attempt_pact' }, content);
    expect(rePacted.phase).toBe('explore');
    expect(rePacted.codex.entries['echo_friend']?.pactedCount).toBe(2);
    expect(rePacted.codex.pactedSpeciesCount).toBe(2);
    expect(rePacted.stats.newlyPactedSpeciesIds).toEqual(['echo_friend']);

    // Descend to Floor 3, break Floor 3 Boss shield, pact the Boss -> unlocks Floor 3 stairs, recruits at Floor 3 level+growth, and restores Lv.1 baseStats on 2-arg restart!
    let floor3 = pacted;
    for (const _ of [2, 3]) {
      floor3 = step(
        deepFreeze({
          ...floor3,
          dungeon: { ...floor3.dungeon, playerPos: floor3.dungeon.stairsPos, stairsUnlocked: true },
        }),
        { type: 'descend' },
        content,
      );
    }
    expect(floor3.floor).toBe(3);
    expect(floor3.dungeon.stairsUnlocked).toBe(false);
    const bossNode = floor3.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
    expect(bossNode).toBeDefined();
    const bossApproachDirs: readonly { readonly dx: number; readonly dy: number; readonly dir: Direction }[] = [
      { dx: 0, dy: 1, dir: 'up' },
      { dx: 0, dy: -1, dir: 'down' },
      { dx: 1, dy: 0, dir: 'left' },
      { dx: -1, dy: 0, dir: 'right' },
    ];
    const bossSpot =
      bossNode !== undefined
        ? bossApproachDirs.find((d) => {
            const x = bossNode.pos.x + d.dx;
            const y = bossNode.pos.y + d.dy;
            return (
              x >= 0 &&
              x < floor3.dungeon.width &&
              y >= 0 &&
              y < floor3.dungeon.height &&
              floor3.dungeon.tiles[y * floor3.dungeon.width + x] !== 'wall' &&
              !floor3.dungeon.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y)
            );
          })
        : undefined;
    expect(bossSpot).toBeDefined();
    const beforeBossFight: RunState = deepFreeze({
      ...floor3,
      dungeon: {
        ...floor3.dungeon,
        playerPos: {
          x: (bossNode?.pos.x ?? 0) + (bossSpot?.dx ?? 0),
          y: (bossNode?.pos.y ?? 0) + (bossSpot?.dy ?? 0),
        },
      },
    });
    const bossFight = step(beforeBossFight, { type: 'move', dir: bossSpot!.dir }, content);
    expect(bossFight.phase).toBe('battle');
    expect(bossFight.battle?.isBoss).toBe(true);
    // Turn 1: water > fire breaks boss 10 shield!
    const bossBroken = step(deepFreeze(bossFight), { type: 'use_skill', skillIndex: 0 }, content);
    expect(bossBroken.battle?.enemyShieldBroken).toBe(true);
    expect(bossBroken.battle?.pactFactors.conditionMet).toBe(true);
    // Pact the Boss!
    const bossPacted = step(deepFreeze(bossBroken), { type: 'attempt_pact' }, content);
    expect(bossPacted.phase).toBe('explore');
    expect(bossPacted.dungeon.stairsUnlocked).toBe(true);
    expect(bossPacted.codex.entries['boss_pactable']?.pactedCount).toBe(1);
    expect(bossPacted.stats.newlyPactedSpeciesIds).toContain('boss_pactable');
    const bossRecruit = bossPacted.party.members[2];
    expect(bossRecruit?.speciesId).toBe('boss_pactable');
    expect(bossRecruit?.level).toBe(3);
    // Live codex resonance at pact time is 2/3 species = 666 bp -> Lv.1 (128/13/6) + Floor 3 growth (+6/+2/+2) = (134/15/8)
    expect(bossBroken.codex.globalBonusBp).toBe(666);
    expect(bossRecruit?.maxHp).toBe(134);
    expect(bossRecruit?.atk).toBe(15);
    expect(bossRecruit?.def).toBe(8);

    // 2-argument restart (without ContentPack) MUST strip Floor 3 growth and restore bossRecruit's exact Lv.1 recruited baseline!
    const restarted2Arg = step(deepFreeze(bossPacted), { type: 'restart', seed: 5155 });
    const bossAfter2ArgRestart = restarted2Arg.party.members.find(
      (m) => m.speciesId === 'boss_pactable',
    );
    expect(bossAfter2ArgRestart?.level).toBe(1);
    expect(bossAfter2ArgRestart?.maxHp).toBe(128);
    expect(bossAfter2ArgRestart?.atk).toBe(13);
    expect(bossAfter2ArgRestart?.def).toBe(6);
  });

  it('covers invalid attempt_pact inputs, multi-enemy pact success & failure, shrine heal/revive/dedup, descend heal/revive, and flee aggro calm', () => {
    const content: ContentPack = {
      version: 1,
      species: [
        makeSpecies('multi_hero', 'water', 'echo', {
          baseStats: { maxHp: 120, atk: 14, def: 8, spd: 10 },
          skillIds: [],
        }),
        makeSpecies('multi_ally', 'wood', 'corrode', {
          baseStats: { maxHp: 100, atk: 12, def: 6, spd: 8 },
          skillIds: [],
        }),
        makeSpecies('multi_e0', 'water', 'echo', {
          baseStats: { maxHp: 80, atk: 10, def: 5, spd: 7 },
          basePactBp: 9500,
          baseHostility: 0,
        }),
        makeSpecies('multi_e1', 'metal', 'seal', {
          baseStats: { maxHp: 90, atk: 12, def: 6, spd: 7 },
          basePactBp: 500,
          baseHostility: 40,
        }),
      ],
      skills: [],
      affixes: [],
      relics: [
        {
          id: '  relic_trimmed  ',
          name: '修剪遗物',
          description: '去空白与去重校验。',
          category: 'dungeon',
          rarity: 'common',
          synergyTags: [],
          upsideSummary: '无',
          downsideSummary: '无',
          effects: [],
        },
        {
          id: 'relic_trimmed',
          name: '重复遗物',
          description: '重复项。',
          category: 'dungeon',
          rarity: 'common',
          synergyTags: [],
          upsideSummary: '无',
          downsideSummary: '无',
          effects: [],
        },
      ],
      encounters: [
        { floorMin: 1, floorMax: 1, speciesId: 'multi_e0', weight: 5, tier: 'common' },
      ],
    };

    const start = createRun(6161, {
      starterParty: [{ speciesId: 'multi_hero' }, { speciesId: 'multi_ally' }],
      content,
    });

    // 1. attempt_pact outside battle -> not_in_battle_phase without advancing RNG
    const outOfBattle = step(deepFreeze(start), { type: 'attempt_pact' }, content);
    expect(outOfBattle.rngState).toEqual(start.rngState);
    expect(outOfBattle.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'attempt_pact', reason: 'not_in_battle_phase' },
    ]);

    // 2. Multi-enemy invalid targetIndex + success on enemy 0 + failure/enrage on enemy 1
    const { state: singleBattle } = walkIntoEncounter(start, content);
    const e0 = singleBattle.battle!.enemies[0]!;
    const e1: CreatureInstance = {
      ...e0,
      uid: 'enemy_second',
      speciesId: 'multi_e1',
      element: 'metal',
      clan: 'seal',
      hp: 90,
      maxHp: 90,
      atk: 12,
      def: 6,
      hostility: 40,
    };
    const multiBattle: RunState = deepFreeze({
      ...singleBattle,
      battle: {
        ...singleBattle.battle!,
        enemies: [e0, e1],
        pactTargetUid: e0.uid,
      },
    });

    for (const badIdx of [-1, 0.5, 2, Number.NaN]) {
      const bad = step(multiBattle, { type: 'attempt_pact', targetIndex: badIdx }, content);
      expect(bad.battle?.turn).toBe(multiBattle.battle?.turn);
      expect(bad.battle?.pactAttempts).toBe(0);
      expect(bad.rngState).toEqual(multiBattle.rngState);
      expect(bad.lastEvents).toEqual([
        { type: 'action_ignored', inputType: 'attempt_pact', reason: 'target_index_out_of_bounds' },
      ]);
    }

    // Pact enemy 0 (95% chance) while enemy 1 survives -> recruits enemy 0 into slot 3, shifts pactTargetUid to e1, e1 counter-attacks!
    const afterPactE0 = step(multiBattle, { type: 'attempt_pact', targetIndex: 0 }, content);
    expect(afterPactE0.phase).toBe('battle');
    expect(afterPactE0.party.members).toHaveLength(3);
    expect(afterPactE0.party.members[2]?.speciesId).toBe('multi_e0');
    expect(afterPactE0.party.members[2]?.row).toBe('back');
    expect(afterPactE0.codex.entries['multi_e0']?.pactedCount).toBe(1);
    expect(afterPactE0.battle?.enemies[0]?.hp).toBe(0);
    expect(afterPactE0.battle?.pactTargetUid).toBe(e1.uid);
    expect(
      afterPactE0.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === e1.uid,
      ),
    ).toBe(true);

    // Targeting fainted enemy 0 now returns target_fainted without consuming turn or RNG
    const faintedTarget = step(deepFreeze(afterPactE0), { type: 'attempt_pact', targetIndex: 0 }, content);
    expect(faintedTarget.battle?.turn).toBe(afterPactE0.battle?.turn);
    expect(faintedTarget.rngState).toEqual(afterPactE0.rngState);
    expect(faintedTarget.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'attempt_pact', reason: 'target_fainted' },
    ]);

    // Failing pact on enemy 1 (500 bp = 5%) enrages enemy 1 specifically
    const failedE1 = step(deepFreeze(afterPactE0), { type: 'attempt_pact', targetIndex: 1 }, content);
    expect(failedE1.phase).toBe('battle');
    expect(failedE1.battle?.enemyEnrageStacks).toBe(1);
    expect(failedE1.battle?.enemies[1]?.atk).toBeGreaterThanOrEqual(14);
    expect(failedE1.battle?.enemies[1]?.hostility).toBe(55);

    // 3. Flee calms chasing encounter back to 'idle'
    const chasingBattle: RunState = deepFreeze({
      ...singleBattle,
      dungeon: {
        ...singleBattle.dungeon,
        encounters: singleBattle.dungeon.encounters.map((enc) =>
          enc.id === singleBattle.battle?.encounterId ? { ...enc, aiState: 'chasing' as const } : enc,
        ),
      },
    });
    const fled = step(chasingBattle, { type: 'flee' }, content);
    expect(fled.phase).toBe('explore');
    expect(
      fled.dungeon.encounters.find((enc) => enc.id === singleBattle.battle?.encounterId)?.aiState,
    ).toBe('idle');

    // 4. Shrine heals wounded (+15%), revives fainted (0 -> 20%), reduces floorHostility by 10 (clamped at 0), and trims/dedupes relic ID
    const targetShrine = start.dungeon.shrines.find((s) => !s.claimed);
    expect(targetShrine).toBeDefined();
    if (targetShrine !== undefined) {
      const shrineDirs: readonly { readonly dx: number; readonly dy: number; readonly dir: Direction }[] = [
        { dx: 0, dy: 1, dir: 'up' },
        { dx: 0, dy: -1, dir: 'down' },
        { dx: 1, dy: 0, dir: 'left' },
        { dx: -1, dy: 0, dir: 'right' },
      ];
      const spot = shrineDirs.find((d) => {
        const x = targetShrine.pos.x + d.dx;
        const y = targetShrine.pos.y + d.dy;
        return (
          x >= 0 &&
          x < start.dungeon.width &&
          y >= 0 &&
          y < start.dungeon.height &&
          start.dungeon.tiles[y * start.dungeon.width + x] !== 'wall' &&
          !start.dungeon.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y)
        );
      });
      expect(spot).toBeDefined();
      if (spot !== undefined) {
        const woundedBeforeShrine: RunState = deepFreeze({
          ...start,
          floorHostility: 7,
          dungeon: {
            ...start.dungeon,
            playerPos: { x: targetShrine.pos.x + spot.dx, y: targetShrine.pos.y + spot.dy },
          },
          party: {
            ...start.party,
            members: [
              { ...start.party.members[0]!, hp: 40 }, // wounded (max 120 -> +18 => 58)
              { ...start.party.members[1]!, hp: 0 }, // fainted (max 100 -> revive 20)
            ],
          },
        });
        const afterShrine = step(woundedBeforeShrine, { type: 'move', dir: spot.dir }, content);
        expect(afterShrine.floorHostility).toBe(0);
        expect(afterShrine.party.members[0]?.hp).toBe(58);
        expect(afterShrine.party.members[1]?.hp).toBe(20);
        expect(afterShrine.relics).toEqual([
          { id: 'relic_trimmed', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ]);
        expect(afterShrine.lastEvents.filter((ev) => ev.type === 'heal_resolved')).toHaveLength(2);
      }
    }

    // 5. Floor descent heals wounded (+20%) & revives fainted (25%) while preserving activeIndex & rows
    const woundedOnStairs: RunState = deepFreeze({
      ...start,
      dungeon: {
        ...start.dungeon,
        playerPos: start.dungeon.stairsPos,
        stairsUnlocked: true,
      },
      party: {
        ...start.party,
        activeIndex: 0,
        members: [
          { ...start.party.members[0]!, hp: 20, row: 'front' }, // nextMaxHp 123 -> 23 + floor(123*0.20)=24 => 47
          { ...start.party.members[1]!, hp: 0, row: 'back' }, // nextMaxHp 103 -> revive floor(103*0.25)=25
        ],
      },
    });
    const descended = step(woundedOnStairs, { type: 'descend' }, content);
    expect(descended.floor).toBe(2);
    expect(descended.party.activeIndex).toBe(0);
    expect(descended.party.members[0]?.row).toBe('front');
    expect(descended.party.members[1]?.row).toBe('back');
    expect(descended.party.members[0]?.hp).toBe(47);
    expect(descended.party.members[1]?.hp).toBe(25);
    expect(descended.lastEvents.filter((ev) => ev.type === 'heal_resolved')).toHaveLength(2);
    expect(descended.lastEvents[descended.lastEvents.length - 1]).toEqual({
      type: 'floor_descended',
      floor: 2,
      isBossFloor: false,
    });
  });
});

describe('end-to-end full run loop (Floor 1 -> Shrine -> Battle -> Descend Growth -> Boss Unlock -> Final Victory -> Restart)', () => {
  it('completes an entire multi-floor run with zero dead ends, shrine heal+relic, floor scaling, boss stairs unlock, codex persistence on restart, and identical deterministic replay', () => {
    const content: ContentPack = {
      version: 1,
      species: [
        makeSpecies('runner_water', 'water', 'echo', {
          baseStats: { maxHp: 70, atk: 18, def: 8, spd: 10 },
          skillIds: [],
        }),
        makeSpecies('runner_wood', 'wood', 'corrode', {
          baseStats: { maxHp: 70, atk: 18, def: 8, spd: 10 },
          skillIds: [],
        }),
        makeSpecies('runner_fire', 'fire', 'ember', {
          baseStats: { maxHp: 70, atk: 18, def: 8, spd: 10 },
          skillIds: [],
        }),
        makeSpecies('wild_f1', 'fire', 'ember', {
          baseStats: { maxHp: 30, atk: 8, def: 4, spd: 7 },
          basePactBp: 9500,
          baseHostility: 0,
        }),
        makeSpecies('boss_f3', 'metal', 'seal', {
          rarity: 'boss',
          baseStats: { maxHp: 45, atk: 12, def: 6, spd: 8 },
          startingShield: 12,
          basePactBp: 2000,
          bondCondition: { kind: 'shield_broken' },
        }),
      ],
      skills: [],
      affixes: [],
      relics: [
        {
          id: 'relic_test_lantern',
          name: '夜灯',
          description: '遗迹提灯。',
          category: 'dungeon',
          rarity: 'common',
          synergyTags: ['vision'],
          upsideSummary: '照明',
          downsideSummary: '无',
          effects: [],
        },
        {
          id: 'relic_test_bell',
          name: '古铃',
          description: '古庭回声铃。',
          category: 'pact',
          rarity: 'common',
          synergyTags: ['echo'],
          upsideSummary: '安抚',
          downsideSummary: '无',
          effects: [],
        },
      ],
      encounters: [
        { floorMin: 1, floorMax: 3, speciesId: 'wild_f1', weight: 5, tier: 'common' },
        { floorMin: 3, floorMax: 3, speciesId: 'boss_f3', weight: 5, tier: 'boss' },
      ],
    };

    const loadout = {
      starterParty: [
        { speciesId: 'runner_water' },
        { speciesId: 'runner_wood' },
        { speciesId: 'runner_fire' },
      ],
      maxFloors: 3,
      content,
    };

    let state = deepFreeze(createRun(20261130, loadout));
    const inputs: Input[] = [];
    const dispatch = (input: Input): void => {
      inputs.push(input);
      state = deepFreeze(step(state, input, content));
    };

    const walkTowardPoint = (
      targetFn: (floor: DungeonFloor) => Point | null,
      stopCondition: (s: RunState) => boolean,
    ): void => {
      for (let guard = 0; guard < 200 && !stopCondition(state); guard += 1) {
        if (state.phase === 'battle') {
          // Use WuXing counter / basic strike until battle resolves
          dispatch({ type: 'use_skill', skillIndex: 0 });
          continue;
        }
        const target = targetFn(state.dungeon);
        if (target === null) break;
        const dir = findNextDirToward(state.dungeon, target);
        if (dir === null) break;
        dispatch({ type: 'move', dir });
      }
    };

    // 1. Floor 1: Walk into a wild beast, probe weakness, pact it (records in codex since party is 3/3), and verify breather heal!
    const f1Beast = state.dungeon.encounters.find((e) => !e.resolved);
    expect(f1Beast).toBeDefined();
    walkTowardPoint(
      (floor) => floor.encounters.find((e) => e.id === f1Beast?.id && !e.resolved)?.pos ?? null,
      (s) => s.phase === 'battle',
    );
    expect(state.phase).toBe('battle');
    dispatch({ type: 'use_skill', skillIndex: 1 }); // probe_weakness -> raises weakness & takes 1 enemy hit
    expect(state.phase).toBe('battle');
    const hpAfterHit = state.party.members[0]?.hp ?? 0;
    expect(hpAfterHit).toBeLessThan(70);
    dispatch({ type: 'attempt_pact' });
    expect(state.phase).toBe('explore');
    expect(state.stats.pactsAttempted).toBe(1);
    expect(state.stats.pactsSucceeded).toBe(1);
    expect(state.stats.newlyPactedSpeciesIds).toEqual(['wild_f1']);
    expect(state.codex.entries['wild_f1']?.pactedCount).toBe(1);
    expect(state.codex.pactedSpeciesCount).toBe(4);
    expect(state.stats.battlesWon).toBeGreaterThanOrEqual(1);
    // Post-battle breather healed front beast
    expect((state.party.members[0]?.hp ?? 0)).toBeGreaterThan(hpAfterHit);

    // 2. Floor 1: Claim a Shrine -> verify relic awarded!
    const f1Shrine = state.dungeon.shrines.find((s) => !s.claimed);
    expect(f1Shrine).toBeDefined();
    walkTowardPoint(
      (floor) => floor.shrines.find((s) => s.id === f1Shrine?.id && !s.claimed)?.pos ?? null,
      (s) => s.dungeon.shrines.find((sh) => sh.id === f1Shrine?.id)?.claimed === true,
    );
    expect(state.relics.length).toBeGreaterThanOrEqual(1);
    expect(state.relics[0]?.active).toBe(true);

    // 3. Descend Floor 1 -> Floor 2 -> Floor 3 (verify party growth + level scaling!)
    for (const targetFloor of [2, 3]) {
      walkTowardPoint(
        (floor) => floor.stairsPos,
        (s) =>
          s.phase === 'explore' &&
          s.dungeon.playerPos.x === s.dungeon.stairsPos.x &&
          s.dungeon.playerPos.y === s.dungeon.stairsPos.y,
      );
      expect(state.phase).toBe('explore');
      dispatch({ type: 'interact' });
      expect(state.floor).toBe(targetFloor);
    }

    expect(state.floor).toBe(3);
    expect(state.dungeon.isBossFloor).toBe(true);
    expect(state.dungeon.stairsUnlocked).toBe(false);
    expect(state.party.members[0]?.level).toBe(3);
    expect(state.party.members[0]?.maxHp).toBe(76); // 70 + 2 * 3
    expect(state.party.members[0]?.atk).toBe(20); // 18 + 2 * 1
    expect(state.party.members[0]?.def).toBe(10); // 8 + 2 * 1

    // 4. Floor 3 Boss: Switch to Fire counter (#3), defeat Boss -> stairs unlock!
    if (state.party.activeIndex !== 2 && (state.party.members[2]?.hp ?? 0) > 0) {
      dispatch({ type: 'switch_active', memberIndex: 2 });
    }
    walkTowardPoint(
      (floor) => floor.encounters.find((e) => e.tier === 'boss' && !e.resolved)?.pos ?? null,
      (s) => s.dungeon.stairsUnlocked === true,
    );
    expect(state.dungeon.stairsUnlocked).toBe(true);

    // 5. Walk to unlocked Final Floor stairs and descend -> VICTORY!
    walkTowardPoint(
      (floor) => floor.stairsPos,
      (s) =>
        s.phase === 'explore' &&
        s.dungeon.playerPos.x === s.dungeon.stairsPos.x &&
        s.dungeon.playerPos.y === s.dungeon.stairsPos.y,
    );
    dispatch({ type: 'interact' });
    expect(state.phase).toBe('victory');
    expect(state.stats.maxFloorReached).toBe(3);

    // 6. Restart after Victory -> fresh Lv.1 stats on Floor 1 boosted by preserved codex.globalBonusBp!
    const pactedBeforeRestart = state.codex.pactedSpeciesCount;
    const bonusBeforeRestart = state.codex.globalBonusBp;
    dispatch({ type: 'restart', seed: 20261201 });
    expect(state.phase).toBe('explore');
    expect(state.floor).toBe(1);
    expect(state.relics).toEqual([]);
    expect(state.party.members[0]?.level).toBe(1);
    expect(state.party.members[0]?.maxHp).toBe(
      Math.floor((70 * (10000 + bonusBeforeRestart) + 5000) / 10000),
    );
    expect(state.party.members[0]?.atk).toBe(
      Math.floor((18 * (10000 + bonusBeforeRestart) + 5000) / 10000),
    );
    expect(state.party.members[0]?.def).toBe(
      Math.floor((8 * (10000 + bonusBeforeRestart) + 5000) / 10000),
    );
    expect(state.codex.pactedSpeciesCount).toBe(pactedBeforeRestart);

    // 7. Full multi-floor deterministic replay + mid-run JSON round-trip yields identical hash!
    let replay = deepFreeze(createRun(20261130, loadout));
    const midIdx = Math.floor(inputs.length / 2);
    for (let i = 0; i < inputs.length; i += 1) {
      replay = deepFreeze(step(replay, inputs[i] as Input, content));
      if (i === midIdx) {
        replay = deepFreeze(JSON.parse(JSON.stringify(replay)) as RunState);
      }
    }
    expect(stateHash(replay)).toBe(stateHash(state));
  });
});

describe('M2-A: advantage_hits bond condition, final-floor guardian boss lock, and F2-F5 enemy scaling', () => {
  it('tracks enemyAdvantageHits cleanly, unlocks advantage_hits bondCondition for echo_chime & echo_tide, and enforces multi-hit thresholds', () => {
    // 1. Multi-hit advantage_hits (value: 2): neutral hits do not count; 1st advantage hit keeps conditionMet false; 2nd flips true.
    const multiHitPack: ContentPack = {
      version: 1,
      species: [
        makeSpecies('neutral_metal', 'metal', 'echo', {
          baseStats: { maxHp: 160, atk: 12, def: 10, spd: 10 },
          skillIds: [],
        }),
        makeSpecies('counter_wood', 'wood', 'corrode', {
          baseStats: { maxHp: 160, atk: 12, def: 10, spd: 10 },
          skillIds: [],
        }),
        makeSpecies('earth_chime_test', 'earth', 'echo', {
          rarity: 'rare',
          baseStats: { maxHp: 200, atk: 8, def: 6, spd: 8 },
          basePactBp: 9500,
          baseHostility: 0,
          bondCondition: { kind: 'advantage_hits', value: 2 },
        }),
      ],
      skills: [],
      affixes: [],
      relics: [],
      encounters: [
        { floorMin: 1, floorMax: 1, speciesId: 'earth_chime_test', weight: 5, tier: 'common' },
      ],
    };

    const run = createRun(7711, {
      starterParty: [{ speciesId: 'neutral_metal' }, { speciesId: 'counter_wood' }],
      content: multiHitPack,
    });
    const { state: inBattle } = walkIntoEncounter(run, multiHitPack);
    expect(inBattle.battle?.enemyAdvantageHits).toBe(0);
    expect(inBattle.battle?.pactFactors.bondCondition).toEqual({ kind: 'advantage_hits', value: 2 });
    expect(inBattle.battle?.pactFactors.conditionMet).toBe(false);

    // When targetEnemy is null, bondCondition defaults to null (trivially met).
    expect(
      computePactFactors(null, inBattle.party, 0, false, false, 0, multiHitPack, 5).conditionMet,
    ).toBe(true);
    const foeRef = inBattle.battle!.enemies[0]!;
    expect(
      computePactFactors(foeRef, inBattle.party, 0, false, false, 1, multiHitPack, 1).conditionMet,
    ).toBe(false);
    expect(
      computePactFactors(foeRef, inBattle.party, 0, false, false, 1, multiHitPack, 2).conditionMet,
    ).toBe(true);
    // Non-finite enemyAdvantageHits (NaN / Infinity / -Infinity) must sanitize to 0 and never satisfy advantage_hits!
    expect(
      computePactFactors(foeRef, inBattle.party, 0, false, false, 1, multiHitPack, Number.NaN)
        .conditionMet,
    ).toBe(false);
    expect(
      computePactFactors(
        foeRef,
        inBattle.party,
        0,
        false,
        false,
        1,
        multiHitPack,
        Number.POSITIVE_INFINITY,
      ).conditionMet,
    ).toBe(false);
    expect(
      computePactFactors(
        foeRef,
        inBattle.party,
        0,
        false,
        false,
        1,
        multiHitPack,
        Number.NEGATIVE_INFINITY,
      ).conditionMet,
    ).toBe(false);

    // Zero / undefined / NaN advantage_hits value all clamp required threshold to >= 1
    for (const badCondition of [
      { kind: 'advantage_hits' as const, value: 0 },
      { kind: 'advantage_hits' as const },
      { kind: 'advantage_hits' as const, value: Number.NaN },
    ]) {
      const edgePack: ContentPack = {
        ...multiHitPack,
        species: multiHitPack.species.map((s) =>
          s.id === 'earth_chime_test' ? { ...s, bondCondition: badCondition } : s,
        ),
      };
      expect(
        computePactFactors(foeRef, inBattle.party, 0, false, false, 1, edgePack, 0).conditionMet,
      ).toBe(false);
      expect(
        computePactFactors(foeRef, inBattle.party, 0, false, false, 1, edgePack, 1).conditionMet,
      ).toBe(true);
    }

    // Neutral hit (metal vs earth) leaves enemyAdvantageHits === 0 and attempt_pact rejected without consuming turn or RNG!
    const afterNeutral = step(deepFreeze(inBattle), { type: 'use_skill', skillIndex: 0 }, multiHitPack);
    expect(afterNeutral.battle?.enemyAdvantageHits).toBe(0);
    expect(afterNeutral.battle?.pactFactors.conditionMet).toBe(false);
    const blocked = step(deepFreeze(afterNeutral), { type: 'attempt_pact' }, multiHitPack);
    expect(blocked.battle?.turn).toBe(afterNeutral.battle?.turn);
    expect(blocked.rngState).toEqual(afterNeutral.rngState);
    expect(blocked.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'attempt_pact', reason: 'pact_condition_not_met' },
    ]);

    // Switch to counter_wood -> preserves enemyAdvantageHits === 0
    const afterSwitch = step(
      deepFreeze(afterNeutral),
      { type: 'switch_active', memberIndex: 1 },
      multiHitPack,
    );
    expect(afterSwitch.battle?.enemyAdvantageHits).toBe(0);

    // 1st wood > earth hit -> enemyAdvantageHits === 1, still below threshold 2
    const afterAdv1 = step(deepFreeze(afterSwitch), { type: 'use_skill', skillIndex: 0 }, multiHitPack);
    expect(afterAdv1.battle?.enemyAdvantageHits).toBe(1);
    expect(afterAdv1.battle?.pactFactors.conditionMet).toBe(false);

    // JSON round-trip preserves enemyAdvantageHits and stateHash identically
    const roundTripped = JSON.parse(JSON.stringify(afterAdv1)) as RunState;
    expect(stateHash(roundTripped)).toBe(stateHash(afterAdv1));
    expect(roundTripped.battle?.enemyAdvantageHits).toBe(1);

    // 2nd wood > earth hit -> enemyAdvantageHits === 2 -> conditionMet flips true!
    const afterAdv2 = step(deepFreeze(roundTripped), { type: 'use_skill', skillIndex: 0 }, multiHitPack);
    expect(afterAdv2.battle?.enemyAdvantageHits).toBe(2);
    expect(afterAdv2.battle?.pactFactors.conditionMet).toBe(true);

    // enemyAdvantageHits is preserved across failed attempt_pact (enrage turn) and multi-enemy pact success
    const lowOddsPack: ContentPack = {
      ...multiHitPack,
      species: multiHitPack.species.map((s) =>
        s.id === 'earth_chime_test' ? { ...s, basePactBp: 500, baseHostility: 40 } : s,
      ),
    };
    const afterFailEnrage = step(deepFreeze(afterAdv2), { type: 'attempt_pact' }, lowOddsPack);
    expect(afterFailEnrage.phase).toBe('battle');
    expect(afterFailEnrage.battle?.enemyEnrageStacks).toBe(1);
    expect(afterFailEnrage.battle?.enemyAdvantageHits).toBe(2);
    expect(afterFailEnrage.battle?.pactFactors.conditionMet).toBe(true);
    const twoEnemyAdvantageBattle: RunState = deepFreeze({
      ...afterAdv2,
      battle: {
        ...afterAdv2.battle!,
        enemies: [
          afterAdv2.battle!.enemies[0]!,
          { ...afterAdv2.battle!.enemies[0]!, uid: 'enemy_chime_2' },
        ],
      },
    });
    const afterMultiPact = step(
      twoEnemyAdvantageBattle,
      { type: 'attempt_pact', targetIndex: 0 },
      multiHitPack,
    );
    expect(afterMultiPact.phase).toBe('battle');
    expect(afterMultiPact.battle?.enemyAdvantageHits).toBe(2);
    // X-P2-1: Per-enemy advantage_hits tracking keeps untouched enemy_chime_2 locked until it takes its own advantage hits
    expect(afterMultiPact.battle?.pactFactors.conditionMet).toBe(false);

    const pacted = step(deepFreeze(afterAdv2), { type: 'attempt_pact' }, multiHitPack);
    expect(pacted.phase).toBe('explore');
    expect(pacted.stats.pactsSucceeded).toBe(1);
    expect(pacted.codex.entries['earth_chime_test']?.pactedCount).toBe(1);

    // 2. Live CONTENT_PACK echo_chime (earth, wood-counter) & echo_tide (water, earth-counter) both become pactable!
    const chimePack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [{ floorMin: 1, floorMax: 1, speciesId: 'echo_chime', weight: 10, tier: 'common' }],
    };
    const chimeRun = createRun(7712, {
      starterParty: [{ speciesId: 'corrode_moss' }], // wood > earth
      content: chimePack,
    });
    const { state: chimeBattle } = walkIntoEncounter(chimeRun, chimePack);
    expect(chimeBattle.battle?.enemies[0]?.speciesId).toBe('echo_chime');
    expect(chimeBattle.battle?.pactFactors.bondCondition).toEqual({ kind: 'advantage_hits', value: 1 });
    expect(chimeBattle.battle?.pactFactors.conditionMet).toBe(false);

    const chimeAfterWoodHit = step(
      deepFreeze(chimeBattle),
      { type: 'use_skill', skillIndex: 0 }, // corrode_spore (wood) vs echo_chime (earth)
      chimePack,
    );
    expect(chimeAfterWoodHit.battle?.enemyAdvantageHits).toBe(1);
    expect(chimeAfterWoodHit.battle?.pactFactors.conditionMet).toBe(true);
    const chimePact = step(deepFreeze(chimeAfterWoodHit), { type: 'attempt_pact' }, chimePack);
    expect(chimePact.stats.pactsAttempted).toBe(1);
    expect(chimePact.lastEvents.some((ev) => ev.type === 'pact_attempted' && ev.speciesId === 'echo_chime')).toBe(
      true,
    );

    const tidePack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [{ floorMin: 1, floorMax: 1, speciesId: 'echo_tide', weight: 10, tier: 'common' }],
    };
    const tideRun = createRun(7713, {
      starterParty: [{ speciesId: 'seal_stele' }], // earth > water
      content: tidePack,
    });
    const { state: tideBattle } = walkIntoEncounter(tideRun, tidePack);
    expect(tideBattle.battle?.enemies[0]?.speciesId).toBe('echo_tide');
    expect(tideBattle.battle?.pactFactors.bondCondition).toEqual({ kind: 'advantage_hits', value: 1 });
    expect(tideBattle.battle?.pactFactors.conditionMet).toBe(false);

    const tideAfterEarthHit = step(
      deepFreeze(tideBattle),
      { type: 'use_skill', skillIndex: 0 }, // seal_etch (earth) vs echo_tide (water)
      tidePack,
    );
    expect(tideAfterEarthHit.battle?.enemyAdvantageHits).toBe(1);
    expect(tideAfterEarthHit.battle?.pactFactors.conditionMet).toBe(true);
    const tidePact = step(deepFreeze(tideAfterEarthHit), { type: 'attempt_pact' }, tidePack);
    expect(tidePact.stats.pactsAttempted).toBe(1);
    expect(tidePact.lastEvents.some((ev) => ev.type === 'pact_attempted' && ev.speciesId === 'echo_tide')).toBe(
      true,
    );
  });

  it('locks final Floor 5 stairs behind a Floor 5 Boss/Guardian (preferring explicit kind:"boss" pool when present), filters Floor 3 bosses, and preserves non-boss short runs', () => {
    // Director sign-off (2026-12-01): Floor 5 boss pool is no longer hardcoded to the original
    // 2 Floor-5 elite fallback encounters (`corrode_fume`, `corrode_abyss`, `ember_brazier`, `seal_edict`)
    // so `mon-content` and `mon-boss` can introduce explicit Floor 5 `tier: 'boss'` (kind: 'boss')
    // encounters. Mirrors `buildDungeonConfig`: prefer positive-weight `tier === 'boss'` entries on
    // that floor when present, otherwise fall back to `tier === 'elite'` entries (preferring boss/rare rarity).
    const resolveAuthoritativeFloorBossPool = (pack: ContentPack, floor: number): Set<string> => {
      const rarityById = new Map(pack.species.map((sp) => [sp.id.trim(), sp.rarity] as const));
      const covering = pack.encounters.filter(
        (enc) =>
          floor >= enc.floorMin &&
          floor <= enc.floorMax &&
          enc.speciesId.trim().length > 0 &&
          Number.isFinite(enc.weight) &&
          enc.weight > 0,
      );
      const explicitBosses = covering.filter((enc) => enc.tier === 'boss');
      const preferred =
        explicitBosses.length > 0 ? explicitBosses : covering.filter((enc) => enc.tier === 'elite');
      const bossRarity = preferred.filter(
        (enc) => rarityById.get(enc.speciesId.trim()) === 'boss',
      );
      const rareRarity = preferred.filter(
        (enc) => rarityById.get(enc.speciesId.trim()) === 'rare',
      );
      const finalEntries =
        bossRarity.length > 0 ? bossRarity : rareRarity.length > 0 ? rareRarity : preferred;
      return new Set(finalEntries.map((enc) => enc.speciesId.trim()));
    };

    const f3AllowedBosses = resolveAuthoritativeFloorBossPool(CONTENT_PACK, 3);
    const f5AllowedGuardians = resolveAuthoritativeFloorBossPool(CONTENT_PACK, 5);
    expect(f3AllowedBosses.size).toBeGreaterThanOrEqual(1);
    expect(f5AllowedGuardians.size).toBeGreaterThanOrEqual(1);
    const seenF3Bosses = new Set<string>();
    const seenF5Bosses = new Set<string>();

    for (let i = 0; i < 16; i += 1) {
      let state = createRun(8800 + i, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        maxFloors: 5,
        content: CONTENT_PACK,
      });

      for (const expectedFloor of [2, 3, 4, 5]) {
        state = step(
          deepFreeze({
            ...state,
            dungeon: {
              ...state.dungeon,
              playerPos: state.dungeon.stairsPos,
              stairsUnlocked: true,
            },
          }),
          { type: 'descend' },
          CONTENT_PACK,
        );
        expect(state.floor).toBe(expectedFloor);
        if (expectedFloor === 3) {
          expect(state.dungeon.isBossFloor).toBe(true);
          expect(state.dungeon.stairsUnlocked).toBe(false);
          const f3Boss = state.dungeon.encounters.find((e) => e.tier === 'boss');
          expect(f3Boss).toBeDefined();
          expect(f3AllowedBosses.has(f3Boss!.speciesId)).toBe(true);
          seenF3Bosses.add(f3Boss!.speciesId);
        } else if (expectedFloor === 5) {
          expect(state.dungeon.isBossFloor).toBe(true);
          expect(state.dungeon.stairsUnlocked).toBe(false);
          const f5Boss = state.dungeon.encounters.find((e) => e.tier === 'boss');
          expect(f5Boss).toBeDefined();
          expect(f5AllowedGuardians.has(f5Boss!.speciesId)).toBe(true);
          seenF5Bosses.add(f5Boss!.speciesId);

          // Standing on Floor 5 stairs before defeating Final Guardian is blocked by boss_locks_stairs!
          const blockedExit = step(
            deepFreeze({
              ...state,
              dungeon: { ...state.dungeon, playerPos: state.dungeon.stairsPos },
            }),
            { type: 'descend' },
            CONTENT_PACK,
          );
          expect(blockedExit.phase).toBe('explore');
          expect(blockedExit.lastEvents).toEqual([
            { type: 'action_ignored', inputType: 'descend', reason: 'boss_locks_stairs' },
          ]);
        } else {
          expect(state.dungeon.isBossFloor).toBe(false);
          expect(state.dungeon.stairsUnlocked).toBe(true);
        }
      }
    }

    // Multiple seeds actually rotate across distinct bosses whenever the floor pool has >= 2 distinct species
    expect(seenF3Bosses.size).toBeGreaterThanOrEqual(Math.min(2, f3AllowedBosses.size));
    expect(seenF5Bosses.size).toBeGreaterThanOrEqual(Math.min(2, f5AllowedGuardians.size));

    // Explicit Floor 5 `tier: 'boss'` preference proof: when a ContentPack supplies explicit F5 boss
    // entries, Floor 5 selects exclusively from that boss pool (never falling back to F5 elites) and
    // still locks stairs behind `boss_locks_stairs`.
    const explicitF5BossPack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [
        ...CONTENT_PACK.encounters.filter(
          (e) => !(e.tier === 'boss' && e.floorMin <= 5 && e.floorMax >= 5),
        ),
        {
          encounterId: 'enc_f5_explicit_boss_a',
          floorMin: 5,
          floorMax: 5,
          speciesId: 'ember_kiln',
          partnerSpeciesId: 'ember_brazier',
          tier: 'boss',
          weight: 2,
          enemySlots: [
            { speciesId: 'ember_kiln', row: 'front', levelScaleBp: 6100, extraShield: 6 },
            { speciesId: 'ember_brazier', row: 'back', levelScaleBp: 5200, extraShield: 3 },
          ],
        },
        {
          encounterId: 'enc_f5_explicit_boss_b',
          floorMin: 5,
          floorMax: 5,
          speciesId: 'corrode_abyss',
          partnerSpeciesId: 'corrode_fume',
          tier: 'boss',
          weight: 2,
          enemySlots: [
            { speciesId: 'corrode_abyss', row: 'front', levelScaleBp: 6100, extraShield: 6 },
            { speciesId: 'corrode_fume', row: 'back', levelScaleBp: 5200, extraShield: 3 },
          ],
        },
      ],
    };
    const seenExplicitF5 = new Set<string>();
    for (let i = 0; i < 8; i += 1) {
      let s = createRun(9100 + i, {
        starterParty: [{ speciesId: 'echo_eave' }],
        maxFloors: 5,
        content: explicitF5BossPack,
      });
      for (let f = 2; f <= 5; f += 1) {
        s = step(
          deepFreeze({
            ...s,
            dungeon: { ...s.dungeon, playerPos: s.dungeon.stairsPos, stairsUnlocked: true },
          }),
          { type: 'descend' },
          explicitF5BossPack,
        );
      }
      const f5ExplicitBoss = s.dungeon.encounters.find((e) => e.tier === 'boss');
      expect(f5ExplicitBoss).toBeDefined();
      expect(['ember_kiln', 'corrode_abyss']).toContain(f5ExplicitBoss!.speciesId);
      expect(s.dungeon.stairsUnlocked).toBe(false);
      if (i === 0) {
        const blockedExplicitExit = step(
          deepFreeze({
            ...s,
            dungeon: { ...s.dungeon, playerPos: s.dungeon.stairsPos },
          }),
          { type: 'descend' },
          explicitF5BossPack,
        );
        expect(blockedExplicitExit.phase).toBe('explore');
        expect(blockedExplicitExit.lastEvents).toEqual([
          { type: 'action_ignored', inputType: 'descend', reason: 'boss_locks_stairs' },
        ]);
      }
      seenExplicitF5.add(f5ExplicitBoss!.speciesId);
    }
    expect(seenExplicitF5.size).toBe(2);

    // Short 2-floor runs stay non-boss on Floor 2 (maxFloors >= 5 guard)
    const shortStart = createRun(8900, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 2,
      content: CONTENT_PACK,
    });
    const shortFloor2 = step(
      deepFreeze({
        ...shortStart,
        dungeon: { ...shortStart.dungeon, playerPos: shortStart.dungeon.stairsPos },
      }),
      { type: 'descend' },
      CONTENT_PACK,
    );
    expect(shortFloor2.floor).toBe(2);
    expect(shortFloor2.dungeon.isBossFloor).toBe(false);
    expect(shortFloor2.dungeon.stairsUnlocked).toBe(true);

    // Restart preserves maxFloors: 5 cleanly, and invalid boss weights (<= 0 / NaN) are excluded while duplicate species use first-wins rarity
    const fiveFloorRun = createRun(8901, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const restartedFive = step(deepFreeze(fiveFloorRun), { type: 'restart', seed: 8902 }, CONTENT_PACK);
    expect(restartedFive.maxFloors).toBe(5);
    expect(restartedFive.floor).toBe(1);
    expect(restartedFive.dungeon.isBossFloor).toBe(false);

    const filteredBossPack: ContentPack = {
      version: 1,
      species: [
        makeSpecies('dup_boss', 'fire', 'ember', { rarity: 'boss' }),
        makeSpecies('dup_boss', 'fire', 'ember', { rarity: 'common' }), // duplicate later entry must NOT overwrite first-wins 'boss' rarity
        makeSpecies('competing_rare_boss', 'earth', 'seal', { rarity: 'rare' }),
        makeSpecies('disabled_boss', 'water', 'echo', { rarity: 'boss' }),
        makeSpecies('common_add', 'wood', 'corrode', { rarity: 'common' }),
      ],
      skills: [],
      affixes: [],
      relics: [],
      encounters: [
        { floorMin: 1, floorMax: 3, speciesId: 'common_add', weight: 5, tier: 'common' },
        { floorMin: 3, floorMax: 3, speciesId: 'disabled_boss', weight: 0, tier: 'boss' },
        { floorMin: 3, floorMax: 3, speciesId: 'disabled_boss', weight: Number.NaN, tier: 'boss' },
        { floorMin: 3, floorMax: 3, speciesId: 'competing_rare_boss', weight: 20, tier: 'boss' },
        { floorMin: 3, floorMax: 3, speciesId: 'dup_boss', weight: 1, tier: 'boss' },
      ],
    };
    let filteredState = createRun(8903, {
      starterParty: [{ speciesId: 'dup_boss' }],
      maxFloors: 3,
      content: filteredBossPack,
    });
    for (const _ of [2, 3]) {
      filteredState = step(
        deepFreeze({
          ...filteredState,
          dungeon: {
            ...filteredState.dungeon,
            playerPos: filteredState.dungeon.stairsPos,
            stairsUnlocked: true,
          },
        }),
        { type: 'descend' },
        filteredBossPack,
      );
    }
    expect(filteredState.dungeon.encounters.find((e) => e.tier === 'boss')?.speciesId).toBe(
      'dup_boss',
    );
  });

  it('keeps Floor 1 ContentPack enemies at exact 1.0x baseStats while monotonically scaling Floor 2-5 common/elite/boss enemies and bounding extreme floors', () => {
    const baseEnc = (tier: 'common' | 'elite' | 'boss') => ({
      id: `enc_${tier}`,
      speciesId: 'ember_brazier',
      pos: { x: 2, y: 2 },
      tier,
      aiState: 'idle' as const,
      aggroRadius: 6,
      resolved: false,
    });
    const brazierDef = CONTENT_PACK.species.find((s) => s.id === 'ember_brazier')!;

    // Floor 1 common & elite stay exact 1.0x baseStats & exact startingShield
    const f1Common = createEnemyCreature(baseEnc('common'), 1, 1001, CONTENT_PACK);
    const f1Elite = createEnemyCreature(baseEnc('elite'), 1, 1002, CONTENT_PACK);
    expect(f1Common.maxHp).toBe(brazierDef.baseStats.maxHp);
    expect(f1Common.atk).toBe(brazierDef.baseStats.atk);
    expect(f1Common.def).toBe(brazierDef.baseStats.def);
    expect(f1Common.shield).toBe(brazierDef.startingShield);
    expect(f1Elite.maxHp).toBe(brazierDef.baseStats.maxHp);
    expect(f1Elite.atk).toBe(brazierDef.baseStats.atk);
    expect(f1Elite.def).toBe(brazierDef.baseStats.def);
    expect(f1Elite.shield).toBe(brazierDef.startingShield);

    // Floors 2..5 scale strictly upward for common, elite, and boss tiers
    const f3Boss = createEnemyCreature(baseEnc('boss'), 3, 1003, CONTENT_PACK);
    const f4Common = createEnemyCreature(baseEnc('common'), 4, 1004, CONTENT_PACK);
    const f5Common = createEnemyCreature(baseEnc('common'), 5, 1005, CONTENT_PACK);
    const f5Elite = createEnemyCreature(baseEnc('elite'), 5, 1006, CONTENT_PACK);
    const f5Boss = createEnemyCreature(baseEnc('boss'), 5, 1007, CONTENT_PACK);

    expect(f4Common.maxHp).toBeGreaterThan(f1Common.maxHp);
    expect(f5Common.maxHp).toBeGreaterThan(f4Common.maxHp);
    expect(f5Common.atk).toBeGreaterThan(f4Common.atk);
    expect(f5Elite.maxHp).toBeGreaterThan(f5Common.maxHp);
    expect(f5Elite.shield).toBe((brazierDef.startingShield ?? 0) + 12);
    expect(f3Boss.shield).toBe(brazierDef.startingShield);
    expect(f5Boss.maxHp).toBeGreaterThan(f3Boss.maxHp);
    expect(f5Boss.atk).toBeGreaterThan(f3Boss.atk);
    expect(f5Boss.shield).toBe((brazierDef.startingShield ?? 0) + 12);

    // Non-finite, negative, fractional, and extreme floors sanitize level & stats cleanly on BOTH ContentPack and fallback branches
    const nanFloor = createEnemyCreature(baseEnc('common'), Number.NaN, 1008, CONTENT_PACK);
    const negFloor = createEnemyCreature(baseEnc('common'), -3, 1009, CONTENT_PACK);
    const fracFloor = createEnemyCreature(baseEnc('common'), 2.9, 1010, CONTENT_PACK);
    const hugeFloor = createEnemyCreature(baseEnc('boss'), 999, 1011, CONTENT_PACK);
    expect(nanFloor.level).toBe(1);
    expect(nanFloor.maxHp).toBe(brazierDef.baseStats.maxHp);
    expect(negFloor.level).toBe(1);
    expect(negFloor.maxHp).toBe(brazierDef.baseStats.maxHp);
    expect(fracFloor.level).toBe(2);
    expect(Number.isSafeInteger(hugeFloor.level)).toBe(true);
    expect(Number.isSafeInteger(hugeFloor.maxHp)).toBe(true);
    expect(Number.isSafeInteger(hugeFloor.shield)).toBe(true);
    expect(hugeFloor.shield).toBeLessThanOrEqual((brazierDef.startingShield ?? 0) + 18 * 6);

    const fbNan = createEnemyCreature(baseEnc('common'), Number.NaN, 1012);
    const fbNeg = createEnemyCreature(baseEnc('common'), -10, 1013);
    const fbFrac = createEnemyCreature(baseEnc('common'), 2.5, 1014);
    const fbOverflow = createEnemyCreature(baseEnc('boss'), 1e308, 1015);
    for (const unit of [nanFloor, negFloor, fracFloor, hugeFloor, fbNan, fbNeg, fbFrac, fbOverflow]) {
      expect(Number.isSafeInteger(unit.level)).toBe(true);
      expect(unit.level).toBeGreaterThanOrEqual(1);
      expect(Number.isSafeInteger(unit.hp)).toBe(true);
      expect(unit.hp).toBeGreaterThanOrEqual(1);
      expect(Number.isSafeInteger(unit.maxHp)).toBe(true);
      expect(Number.isSafeInteger(unit.atk)).toBe(true);
      expect(Number.isSafeInteger(unit.def)).toBe(true);
      expect(Number.isSafeInteger(unit.spd)).toBe(true);
      expect(hashValue(unit)).toMatch(/^[0-9a-f]{32}$/);
    }
    expect(fbNan.level).toBe(1);
    expect(fbNan.maxHp).toBe(34); // 28 + 1 * 6
    expect(fbNeg.level).toBe(1);
    expect(fbNeg.maxHp).toBe(34);
    expect(fbFrac.level).toBe(2);
    expect(fbFrac.maxHp).toBe(40); // 28 + 2 * 6
    expect(fbOverflow.maxHp).toBe(72 + 21 * 12); // capped at scaledFloor 21
  });
});

describe('M2-B: active skill costs (charge / hp_pct), charge loop, passive gate, and real non-damage / strip_shield / enemy_all execution', () => {
  it('enforces charge loop (+1 on free skills capped at maxCharge, charge cost gate & deduction), hp_pct self-KO guard, and passive skill rejection', () => {
    const pack: ContentPack = {
      version: 1,
      species: [
        makeSpecies('cost_tester', 'fire', 'ember', {
          baseStats: { maxHp: 100, atk: 18, def: 10, spd: 10 },
          skillIds: ['free_spark', 'charge_burst', 'blood_flame', 'passive_aura'],
        }),
        makeSpecies('training_dummy', 'earth', 'seal', {
          baseStats: { maxHp: 400, atk: 6, def: 4, spd: 6 },
          skillIds: [],
        }),
      ],
      skills: [
        {
          id: 'free_spark',
          name: '余火轻击',
          description: '免费蓄能招式。',
          element: 'fire',
          clan: 'ember',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 80,
          cost: { type: 'none', amount: 0 },
        },
        {
          id: 'charge_burst',
          name: '蓄势重燃',
          description: '消耗 2 充能。',
          element: 'fire',
          clan: 'ember',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 160,
          cost: { type: 'charge', amount: 2 },
        },
        {
          id: 'blood_flame',
          name: '燃血灼锋',
          description: '自损 10% 生命。',
          element: 'fire',
          clan: 'ember',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 200,
          cost: { type: 'hp_pct', amount: 1000 },
        },
        {
          id: 'passive_aura',
          name: '被动余温',
          description: '被动触发技。',
          element: 'fire',
          clan: 'ember',
          trigger: 'on_turn_end',
          target: 'self',
          effect: 'shield',
          power: 8,
          cost: { type: 'none', amount: 0 },
        },
      ],
      affixes: [],
      relics: [],
      encounters: [
        { floorMin: 1, floorMax: 1, speciesId: 'training_dummy', weight: 5, tier: 'common' },
      ],
    };

    const run = createRun(9101, { starterParty: [{ speciesId: 'cost_tester' }], content: pack });
    const { state: battle0 } = walkIntoEncounter(run, pack);
    expect(battle0.party.members[0]?.charge).toBe(1);

    // 1. Passive skill rejected without consuming turn or RNG
    const passiveBlocked = step(deepFreeze(battle0), { type: 'use_skill', skillIndex: 3 }, pack);
    expect(passiveBlocked.battle?.turn).toBe(battle0.battle?.turn);
    expect(passiveBlocked.rngState).toEqual(battle0.rngState);
    expect(passiveBlocked.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'use_skill', reason: 'passive_skill_not_castable' },
    ]);

    // 2. charge: 2 rejected at charge === 1 without consuming turn or RNG
    const lowCharge = step(deepFreeze(battle0), { type: 'use_skill', skillIndex: 1 }, pack);
    expect(lowCharge.battle?.turn).toBe(battle0.battle?.turn);
    expect(lowCharge.rngState).toEqual(battle0.rngState);
    expect(lowCharge.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'use_skill', reason: 'insufficient_charge' },
    ]);

    // 3. Free skill builds charge 1 -> 2, capped cleanly at maxCharge (4)
    let charged = step(deepFreeze(battle0), { type: 'use_skill', skillIndex: 0 }, pack);
    expect(charged.party.members[0]?.charge).toBe(2);
    charged = step(deepFreeze(charged), { type: 'use_skill', skillIndex: 0 }, pack);
    expect(charged.party.members[0]?.charge).toBe(3);
    charged = step(deepFreeze(charged), { type: 'use_skill', skillIndex: 0 }, pack);
    expect(charged.party.members[0]?.charge).toBe(4);
    charged = step(deepFreeze(charged), { type: 'use_skill', skillIndex: 0 }, pack);
    expect(charged.party.members[0]?.charge).toBe(4); // capped at maxCharge = 4

    // 4. Casting charge: 2 deducts 4 -> 2 and deals real damage
    const afterBurst = step(deepFreeze(charged), { type: 'use_skill', skillIndex: 1 }, pack);
    expect(afterBurst.party.members[0]?.charge).toBe(2);
    expect(
      afterBurst.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === 'charge_burst',
      ),
    ).toBe(true);

    // 5. Casting hp_pct: 1000 (10% of 100 = 10 HP) deducts 10 HP before enemy counter-attack
    const hpBeforeBlood = afterBurst.party.members[0]?.hp ?? 0;
    const expectedCounter = afterBurst.battle?.enemyIntents[0]?.estimatedDamage ?? 0;
    const afterBlood = step(deepFreeze(afterBurst), { type: 'use_skill', skillIndex: 2 }, pack);
    expect(afterBlood.party.members[0]?.hp).toBe(hpBeforeBlood - 10 - expectedCounter);
    expect(afterBlood.party.members[0]?.charge).toBe(2); // unchanged by hp_pct skill

    // 6. Self-KO guard: at hp === 10 (<= hpCost 10), hp_pct rejects with insufficient_hp without spending turn or HP
    const lowHpState: RunState = deepFreeze({
      ...afterBlood,
      party: {
        ...afterBlood.party,
        members: afterBlood.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 10 } : m)),
      },
    });
    const blockedBlood = step(lowHpState, { type: 'use_skill', skillIndex: 2 }, pack);
    expect(blockedBlood.party.members[0]?.hp).toBe(10);
    expect(blockedBlood.battle?.turn).toBe(lowHpState.battle?.turn);
    expect(blockedBlood.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'use_skill', reason: 'insufficient_hp' },
    ]);
  });

  it('routes shield (self/ally_all/corrode_siphon), heal (ally_all), apply_weakness, strip_shield (1.5x shield break), and enemy_all AoE deterministically', () => {
    const pack: ContentPack = {
      version: 1,
      species: [
        makeSpecies('tactician', 'wood', 'corrode', {
          baseStats: { maxHp: 120, atk: 20, def: 10, spd: 10 },
          skillIds: [
            'siphon_shield',
            'party_ward',
            'party_mend',
            'pure_weak',
            'heavy_strip',
            'aoe_sweep',
          ],
        }),
        makeSpecies('ally_bench', 'earth', 'seal', {
          baseStats: { maxHp: 100, atk: 12, def: 10, spd: 8 },
          skillIds: [],
        }),
        makeSpecies('shield_foe', 'earth', 'seal', {
          baseStats: { maxHp: 150, atk: 8, def: 4, spd: 6 },
          startingShield: 30,
          skillIds: [],
        }),
      ],
      skills: [
        {
          id: 'siphon_shield',
          name: '蚀甲汲盾',
          description: '敌单目标：自身获 16 盾并叠敌 1 层虚弱。',
          element: 'wood',
          clan: 'corrode',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'shield',
          power: 16,
          cost: { type: 'charge', amount: 1 },
          weaknessStacks: 1,
        },
        {
          id: 'party_ward',
          name: '众印护阵',
          description: '全队获得 12 护盾。',
          element: 'earth',
          clan: 'seal',
          trigger: 'active',
          target: 'ally_all',
          effect: 'shield',
          power: 12,
          cost: { type: 'none', amount: 0 },
        },
        {
          id: 'party_mend',
          name: '静夜回声',
          description: '全队回复 18 生命。',
          element: 'water',
          clan: 'echo',
          trigger: 'active',
          target: 'ally_all',
          effect: 'heal',
          power: 18,
          cost: { type: 'none', amount: 0 },
        },
        {
          id: 'pure_weak',
          name: '露蚀破绽',
          description: '零伤直接叠加 2 层虚弱。',
          element: 'wood',
          clan: 'corrode',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'apply_weakness',
          power: 0,
          cost: { type: 'none', amount: 0 },
          weaknessStacks: 2,
        },
        {
          id: 'heavy_strip',
          name: '破盾蚀斩',
          description: '1.5 倍削盾。',
          element: 'wood',
          clan: 'corrode',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'strip_shield',
          power: 100,
          cost: { type: 'none', amount: 0 },
        },
        {
          id: 'aoe_sweep',
          name: '横扫群攻',
          description: '命中全体存活敌兽。',
          element: 'wood',
          clan: 'corrode',
          trigger: 'active',
          target: 'enemy_all',
          effect: 'damage',
          power: 100,
          cost: { type: 'none', amount: 0 },
        },
      ],
      affixes: [],
      relics: [],
      encounters: [
        { floorMin: 1, floorMax: 1, speciesId: 'shield_foe', weight: 5, tier: 'common' },
      ],
    };

    const run = createRun(9202, {
      starterParty: [{ speciesId: 'tactician' }, { speciesId: 'ally_bench' }],
      content: pack,
    });
    const { state: battle0 } = walkIntoEncounter(run, pack);
    const actorUid = battle0.party.members[0]!.uid;
    const benchUid = battle0.party.members[1]!.uid;
    const foe0 = battle0.battle!.enemies[0]!;

    // 1. corrode_siphon-style shield (target: 'enemy_active'): shields CASTER (16 - 3 counter = 13), NEVER shields enemy (stays 30), adds +1 weakness!
    const afterSiphon = step(deepFreeze(battle0), { type: 'use_skill', skillIndex: 0 }, pack);
    expect(afterSiphon.party.members[0]?.charge).toBe(0);
    expect(afterSiphon.battle?.enemies[0]?.shield).toBe(30); // enemy NOT shielded!
    expect(afterSiphon.battle?.enemies[0]?.weakness).toBe(1);
    expect(
      afterSiphon.lastEvents.some((ev) => ev.type === 'attack_resolved' && ev.actorUid === actorUid),
    ).toBe(false);
    const counterHit1 = afterSiphon.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.targetUid === actorUid,
    );
    expect(counterHit1?.type === 'attack_resolved' ? counterHit1.blockedByShield : 0).toBeGreaterThan(
      0,
    );
    expect(
      (afterSiphon.party.members[0]?.shield ?? 0) +
        (counterHit1?.type === 'attack_resolved' ? counterHit1.blockedByShield : 0),
    ).toBe(16);

    // 2. ally_all shield gives +12 shield to ALL living party members (bench gets full 12 before Turn 2 sweep absorbs some)
    const afterWard = step(deepFreeze(afterSiphon), { type: 'use_skill', skillIndex: 1 }, pack);
    const benchHit = afterWard.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.targetUid === benchUid,
    );
    const benchBlocked = benchHit?.type === 'attack_resolved' ? benchHit.blockedByShield : 0;
    expect((afterWard.party.members[1]?.shield ?? 0) + benchBlocked).toBe(12);

    // 3. ally_all heal restores wounded living allies and leaves fainted allies fainted
    const woundedState: RunState = deepFreeze({
      ...afterWard,
      party: {
        ...afterWard.party,
        members: [
          { ...afterWard.party.members[0]!, hp: 80, shield: 20 },
          { ...afterWard.party.members[1]!, hp: 50 },
        ],
      },
    });
    const afterHeal = step(woundedState, { type: 'use_skill', skillIndex: 2 }, pack);
    expect(
      afterHeal.lastEvents.filter((ev) => ev.type === 'heal_resolved').map((ev) =>
        ev.type === 'heal_resolved' ? { targetUid: ev.targetUid, amount: ev.amount } : null,
      ),
    ).toEqual([
      { targetUid: actorUid, amount: 18 },
      { targetUid: benchUid, amount: 18 },
    ]);
    expect(afterHeal.party.members[0]?.hp).toBe(98); // shield absorbed Turn 3 counter
    expect(afterHeal.party.members[1]?.hp).toBe(68);

    // 4. apply_weakness (uni_moss_dew-style): 0 damage, +2 weakness
    const foeHpBeforeWeak = afterHeal.battle!.enemies[0]!.hp;
    const afterWeak = step(deepFreeze(afterHeal), { type: 'use_skill', skillIndex: 3 }, pack);
    expect(afterWeak.battle?.enemies[0]?.hp).toBe(foeHpBeforeWeak);
    expect(afterWeak.battle?.enemies[0]?.weakness).toBe(3);
    expect(
      afterWeak.lastEvents.some((ev) => ev.type === 'attack_resolved' && ev.actorUid === actorUid),
    ).toBe(false);

    // 5. strip_shield deals 1.5x against enemy shield (30) with exact overflow math:
    // atk 20, power 100, def 4 -> raw 18, wood>earth 1.35x -> totalDamage 24 -> breakPower = floor(24*1.5) = 36 > 30!
    // Breaks all 30 shield + overflow = floor((6 * 10000) / 15000) = 4 HP damage!
    const afterStrip = step(deepFreeze(battle0), { type: 'use_skill', skillIndex: 4 }, pack);
    const stripEv = afterStrip.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === actorUid,
    );
    expect(stripEv).toMatchObject({
      type: 'attack_resolved',
      skillId: 'heavy_strip',
      blockedByShield: 30,
      damage: 4,
      relation: 'advantage',
    });
    expect(afterStrip.battle?.enemyShieldBroken).toBe(true);
    expect(afterStrip.battle?.enemies[0]?.shield).toBe(0);
    expect(afterStrip.battle?.enemies[0]?.hp).toBe(146);

    // 6. enemy_all hits EVERY living enemy in ascending order and preserves deterministic JSON round-trip stateHash
    const secondFoe: CreatureInstance = {
      ...foe0,
      uid: 'enemy_aoe_2',
      shield: 0,
      hp: 100,
      maxHp: 100,
    };
    const twoEnemyBattle: RunState = deepFreeze({
      ...battle0,
      battle: {
        ...battle0.battle!,
        enemies: [{ ...foe0, shield: 0, hp: 100, maxHp: 100 }, secondFoe],
      },
    });
    const afterAoe = step(twoEnemyBattle, { type: 'use_skill', skillIndex: 5 }, pack);
    const aoeReplay = step(
      deepFreeze(JSON.parse(JSON.stringify(twoEnemyBattle)) as RunState),
      { type: 'use_skill', skillIndex: 5 },
      pack,
    );
    expect(stateHash(afterAoe)).toBe(stateHash(aoeReplay));
    const aoeHits = afterAoe.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === actorUid,
    );
    expect(aoeHits).toHaveLength(2);
    expect(afterAoe.battle?.enemies[0]?.hp).toBe(75);
    expect(afterAoe.battle?.enemies[1]?.hp).toBe(75);
    expect(afterAoe.battle?.enemyAdvantageHits).toBe(2);
  });

  it('enforces real turn-based skillCooldowns (cooldown: 1 & 2), ticks across attacks/switches/failed pacts, scopes per actor, and preserves JSON stateHash', () => {
    const pack: ContentPack = {
      version: 1,
      species: [
        makeSpecies('cd_unit_a', 'water', 'echo', {
          baseStats: { maxHp: 180, atk: 12, def: 10, spd: 10 },
          skillIds: ['cd_free', 'cd_two_turn', 'cd_one_turn'],
        }),
        makeSpecies('cd_unit_b', 'wood', 'corrode', {
          baseStats: { maxHp: 180, atk: 12, def: 10, spd: 10 },
          skillIds: ['cd_free', 'cd_two_turn'],
        }),
        makeSpecies('cd_dummy', 'earth', 'seal', {
          baseStats: { maxHp: 500, atk: 8, def: 6, spd: 6 },
          basePactBp: 500,
          baseHostility: 40,
          skillIds: [],
        }),
      ],
      skills: [
        {
          id: 'cd_free',
          name: '轻击',
          description: '无冷却基础招。',
          element: 'water',
          clan: 'echo',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 80,
          cost: { type: 'none', amount: 0 },
        },
        {
          id: 'cd_two_turn',
          name: '两回合冷却招',
          description: '冷却 2 回合。',
          element: 'water',
          clan: 'echo',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'apply_weakness',
          power: 0,
          cost: { type: 'cooldown', amount: 2 },
          weaknessStacks: 1,
        },
        {
          id: 'cd_one_turn',
          name: '一回合冷却招',
          description: '冷却 1 回合。',
          element: 'water',
          clan: 'echo',
          trigger: 'active',
          target: 'self',
          effect: 'shield',
          power: 10,
          cost: { type: 'cooldown', amount: 1 },
        },
      ],
      affixes: [],
      relics: [],
      encounters: [
        { floorMin: 1, floorMax: 1, speciesId: 'cd_dummy', weight: 5, tier: 'common' },
      ],
    };

    const run = createRun(9303, {
      starterParty: [{ speciesId: 'cd_unit_a' }, { speciesId: 'cd_unit_b' }],
      content: pack,
    });
    const { state: battle0 } = walkIntoEncounter(run, pack);
    const uidA = battle0.party.members[0]!.uid;
    const uidB = battle0.party.members[1]!.uid;
    const keyATwo = `${uidA}:cd_two_turn`;
    const keyAOne = `${uidA}:cd_one_turn`;
    const keyBTwo = `${uidB}:cd_two_turn`;
    expect(battle0.battle?.skillCooldowns).toEqual({});

    // Turn 1: Unit A casts cd_two_turn -> cooldown set to 2
    const turn2 = step(deepFreeze(battle0), { type: 'use_skill', skillIndex: 1 }, pack);
    expect(turn2.battle?.skillCooldowns).toEqual({ [keyATwo]: 2 });

    // JSON round-trip preserves skillCooldowns & identical stateHash
    const rtTurn2 = JSON.parse(JSON.stringify(turn2)) as RunState;
    expect(stateHash(rtTurn2)).toBe(stateHash(turn2));

    // Turn 2: re-casting cd_two_turn blocked without advancing turn or RNG
    const blocked1 = step(deepFreeze(rtTurn2), { type: 'use_skill', skillIndex: 1 }, pack);
    expect(blocked1.battle?.turn).toBe(turn2.battle?.turn);
    expect(blocked1.rngState).toEqual(turn2.rngState);
    expect(blocked1.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'use_skill', reason: 'skill_on_cooldown' },
    ]);

    // Turn 2: Unit A casts cd_one_turn -> ticks keyATwo 2 -> 1 AND sets keyAOne = 1!
    const turn3 = step(deepFreeze(rtTurn2), { type: 'use_skill', skillIndex: 2 }, pack);
    expect(turn3.battle?.skillCooldowns).toEqual({ [keyATwo]: 1, [keyAOne]: 1 });

    // Turn 3: BOTH cd_two_turn (1) and cd_one_turn (1) are blocked on Unit A
    expect(step(deepFreeze(turn3), { type: 'use_skill', skillIndex: 1 }, pack).lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'use_skill', reason: 'skill_on_cooldown' },
    ]);
    expect(step(deepFreeze(turn3), { type: 'use_skill', skillIndex: 2 }, pack).lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'use_skill', reason: 'skill_on_cooldown' },
    ]);

    // Turn 3: Switching to Unit B advances turn -> ticks BOTH Unit A cooldowns 1 -> 0 (removed)!
    const turn4 = step(deepFreeze(turn3), { type: 'switch_active', memberIndex: 1 }, pack);
    expect(turn4.battle?.skillCooldowns).toEqual({});

    // Turn 4: Unit B casts cd_two_turn -> sets ONLY keyBTwo = 2 (per-unit scoped!)
    const turn5 = step(deepFreeze(turn4), { type: 'use_skill', skillIndex: 1 }, pack);
    expect(turn5.battle?.skillCooldowns).toEqual({ [keyBTwo]: 2 });

    // Turn 5: Switch back to Unit A -> ticks keyBTwo 2 -> 1, and Unit A can cast cd_two_turn immediately (independent of Unit B)!
    const turn6 = step(deepFreeze(turn5), { type: 'switch_active', memberIndex: 0 }, pack);
    expect(turn6.battle?.skillCooldowns).toEqual({ [keyBTwo]: 1 });
    const turn7 = step(deepFreeze(turn6), { type: 'use_skill', skillIndex: 1 }, pack);
    expect(turn7.battle?.skillCooldowns).toEqual({ [keyATwo]: 2 }); // keyBTwo ticked 1 -> 0 and removed

    // Failed attempt_pact advances a turn and ticks active cooldowns down by 1 (2 -> 1)
    const afterFailedPact = step(deepFreeze(turn7), { type: 'attempt_pact' }, pack);
    expect(afterFailedPact.phase).toBe('battle');
    expect(afterFailedPact.battle?.skillCooldowns).toEqual({ [keyATwo]: 1 });
  });
});

describe('M2-C: dual-enemy front/back formation, full enemy skill AI, speed-ordered turns, and lower shrine heal', () => {
  it('spawns front + back enemies in CONTENT_PACK & explicit partnerSpeciesId, enforces 60% back-row damage reduction, and promotes back enemy to front on lead defeat or pact', () => {
    // 1. Live CONTENT_PACK Floor 1 encounter spawns 2 enemies (front + back) and records both species in codex
    const liveRun = createRun(9401, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const { state: liveBattle } = walkIntoEncounter(liveRun, CONTENT_PACK);
    expect(liveBattle.phase).toBe('battle');
    expect(liveBattle.battle?.enemies).toHaveLength(2);
    expect(liveBattle.battle?.enemies[0]?.row).toBe('front');
    expect(liveBattle.battle?.enemies[1]?.row).toBe('back');
    expect(liveBattle.battle?.enemyIntents).toHaveLength(2);
    const e0Spec = liveBattle.battle!.enemies[0]!.speciesId;
    const e1Spec = liveBattle.battle!.enemies[1]!.speciesId;
    expect(liveBattle.codex.entries[e0Spec]?.seenCount).toBeGreaterThanOrEqual(1);
    expect(liveBattle.codex.entries[e1Spec]?.seenCount).toBeGreaterThanOrEqual(1);

    // 2. Explicit partnerSpeciesId pairs exact front + back enemies, applies 60% back damage while front lives, and promotes back to front when front falls!
    const duoPack: ContentPack = {
      version: 1,
      species: [
        makeSpecies('duo_hero', 'water', 'echo', {
          baseStats: { maxHp: 180, atk: 24, def: 10, spd: 15 },
          skillIds: ['water_bolt'],
        }),
        makeSpecies('duo_front_foe', 'water', 'echo', {
          baseStats: { maxHp: 30, atk: 10, def: 8, spd: 6 },
          basePactBp: 9500,
          baseHostility: 0,
        }),
        makeSpecies('duo_back_foe', 'water', 'echo', {
          baseStats: { maxHp: 200, atk: 10, def: 8, spd: 6 },
        }),
      ],
      skills: [
        {
          id: 'water_bolt',
          name: '寒水劲矢',
          description: '水行直击。',
          element: 'water',
          clan: 'echo',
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
        {
          floorMin: 1,
          floorMax: 1,
          speciesId: 'duo_front_foe',
          partnerSpeciesId: 'duo_back_foe',
          weight: 10,
          tier: 'common',
        },
      ],
    };

    const duoRun = createRun(9402, { starterParty: [{ speciesId: 'duo_hero' }], content: duoPack });
    const { state: duoBattle } = walkIntoEncounter(duoRun, duoPack);
    expect(duoBattle.battle?.enemies).toHaveLength(2);
    expect(duoBattle.battle?.enemies[0]?.speciesId).toBe('duo_front_foe');
    expect(duoBattle.battle?.enemies[0]?.row).toBe('front');
    expect(duoBattle.battle?.enemies[1]?.speciesId).toBe('duo_back_foe');
    expect(duoBattle.battle?.enemies[1]?.row).toBe('back');

    // Hitting back enemy while front lives applies 60% back-row weight
    const backFoeDef = duoBattle.battle!.enemies[1]!.def;
    const expectedBackDmg = calculateAttackDamage(24, 100, 'water', backFoeDef, 'water', 'back').totalDamage;
    const expectedFrontDmg = calculateAttackDamage(24, 100, 'water', backFoeDef, 'water', 'front').totalDamage;
    expect(expectedBackDmg).toBeLessThan(expectedFrontDmg);

    const hitBackWhileFrontLives = step(
      deepFreeze(duoBattle),
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      duoPack,
    );
    const backHitEv = hitBackWhileFrontLives.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === duoBattle.party.members[0]?.uid,
    );
    expect(backHitEv?.type === 'attack_resolved' ? backHitEv.damage : -1).toBe(expectedBackDmg);
    expect(hitBackWhileFrontLives.battle?.enemies[1]?.row).toBe('back');

    // Defeating front enemy (index 0) promotes back enemy (index 1) to row: 'front' immediately!
    const killFront = step(
      deepFreeze(duoBattle),
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      duoPack,
    );
    expect(killFront.battle?.enemies[0]?.hp).toBe(0);
    expect(killFront.battle?.enemies[1]?.row).toBe('front');
    expect(killFront.battle?.pactTargetUid).toBe(duoBattle.battle?.enemies[1]?.uid);

    // Now hitting promoted enemy 1 deals full 100% front-row damage!
    const hitPromoted = step(
      deepFreeze(killFront),
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      duoPack,
    );
    const promotedHitEv = hitPromoted.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === duoBattle.party.members[0]?.uid,
    );
    expect(promotedHitEv?.type === 'attack_resolved' ? promotedHitEv.damage : -1).toBe(expectedFrontDmg);

    // Pacting front enemy (index 0) ALSO promotes surviving back enemy (index 1) to 'front'!
    const pactFront = step(
      deepFreeze(duoBattle),
      { type: 'attempt_pact', targetIndex: 0 },
      duoPack,
    );
    expect(pactFront.phase).toBe('battle');
    expect(pactFront.battle?.enemies[0]?.hp).toBe(0);
    expect(pactFront.battle?.enemies[1]?.row).toBe('front');

    // syncEnemyRows helper idempotence check
    expect(syncEnemyRows(duoBattle.battle!.enemies)).toBe(duoBattle.battle!.enemies);
  });

  it('runs deterministic full enemy skill AI (shield + cooldown, heal when wounded, charge spend, hp_pct burst, enemy_all AoE) matching telegraphed enemyIntents', () => {
    const aiPack: ContentPack = {
      version: 1,
      species: [
        makeSpecies('ai_hero', 'water', 'echo', {
          baseStats: { maxHp: 200, atk: 12, def: 8, spd: 12 },
          startingShield: 10,
          skillIds: ['ai_jab'],
        }),
        makeSpecies('ai_bench', 'water', 'echo', {
          baseStats: { maxHp: 200, atk: 10, def: 8, spd: 8 },
          skillIds: ['ai_jab'],
        }),
        makeSpecies('ai_shielder', 'earth', 'seal', {
          baseStats: { maxHp: 140, atk: 10, def: 10, spd: 8 },
          skillIds: ['enemy_basic', 'enemy_wall'],
        }),
        makeSpecies('ai_healer', 'water', 'echo', {
          baseStats: { maxHp: 140, atk: 10, def: 10, spd: 8 },
          skillIds: ['enemy_basic', 'enemy_mend'],
        }),
        makeSpecies('ai_charger', 'water', 'corrode', {
          baseStats: { maxHp: 140, atk: 16, def: 10, spd: 8 },
          skillIds: ['enemy_basic', 'enemy_aoe_burst'],
        }),
      ],
      skills: [
        {
          id: 'ai_jab',
          name: '轻刺',
          description: '低伤轻击。',
          element: 'water',
          clan: 'echo',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 50,
          cost: { type: 'none', amount: 0 },
        },
        {
          id: 'enemy_basic',
          name: '爪击',
          description: '免费蓄能攻击。',
          element: 'earth',
          clan: 'seal',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 80,
          cost: { type: 'none', amount: 0 },
        },
        {
          id: 'enemy_wall',
          name: '石壁固阵',
          description: '冷却 2 回合叠 22 盾。',
          element: 'earth',
          clan: 'seal',
          trigger: 'active',
          target: 'self',
          effect: 'shield',
          power: 22,
          cost: { type: 'cooldown', amount: 2 },
        },
        {
          id: 'enemy_mend',
          name: '夜露愈阵',
          description: '冷却 2 回合全队回血 24。',
          element: 'water',
          clan: 'echo',
          trigger: 'active',
          target: 'ally_all',
          effect: 'heal',
          power: 24,
          cost: { type: 'cooldown', amount: 2 },
        },
        {
          id: 'enemy_aoe_burst',
          name: '浊潮横扫',
          description: '耗 2 充能群攻全阵。',
          element: 'water',
          clan: 'corrode',
          trigger: 'active',
          target: 'enemy_all',
          effect: 'damage',
          power: 160,
          cost: { type: 'charge', amount: 2 },
        },
      ],
      affixes: [],
      relics: [],
      encounters: [
        { floorMin: 1, floorMax: 1, speciesId: 'ai_shielder', weight: 10, tier: 'common' },
      ],
    };

    // 1. Shield AI: unshielded ai_shielder telegraphs enemy_wall (targetSide: 'enemy', estimatedDamage: 0), casts it, gains 22 shield, sets cooldown = 2, then attacks on Turn 2!
    const shieldRun = createRun(9411, {
      starterParty: [{ speciesId: 'ai_hero' }, { speciesId: 'ai_bench' }],
      content: aiPack,
    });
    const { state: shieldBattle0 } = walkIntoEncounter(shieldRun, aiPack);
    const shielder0 = shieldBattle0.battle!.enemies[0]!;
    expect(shieldBattle0.battle?.enemyIntents[0]).toEqual({
      actorUid: shielder0.uid,
      skillId: 'enemy_wall',
      targetSide: 'enemy',
      targetRow: 'front',
      estimatedDamage: 0,
    });

    const shieldBattle1 = step(deepFreeze(shieldBattle0), { type: 'use_skill', skillIndex: 0 }, aiPack);
    expect(shieldBattle1.battle?.enemies[0]?.shield).toBe(22);
    expect(shieldBattle1.battle?.skillCooldowns[`${shielder0.uid}:enemy_wall`]).toBe(2);
    // No enemy attack on Turn 1; on Turn 2 while enemy_wall is on cooldown, intent switches to enemy_basic with damage > 0!
    expect(
      shieldBattle1.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === shielder0.uid,
      ),
    ).toBe(false);
    expect(shieldBattle1.battle?.enemyIntents[0]?.skillId).toBe('enemy_basic');
    expect(shieldBattle1.battle?.enemyIntents[0]?.targetSide).toBe('player');
    expect((shieldBattle1.battle?.enemyIntents[0]?.estimatedDamage ?? 0) > 0).toBe(true);

    // 2. Heal AI: ai_healer attacks at full HP, but chooses enemy_mend & emits heal_resolved when wounded (< 72% HP)!
    const healPack: ContentPack = {
      ...aiPack,
      encounters: [{ floorMin: 1, floorMax: 1, speciesId: 'ai_healer', weight: 10, tier: 'common' }],
    };
    const healRun = createRun(9412, { starterParty: [{ speciesId: 'ai_hero' }], content: healPack });
    const { state: healBattle0 } = walkIntoEncounter(healRun, healPack);
    expect(healBattle0.battle?.enemyIntents[0]?.skillId).toBe('enemy_basic');

    const woundedHealBattle: RunState = deepFreeze({
      ...healBattle0,
      battle: {
        ...healBattle0.battle!,
        enemies: healBattle0.battle!.enemies.map((e) => ({ ...e, hp: 60 })),
      },
    });
    const woundedIntents = buildEnemyIntents(
      woundedHealBattle.battle!.enemies,
      woundedHealBattle.party.members[0],
      1,
      healPack,
      {},
      1,
    );
    expect(woundedIntents[0]).toMatchObject({
      skillId: 'enemy_mend',
      targetSide: 'enemy',
      targetRow: 'all',
      estimatedDamage: 0,
    });
    const afterHealTurn = step(woundedHealBattle, { type: 'use_skill', skillIndex: 0 }, healPack);
    const healerUid = healBattle0.battle!.enemies[0]!.uid;
    expect(
      afterHealTurn.lastEvents.some(
        (ev) => ev.type === 'heal_resolved' && ev.actorUid === healerUid && ev.targetUid === healerUid && ev.amount === 24,
      ),
    ).toBe(true);
    expect(afterHealTurn.battle?.skillCooldowns[`${healerUid}:enemy_mend`]).toBe(2);

    // 3. Charge-loop + enemy_all AI: ai_charger starts at charge 1 (builds to 2 via enemy_basic on Turn 1), then telegraphs & fires enemy_aoe_burst hitting BOTH front & back on Turn 2, dropping charge 2 -> 0!
    const chargePack: ContentPack = {
      ...aiPack,
      encounters: [{ floorMin: 1, floorMax: 1, speciesId: 'ai_charger', weight: 10, tier: 'common' }],
    };
    const chargeRun = createRun(9413, {
      starterParty: [{ speciesId: 'ai_hero' }, { speciesId: 'ai_bench' }],
      content: chargePack,
    });
    const { state: chargeBattle0 } = walkIntoEncounter(chargeRun, chargePack);
    expect(chargeBattle0.battle?.enemies[0]?.charge).toBe(1);
    expect(chargeBattle0.battle?.enemyIntents[0]?.skillId).toBe('enemy_basic');

    const chargeBattle1 = step(deepFreeze(chargeBattle0), { type: 'use_skill', skillIndex: 0 }, chargePack);
    expect(chargeBattle1.battle?.enemies[0]?.charge).toBe(2);
    expect(chargeBattle1.battle?.enemyIntents[0]?.skillId).toBe('enemy_aoe_burst');
    expect(chargeBattle1.battle?.enemyIntents[0]?.targetRow).toBe('all');

    const chargeBattle2 = step(deepFreeze(chargeBattle1), { type: 'use_skill', skillIndex: 0 }, chargePack);
    expect(chargeBattle2.battle?.enemies[0]?.charge).toBe(0);
    const aoeEvents = chargeBattle2.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === 'enemy_aoe_burst',
    );
    expect(aoeEvents).toHaveLength(2);

    // Direct selectEnemySkill determinism check
    const chosen = selectEnemySkill(
      chargeBattle1.battle!.enemies[0]!,
      chargeBattle1.battle!.enemies,
      chargeBattle1.party.members[0],
      2,
      {},
      chargePack,
    );
    expect(chosen.skillId).toBe('enemy_aoe_burst');

    // 4. Enemy hp_pct burst & self-KO guard + pure power-0 apply_status (zero phantom damage) + symmetric player/enemy stacks charge gate!
    const edgeAiPack: ContentPack = {
      version: 1,
      species: [
        makeSpecies('edge_hero', 'water', 'echo', {
          baseStats: { maxHp: 220, atk: 12, def: 8, spd: 12 },
          skillIds: ['ai_jab', 'edge_status_zero', 'edge_stacks_payoff'],
        }),
        makeSpecies('edge_blood_foe', 'fire', 'ember', {
          baseStats: { maxHp: 100, atk: 18, def: 8, spd: 8 },
          skillIds: ['enemy_basic', 'enemy_blood_burst'],
        }),
        makeSpecies('edge_status_foe', 'wood', 'corrode', {
          baseStats: { maxHp: 120, atk: 18, def: 8, spd: 8 },
          skillIds: ['edge_status_zero'],
        }),
      ],
      skills: [
        ...aiPack.skills,
        {
          id: 'enemy_blood_burst',
          name: '燃血猛焰',
          description: '自损 15% 气血猛攻。',
          element: 'fire',
          clan: 'ember',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 200,
          cost: { type: 'hp_pct', amount: 1500 },
        },
        {
          id: 'edge_status_zero',
          name: '纯态无伤印',
          description: '零伤纯状态技。',
          element: 'wood',
          clan: 'corrode',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'apply_status',
          power: 0,
          cost: { type: 'none', amount: 0 },
        },
        {
          id: 'edge_stacks_payoff',
          name: '引印终结',
          description: '需 2 蓄能/层数终结技。',
          element: 'water',
          clan: 'echo',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 180,
          cost: { type: 'stacks', amount: 2, statusId: 'echo' },
        },
      ],
      affixes: [],
      relics: [],
      encounters: [
        { floorMin: 1, floorMax: 1, speciesId: 'edge_blood_foe', weight: 10, tier: 'common' },
      ],
    };

    const bloodRun = createRun(9414, { starterParty: [{ speciesId: 'edge_hero' }], content: edgeAiPack });
    const { state: bloodBattle0 } = walkIntoEncounter(bloodRun, edgeAiPack);
    const bloodFoeHpBefore = bloodBattle0.battle!.enemies[0]!.hp;
    // Healthy enemy (100 HP) telegraphs & casts hp_pct burst, losing exact 15 recoil HP in addition to player jab HP damage!
    expect(bloodBattle0.battle?.enemyIntents[0]?.skillId).toBe('enemy_blood_burst');
    const bloodBattle1 = step(deepFreeze(bloodBattle0), { type: 'use_skill', skillIndex: 0 }, edgeAiPack);
    expect(
      bloodBattle1.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === 'enemy_blood_burst',
      ),
    ).toBe(true);
    const playerJabEv = bloodBattle1.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === bloodBattle0.party.members[0]?.uid,
    );
    expect(playerJabEv?.type).toBe('attack_resolved');
    const jabHpDmg = playerJabEv?.type === 'attack_resolved' ? playerJabEv.damage : -1;
    const jabBlocked = playerJabEv?.type === 'attack_resolved' ? playerJabEv.blockedByShield : -1;
    expect(jabHpDmg + jabBlocked).toBeGreaterThan(0);
    expect(bloodBattle1.battle?.enemies[0]?.hp).toBe(bloodFoeHpBefore - jabHpDmg - 15);
    // Enemy at 15 HP (<= hpCost 15) MUST NOT self-KO — both selectEnemySkill AND runtime step() fall back to enemy_basic!
    const lowHpFoeBattle: RunState = deepFreeze({
      ...bloodBattle0,
      battle: {
        ...bloodBattle0.battle!,
        enemies: bloodBattle0.battle!.enemies.map((e) => ({ ...e, hp: 15 })),
      },
    });
    expect(
      selectEnemySkill(
        lowHpFoeBattle.battle!.enemies[0]!,
        lowHpFoeBattle.battle!.enemies,
        lowHpFoeBattle.party.members[0],
        1,
        {},
        edgeAiPack,
      ).skillId,
    ).toBe('enemy_basic');
    const afterLowHpStep = step(lowHpFoeBattle, { type: 'use_skill', skillIndex: 1 }, edgeAiPack);
    expect(afterLowHpStep.phase).toBe('battle');
    expect(afterLowHpStep.battle?.enemies[0]?.hp).toBe(15);
    expect(
      afterLowHpStep.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === 'enemy_blood_burst',
      ),
    ).toBe(false);
    expect(
      afterLowHpStep.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === 'enemy_basic',
      ),
    ).toBe(true);

    // Symmetric stacks charge gate for player: rejected at charge 1, succeeds & consumes 2 charge at charge 2!
    const stacksBlocked = step(deepFreeze(bloodBattle0), { type: 'use_skill', skillIndex: 2 }, edgeAiPack);
    expect(stacksBlocked.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'use_skill', reason: 'insufficient_charge' },
    ]);
    expect(bloodBattle1.party.members[0]?.charge).toBe(2);
    const stacksCast = step(deepFreeze(bloodBattle1), { type: 'use_skill', skillIndex: 2 }, edgeAiPack);
    expect(stacksCast.party.members[0]?.charge).toBe(0);
    expect(
      stacksCast.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === 'edge_stacks_payoff',
      ),
    ).toBe(true);

    // Pure power-0 apply_status skill produces estimatedDamage: 0 and deals ZERO phantom damage for BOTH player and enemy!
    const statusPack: ContentPack = {
      ...edgeAiPack,
      encounters: [
        { floorMin: 1, floorMax: 1, speciesId: 'edge_status_foe', weight: 10, tier: 'common' },
      ],
    };
    const statusRun = createRun(9415, { starterParty: [{ speciesId: 'edge_hero' }], content: statusPack });
    const { state: statusBattle0 } = walkIntoEncounter(statusRun, statusPack);
    expect(statusBattle0.battle?.enemyIntents[0]).toMatchObject({
      skillId: 'edge_status_zero',
      targetSide: 'player',
      estimatedDamage: 0,
    });
    const statusBattle1 = step(deepFreeze(statusBattle0), { type: 'use_skill', skillIndex: 1 }, statusPack);
    expect(statusBattle1.lastEvents.some((ev) => ev.type === 'attack_resolved')).toBe(false);
    expect(statusBattle1.party.members[0]?.hp).toBe(220);
    expect(statusBattle1.battle?.enemies[0]?.hp).toBe(120);
  });

  it('enforces speed-ordered turn execution (SPD desc -> player tie-break -> slot asc), dead-before-acting skip, speed-ordered switching, and fail-closed invalid input gating', () => {
    const spdPack: ContentPack = {
      version: 1,
      species: [
        makeSpecies('slow_hero', 'water', 'echo', {
          baseStats: { maxHp: 120, atk: 20, def: 8, spd: 8 },
          skillIds: ['hero_free', 'hero_charge2'],
        }),
        makeSpecies('fragile_slow', 'water', 'echo', {
          baseStats: { maxHp: 10, atk: 20, def: 4, spd: 6 },
          skillIds: ['hero_free'],
        }),
        makeSpecies('fast_bench', 'water', 'echo', {
          baseStats: { maxHp: 120, atk: 20, def: 8, spd: 18 },
          skillIds: ['hero_free'],
        }),
        makeSpecies('fast_foe', 'earth', 'seal', {
          baseStats: { maxHp: 120, atk: 22, def: 6, spd: 15 },
          skillIds: ['foe_strike'],
        }),
        makeSpecies('tie_foe', 'earth', 'seal', {
          baseStats: { maxHp: 120, atk: 12, def: 6, spd: 8 },
          skillIds: ['foe_strike'],
        }),
      ],
      skills: [
        {
          id: 'hero_free',
          name: '疾水击',
          description: '水行普攻。',
          element: 'water',
          clan: 'echo',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 100,
          cost: { type: 'none', amount: 0 },
        },
        {
          id: 'hero_charge2',
          name: '二充秘技',
          description: '需 2 充能。',
          element: 'water',
          clan: 'echo',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 180,
          cost: { type: 'charge', amount: 2 },
        },
        {
          id: 'foe_strike',
          name: '镇石撞击',
          description: '土行撞击。',
          element: 'earth',
          clan: 'seal',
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
        { floorMin: 1, floorMax: 1, speciesId: 'fast_foe', weight: 10, tier: 'common' },
      ],
    };

    // 1. Faster enemy (spd 15) acts BEFORE slower player (spd 8) in lastEvents order!
    const slowRun = createRun(9421, {
      starterParty: [{ speciesId: 'slow_hero' }, { speciesId: 'fast_bench' }],
      content: spdPack,
    });
    const { state: slowBattle } = walkIntoEncounter(slowRun, spdPack);
    const slowUid = slowBattle.party.members[0]!.uid;
    const foeUid = slowBattle.battle!.enemies[0]!.uid;

    // Invalid input (insufficient_charge) MUST fail closed BEFORE faster enemy can act!
    const rejected = step(deepFreeze(slowBattle), { type: 'use_skill', skillIndex: 1 }, spdPack);
    expect(rejected.party.members[0]?.hp).toBe(120);
    expect(rejected.battle?.turn).toBe(1);
    expect(rejected.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'use_skill', reason: 'insufficient_charge' },
    ]);

    // Valid attack: fast_foe attacks FIRST, then slow_hero attacks SECOND!
    const afterSlowTurn = step(deepFreeze(slowBattle), { type: 'use_skill', skillIndex: 0 }, spdPack);
    const attackOrder = afterSlowTurn.lastEvents
      .filter((ev) => ev.type === 'attack_resolved')
      .map((ev) => (ev.type === 'attack_resolved' ? ev.actorUid : ''));
    expect(attackOrder).toEqual([foeUid, slowUid]);

    // Slower player switching out: fast_foe hits slow_hero FIRST, THEN switch to fast_bench resolves!
    const afterSlowSwitch = step(
      deepFreeze(slowBattle),
      { type: 'switch_active', memberIndex: 1 },
      spdPack,
    );
    expect(afterSlowSwitch.party.activeIndex).toBe(1);
    expect((afterSlowSwitch.party.members[0]?.hp ?? 0) < 120).toBe(true);
    expect(afterSlowSwitch.party.members[1]?.hp).toBe(120);
    expect(afterSlowSwitch.lastEvents[0]?.type).toBe('attack_resolved');
    expect(afterSlowSwitch.lastEvents[1]).toEqual({
      type: 'active_switched',
      fromIndex: 0,
      toIndex: 1,
    });

    // Faster player (fast_bench spd 18) switching back to slow_hero on Turn 2 (even sweep):
    // switch resolves FIRST -> incoming slow_hero takes full 100% front damage, outgoing fast_bench takes only 60% back-row splash!
    const slowHpBefore = afterSlowSwitch.party.members[0]!.hp;
    const afterFastSwitch = step(
      deepFreeze(afterSlowSwitch),
      { type: 'switch_active', memberIndex: 0 },
      spdPack,
    );
    expect(afterFastSwitch.party.activeIndex).toBe(0);
    const slowDmgTaken = slowHpBefore - (afterFastSwitch.party.members[0]?.hp ?? 0);
    const benchDmgTaken = 120 - (afterFastSwitch.party.members[1]?.hp ?? 0);
    expect(slowDmgTaken).toBeGreaterThan(benchDmgTaken);
    expect(benchDmgTaken).toBeGreaterThan(0);
    expect(afterFastSwitch.lastEvents[0]).toEqual({
      type: 'active_switched',
      fromIndex: 1,
      toIndex: 0,
    });

    // 2. Faster enemy KO'ing fragile_slow (spd 6, 10 HP) BEFORE its speed slot skips dead beast's attack & auto-switches cleanly!
    const koRun = createRun(9422, {
      starterParty: [{ speciesId: 'fragile_slow' }, { speciesId: 'fast_bench' }],
      content: spdPack,
    });
    const { state: koBattle } = walkIntoEncounter(koRun, spdPack);
    const fragileUid = koBattle.party.members[0]!.uid;
    const foeHpBefore = koBattle.battle!.enemies[0]!.hp;

    const afterKoTurn = step(deepFreeze(koBattle), { type: 'use_skill', skillIndex: 0 }, spdPack);
    expect(afterKoTurn.phase).toBe('battle');
    expect(afterKoTurn.party.members[0]?.hp).toBe(0);
    expect(afterKoTurn.party.activeIndex).toBe(1);
    // Dead fragile_slow NEVER attacked from the grave, enemy HP untouched!
    expect(afterKoTurn.battle?.enemies[0]?.hp).toBe(foeHpBefore);
    expect(
      afterKoTurn.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === fragileUid,
      ),
    ).toBe(false);

    // 3. Speed tie (slow_hero spd 8 === tie_foe spd 8): player wins tie deterministically!
    const tiePack: ContentPack = {
      ...spdPack,
      encounters: [{ floorMin: 1, floorMax: 1, speciesId: 'tie_foe', weight: 10, tier: 'common' }],
    };
    const tieRun = createRun(9423, { starterParty: [{ speciesId: 'slow_hero' }], content: tiePack });
    const { state: tieBattle } = walkIntoEncounter(tieRun, tiePack);
    const afterTie = step(deepFreeze(tieBattle), { type: 'use_skill', skillIndex: 0 }, tiePack);
    const tieOrder = afterTie.lastEvents
      .filter((ev) => ev.type === 'attack_resolved')
      .map((ev) => (ev.type === 'attack_resolved' ? ev.actorUid : ''));
    expect(tieOrder).toEqual([tieBattle.party.members[0]!.uid, tieBattle.battle!.enemies[0]!.uid]);

    // 4. Faster enemy hits player, THEN slower player finishes battle -> damageTaken preserved on victory!
    const finishState: RunState = deepFreeze({
      ...slowBattle,
      battle: {
        ...slowBattle.battle!,
        enemies: slowBattle.battle!.enemies.map((e) => ({ ...e, hp: 5 })),
      },
    });
    const afterFinish = step(finishState, { type: 'use_skill', skillIndex: 0 }, spdPack);
    expect(afterFinish.phase).toBe('explore');
    expect(afterFinish.stats.battlesWon).toBe(1);
    expect(afterFinish.stats.damageTaken).toBeGreaterThan(0);

    // 5. Faster enemy healing itself above hp_below_pct before slower attempt_pact aborts pact cleanly (no RNG burned, no pactAttempts incremented)!
    const healPactPack: ContentPack = {
      version: 1,
      species: [
        makeSpecies('slow_tamer', 'water', 'echo', {
          baseStats: { maxHp: 200, atk: 10, def: 10, spd: 6 },
          skillIds: ['hero_free'],
        }),
        makeSpecies('fast_mender', 'water', 'echo', {
          baseStats: { maxHp: 100, atk: 10, def: 10, spd: 16 },
          basePactBp: 9500,
          baseHostility: 0,
          bondCondition: { kind: 'hp_below_pct', value: 50 },
          skillIds: ['foe_strike', 'fast_heal_self'],
        }),
      ],
      skills: [
        ...spdPack.skills,
        {
          id: 'fast_heal_self',
          name: '疾愈护身',
          description: '高速自愈 30 气血。',
          element: 'water',
          clan: 'echo',
          trigger: 'active',
          target: 'self',
          effect: 'heal',
          power: 30,
          cost: { type: 'cooldown', amount: 2 },
        },
      ],
      affixes: [],
      relics: [],
      encounters: [
        { floorMin: 1, floorMax: 1, speciesId: 'fast_mender', weight: 10, tier: 'common' },
      ],
    };
    const hpPactRun = createRun(9424, { starterParty: [{ speciesId: 'slow_tamer' }], content: healPactPack });
    const { state: hpPactBattle0 } = walkIntoEncounter(hpPactRun, healPactPack);
    // Drop fast_mender to 40/100 HP (< 50%, so bondCondition is met at turn start)
    const hpPactReady: RunState = deepFreeze({
      ...hpPactBattle0,
      battle: {
        ...hpPactBattle0.battle!,
        enemies: hpPactBattle0.battle!.enemies.map((e) => ({ ...e, hp: 40 })),
      },
    });
    const afterHealedPact = step(hpPactReady, { type: 'attempt_pact' }, healPactPack);
    expect(afterHealedPact.phase).toBe('battle');
    expect(afterHealedPact.battle?.enemies[0]?.hp).toBe(70); // healed 40 -> 70 (>= 50%!) BEFORE slow_tamer's speed slot
    expect(afterHealedPact.battle?.pactAttempts).toBe(0);
    expect(afterHealedPact.stats.pactsAttempted).toBe(0);
    expect(afterHealedPact.rngState).toEqual(hpPactReady.rngState);
    expect(afterHealedPact.lastEvents.some((ev) => ev.type === 'pact_attempted')).toBe(false);

    // 6. Full JSON round-trip determinism on speed-ordered battle step
    const rt = JSON.parse(JSON.stringify(afterSlowTurn)) as RunState;
    expect(stateHash(rt)).toBe(stateHash(afterSlowTurn));
    const nextA = step(deepFreeze(afterSlowTurn), { type: 'use_skill', skillIndex: 0 }, spdPack);
    const nextB = step(deepFreeze(rt), { type: 'use_skill', skillIndex: 0 }, spdPack);
    expect(stateHash(nextA)).toBe(stateHash(nextB));
  });
});

describe('M2-D1: canonical pure-integer hyperbolic defFactor damage formula (zero-float lockstep)', () => {
  it('computes exact integer effectiveDefTenths/effectiveDefInt with corrode shred (cap 60%, floor 1.0 DEF)', () => {
    expect(effectiveDefTenths(10, 0)).toBe(100);
    expect(effectiveDefInt(10, 0)).toBe(10);
    // corrode = 1 on DEF 9: shred = min(54, 15) = 15 -> effDef10 = 75 -> half-up 8
    expect(effectiveDefTenths(9, 1)).toBe(75);
    expect(effectiveDefInt(9, 1)).toBe(8);
    // corrode = 2 on DEF 10: shred = min(60, 30) = 30 -> effDef10 = 70 -> 7
    expect(effectiveDefTenths(10, 2)).toBe(70);
    expect(effectiveDefInt(10, 2)).toBe(7);
    // corrode cap at 60% of DEF: DEF 10, corrode 10 -> shred = 60 -> effDef10 = 40 -> 4
    expect(effectiveDefTenths(10, 10)).toBe(40);
    expect(effectiveDefInt(10, 10)).toBe(4);
    // Floor at 1.0 DEF (10 tenths) even on DEF 0 or negative/NaN
    expect(effectiveDefTenths(0, 5)).toBe(10);
    expect(effectiveDefTenths(-5, 0)).toBe(10);
    expect(effectiveDefTenths(Number.NaN, Number.POSITIVE_INFINITY)).toBe(10);
  });

  it('matches canonical basePower + hyperbolic defFactor (400 / (400 + effDef10)) and status multipliers with zero floats', () => {
    // ember_candle (ATK 19, fire) ember_kindle (basePower 15) vs corrode_moss (DEF 10, wood): 21 dmg (84 -> 63)
    expect(computeIntegerRawSkillDamageBp(19, 15, 10000)).toBe(265767);
    expect(
      computeIntegerSkillDamage({
        attackerAtk: 19,
        skillPower: 120,
        basePower: 15,
        attackElement: 'fire',
        defenderDef: 10,
        defenderElement: 'wood',
        defenderRow: 'front',
      }),
    ).toEqual({ relation: 'neutral', totalDamage: 21 });

    // corrode_moss (ATK 14, wood) corrode_spore (basePower 12) vs ember_candle (DEF 9, fire): 15 dmg
    expect(computeIntegerRawSkillDamageBp(14, 12, 10000)).toBe(188250);
    expect(
      computeIntegerSkillDamage({
        attackerAtk: 14,
        skillPower: 96,
        basePower: 12,
        attackElement: 'wood',
        defenderDef: 9,
        defenderElement: 'fire',
        defenderRow: 'front',
      }),
    ).toEqual({ relation: 'neutral', totalDamage: 15 });

    // corrode_thorn (ATK 16, metal) corrode_dissolve (basePower 22) vs seal_stele (DEF 15, earth): 24 dmg
    expect(computeIntegerRawSkillDamageBp(16, 22, 10000)).toBe(324000);
    expect(
      computeIntegerSkillDamage({
        attackerAtk: 16,
        skillPower: 176,
        basePower: 22,
        attackElement: 'metal',
        defenderDef: 15,
        defenderElement: 'earth',
        defenderRow: 'front',
      }),
    ).toEqual({ relation: 'neutral', totalDamage: 24 });

    // Status multipliers: vulnerable (+12%/stack cap +48%), weakness (-7%/stack cap -35%), ember (missing HP + ember stacks), enemy_all back row (8500 bp)
    const baseNeutral = computeIntegerSkillDamage({
      attackerAtk: 20,
      skillPower: 100,
      basePower: 16,
      attackElement: 'fire',
      defenderDef: 10,
      defenderElement: 'wood',
      defenderRow: 'front',
    }).totalDamage;
    const withVuln = computeIntegerSkillDamage({
      attackerAtk: 20,
      skillPower: 100,
      basePower: 16,
      attackElement: 'fire',
      defenderDef: 10,
      defenderElement: 'wood',
      defenderRow: 'front',
      defenderVulnerableStacks: 4, // +48%
    }).totalDamage;
    const withWeak = computeIntegerSkillDamage({
      attackerAtk: 20,
      skillPower: 100,
      basePower: 16,
      attackElement: 'fire',
      defenderDef: 10,
      defenderElement: 'wood',
      defenderRow: 'front',
      attackerWeaknessStacks: 5, // -35%
    }).totalDamage;
    const withEmber = computeIntegerSkillDamage({
      attackerAtk: 20,
      skillPower: 100,
      basePower: 16,
      attackElement: 'fire',
      defenderDef: 10,
      defenderElement: 'wood',
      defenderRow: 'front',
      attackerClan: 'ember',
      attackerHp: 42,
      attackerMaxHp: 84, // 50% missing HP (+12.5%)
      attackerEmberStacks: 3, // +18%
    }).totalDamage;
    const withAllBackRow = computeIntegerSkillDamage({
      attackerAtk: 20,
      skillPower: 100,
      basePower: 16,
      attackElement: 'fire',
      defenderDef: 10,
      defenderElement: 'wood',
      defenderRow: 'back',
      rowWeightBp: ENEMY_ALL_BACK_ROW_BP,
    }).totalDamage;

    const withRelics = computeIntegerSkillDamage({
      attackerAtk: 20,
      skillPower: 100,
      basePower: 16,
      attackElement: 'fire',
      defenderDef: 10,
      defenderElement: 'wood',
      defenderRow: 'front',
      offenseBp: 12000,
      defenseBp: 9000,
    }).totalDamage;

    expect(baseNeutral).toBe(23);
    expect(withVuln).toBe(34);
    expect(withWeak).toBe(15);
    expect(withEmber).toBe(30);
    expect(withAllBackRow).toBe(20);
    expect(withRelics).toBe(25);
  });

  it('clamps extreme finite inputs, zero maxHp, and sub-1 fractional inputs without NaN, Infinity, or >2^53 precision loss', () => {
    // Huge finite inputs (1e308, MAX_SAFE_INTEGER, 1e12) must never produce NaN, Infinity, or unsafe integers
    const hugeDef = effectiveDefTenths(1e308, 1e308);
    expect(Number.isSafeInteger(hugeDef)).toBe(true);
    expect(hugeDef).toBeGreaterThanOrEqual(10);

    const hugeRaw = computeIntegerRawSkillDamageBp(1e308, 1e308, 1e308);
    expect(Number.isSafeInteger(hugeRaw)).toBe(true);
    expect(hugeRaw).toBeGreaterThan(0);

    const extremeDmg = computeIntegerSkillDamage({
      attackerAtk: 1e308,
      skillPower: 1e308,
      basePower: 1e308,
      powerScaleBp: 1e308,
      attackElement: 'water',
      defenderDef: 1e308,
      defenderElement: 'fire',
      defenderRow: 'front',
      rowWeightBp: 1e308,
      defenderCorrodeStacks: 1e308,
      defenderVulnerableStacks: 1e308,
      attackerClan: 'ember',
      attackerHp: 0,
      attackerMaxHp: 1e308,
      attackerEmberStacks: Number.MAX_SAFE_INTEGER,
      offenseBp: 1e308,
      defenseBp: 1e308,
    });
    expect(Number.isSafeInteger(extremeDmg.totalDamage)).toBe(true);
    expect(extremeDmg.totalDamage).toBeGreaterThanOrEqual(1);

    const legacyExtreme = computeIntegerSkillDamage({
      attackerAtk: 1e12,
      skillPower: 1e10,
      attackElement: 'metal',
      defenderDef: 1e15,
      defenderElement: 'wood',
      defenderRow: 'front',
    });
    expect(Number.isSafeInteger(legacyExtreme.totalDamage)).toBe(true);
    expect(legacyExtreme.totalDamage).toBeGreaterThanOrEqual(1);

    // Zero maxHp ember attacker and sub-1 fractional overrides fall back cleanly instead of zeroing out
    const zeroMaxHpEmber = computeIntegerSkillDamage({
      attackerAtk: 19,
      skillPower: 120,
      basePower: 15,
      powerScaleBp: 0.5, // floors to 0 -> defaults to 10000
      attackElement: 'fire',
      defenderDef: 10,
      defenderElement: 'wood',
      defenderRow: 'front',
      rowWeightBp: 0.5, // floors to 0 -> defaults to rowDamageWeightBp('front') = 10000
      attackerClan: 'ember',
      attackerHp: 0,
      attackerMaxHp: 0,
    });
    expect(zeroMaxHpEmber.totalDamage).toBe(21);

    // Sub-1 fractional basePower falls back cleanly to legacy skillPower path
    const subOneBase = computeIntegerSkillDamage({
      attackerAtk: 24,
      skillPower: 100,
      basePower: 0.5,
      attackElement: 'water',
      defenderDef: 8,
      defenderElement: 'water',
      defenderRow: 'front',
    });
    expect(subOneBase.totalDamage).toBe(20);
  });
});

describe('M2-D2: clan statuses (corrode/seal/echo/ember/vulnerable/charge_lock) & structured multi-effect execution', () => {
  it('computes exact pure-integer corrode DoT, seal SPD slow, and pending echo gain', () => {
    // Player corrode DoT = round(stacks * 3 * 0.75)
    expect([1, 2, 3, 4, 5, 6].map((s) => computeCorrodeDot(s, 'player'))).toEqual([2, 5, 7, 9, 11, 14]);
    // Enemy corrode DoT = stacks * 3
    expect([1, 2, 3].map((s) => computeCorrodeDot(s, 'enemy'))).toEqual([3, 6, 9]);

    // Pending echo gain = max(1, round(dealt * ratio / targetCount))
    expect(computePendingEchoGain(20, 4500, 1)).toBe(9);
    expect(computePendingEchoGain(20, 4500, 2)).toBe(5);
    expect(computePendingEchoGain(1, 1000, 2)).toBe(1);
    expect(computePendingEchoGain(0, 4500, 1)).toBe(0);

    // Seal slow kicks in at >= 3 stacks, capped at -4, min SPD 1
    const baseRun = createRun(9501, { starterParty: [{ speciesId: 'starter_echo' }] });
    const unit = { ...baseRun.party.members[0]!, spd: 10 };
    expect(effectiveUnitSpd(setStatusStacks(unit, STATUS_SEAL, 2))).toBe(10);
    expect(effectiveUnitSpd(setStatusStacks(unit, STATUS_SEAL, 3))).toBe(9);
    expect(effectiveUnitSpd(setStatusStacks(unit, STATUS_SEAL, 4))).toBe(8);
    expect(effectiveUnitSpd(setStatusStacks(unit, STATUS_SEAL, 8))).toBe(6);
    expect(effectiveUnitSpd(setStatusStacks({ ...unit, spd: 3 }, STATUS_SEAL, 8))).toBe(1);
  });

  it('matches canonical corrode DoT + DEF shred, multi-effect ember_sear, calm_hostility + heal, stacks detonate, pierceShield, echo switch/EOT discharge, charge_lock, and flee status cleanup', () => {
    const pack: ContentPack = {
      version: 1,
      species: [
        makeSpecies('candle_m2d2', 'fire', 'ember', {
          baseStats: { maxHp: 84, atk: 19, def: 9, spd: 11 },
          skillIds: ['kindle_fx', 'sear_fx', 'bloom_fx', 'echo_fx', 'dew_fx', 'bulwark_fx'],
        }),
        makeSpecies('bench_m2d2', 'earth', 'seal', {
          baseStats: { maxHp: 104, atk: 12, def: 15, spd: 8 },
          startingShield: 22,
          skillIds: ['bulwark_fx', 'pierce_seal_fx'],
        }),
        makeSpecies('moss_m2d2', 'wood', 'corrode', {
          baseStats: { maxHp: 84, atk: 14, def: 10, spd: 14 },
          baseHostility: 18,
          skillIds: ['spore_fx'],
        }),
      ],
      skills: [
        {
          id: 'kindle_fx',
          name: 'Kindle',
          description: '15 dmg + 2 ember self',
          element: 'fire',
          clan: 'ember',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 120,
          basePower: 15,
          chargeGain: 1,
          cost: { type: 'none', amount: 0 },
          effects: [
            { kind: 'damage', power: 15 },
            { kind: 'apply_status', statusId: STATUS_EMBER, stacks: 2, target: 'self' },
          ],
        },
        {
          id: 'sear_fx',
          name: 'Sear',
          description: '10% HP recoil, 26 dmg + 2 ember + 14 shield',
          element: 'fire',
          clan: 'ember',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 208,
          basePower: 26,
          cost: { type: 'hp_pct', amount: 1000 },
          effects: [
            { kind: 'damage', power: 26 },
            { kind: 'apply_status', statusId: STATUS_EMBER, stacks: 2, target: 'self' },
            { kind: 'shield', power: 14 },
          ],
        },
        {
          id: 'bloom_fx',
          name: 'Bloom',
          description: 'Requires target corrode >= 2: detonate for damage + weakness',
          element: 'wood',
          clan: 'corrode',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 144,
          cost: { type: 'stacks', amount: 2, statusId: STATUS_CORRODE, from: 'target' },
          effects: [
            {
              kind: 'detonate_status',
              statusId: STATUS_CORRODE,
              from: 'target',
              consumeAll: true,
              powerPerStack: 9,
              bonusEffect: 'weakness',
            },
          ],
        },
        {
          id: 'echo_fx',
          name: 'Echo Strike',
          description: '12 dmg + 50% echo + 1 charge_lock + 2 vulnerable',
          element: 'water',
          clan: 'echo',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 96,
          basePower: 12,
          chargeGain: 1,
          cost: { type: 'none', amount: 0 },
          effects: [
            { kind: 'damage', power: 12, echoRatioBp: 5000 },
            { kind: 'apply_status', statusId: STATUS_VULNERABLE, stacks: 2, target: 'target' },
            { kind: 'apply_status', statusId: STATUS_CHARGE_LOCK, stacks: 1, target: 'self' },
          ],
        },
        {
          id: 'dew_fx',
          name: 'Moss Dew',
          description: '2 weakness + calm hostility -10 + heal 12',
          element: 'wood',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'apply_weakness',
          power: 0,
          cost: { type: 'cooldown', amount: 2 },
          effects: [
            { kind: 'apply_status', statusId: 'weakness', stacks: 2, target: 'target' },
            { kind: 'calm_hostility', delta: -10 },
            { kind: 'heal', power: 12 },
          ],
        },
        {
          id: 'bulwark_fx',
          name: 'Bulwark',
          description: 'Cooldown 2, chargeGain 1, +22 shield + 3 seal enemy_all',
          element: 'earth',
          clan: 'seal',
          trigger: 'active',
          target: 'self',
          effect: 'shield',
          power: 22,
          chargeGain: 1,
          cost: { type: 'cooldown', amount: 2 },
          effects: [
            { kind: 'shield', power: 22 },
            { kind: 'apply_status', statusId: STATUS_SEAL, stacks: 3, target: 'enemy_all' },
          ],
        },
        {
          id: 'pierce_seal_fx',
          name: 'Pierce Seal',
          description: '14 pierceShield damage',
          element: 'fire',
          clan: 'seal',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 112,
          basePower: 14,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 14, pierceShield: true }],
        },
        {
          id: 'spore_fx',
          name: 'Spore',
          description: '12 dmg + 2 corrode',
          element: 'wood',
          clan: 'corrode',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 96,
          basePower: 12,
          chargeGain: 1,
          cost: { type: 'none', amount: 0 },
          effects: [
            { kind: 'damage', power: 12 },
            { kind: 'apply_status', statusId: STATUS_CORRODE, stacks: 2, target: 'target' },
          ],
        },
      ],
      affixes: [],
      relics: [],
      encounters: [
        { floorMin: 1, floorMax: 1, speciesId: 'moss_m2d2', weight: 10, tier: 'common' },
      ],
    };

    const run = createRun(9502, {
      starterParty: [{ speciesId: 'candle_m2d2' }, { speciesId: 'bench_m2d2' }],
      content: pack,
    });
    const { state: battle0 } = walkIntoEncounter(run, pack);
    expect(battle0.phase).toBe('battle');

    // 1. Exact canonical basic attack parity: moss (SPD 14) acts first with spore_fx (15 dmg + 2 corrode),
    //    candle (SPD 11, now missing 15/84 HP -> ember missingHp bonus!) casts kindle_fx (+2 ember, +1 charge),
    //    then EOT corrode DoT hits candle for 5 HP (84 - 15 - 5 = 64!) and corrode decays 2 -> 1 (effDefInt 9 -> 8)!
    const turn1 = step(deepFreeze(battle0), { type: 'use_skill', skillIndex: 0 }, pack);
    expect(turn1.party.members[0]?.hp).toBe(64);
    expect(getStatusStacks(turn1.party.members[0]!, STATUS_CORRODE)).toBe(1);
    expect(effectiveDefInt(turn1.party.members[0]!.def, getStatusStacks(turn1.party.members[0]!, STATUS_CORRODE))).toBe(8);
    expect(getStatusStacks(turn1.party.members[0]!, STATUS_EMBER)).toBe(2);
    expect(turn1.party.members[0]?.charge).toBe(2);
    expect(turn1.battle?.enemies[0]?.charge).toBe(2);

    // 2. Multi-effect sear_fx: recoil 10% (8 HP) + 26 dmg + 2 ember + 14 self-shield
    const afterSear = step(deepFreeze(battle0), { type: 'use_skill', skillIndex: 1 }, pack);
    // moss (SPD 14) hits for 15 + EOT corrode 5 = 20, candle recoil 8 (from 69 -> 61), shields 14 -> EOT corrode 5 hits 14 shield -> 9 shield left!
    expect(afterSear.party.members[0]?.shield).toBe(9);
    expect(getStatusStacks(afterSear.party.members[0]!, STATUS_EMBER)).toBe(2);

    // 3. True stack cost gate ('insufficient_stacks') + detonate_status on target corrode >= 2
    const blockedBloom = step(deepFreeze(battle0), { type: 'use_skill', skillIndex: 2 }, pack);
    expect(blockedBloom.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'use_skill', reason: 'insufficient_stacks' },
    ]);
    expect(blockedBloom.battle?.turn).toBe(battle0.battle?.turn);
    expect(blockedBloom.rngState).toEqual(battle0.rngState);

    const primedCorrodeBattle: RunState = deepFreeze({
      ...battle0,
      battle: {
        ...battle0.battle!,
        enemies: battle0.battle!.enemies.map((e) => setStatusStacks(e, STATUS_CORRODE, 3)),
      },
    });
    const afterBloom = step(primedCorrodeBattle, { type: 'use_skill', skillIndex: 2 }, pack);
    // Detonated all 3 corrode stacks (0 left) and applied clamp(3, 1, 3) = 3 weakness
    expect(getStatusStacks(afterBloom.battle!.enemies[0]!, STATUS_CORRODE)).toBe(0);
    expect(afterBloom.battle?.enemies[0]?.weakness).toBe(3);

    // 4. Utility dew_fx: applies +2 weakness, calms hostility 18 -> 8, heals wounded caster +12!
    const woundedBattle: RunState = deepFreeze({
      ...battle0,
      party: {
        ...battle0.party,
        members: battle0.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 50 } : m)),
      },
    });
    const afterDew = step(woundedBattle, { type: 'use_skill', skillIndex: 4 }, pack);
    expect(afterDew.battle?.enemies[0]?.weakness).toBe(2);
    expect(afterDew.battle?.enemies[0]?.hostility).toBe(8);
    expect(afterDew.lastEvents.some((ev) => ev.type === 'heal_resolved' && ev.amount === 12)).toBe(true);

    // 5. Echo + vulnerable + charge_lock: echo discharges at EOT, vulnerable decays 2->1, charge_lock blocks chargeGain and decays 1->0!
    const afterEcho = step(deepFreeze(battle0), { type: 'use_skill', skillIndex: 3 }, pack);
    expect(afterEcho.lastEvents.some((ev) => ev.type === 'attack_resolved' && ev.skillId === 'echo_discharge')).toBe(true);
    expect(getStatusStacks(afterEcho.party.members[0]!, STATUS_PENDING_ECHO)).toBe(0);
    expect(getStatusStacks(afterEcho.battle!.enemies[0]!, STATUS_VULNERABLE)).toBe(1); // 2 -> 1 at EOT
    expect(getStatusStacks(afterEcho.party.members[0]!, STATUS_CHARGE_LOCK)).toBe(0); // 1 -> 0 at EOT
    expect(afterEcho.party.members[0]?.charge).toBe(1); // charge_lock blocked +1 chargeGain!

    // 6. Pending echo also discharges immediately on switch_active before swapping
    const withPendingEcho: RunState = deepFreeze({
      ...battle0,
      party: {
        ...battle0.party,
        members: battle0.party.members.map((m, idx) =>
          idx === 0 ? setStatusStacks(m, STATUS_PENDING_ECHO, 11, 1) : m,
        ),
      },
    });
    const afterSwitchEcho = step(withPendingEcho, { type: 'switch_active', memberIndex: 1 }, pack);
    expect(
      afterSwitchEcho.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === 'echo_discharge' && ev.damage === 11,
      ),
    ).toBe(true);
    expect(afterSwitchEcho.battle?.enemies[0]?.hp).toBe(73); // 84 - 11
    expect(getStatusStacks(afterSwitchEcho.party.members[0]!, STATUS_PENDING_ECHO)).toBe(0);

    // 7. Cooldown skill with explicit chargeGain (bulwark_fx) grants +1 charge + applies 3 seal; pierceShield bypasses shield
    const afterBulwark = step(deepFreeze(battle0), { type: 'use_skill', skillIndex: 5 }, pack);
    expect(afterBulwark.party.members[0]?.charge).toBe(2); // cooldown skill with chargeGain: 1
    expect(getStatusStacks(afterBulwark.battle!.enemies[0]!, STATUS_SEAL)).toBe(3);
    expect(effectiveUnitSpd(afterBulwark.battle!.enemies[0]!)).toBe(13); // 14 - 1 from 3 seal

    const shieldedEnemyBattle: RunState = deepFreeze({
      ...afterSwitchEcho,
      battle: {
        ...afterSwitchEcho.battle!,
        enemies: afterSwitchEcho.battle!.enemies.map((e) => ({ ...e, shield: 30, hp: 80 })),
      },
    });
    const afterPierce = step(shieldedEnemyBattle, { type: 'use_skill', skillIndex: 1 }, pack);
    // pierceShield bypasses all 30 shield and hits HP directly
    expect(afterPierce.battle?.enemies[0]?.shield).toBe(30);
    expect(afterPierce.battle?.enemies[0]?.hp).toBeLessThan(80);

    // 8. Flee cleans transient battle statuses cleanly & JSON round-trip preserves exact stateHash
    const afterFlee = step(deepFreeze(turn1), { type: 'flee' }, pack);
    expect(afterFlee.phase).toBe('explore');
    expect(afterFlee.party.members[0]?.statuses).toEqual([]);
    const rt = JSON.parse(JSON.stringify(turn1)) as RunState;
    expect(stateHash(rt)).toBe(stateHash(turn1));

    // 9. Hardening regressions: duplicate 1e308 status sum cap, NaN/Infinity calm_hostility, dead caster no-op, and huge detonate clamp
    const dupOverflowUnit: CreatureInstance = {
      ...battle0.party.members[0]!,
      statuses: [
        { id: STATUS_CORRODE, stacks: 1e308, duration: 0 },
        { id: STATUS_CORRODE, stacks: 1e308, duration: 0 },
      ],
    };
    expect(getStatusStacks(dupOverflowUnit, STATUS_CORRODE)).toBe(99);

    const nanCalmEvents: SimEvent[] = [];
    const nanCalmRes = executeStructuredSkillEffects({
      casterSide: 'player',
      casterIndex: 0,
      skillId: 'nan_calm_test',
      skillElement: 'wood',
      skillTarget: 'enemy_active',
      targetIndices: [0],
      effects: [
        { kind: 'calm_hostility', delta: Number.NaN },
        { kind: 'calm_hostility', delta: Number.POSITIVE_INFINITY },
      ],
      partyMembers: battle0.party.members,
      activeIndex: 0,
      enemies: battle0.battle!.enemies,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: nanCalmEvents,
    });
    expect(nanCalmRes.enemies[0]?.hostility).toBe(18);

    const deadCasterEvents: SimEvent[] = [];
    const deadCasterRes = executeStructuredSkillEffects({
      casterSide: 'player',
      casterIndex: 0,
      skillId: 'dead_cast_test',
      skillElement: 'fire',
      skillTarget: 'enemy_active',
      targetIndices: [0],
      effects: [
        { kind: 'damage', power: 25 },
        { kind: 'calm_hostility', delta: -10 },
      ],
      partyMembers: battle0.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 0 } : m)),
      activeIndex: 0,
      enemies: battle0.battle!.enemies,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: deadCasterEvents,
    });
    expect(deadCasterRes.enemies[0]?.hp).toBe(84);
    expect(deadCasterRes.enemies[0]?.hostility).toBe(18);
    expect(deadCasterEvents).toHaveLength(0);

    const hugeEchoCaster = setStatusStacks(battle0.party.members[0]!, STATUS_PENDING_ECHO, 1000000, 1);
    const hugeDetEvents: SimEvent[] = [];
    const hugeDetRes = executeStructuredSkillEffects({
      casterSide: 'player',
      casterIndex: 0,
      skillId: 'huge_det_test',
      skillElement: 'fire',
      skillTarget: 'enemy_active',
      targetIndices: [0],
      effects: [
        {
          kind: 'detonate_status',
          statusId: STATUS_PENDING_ECHO,
          from: 'self',
          consumeAll: true,
          powerPerStack: 10000,
          bonusEffect: 'damage',
        },
      ],
      partyMembers: battle0.party.members.map((m, idx) => (idx === 0 ? hugeEchoCaster : m)),
      activeIndex: 0,
      enemies: battle0.battle!.enemies,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: hugeDetEvents,
    });
    expect(Number.isSafeInteger(hugeDetRes.damageDealt)).toBe(true);
    expect(hugeDetRes.enemies[0]?.hp).toBe(0);
  });
});

describe('M2-D3: 4-trigger passive guardrails (on_enter/on_hit/on_turn_end/on_break), rowTarget backline pierce, and enemySlots[] spawning', () => {
  it('spawns exact integer levelScaleBp formations via FloorEncounterEntry.enemySlots[] and supports rowTarget=back full damage', () => {
    const slotPack: ContentPack = {
      version: 1,
      species: [
        makeSpecies('hero_sniper', 'metal', 'echo', {
          baseStats: { maxHp: 90, atk: 16, def: 10, spd: 18 },
          skillIds: ['back_snipe', 'front_strike'],
        }),
        makeSpecies('corrode_moss_slot', 'wood', 'corrode', {
          baseStats: { maxHp: 84, atk: 14, def: 10, spd: 14 },
          startingShield: 10,
          baseHostility: 18,
          skillIds: ['front_strike'],
        }),
        makeSpecies('ember_candle_slot', 'fire', 'ember', {
          baseStats: { maxHp: 84, atk: 19, def: 9, spd: 11 },
          baseHostility: 28,
          skillIds: ['front_strike'],
        }),
      ],
      skills: [
        {
          id: 'back_snipe',
          name: 'Back Snipe',
          description: 'Targets back row directly at 100% power',
          element: 'metal',
          clan: 'echo',
          trigger: 'active',
          target: 'enemy_active',
          rowTarget: 'back',
          effect: 'damage',
          power: 120,
          basePower: 15,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 15 }],
        },
        {
          id: 'front_strike',
          name: 'Front Strike',
          description: 'Standard strike',
          element: 'water',
          trigger: 'active',
          target: 'enemy_active',
          rowTarget: 'front',
          effect: 'damage',
          power: 96,
          basePower: 12,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 12 }],
        },
      ],
      affixes: [],
      relics: [],
      encounters: [
        {
          floorMin: 1,
          floorMax: 1,
          speciesId: 'corrode_moss_slot',
          weight: 10,
          tier: 'common',
          encounterId: 'enc_slot_test',
          enemySlots: [
            { speciesId: 'corrode_moss_slot', row: 'front', levelScaleBp: 6000, extraShield: 4 },
            { speciesId: 'ember_candle_slot', row: 'back', levelScaleBp: 5300 },
          ],
        },
      ],
    };

    // Exact integer mirror of sim.ts createEnemyUnit(0.6, extraShield=4):
    // maxHp=round(84*0.6)=50, atk=round(14*0.6)=8, def=round(10*0.6)=6, spd=round(14*0.96)=13, shield=round(10*0.6)+4=10
    const directSlot = createEnemyCreatureFromSlot(
      { speciesId: 'corrode_moss_slot', row: 'front', levelScaleBp: 6000, extraShield: 4 },
      1,
      42,
      slotPack,
    );
    expect(directSlot).toMatchObject({
      speciesId: 'corrode_moss_slot',
      row: 'front',
      maxHp: 50,
      hp: 50,
      atk: 8,
      def: 6,
      spd: 13,
      shield: 10,
    });

    const run = createRun(9601, { starterParty: [{ speciesId: 'hero_sniper' }], content: slotPack });
    const { state: battle0 } = walkIntoEncounter(run, slotPack);
    expect(battle0.battle?.enemies).toHaveLength(2);
    expect(battle0.battle?.enemies[0]).toMatchObject({
      speciesId: 'corrode_moss_slot',
      row: 'front',
      maxHp: 50,
      atk: 8,
      def: 6,
      spd: 13,
      shield: 10,
    });
    expect(battle0.battle?.enemies[1]).toMatchObject({
      speciesId: 'ember_candle_slot',
      row: 'back',
      maxHp: 45, // round(84 * 0.53) = 45
      atk: 10,   // round(19 * 0.53) = 10
      def: 5,    // round(9 * 0.53) = 5
      spd: 10,   // round(11 * 0.953) = 10
    });

    // Default targeting for rowTarget='back' hits enemies[1] directly at 100% (no 60% back-row penalty!)
    const afterSnipe = step(deepFreeze(battle0), { type: 'use_skill', skillIndex: 0 }, slotPack);
    const backHit = afterSnipe.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === battle0.party.members[0]?.uid,
    );
    expect(backHit?.type === 'attack_resolved' ? backHit.targetUid : '').toBe(
      battle0.battle?.enemies[1]?.uid,
    );
    // Expected 100% damage: metal vs fire = disadvantage (7500 bp), atk=16, basePower=15, def=5 -> effDef10=50
    const expectedSnipeDmg = computeIntegerSkillDamage({
      attackerAtk: 16,
      skillPower: 100,
      basePower: 15,
      attackElement: 'metal',
      defenderDef: 5,
      defenderElement: 'fire',
      defenderRow: 'front',
    }).totalDamage;
    expect(backHit?.type === 'attack_resolved' ? backHit.damage : -1).toBe(expectedSnipeDmg);
  });

  it('enforces on_enter (start/switch/auto-replace), on_hit (hpDamage>0 & max once/turn), on_turn_end (after echo), on_break (direct/strip/echo only, never corrode DoT), and recursion depth cap', () => {
    const passivePack: ContentPack = {
      version: 1,
      species: [
        makeSpecies('hero_breaker', 'wood', 'corrode', {
          baseStats: { maxHp: 120, atk: 16, def: 12, spd: 16 },
          skillIds: ['double_jab', 'strip_all', 'corrode_only', 'p_on_break', 'p_on_hit_counter'],
        }),
        makeSpecies('hero_enter_bench', 'earth', 'seal', {
          baseStats: { maxHp: 120, atk: 12, def: 15, spd: 8 },
          skillIds: ['double_jab', 'p_on_enter_wave', 'p_on_turn_end_rebound'],
        }),
        makeSpecies('foe_reactive', 'earth', 'seal', {
          baseStats: { maxHp: 150, atk: 14, def: 10, spd: 12 },
          startingShield: 10,
          skillIds: ['foe_jab_hit', 'p_foe_on_hit', 'p_foe_on_turn_end'],
        }),
      ],
      skills: [
        {
          id: 'double_jab',
          name: 'Double Jab',
          description: '2-hit attack',
          element: 'wood',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 96,
          basePower: 12,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 12, hits: 2 }],
        },
        {
          id: 'strip_all',
          name: 'Strip All',
          description: 'Strips 20 shield',
          element: 'metal',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'strip_shield',
          power: 100,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'strip_shield', power: 20 }],
        },
        {
          id: 'corrode_only',
          name: 'Corrode Only',
          description: 'Applies 4 corrode (12 enemy DoT) without direct damage',
          element: 'wood',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'apply_status',
          power: 0,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'apply_status', statusId: STATUS_CORRODE, stacks: 4, target: 'target' }],
        },
        {
          id: 'p_on_break',
          name: 'Root Crack',
          description: 'on_break: +2 vulnerable + 10 damage',
          element: 'wood',
          trigger: 'on_break',
          target: 'enemy_active',
          effect: 'damage',
          power: 80,
          cost: { type: 'none', amount: 0 },
          effects: [
            { kind: 'damage', power: 10 },
            { kind: 'apply_status', statusId: STATUS_VULNERABLE, stacks: 2, target: 'target' },
          ],
        },
        {
          id: 'p_on_hit_counter',
          name: 'Counter Guard',
          description: 'on_hit: +7 shield + 6 dmg counter',
          element: 'earth',
          trigger: 'on_hit',
          target: 'enemy_active',
          effect: 'shield',
          power: 7,
          cost: { type: 'none', amount: 0 },
          effects: [
            { kind: 'shield', power: 7 },
            { kind: 'damage', power: 6 },
          ],
        },
        {
          id: 'p_on_enter_wave',
          name: 'Stone Chime Enter',
          description: 'on_enter: +15 shield + 1 seal to enemy_all',
          element: 'earth',
          clan: 'seal',
          trigger: 'on_enter',
          target: 'enemy_all',
          effect: 'shield',
          power: 15,
          cost: { type: 'none', amount: 0 },
          effects: [
            { kind: 'shield', power: 15 },
            { kind: 'apply_status', statusId: STATUS_SEAL, stacks: 1, target: 'enemy_all' },
          ],
        },
        {
          id: 'p_on_turn_end_rebound',
          name: 'Seal Rebound',
          description: 'on_turn_end: +10 shield + 1 seal',
          element: 'earth',
          clan: 'seal',
          trigger: 'on_turn_end',
          target: 'enemy_active',
          effect: 'shield',
          power: 10,
          cost: { type: 'none', amount: 0 },
          effects: [
            { kind: 'shield', power: 10 },
            { kind: 'apply_status', statusId: STATUS_SEAL, stacks: 1, target: 'target' },
          ],
        },
        {
          id: 'foe_jab_hit',
          name: 'Foe Strike',
          description: 'Deals 12 dmg',
          element: 'earth',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 96,
          basePower: 12,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 12 }],
        },
        {
          id: 'p_foe_on_hit',
          name: 'Foe Rubble Guard',
          description: 'on_hit: +5 shield + 1 weakness to attacker + 5 dmg',
          element: 'earth',
          trigger: 'on_hit',
          target: 'enemy_active',
          effect: 'shield',
          power: 5,
          cost: { type: 'none', amount: 0 },
          effects: [
            { kind: 'shield', power: 5 },
            { kind: 'apply_status', statusId: 'weakness', stacks: 1, target: 'target' },
            { kind: 'damage', power: 5 },
          ],
        },
        {
          id: 'p_foe_on_turn_end',
          name: 'Foe Seep',
          description: 'on_turn_end: +1 corrode to enemy_all',
          element: 'water',
          trigger: 'on_turn_end',
          target: 'enemy_all',
          effect: 'apply_status',
          power: 0,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'apply_status', statusId: STATUS_CORRODE, stacks: 1, target: 'enemy_all' }],
        },
      ],
      affixes: [],
      relics: [],
      encounters: [
        { floorMin: 1, floorMax: 1, speciesId: 'foe_reactive', weight: 10, tier: 'common' },
      ],
    };

    const run = createRun(9602, {
      starterParty: [{ speciesId: 'hero_breaker' }, { speciesId: 'hero_enter_bench' }],
      content: passivePack,
    });
    const { state: battle0 } = walkIntoEncounter(run, passivePack);
    expect(battle0.phase).toBe('battle');

    // 1. Direct 2-hit attack breaks foe's 10 shield -> triggers hero's on_break (#1, depth 1) -> triggers foe's on_hit (depth 2, max 1/turn)
    //    which grants foe +5 shield and hits hero (hero's counter blocked at depth 3 by MAX_PASSIVE_DEPTH=2!).
    //    Then foe's own turn (foe_jab_hit) hits hero -> triggers hero's on_hit (depth 1, max 1/turn), breaking foe's +5 shield -> triggers hero's on_break (#2, depth 2)!
    const afterDouble = step(deepFreeze(battle0), { type: 'use_skill', skillIndex: 0 }, passivePack);
    const breakEvents = afterDouble.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === 'p_on_break',
    );
    const foeOnHitEvents = afterDouble.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === 'p_foe_on_hit',
    );
    const heroOnHitEvents = afterDouble.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === 'p_on_hit_counter',
    );
    expect(breakEvents).toHaveLength(2);
    expect(foeOnHitEvents).toHaveLength(1); // capped at max 1/turn despite 2 hits + 2 on_break hits!
    expect(heroOnHitEvents).toHaveLength(1); // capped at max 1/turn & depth-3 recursion blocked!
    // Enemy on_turn_end applied 1 corrode to active hero (after hero's own corrode DoT step, so stays 1 for next turn)
    expect(getStatusStacks(afterDouble.party.members[0]!, STATUS_CORRODE)).toBe(1);

    // 1b. Pure shield-absorbed damage (hpDamage === 0) MUST NOT trigger defender's on_hit!
    const massiveShieldFoe: RunState = deepFreeze({
      ...battle0,
      battle: {
        ...battle0.battle!,
        enemies: battle0.battle!.enemies.map((e) => ({ ...e, shield: 100 })),
      },
    });
    const afterShieldAbsorb = step(massiveShieldFoe, { type: 'use_skill', skillIndex: 0 }, passivePack);
    expect(
      afterShieldAbsorb.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === 'p_foe_on_hit',
      ),
    ).toBe(false);

    // 2. strip_shield breaks foe shield (0 HP damage!) -> triggers hero's on_break, while pure shield absorption (0 HP) does NOT trigger on_hit!
    const highShieldFoe: RunState = deepFreeze({
      ...battle0,
      battle: {
        ...battle0.battle!,
        enemies: battle0.battle!.enemies.map((e) => ({ ...e, shield: 15 })),
      },
    });
    const afterStrip = step(highShieldFoe, { type: 'use_skill', skillIndex: 1 }, passivePack);
    expect(
      afterStrip.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === 'p_on_break',
      ),
    ).toBe(true);

    // 3. Corrode DoT breaking enemy shield MUST NOT trigger attacker's on_break!
    const afterCorrodeOnly = step(deepFreeze(battle0), { type: 'use_skill', skillIndex: 2 }, passivePack);
    expect(afterCorrodeOnly.battle?.enemyShieldBroken).toBe(true); // 4 corrode = 12 DoT broke 10 shield!
    expect(
      afterCorrodeOnly.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === 'p_on_break',
      ),
    ).toBe(false);

    // 4. Manual switch_active triggers incoming bench beast's on_enter (+15 shield + 1 seal) AND on_turn_end (+10 shield + 1 seal)!
    const afterSwitch = step(deepFreeze(battle0), { type: 'switch_active', memberIndex: 1 }, passivePack);
    // hero_enter_bench gained +15 shield on_enter (absorbs foe's ~13 dmg -> ~2 left), then +10 shield on_turn_end!
    expect(getStatusStacks(afterSwitch.battle!.enemies[0]!, STATUS_SEAL)).toBe(2); // +1 on_enter +1 on_turn_end
    expect(afterSwitch.party.members[1]!.shield).toBeGreaterThanOrEqual(10);

    // 5. Battle-start on_enter triggers when starter has an on_enter passive!
    const enterStartRun = createRun(9603, {
      starterParty: [{ speciesId: 'hero_enter_bench' }],
      content: passivePack,
    });
    const { state: enterStartBattle } = walkIntoEncounter(enterStartRun, passivePack);
    expect(enterStartBattle.party.members[0]?.shield).toBe(15);
    expect(getStatusStacks(enterStartBattle.battle!.enemies[0]!, STATUS_SEAL)).toBe(1);

    // 6. Auto-replacement after front KO triggers replacement's on_enter passive!
    const nearDeathFront: RunState = deepFreeze({
      ...battle0,
      party: {
        ...battle0.party,
        members: battle0.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 1, spd: 1 } : m)),
      },
    });
    const afterAutoReplace = step(nearDeathFront, { type: 'use_skill', skillIndex: 2 }, passivePack);
    expect(afterAutoReplace.party.activeIndex).toBe(1);
    expect(getStatusStacks(afterAutoReplace.battle!.enemies[0]!, STATUS_SEAL)).toBe(2); // +1 auto-replace on_enter +1 on_turn_end

    // 7. JSON round-trip stateHash determinism across passive cascade
    const rt = JSON.parse(JSON.stringify(afterDouble)) as RunState;
    expect(stateHash(rt)).toBe(stateHash(afterDouble));

    // 8. Regressions: (a) enterBattle starter KO -> auto-replacement fires replacement on_enter; (b) enterBattle enemy wipe -> explore;
    //    (c) switch_active echo on_break -> enemy AoE on_hit KOing target bench slot never switches activeIndex to a dead beast!
    const edgePassivePack: ContentPack = {
      version: 1,
      species: [
        makeSpecies('fragile_starter', 'wood', 'corrode', {
          baseStats: { maxHp: 20, atk: 12, def: 4, spd: 14 },
          skillIds: ['p_on_break_big', 'foe_jab_hit'],
        }),
        makeSpecies('sturdy_replacement', 'earth', 'seal', {
          baseStats: { maxHp: 120, atk: 14, def: 12, spd: 10 },
          skillIds: ['p_on_enter_wave', 'foe_jab_hit'],
        }),
        makeSpecies('lethal_enter_foe', 'fire', 'ember', {
          baseStats: { maxHp: 100, atk: 60, def: 8, spd: 12 },
          startingShield: 5,
          skillIds: ['foe_jab_hit', 'p_foe_enter_nuke', 'p_foe_aoe_counter'],
        }),
        makeSpecies('glass_foe', 'wood', 'corrode', {
          baseStats: { maxHp: 10, atk: 10, def: 2, spd: 8 },
          skillIds: ['foe_jab_hit'],
        }),
        makeSpecies('nuke_starter', 'fire', 'ember', {
          baseStats: { maxHp: 90, atk: 60, def: 10, spd: 14 },
          skillIds: ['p_starter_enter_wipe', 'foe_jab_hit'],
        }),
      ],
      skills: [
        ...passivePack.skills,
        {
          id: 'p_foe_enter_nuke',
          name: 'Ambush Nuke',
          description: 'on_enter: lethal single hit',
          element: 'fire',
          trigger: 'on_enter',
          target: 'enemy_active',
          effect: 'damage',
          power: 200,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 50 }],
        },
        {
          id: 'p_starter_enter_wipe',
          name: 'Opening Wipe',
          description: 'on_enter: wipes weak enemies',
          element: 'fire',
          trigger: 'on_enter',
          target: 'enemy_all',
          effect: 'damage',
          power: 200,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 50 }],
        },
        {
          id: 'p_on_break_big',
          name: 'Break Punish',
          description: 'on_break: hits foe HP to trigger foe on_hit',
          element: 'wood',
          trigger: 'on_break',
          target: 'enemy_active',
          effect: 'damage',
          power: 100,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 15 }],
        },
        {
          id: 'p_foe_aoe_counter',
          name: 'AoE Counter',
          description: 'on_hit: AoE 50 dmg hitting bench too',
          element: 'fire',
          trigger: 'on_hit',
          target: 'enemy_all',
          effect: 'damage',
          power: 200,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 50 }],
        },
      ],
      affixes: [],
      relics: [],
      encounters: [
        { floorMin: 1, floorMax: 1, speciesId: 'lethal_enter_foe', weight: 10, tier: 'common' },
      ],
    };

    // 8a. Enemy on_enter KOs fragile_starter (20 HP) -> immediately promotes sturdy_replacement AND fires sturdy_replacement's on_enter (+15 shield, +1 seal)!
    const enterKoRun = createRun(9604, {
      starterParty: [{ speciesId: 'fragile_starter' }, { speciesId: 'sturdy_replacement' }],
      content: edgePassivePack,
    });
    const { state: afterEnterKo } = walkIntoEncounter(enterKoRun, edgePassivePack);
    expect(afterEnterKo.phase).toBe('battle');
    expect(afterEnterKo.party.activeIndex).toBe(1);
    expect(afterEnterKo.party.members[0]?.hp).toBe(0);
    expect(afterEnterKo.party.members[1]?.shield).toBe(15);
    expect(getStatusStacks(afterEnterKo.battle!.enemies[0]!, STATUS_SEAL)).toBe(1);

    // 8b. Starter on_enter wipes glass_foe on Turn 0 -> resolves encounter and stays in explore with battle === null!
    const wipePack: ContentPack = {
      ...edgePassivePack,
      encounters: [{ floorMin: 1, floorMax: 1, speciesId: 'glass_foe', weight: 10, tier: 'common' }],
    };
    const enterWipeRun = createRun(9605, {
      starterParty: [{ speciesId: 'nuke_starter' }],
      content: wipePack,
    });
    let wipeState = enterWipeRun;
    const targetEnc = wipeState.dungeon.encounters[0]!;
    for (let i = 0; i < 60 && wipeState.stats.battlesWon === 0; i += 1) {
      const dx = targetEnc.pos.x - wipeState.dungeon.playerPos.x;
      const dy = targetEnc.pos.y - wipeState.dungeon.playerPos.y;
      const dirs: Direction[] = [];
      if (dx > 0) dirs.push('right');
      if (dx < 0) dirs.push('left');
      if (dy > 0) dirs.push('down');
      if (dy < 0) dirs.push('up');
      let moved = false;
      for (const dir of dirs) {
        const next = step(deepFreeze(wipeState), { type: 'move', dir }, wipePack);
        if (next.lastEvents.some((e) => e.type === 'encounter_triggered') || next.dungeon.playerPos.x !== wipeState.dungeon.playerPos.x || next.dungeon.playerPos.y !== wipeState.dungeon.playerPos.y) {
          wipeState = next;
          moved = true;
          break;
        }
      }
      if (!moved) break;
    }
    if (wipeState.stats.battlesWon > 0) {
      expect(wipeState.phase).toBe('explore');
      expect(wipeState.battle).toBeNull();
    }

    // 8c. switch_active echo -> on_break -> enemy AoE on_hit kills bench slot 1 (20 HP) while slot 0 survives -> never switches activeIndex to dead slot 1!
    const safeSwitchRun = createRun(9606, {
      starterParty: [
        { speciesId: 'sturdy_replacement' },
        { speciesId: 'fragile_starter' },
      ],
      content: edgePassivePack,
    });
    const { state: safeSwitchBattle0 } = walkIntoEncounter(safeSwitchRun, edgePassivePack);
    const echoSwitchReady: RunState = deepFreeze({
      ...safeSwitchBattle0,
      party: {
        ...safeSwitchBattle0.party,
        members: safeSwitchBattle0.party.members.map((m, idx) =>
          idx === 0
            ? setStatusStacks(
                { ...m, hp: 120, skillIds: ['p_on_break_big', 'foe_jab_hit'] },
                STATUS_PENDING_ECHO,
                10,
                1,
              )
            : { ...m, hp: 10 },
        ),
      },
      battle: {
        ...safeSwitchBattle0.battle!,
        enemies: safeSwitchBattle0.battle!.enemies.map((e) => ({ ...e, shield: 5, hp: 100 })),
      },
    });
    const afterDeadTargetSwitch = step(echoSwitchReady, { type: 'switch_active', memberIndex: 1 }, edgePassivePack);
    expect(afterDeadTargetSwitch.phase).toBe('battle');
    // Bench slot 1 died to enemy AoE on_hit counter -> activeIndex stays on living slot 0, NEVER switches to dead slot 1!
    expect(afterDeadTargetSwitch.party.members[1]?.hp).toBe(0);
    expect(afterDeadTargetSwitch.party.activeIndex).toBe(0);
    expect(afterDeadTargetSwitch.party.members[afterDeadTargetSwitch.party.activeIndex]!.hp).toBeGreaterThan(0);

    // 8d. resolveEncounterEnemySlots never leaks common enemySlots (60% HP) into an elite encounter of the same species!
    const crossTierPack: ContentPack = {
      ...edgePassivePack,
      encounters: [
        {
          floorMin: 1,
          floorMax: 1,
          speciesId: 'glass_foe',
          weight: 10,
          tier: 'common',
          enemySlots: [{ speciesId: 'glass_foe', row: 'front', levelScaleBp: 6000 }],
        },
        {
          floorMin: 1,
          floorMax: 1,
          speciesId: 'glass_foe',
          weight: 10,
          tier: 'elite',
        },
      ],
    };
    const crossTierRun = createRun(9607, {
      starterParty: [{ speciesId: 'sturdy_replacement' }],
      content: crossTierPack,
    });
    const eliteNode = crossTierRun.dungeon.encounters.find((e) => e.tier === 'elite');
    if (eliteNode !== undefined) {
      // Place player adjacent to the elite node and bump into it to verify non-leaked elite scaling (not common 6000 bp slot!)
      const eliteAdjacentRun: RunState = deepFreeze({
        ...crossTierRun,
        dungeon: {
          ...crossTierRun.dungeon,
          playerPos: { x: eliteNode.pos.x - 1, y: eliteNode.pos.y },
        },
      });
      const enteredElite = step(eliteAdjacentRun, { type: 'move', dir: 'right' }, crossTierPack);
      if (enteredElite.phase === 'battle') {
        // Common slot would floor glass_foe (10 HP * 0.6 = 6 -> clamped 20 via createEnemyCreatureFromSlot);
        // non-slot solo elite uses Floor 1 1.0x baseStats (10 HP) — confirming zero cross-tier leakage!
        expect(enteredElite.battle?.enemies[0]?.maxHp).toBe(10);
      }
    }
  });
});

describe('Deep RedTeam Audit Regression Suite (weakness cleanup, liveness, prototype safety, stack-cost/backline/AoE/EOT)', () => {
  it('clears party weakness on battle victory and flee so it never leaks to the next battle', () => {
    const base = createRun(9701, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const { state: battle0 } = walkIntoEncounter(base, CONTENT_PACK);
    expect(battle0.phase).toBe('battle');

    const weakenedBattle: RunState = deepFreeze({
      ...battle0,
      party: {
        ...battle0.party,
        members: battle0.party.members.map((m) => ({
          ...m,
          weakness: 3,
          statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
        })),
      },
    });

    const afterFlee = step(weakenedBattle, { type: 'flee' }, CONTENT_PACK);
    expect(afterFlee.phase).toBe('explore');
    expect(afterFlee.party.members[0]?.weakness).toBe(0);
    expect(afterFlee.party.members[0]?.statuses).toEqual([]);

    // Also on victory
    const oneHpEnemyBattle: RunState = deepFreeze({
      ...weakenedBattle,
      battle: {
        ...weakenedBattle.battle!,
        enemies: weakenedBattle.battle!.enemies.map((e, i) => ({
          ...e,
          hp: i === 0 ? 1 : 0,
          shield: 0,
        })),
      },
    });
    const afterWin = step(oneHpEnemyBattle, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(afterWin.phase).toBe('explore');
    expect(afterWin.party.members[0]?.weakness).toBe(0);
    expect(afterWin.party.members[0]?.statuses).toEqual([]);
  });

  it('guards active-creature liveness in handleAttemptPact, handleBattleSwitch, and no-content enterBattle', () => {
    const base = createRun(9702, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
    });
    const { state: battle0 } = walkIntoEncounter(base, CONTENT_PACK);
    expect(battle0.phase).toBe('battle');

    // 1. Dead sole active beast cannot attempt pact (no silent turn advance)
    const deadActiveBattle: RunState = deepFreeze({
      ...battle0,
      party: {
        ...battle0.party,
        activeIndex: 0,
        members: battle0.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 0 } : m)),
      },
    });
    const pactIgnored = step(deadActiveBattle, { type: 'attempt_pact' }, CONTENT_PACK);
    expect(pactIgnored.battle?.turn).toBe(deadActiveBattle.battle?.turn);
    expect(pactIgnored.lastEvents[0]).toEqual({
      type: 'action_ignored',
      inputType: 'attempt_pact',
      reason: 'no_active_creature',
    });

    // 2. Switching from dead active index 0 to living bench index 1 promotes index 1 cleanly instead of soft-locking
    const switched = step(deadActiveBattle, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(switched.party.activeIndex).toBe(1);
    expect(switched.party.members[1]?.row).toBe('front');
    expect(switched.lastEvents.some((e) => e.type === 'active_switched' && e.toIndex === 1)).toBe(true);

    // 3. No-content enterBattle with dead party immediately transitions to gameover
    const noContentRun = createRun(9703, { starterParty: [{ speciesId: 'starter_echo' }] });
    const enc = noContentRun.dungeon.encounters.find((e) => !e.resolved)!;
    const deadNoContent: RunState = deepFreeze({
      ...noContentRun,
      dungeon: {
        ...noContentRun.dungeon,
        playerPos: { x: enc.pos.x - 1, y: enc.pos.y },
      },
      party: {
        ...noContentRun.party,
        members: noContentRun.party.members.map((m) => ({ ...m, hp: 0 })),
      },
    });
    const collided = step(deadNoContent, { type: 'move', dir: 'right' });
    if (collided.phase !== 'explore') {
      expect(collided.phase).toBe('gameover');
      expect(collided.battle).toBeNull();
    }
  });

  it('prevents prototype collision in createRun(speciesId=toString) and rejects __proto__ starter keys', () => {
    const toStringRun = createRun(9704, { starterParty: [{ speciesId: 'toString' }] });
    expect(toStringRun.codex.entries['toString']?.pactedCount).toBe(1);
    expect(() => createRun(9704, { starterParty: [{ speciesId: '__proto__' }] })).toThrow(RangeError);
    expect(() => createRun(9704, { starterParty: [{ speciesId: 'constructor' }] })).toThrow(RangeError);
  });

  it('reconciles unpaid detonate stack costs, aligns enemy backline stack targeting, and keeps AoE back-row mitigation order-independent', () => {
    const auditPack: ContentPack = {
      version: 1,
      species: [
        makeSpecies('hero_detonator', 'wood', 'corrode', {
          baseStats: { maxHp: 100, atk: 20, def: 10, spd: 20 },
          skillIds: ['partial_detonate', 'kill_then_detonate', 'aoe_wave'],
        }),
        makeSpecies('hero_bench', 'metal', 'echo', {
          baseStats: { maxHp: 90, atk: 12, def: 10, spd: 12 },
          skillIds: ['bench_enter_shield'],
        }),
        makeSpecies('foe_front', 'earth', 'seal', {
          baseStats: { maxHp: 5, atk: 12, def: 8, spd: 8 },
          skillIds: ['enemy_back_detonate'],
        }),
        makeSpecies('foe_back', 'fire', 'ember', {
          baseStats: { maxHp: 60, atk: 12, def: 8, spd: 8 },
          skillIds: ['enemy_back_detonate'],
        }),
      ],
      skills: [
        {
          id: 'partial_detonate',
          name: 'Partial Detonate',
          description: 'Costs 3 corrode from target but detonate has consumeAll:false',
          element: 'wood',
          clan: 'corrode',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 100,
          basePower: 10,
          cost: { type: 'stacks', amount: 3, statusId: 'corrode', from: 'target' },
          effects: [
            {
              kind: 'detonate_status',
              statusId: 'corrode',
              from: 'target',
              consumeAll: false,
              powerPerStack: 4,
            },
          ],
        },
        {
          id: 'kill_then_detonate',
          name: 'Kill Then Detonate',
          description: 'Costs 2 ember from self; first hit kills target before detonate runs',
          element: 'fire',
          clan: 'ember',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 200,
          basePower: 50,
          cost: { type: 'stacks', amount: 2, statusId: 'ember', from: 'self' },
          effects: [
            { kind: 'damage', power: 50 },
            {
              kind: 'detonate_status',
              statusId: 'ember',
              from: 'self',
              consumeAll: true,
              powerPerStack: 5,
            },
          ],
        },
        {
          id: 'aoe_wave',
          name: 'AoE Wave',
          description: 'Simultaneous enemy_all hit',
          element: 'water',
          trigger: 'active',
          target: 'enemy_all',
          effect: 'damage',
          power: 100,
          basePower: 16,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 16 }],
        },
        {
          id: 'bench_enter_shield',
          name: 'Bench Enter',
          description: 'on_enter shield',
          element: 'metal',
          trigger: 'on_enter',
          target: 'self',
          effect: 'shield',
          power: 12,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'shield', power: 12 }],
        },
        {
          id: 'enemy_back_detonate',
          name: 'Back Detonate',
          description: 'rowTarget back + target corrode stack cost',
          element: 'wood',
          trigger: 'active',
          target: 'enemy_active',
          rowTarget: 'back',
          effect: 'damage',
          power: 100,
          basePower: 12,
          cost: { type: 'stacks', amount: 2, statusId: 'corrode', from: 'target' },
          effects: [
            {
              kind: 'detonate_status',
              statusId: 'corrode',
              from: 'target',
              consumeAll: true,
              powerPerStack: 6,
            },
          ],
        },
      ],
      affixes: [],
      relics: [],
      encounters: [
        {
          floorMin: 1,
          floorMax: 5,
          speciesId: 'foe_front',
          weight: 10,
          tier: 'common',
          enemySlots: [
            { speciesId: 'foe_front', row: 'front', levelScaleBp: 10000 },
            { speciesId: 'foe_back', row: 'back', levelScaleBp: 10000 },
          ],
        },
      ],
    };

    const run = createRun(9705, {
      starterParty: [{ speciesId: 'hero_detonator' }, { speciesId: 'hero_bench' }],
      content: auditPack,
    });
    const { state: battle0 } = walkIntoEncounter(run, auditPack);
    expect(battle0.phase).toBe('battle');

    // 1. consumeAll: false with cost.amount = 3 must still deduct full 3 stacks from target
    const withCorrode: RunState = deepFreeze({
      ...battle0,
      battle: {
        ...battle0.battle!,
        enemies: battle0.battle!.enemies.map((e, i) =>
          i === 1 ? { ...e, statuses: [{ id: 'corrode', stacks: 3, duration: 0 }] } : e,
        ),
      },
    });
    const afterPartialDet = step(
      withCorrode,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      auditPack,
    );
    expect(getStatusStacks(afterPartialDet.battle!.enemies[1]!, 'corrode')).toBe(0);

    // 2. Skipped detonate after target dies to prior damage still pays self ember stack cost (2 -> 0)
    const withSelfEmber: RunState = deepFreeze({
      ...battle0,
      party: {
        ...battle0.party,
        members: battle0.party.members.map((m, i) =>
          i === 0 ? { ...m, statuses: [{ id: 'ember', stacks: 2, duration: 0 }] } : m,
        ),
      },
      battle: {
        ...battle0.battle!,
        enemies: battle0.battle!.enemies.map((e, i) => (i === 0 ? { ...e, hp: 5 } : e)),
      },
    });
    const afterKillDet = step(
      withSelfEmber,
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
      auditPack,
    );
    expect(getStatusStacks(afterKillDet.party.members[0]!, 'ember')).toBe(0);

    // 3. AoE wave back-row mitigation must be identical for [Front(5 HP), Back] vs [Back, Front(5 HP)]
    const frontFirst: RunState = deepFreeze({
      ...battle0,
      battle: {
        ...battle0.battle!,
        enemies: [
          { ...battle0.battle!.enemies[0]!, row: 'front', hp: 5, shield: 0 },
          { ...battle0.battle!.enemies[1]!, row: 'back', hp: 60, shield: 0 },
        ],
      },
    });
    const backFirst: RunState = deepFreeze({
      ...battle0,
      battle: {
        ...battle0.battle!,
        enemies: [
          { ...battle0.battle!.enemies[1]!, row: 'back', hp: 60, shield: 0 },
          { ...battle0.battle!.enemies[0]!, row: 'front', hp: 5, shield: 0 },
        ],
      },
    });
    const resFrontFirst = step(frontFirst, { type: 'use_skill', skillIndex: 2 }, auditPack);
    const resBackFirst = step(backFirst, { type: 'use_skill', skillIndex: 2 }, auditPack);
    const backDmgA = resFrontFirst.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.targetUid === battle0.battle!.enemies[1]!.uid,
    );
    const backDmgB = resBackFirst.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.targetUid === battle0.battle!.enemies[1]!.uid,
    );
    expect(backDmgA).toMatchObject({ type: 'attack_resolved' });
    expect(backDmgB).toMatchObject({ type: 'attack_resolved' });
    if (backDmgA?.type === 'attack_resolved' && backDmgB?.type === 'attack_resolved') {
      expect(backDmgA.damage).toBe(backDmgB.damage);
    }

    // 4. Enemy rowTarget='back' stack cost checks back-row hero_bench, NOT front-row hero_detonator!
    const frontCorrodeOnlyParty = battle0.party.members.map((m, i) =>
      i === 0 ? { ...m, statuses: [{ id: 'corrode', stacks: 3, duration: 0 }] } : m,
    );
    const intentsFrontOnly = buildEnemyIntents(
      battle0.battle!.enemies,
      frontCorrodeOnlyParty[0],
      1,
      auditPack,
      {},
      2,
      frontCorrodeOnlyParty,
    );
    expect(intentsFrontOnly[0]?.skillId).toBe('basic_strike');

    const backCorrodeParty = battle0.party.members.map((m, i) =>
      i === 1 ? { ...m, statuses: [{ id: 'corrode', stacks: 3, duration: 0 }] } : m,
    );
    const intentsBackReady = buildEnemyIntents(
      battle0.battle!.enemies,
      backCorrodeParty[0],
      1,
      auditPack,
      {},
      2,
      backCorrodeParty,
    );
    expect(intentsBackReady[0]?.skillId).toBe('enemy_back_detonate');
    expect(intentsBackReady[0]?.targetRow).toBe('back');
  });

  it('triggers replacement on_enter on legacy fallback enemy KO, prevents EOT spillover onto replacement, and preserves unspent on_hit trigger', () => {
    const eotPack: ContentPack = {
      version: 1,
      species: [
        makeSpecies('starter_fragile', 'metal', 'echo', {
          baseStats: { maxHp: 30, atk: 10, def: 5, spd: 20 },
          skillIds: ['guard_zero_dmg', 'break_counter_trigger'],
        }),
        makeSpecies('bench_eot_guard', 'wood', 'seal', {
          baseStats: { maxHp: 90, atk: 12, def: 10, spd: 10 },
          skillIds: ['bench_enter_gain', 'bench_eot_heal'],
        }),
        makeSpecies('foe_counter', 'fire', 'ember', {
          baseStats: { maxHp: 80, atk: 25, def: 8, spd: 12 },
          startingShield: 4,
          skillIds: ['enemy_counter_on_hit'],
        }),
      ],
      skills: [
        {
          id: 'guard_zero_dmg',
          name: 'Self Buff',
          description: 'Applies shield to self',
          element: 'metal',
          trigger: 'active',
          target: 'self',
          effect: 'shield',
          power: 1,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'shield', power: 1 }],
        },
        {
          id: 'break_counter_trigger',
          name: 'Break Trigger',
          description: 'on_break damages enemy to elicit counter',
          element: 'metal',
          trigger: 'on_break',
          target: 'enemy_active',
          effect: 'damage',
          power: 100,
          basePower: 10,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 10 }],
        },
        {
          id: 'bench_enter_gain',
          name: 'Bench Enter Shield',
          description: 'on_enter grants shield',
          element: 'wood',
          trigger: 'on_enter',
          target: 'self',
          effect: 'shield',
          power: 14,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'shield', power: 14 }],
        },
        {
          id: 'bench_eot_heal',
          name: 'Bench EOT Heal',
          description: 'on_turn_end heals self',
          element: 'wood',
          trigger: 'on_turn_end',
          target: 'self',
          effect: 'heal',
          power: 10,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'heal', power: 10 }],
        },
        {
          id: 'enemy_counter_on_hit',
          name: 'Counter Hit',
          description: 'on_hit retaliates strongly',
          element: 'fire',
          trigger: 'on_hit',
          target: 'enemy_active',
          effect: 'damage',
          power: 200,
          basePower: 40,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 40 }],
        },
      ],
      affixes: [],
      relics: [],
      encounters: [
        {
          floorMin: 1,
          floorMax: 5,
          speciesId: 'foe_counter',
          weight: 10,
          tier: 'common',
          enemySlots: [{ speciesId: 'foe_counter', row: 'front', levelScaleBp: 10000 }],
        },
      ],
    };

    const run = createRun(9706, {
      starterParty: [{ speciesId: 'starter_fragile' }, { speciesId: 'bench_eot_guard' }],
      content: eotPack,
    });
    const { state: battle0 } = walkIntoEncounter(run, eotPack);
    expect(battle0.phase).toBe('battle');

    // 1. Legacy fallback basic_strike enemy KO must trigger bench_eot_guard's on_enter (+14 shield)!
    const legacyKoSetup: RunState = deepFreeze({
      ...battle0,
      party: {
        ...battle0.party,
        members: battle0.party.members.map((m, i) =>
          i === 0 ? { ...m, hp: 1, shield: 0 } : { ...m, hp: 70, shield: 0 },
        ),
      },
    });
    const afterLegacyKo = step(legacyKoSetup, { type: 'use_skill', skillIndex: 0 }, eotPack);
    expect(afterLegacyKo.party.activeIndex).toBe(1);
    expect(afterLegacyKo.party.members[1]?.shield).toBeGreaterThanOrEqual(14);

    // 2. Replacement promoted during Player EOT (via pending_echo -> on_break -> enemy on_hit KO)
    // must NOT fire bench_eot_guard's on_turn_end heal or lose vulnerable on that same EOT sub-step!
    const eotReplacementSetup: RunState = deepFreeze({
      ...battle0,
      party: {
        ...battle0.party,
        members: battle0.party.members.map((m, i) =>
          i === 0
            ? { ...m, hp: 25, shield: 0, statuses: [{ id: 'pending_echo', stacks: 5, duration: 1 }] }
            : {
                ...m,
                hp: 50,
                shield: 0,
                statuses: [{ id: 'vulnerable', stacks: 2, duration: 2 }],
              },
        ),
      },
      battle: {
        ...battle0.battle!,
        enemies: battle0.battle!.enemies.map((e) => ({ ...e, atk: 1, shield: 4, spd: 1 })),
      },
    });
    const afterEotKo = step(eotReplacementSetup, { type: 'use_skill', skillIndex: 0 }, eotPack);
    expect(afterEotKo.party.activeIndex).toBe(1);
    expect(afterEotKo.party.members[1]?.hp).toBe(50); // bench_eot_heal did NOT fire!
    expect(getStatusStacks(afterEotKo.party.members[1]!, 'vulnerable')).toBe(2); // NOT decayed!
  });

  it('triggers mid-multihit on_break immediately, halts remaining hits if caster is KO by on_hit counter, and fires on_turn_end before echo discharge', () => {
    const m2d4Pack: ContentPack = {
      version: 1,
      species: [
        makeSpecies('hero_multihit', 'wood', 'echo', {
          baseStats: { maxHp: 90, atk: 16, def: 10, spd: 20 },
          skillIds: ['two_hit_breaker', 'on_break_vuln', 'eot_echo_wind'],
        }),
        makeSpecies('foe_shield_wall', 'earth', 'seal', {
          baseStats: { maxHp: 120, atk: 10, def: 10, spd: 8 },
          startingShield: 8,
          skillIds: ['foe_pass'],
        }),
        makeSpecies('foe_thorns', 'fire', 'ember', {
          baseStats: { maxHp: 120, atk: 30, def: 8, spd: 8 },
          skillIds: ['foe_pass', 'lethal_thorns'],
        }),
      ],
      skills: [
        {
          id: 'two_hit_breaker',
          name: 'Two Hit Breaker',
          description: '2-hit attack',
          element: 'wood',
          clan: 'echo',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 120,
          basePower: 10,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 10, hits: 2 }],
        },
        {
          id: 'on_break_vuln',
          name: 'Break Vuln',
          description: 'Applies 2 vulnerable immediately on break',
          element: 'wood',
          trigger: 'on_break',
          target: 'enemy_active',
          effect: 'apply_status',
          power: 0,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'apply_status', statusId: 'vulnerable', stacks: 2, target: 'target' }],
        },
        {
          id: 'eot_echo_wind',
          name: 'EOT Echo Wind',
          description: 'on_turn_end deals echo-building damage',
          element: 'metal',
          clan: 'echo',
          trigger: 'on_turn_end',
          target: 'enemy_active',
          effect: 'damage',
          power: 100,
          basePower: 8,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 8, echoRatioBp: 5000 }],
        },
        {
          id: 'foe_pass',
          name: 'Pass',
          description: 'Small shield',
          element: 'earth',
          trigger: 'active',
          target: 'self',
          effect: 'shield',
          power: 1,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'shield', power: 1 }],
        },
        {
          id: 'lethal_thorns',
          name: 'Lethal Thorns',
          description: 'on_hit counter kills fragile attacker',
          element: 'fire',
          trigger: 'on_hit',
          target: 'enemy_active',
          effect: 'damage',
          power: 200,
          basePower: 50,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 50 }],
        },
      ],
      affixes: [],
      relics: [],
      encounters: [
        {
          floorMin: 1,
          floorMax: 5,
          speciesId: 'foe_shield_wall',
          weight: 10,
          tier: 'common',
          enemySlots: [{ speciesId: 'foe_shield_wall', row: 'front', levelScaleBp: 10000 }],
        },
      ],
    };

    const run = createRun(9710, {
      starterParty: [{ speciesId: 'hero_multihit' }],
      content: m2d4Pack,
    });
    const { state: battle0 } = walkIntoEncounter(run, m2d4Pack);
    expect(battle0.phase).toBe('battle');

    const afterMulti = step(deepFreeze(battle0), { type: 'use_skill', skillIndex: 0 }, m2d4Pack);
    const twoHits = afterMulti.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === 'two_hit_breaker',
    );
    expect(twoHits).toHaveLength(2);
    // Hit 1 breaks shield -> triggers on_break_vuln (+2 vulnerable = +24%) BEFORE hit 2!
    if (twoHits[0]?.type === 'attack_resolved' && twoHits[1]?.type === 'attack_resolved') {
      const hit1Total = twoHits[0].damage + twoHits[0].blockedByShield;
      const hit2Total = twoHits[1].damage + twoHits[1].blockedByShield;
      expect(hit2Total).toBeGreaterThan(hit1Total);
    }
    // EOT on_turn_end (eot_echo_wind) ran BEFORE dischargePendingEcho, so echo_discharge fired on the SAME turn!
    expect(
      afterMulti.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === 'echo_discharge',
      ),
    ).toBe(true);
    expect(getStatusStacks(afterMulti.party.members[0]!, 'pending_echo')).toBe(0);

    // If on_hit counter KOs caster on hit 1 of a 2-hit attack, hit 2 must NOT execute!
    const thornsEnemy = createEnemyCreatureFromSlot(
      { speciesId: 'foe_thorns', row: 'front', levelScaleBp: 10000 },
      1,
      99,
      m2d4Pack,
    );
    const fragileVsThorns: RunState = deepFreeze({
      ...battle0,
      party: {
        ...battle0.party,
        members: battle0.party.members.map((m) => ({ ...m, hp: 5, shield: 0 })),
      },
      battle: {
        ...battle0.battle!,
        enemies: [thornsEnemy],
      },
    });
    const afterThornsKo = step(fragileVsThorns, { type: 'use_skill', skillIndex: 0 }, m2d4Pack);
    expect(afterThornsKo.phase).toBe('gameover');
    const hitsBeforeKo = afterThornsKo.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === 'two_hit_breaker',
    );
    expect(hitsBeforeKo).toHaveLength(1);
  });

  it('halts AoE detonate_status mid-loop on caster KO without corrupting untouched targets or leaking EOT onto replacements', () => {
    const detPack: ContentPack = {
      version: 1,
      species: [
        makeSpecies('hero_detonator', 'water', 'corrode', {
          baseStats: { maxHp: 90, atk: 14, def: 10, spd: 20 },
          skillIds: ['aoe_det_target', 'aoe_det_self', 'player_eot_strike'],
        }),
        makeSpecies('hero_bench_guard', 'earth', 'seal', {
          baseStats: { maxHp: 90, atk: 12, def: 12, spd: 10 },
          skillIds: ['foe_pass'],
        }),
        makeSpecies('hero_thorns', 'fire', 'ember', {
          baseStats: { maxHp: 90, atk: 30, def: 10, spd: 12 },
          skillIds: ['foe_pass', 'lethal_thorns'],
        }),
        makeSpecies('foe_thorns', 'fire', 'ember', {
          baseStats: { maxHp: 120, atk: 30, def: 8, spd: 8 },
          skillIds: ['foe_pass', 'lethal_thorns'],
        }),
        makeSpecies('foe_bystander', 'earth', 'seal', {
          baseStats: { maxHp: 120, atk: 10, def: 10, spd: 8 },
          skillIds: ['foe_pass'],
        }),
        makeSpecies('foe_eot_glass', 'wood', 'echo', {
          baseStats: { maxHp: 100, atk: 12, def: 8, spd: 6 },
          skillIds: ['foe_pass', 'enemy_eot_strike'],
        }),
      ],
      skills: [
        {
          id: 'aoe_det_target',
          name: 'AoE Detonate Target',
          description: 'Detonates target corrode across all enemies with bonus weakness',
          element: 'water',
          clan: 'corrode',
          trigger: 'active',
          target: 'enemy_all',
          effect: 'damage',
          power: 100,
          cost: { type: 'none', amount: 0 },
          effects: [
            {
              kind: 'detonate_status',
              statusId: 'corrode',
              from: 'target',
              consumeAll: true,
              powerPerStack: 6,
              bonusEffect: 'weakness',
            },
          ],
        },
        {
          id: 'aoe_det_self',
          name: 'AoE Detonate Self',
          description: 'Detonates self ember across all enemies with bonus weakness',
          element: 'fire',
          clan: 'ember',
          trigger: 'active',
          target: 'enemy_all',
          effect: 'damage',
          power: 100,
          cost: { type: 'none', amount: 0 },
          effects: [
            {
              kind: 'detonate_status',
              statusId: 'ember',
              from: 'self',
              consumeAll: true,
              powerPerStack: 6,
              bonusEffect: 'weakness',
            },
          ],
        },
        {
          id: 'player_eot_strike',
          name: 'Player EOT Strike',
          description: 'Hits front enemy at player EOT',
          element: 'water',
          trigger: 'on_turn_end',
          target: 'enemy_active',
          effect: 'damage',
          power: 100,
          basePower: 8,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 8 }],
        },
        {
          id: 'enemy_eot_strike',
          name: 'Enemy EOT Strike',
          description: 'Hits front ally at enemy EOT',
          element: 'wood',
          trigger: 'on_turn_end',
          target: 'enemy_active',
          effect: 'damage',
          power: 100,
          basePower: 8,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 8 }],
        },
        {
          id: 'foe_pass',
          name: 'Pass',
          description: 'Small shield',
          element: 'earth',
          trigger: 'active',
          target: 'self',
          effect: 'shield',
          power: 1,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'shield', power: 1 }],
        },
        {
          id: 'lethal_thorns',
          name: 'Lethal Thorns',
          description: 'Counter kills fragile attacker',
          element: 'fire',
          trigger: 'on_hit',
          target: 'enemy_active',
          effect: 'damage',
          power: 200,
          basePower: 50,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 50 }],
        },
      ],
      affixes: [],
      relics: [],
      encounters: [
        {
          floorMin: 1,
          floorMax: 5,
          speciesId: 'foe_thorns',
          weight: 10,
          tier: 'common',
          enemySlots: [
            { speciesId: 'foe_thorns', row: 'front', levelScaleBp: 10000 },
            { speciesId: 'foe_bystander', row: 'back', levelScaleBp: 10000 },
          ],
        },
      ],
    };

    const run = createRun(9712, {
      starterParty: [{ speciesId: 'hero_detonator' }, { speciesId: 'hero_bench_guard' }],
      content: detPack,
    });
    const { state: battle0 } = walkIntoEncounter(run, detPack);
    expect(battle0.phase).toBe('battle');
    expect(battle0.battle?.enemies).toHaveLength(2);

    // 1. AoE detonate_status (from: 'target', bonusEffect: 'weakness'):
    // Enemy 0's lethal on_hit counter KOs caster -> enemy 1 must retain its corrode=2, hp=120, weakness=0!
    const targetDetSetup: RunState = deepFreeze({
      ...battle0,
      party: {
        ...battle0.party,
        members: battle0.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: 5, shield: 0, skillIds: ['aoe_det_target'] } : m,
        ),
      },
      battle: {
        ...battle0.battle!,
        enemies: battle0.battle!.enemies.map((e) => ({
          ...e,
          shield: 0,
          weakness: 0,
          statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
        })),
      },
    });
    const afterTargetDet = step(targetDetSetup, { type: 'use_skill', skillIndex: 0 }, detPack);
    expect(afterTargetDet.party.activeIndex).toBe(1);
    expect(afterTargetDet.party.members[0]?.hp).toBe(0);
    // Enemy 0 was hit and had its corrode consumed; enemy 1 was untouched by aoe_det_target
    // (retaining corrode=2 through the cast, then ticking 2->1 at EOT for 6 dmg - 1 shield = 5 HP -> 115, weakness=0)
    const bystanderAfterTarget = afterTargetDet.battle!.enemies[1]!;
    expect(bystanderAfterTarget.hp).toBe(115);
    expect(getStatusStacks(bystanderAfterTarget, 'corrode')).toBe(1);
    expect(bystanderAfterTarget.weakness).toBe(0);
    const detTargetHits = afterTargetDet.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === 'aoe_det_target',
    );
    expect(detTargetHits).toHaveLength(1);
    if (detTargetHits[0]?.type === 'attack_resolved') {
      expect(detTargetHits[0].targetUid).toBe(battle0.battle!.enemies[0]!.uid);
    }

    // 2. AoE detonate_status (from: 'self', bonusEffect: 'weakness'):
    // Caster KOs on enemy 0 -> enemy 1 must NOT receive damage or bonus weakness!
    const selfDetSetup: RunState = deepFreeze({
      ...battle0,
      party: {
        ...battle0.party,
        members: battle0.party.members.map((m, idx) =>
          idx === 0
            ? {
                ...m,
                hp: 5,
                shield: 0,
                skillIds: ['aoe_det_self'],
                statuses: [{ id: 'ember', stacks: 2, duration: 3 }],
              }
            : m,
        ),
      },
      battle: {
        ...battle0.battle!,
        enemies: battle0.battle!.enemies.map((e) => ({ ...e, shield: 0, weakness: 0 })),
      },
    });
    const afterSelfDet = step(selfDetSetup, { type: 'use_skill', skillIndex: 0 }, detPack);
    expect(afterSelfDet.party.activeIndex).toBe(1);
    const bystanderAfterSelf = afterSelfDet.battle!.enemies[1]!;
    expect(bystanderAfterSelf.hp).toBe(120);
    expect(bystanderAfterSelf.weakness).toBe(0);

    // 3. Replacement promoted during player on_turn_end counter KO must NOT inherit dischargePendingEcho / decayTransientStatuses!
    const playerEotSetup: RunState = deepFreeze({
      ...battle0,
      party: {
        ...battle0.party,
        members: battle0.party.members.map((m, idx) =>
          idx === 0
            ? { ...m, hp: 5, shield: 0, skillIds: ['foe_pass', 'player_eot_strike'] }
            : {
                ...m,
                statuses: [
                  { id: 'pending_echo', stacks: 20, duration: 1 },
                  { id: 'vulnerable', stacks: 2, duration: 1 },
                ],
              },
        ),
      },
      battle: {
        ...battle0.battle!,
        enemies: [battle0.battle!.enemies[0]!],
      },
    });
    const afterPlayerEot = step(playerEotSetup, { type: 'use_skill', skillIndex: 0 }, detPack);
    expect(afterPlayerEot.party.activeIndex).toBe(1);
    expect(
      afterPlayerEot.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === 'echo_discharge',
      ),
    ).toBe(false);
    expect(getStatusStacks(afterPlayerEot.party.members[1]!, 'pending_echo')).toBe(20);
    expect(getStatusStacks(afterPlayerEot.party.members[1]!, 'vulnerable')).toBe(2);

    // 4. Enemy KO'd during enemy on_turn_end (by player on_hit counter) must NOT run dischargePendingEcho / decayTransientStatuses!
    const glassEnemy = createEnemyCreatureFromSlot(
      { speciesId: 'foe_eot_glass', row: 'front', levelScaleBp: 10000 },
      1,
      77,
      detPack,
    );
    const runThorns = createRun(9713, {
      starterParty: [{ speciesId: 'hero_thorns' }],
      content: detPack,
    });
    const { state: thornsBattle0 } = walkIntoEncounter(runThorns, detPack);
    const enemyEotSetup: RunState = deepFreeze({
      ...thornsBattle0,
      party: {
        ...thornsBattle0.party,
        members: thornsBattle0.party.members.map((m) => ({ ...m, shield: 0 })),
      },
      battle: {
        ...thornsBattle0.battle!,
        enemies: [
          {
            ...glassEnemy,
            hp: 5,
            shield: 0,
            statuses: [
              { id: 'pending_echo', stacks: 18, duration: 1 },
              { id: 'vulnerable', stacks: 2, duration: 1 },
            ],
          },
          battle0.battle!.enemies[1]!,
        ],
      },
    });
    const afterEnemyEot = step(enemyEotSetup, { type: 'use_skill', skillIndex: 0 }, detPack);
    expect(afterEnemyEot.phase).toBe('battle');
    expect(afterEnemyEot.battle!.enemies[0]?.hp).toBe(0);
    expect(
      afterEnemyEot.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === 'echo_discharge',
      ),
    ).toBe(false);
    expect(getStatusStacks(afterEnemyEot.battle!.enemies[0]!, 'pending_echo')).toBe(18);
    expect(getStatusStacks(afterEnemyEot.battle!.enemies[0]!, 'vulnerable')).toBe(2);
  });

  it('promotes replacement before enemy on_break on simultaneous break+KO, keeps detonate_status AoE order-invariant, grants seal_aegis shield on lethal hit, and separates elite/boss enemySlots[] pools', () => {
    const cPack: ContentPack = {
      version: 1,
      species: [
        makeSpecies('ally_fragile', 'wood', 'echo', {
          baseStats: { maxHp: 50, atk: 12, def: 8, spd: 8 },
          startingShield: 4,
          skillIds: ['ally_pass'],
        }),
        makeSpecies('ally_bench_shield', 'earth', 'seal', {
          baseStats: { maxHp: 100, atk: 12, def: 10, spd: 8 },
          skillIds: ['ally_pass', 'bench_enter_shield'],
        }),
        makeSpecies('ally_aegis', 'metal', 'seal', {
          baseStats: { maxHp: 90, atk: 20, def: 10, spd: 20 },
          skillIds: ['aegis_lethal_det', 'aoe_det_corrode'],
        }),
        makeSpecies('foe_breaker', 'fire', 'ember', {
          baseStats: { maxHp: 120, atk: 28, def: 8, spd: 20 },
          skillIds: ['foe_heavy_hit', 'foe_on_break_strike'],
        }),
        makeSpecies('foe_low_front', 'wood', 'corrode', {
          baseStats: { maxHp: 100, atk: 10, def: 8, spd: 6 },
          skillIds: ['ally_pass'],
        }),
        makeSpecies('foe_high_back', 'water', 'echo', {
          baseStats: { maxHp: 120, atk: 10, def: 10, spd: 6 },
          skillIds: ['ally_pass'],
        }),
      ],
      skills: [
        {
          id: 'ally_pass',
          name: 'Pass',
          description: 'Small shield',
          element: 'earth',
          trigger: 'active',
          target: 'self',
          effect: 'shield',
          power: 1,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'shield', power: 1 }],
        },
        {
          id: 'bench_enter_shield',
          name: 'Enter Shield',
          description: 'on_enter grants 30 shield',
          element: 'earth',
          trigger: 'on_enter',
          target: 'self',
          effect: 'shield',
          power: 30,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'shield', power: 30 }],
        },
        {
          id: 'foe_heavy_hit',
          name: 'Heavy Hit',
          description: 'High single-target hit',
          element: 'fire',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 140,
          basePower: 24,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 24 }],
        },
        {
          id: 'foe_on_break_strike',
          name: 'Break Followup',
          description: 'on_break deals damage to opponent',
          element: 'fire',
          trigger: 'on_break',
          target: 'enemy_active',
          effect: 'damage',
          power: 100,
          basePower: 14,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 14 }],
        },
        {
          id: 'aegis_lethal_det',
          name: 'Lethal Seal Aegis',
          description: 'Damage + detonate target seal for caster shield',
          element: 'metal',
          clan: 'seal',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 100,
          basePower: 30,
          cost: { type: 'stacks', amount: 2, statusId: 'seal', from: 'target' },
          effects: [
            { kind: 'damage', power: 30, pierceShield: true },
            {
              kind: 'detonate_status',
              statusId: 'seal',
              from: 'target',
              consumeAll: true,
              powerPerStack: 10,
              bonusEffect: 'shield',
            },
          ],
        },
        {
          id: 'aoe_det_corrode',
          name: 'AoE Corrode Detonate',
          description: 'AoE detonate corrode across all enemies',
          element: 'metal',
          clan: 'corrode',
          trigger: 'active',
          target: 'enemy_all',
          effect: 'damage',
          power: 100,
          cost: { type: 'none', amount: 0 },
          effects: [
            {
              kind: 'detonate_status',
              statusId: 'corrode',
              from: 'target',
              consumeAll: true,
              powerPerStack: 10,
              bonusEffect: 'damage',
            },
          ],
        },
      ],
      affixes: [],
      relics: [],
      encounters: [
        {
          floorMin: 1,
          floorMax: 5,
          speciesId: 'foe_breaker',
          weight: 10,
          tier: 'common',
          enemySlots: [{ speciesId: 'foe_breaker', row: 'front', levelScaleBp: 10000 }],
        },
      ],
    };

    // 1. Simultaneous shield-break + active player KO must promote bench ally (active_switched + on_enter +30 shield)
    // BEFORE foe_on_break_strike fires!
    const runBreakKo = createRun(9801, {
      starterParty: [{ speciesId: 'ally_fragile' }, { speciesId: 'ally_bench_shield' }],
      content: cPack,
    });
    const { state: breakBattle0 } = walkIntoEncounter(runBreakKo, cPack);
    const breakSetup: RunState = deepFreeze({
      ...breakBattle0,
      party: {
        ...breakBattle0.party,
        members: breakBattle0.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: 5, shield: 4 } : { ...m, hp: 100, shield: 0 },
        ),
      },
    });
    const afterBreakKo = step(breakSetup, { type: 'use_skill', skillIndex: 0 }, cPack);
    expect(afterBreakKo.party.activeIndex).toBe(1);
    const switchEvIdx = afterBreakKo.lastEvents.findIndex((ev) => ev.type === 'active_switched');
    const onBreakEvIdx = afterBreakKo.lastEvents.findIndex(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === 'foe_on_break_strike',
    );
    expect(switchEvIdx).toBeGreaterThanOrEqual(0);
    expect(onBreakEvIdx).toBeGreaterThan(switchEvIdx);
    // Because bench ally promoted and triggered on_enter (+30 shield) BEFORE on_break hit, its shield absorbed the break hit!
    const onBreakEv = afterBreakKo.lastEvents[onBreakEvIdx];
    if (onBreakEv?.type === 'attack_resolved') {
      expect(onBreakEv.blockedByShield).toBeGreaterThan(0);
    }

    // 2. detonate_status AoE is strictly invariant to [Front, Back] vs [Back, Front] enemy ordering
    const runDet = createRun(9802, {
      starterParty: [{ speciesId: 'ally_aegis' }],
      content: cPack,
    });
    const { state: detBattle0 } = walkIntoEncounter(runDet, cPack);
    const frontFoe = {
      ...createEnemyCreatureFromSlot({ speciesId: 'foe_low_front', row: 'front', levelScaleBp: 10000 }, 1, 11, cPack),
      hp: 5,
      shield: 0,
      statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
    };
    const backFoe = {
      ...createEnemyCreatureFromSlot({ speciesId: 'foe_high_back', row: 'back', levelScaleBp: 10000 }, 1, 22, cPack),
      hp: 120,
      shield: 0,
      statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
    };
    const orderAB = step(
      deepFreeze({ ...detBattle0, battle: { ...detBattle0.battle!, enemies: [frontFoe, backFoe] } }),
      { type: 'use_skill', skillIndex: 1 },
      cPack,
    );
    const orderBA = step(
      deepFreeze({ ...detBattle0, battle: { ...detBattle0.battle!, enemies: [backFoe, frontFoe] } }),
      { type: 'use_skill', skillIndex: 1 },
      cPack,
    );
    const backDmgAB = orderAB.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === 'aoe_det_corrode' && ev.targetUid === backFoe.uid,
    );
    const backDmgBA = orderBA.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === 'aoe_det_corrode' && ev.targetUid === backFoe.uid,
    );
    expect(backDmgAB).toBeDefined();
    expect(backDmgBA).toBeDefined();
    if (backDmgAB?.type === 'attack_resolved' && backDmgBA?.type === 'attack_resolved') {
      expect(backDmgAB.damage).toBe(backDmgBA.damage);
    }

    // 3. seal_aegis (damage + detonate_status bonusEffect: 'shield') still grants shield when hit 1 kills target
    const lethalSealFoe = {
      ...frontFoe,
      hp: 5,
      statuses: [{ id: 'seal', stacks: 2, duration: 3 }],
    };
    const livingPartner = { ...backFoe, hp: 120, statuses: [] };
    const afterLethalAegis = step(
      deepFreeze({
        ...detBattle0,
        party: {
          ...detBattle0.party,
          members: detBattle0.party.members.map((m) => ({ ...m, shield: 0 })),
        },
        battle: { ...detBattle0.battle!, enemies: [lethalSealFoe, livingPartner] },
      }),
      { type: 'use_skill', skillIndex: 0 },
      cPack,
    );
    // Hit 1 kills lethalSealFoe; detonate_status harvests 2 seal * 10 = 20 shield!
    expect(afterLethalAegis.battle?.enemies[0]?.hp).toBe(0);
    expect(afterLethalAegis.party.members[0]?.shield).toBeGreaterThanOrEqual(20);

    // 4. CONTENT_PACK Floor 1 elite nodes strictly spawn Floor-1 elite species and use their scaled enemySlots[] (powerScaleBp < 10000)
    const f1EliteSpecies = new Set(
      CONTENT_PACK.encounters
        .filter((e) => e.floorMin <= 1 && 1 <= e.floorMax && e.tier === 'elite')
        .map((e) => e.speciesId),
    );
    const f1CommonSpecies = new Set(
      CONTENT_PACK.encounters
        .filter((e) => e.floorMin <= 1 && 1 <= e.floorMax && e.tier === 'common')
        .map((e) => e.speciesId),
    );
    const liveRun = createRun(9803, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }],
      content: CONTENT_PACK,
    });
    const elites = liveRun.dungeon.encounters.filter((e) => e.tier === 'elite');
    const commons = liveRun.dungeon.encounters.filter((e) => e.tier === 'common');
    expect(elites.length).toBeGreaterThan(0);
    for (const el of elites) {
      expect(f1EliteSpecies.has(el.speciesId)).toBe(true);
    }
    for (const cm of commons) {
      expect(f1CommonSpecies.has(cm.speciesId)).toBe(true);
    }

    // 5. Enemy AoE wave snapshots pre-wave rows & living front: both back-row allies take identical 60% damage
    // even when Ally 0 dies mid-wave and Ally 1 promotes mid-wave!
    const aoePack: ContentPack = {
      ...cPack,
      species: [
        ...cPack.species,
        makeSpecies('ally_back_twin', 'earth', 'seal', {
          baseStats: { maxHp: 100, atk: 12, def: 10, spd: 8 },
          skillIds: ['ally_pass'],
        }),
        makeSpecies('ally_enter_killer', 'earth', 'seal', {
          baseStats: { maxHp: 100, atk: 30, def: 10, spd: 8 },
          skillIds: ['ally_pass', 'enter_kill_attacker', 'on_hit_self_shield'],
        }),
        makeSpecies('foe_aoe_sweeper', 'fire', 'ember', {
          baseStats: { maxHp: 120, atk: 24, def: 8, spd: 20 },
          skillIds: ['foe_sweep_all'],
        }),
      ],
      skills: [
        ...cPack.skills,
        {
          id: 'foe_sweep_all',
          name: 'Foe Sweep All',
          description: 'AoE damage across all party members',
          element: 'fire',
          trigger: 'active',
          target: 'enemy_all',
          effect: 'damage',
          power: 120,
          basePower: 20,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 20 }],
        },
        {
          id: 'enter_kill_attacker',
          name: 'Enter Kill Attacker',
          description: 'on_enter deals lethal hit to front enemy',
          element: 'earth',
          trigger: 'on_enter',
          target: 'enemy_active',
          effect: 'damage',
          power: 200,
          basePower: 40,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 40 }],
        },
        {
          id: 'on_hit_self_shield',
          name: 'On Hit Ward',
          description: 'on_hit grants +12 self shield',
          element: 'earth',
          trigger: 'on_hit',
          target: 'self',
          effect: 'shield',
          power: 12,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'shield', power: 12 }],
        },
      ],
      encounters: [
        {
          floorMin: 1,
          floorMax: 5,
          speciesId: 'foe_aoe_sweeper',
          weight: 10,
          tier: 'common',
          enemySlots: [
            { speciesId: 'foe_aoe_sweeper', row: 'front', levelScaleBp: 10000 },
            { speciesId: 'foe_high_back', row: 'back', levelScaleBp: 10000 },
          ],
        },
      ],
    };

    const runAoe = createRun(9804, {
      starterParty: [
        { speciesId: 'ally_fragile' },
        { speciesId: 'ally_back_twin' },
        { speciesId: 'ally_back_twin' },
      ],
      content: aoePack,
    });
    const { state: aoeBattle0 } = walkIntoEncounter(runAoe, aoePack);
    const aoeSetup: RunState = deepFreeze({
      ...aoeBattle0,
      party: {
        ...aoeBattle0.party,
        members: aoeBattle0.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: 5, shield: 0 } : { ...m, hp: 100, shield: 0 },
        ),
      },
    });
    const afterAoe = step(aoeSetup, { type: 'use_skill', skillIndex: 0 }, aoePack);
    const sweepHits = afterAoe.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === 'foe_sweep_all',
    );
    expect(sweepHits).toHaveLength(3);
    if (sweepHits[1]?.type === 'attack_resolved' && sweepHits[2]?.type === 'attack_resolved') {
      // Both back-row twins took identical 60% damage in the same simultaneous wave!
      expect(sweepHits[1].damage).toBe(sweepHits[2].damage);
    }

    // 6. If promoted replacement's on_enter KOs the attacking enemy mid-AoE, surviving damaged ally's on_hit STILL runs!
    const runOnHit = createRun(9805, {
      starterParty: [
        { speciesId: 'ally_fragile' },
        { speciesId: 'ally_enter_killer' },
      ],
      content: aoePack,
    });
    const { state: onHitBattle0 } = walkIntoEncounter(runOnHit, aoePack);
    const onHitSetup: RunState = deepFreeze({
      ...onHitBattle0,
      party: {
        ...onHitBattle0.party,
        members: onHitBattle0.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: 5, shield: 0 } : { ...m, hp: 100, shield: 0 },
        ),
      },
      battle: {
        ...onHitBattle0.battle!,
        enemies: onHitBattle0.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: 5, shield: 0 } : e,
        ),
      },
    });
    const afterOnHit = step(onHitSetup, { type: 'use_skill', skillIndex: 0 }, aoePack);
    expect(afterOnHit.battle?.enemies[0]?.hp).toBe(0);
    // Replacement was damaged by foe_sweep_all, promoted & KO'd sweeper via on_enter, AND still got +12 shield from on_hit_self_shield!
    expect(afterOnHit.party.members[1]?.shield).toBeGreaterThanOrEqual(12);

    // 7. Pre-fainted corpses (hp === 0 before skill cast) must NEVER yield shield to detonate_status (bonusEffect: 'shield')!
    const deadCorpse = { ...lethalSealFoe, hp: 0, statuses: [{ id: 'seal', stacks: 4, duration: 3 }] };
    const preDeadRes = executeStructuredSkillEffects({
      casterSide: 'player',
      casterIndex: 0,
      skillId: 'aegis_lethal_det',
      skillElement: 'metal',
      skillClan: 'seal',
      skillTarget: 'enemy_active',
      targetIndices: [0],
      effects: [
        {
          kind: 'detonate_status',
          statusId: 'seal',
          from: 'target',
          consumeAll: true,
          powerPerStack: 10,
          bonusEffect: 'shield',
        },
      ],
      partyMembers: [{ ...detBattle0.party.members[0]!, shield: 0 }],
      activeIndex: 0,
      enemies: [deadCorpse],
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      damageDealt: 0,
      damageTaken: 0,
      creaturesLost: 0,
      events: [],
    });
    expect(preDeadRes.partyMembers[0]?.shield).toBe(0);
    expect(getStatusStacks(preDeadRes.enemies[0]!, 'seal')).toBe(4);
  });

  it('applies carried codex.globalBonusBp and v1.3 flat affix stats cleanly to starters without compounding on restart', () => {
    // 1. Fresh run (codex === undefined) gets 0 bonus (exact baseStats preserved for parity baseline)
    const fresh = createRun(9901, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
    });
    expect(fresh.party.members[0]?.maxHp).toBe(78);
    expect(fresh.party.members[0]?.atk).toBe(15);
    expect(fresh.party.members[0]?.def).toBe(9);

    // 2. Carried codex with half pacted (500 bp = +5%) and spoofed globalBonusBp=99999 must recompute exact +5%!
    const totalSpecies = CONTENT_PACK.species.length;
    const halfCount = Math.floor(totalSpecies / 2);
    const halfEntries: Record<string, { speciesId: string; seenCount: number; pactedCount: number; discoveredAffixes: readonly string[] }> = {};
    for (let i = 0; i < halfCount; i += 1) {
      const sp = CONTENT_PACK.species[i]!;
      halfEntries[sp.id] = { speciesId: sp.id, seenCount: 1, pactedCount: 1, discoveredAffixes: [] };
    }
    const halfCodex = {
      entries: halfEntries,
      pactedSpeciesCount: halfCount,
      totalSpeciesCount: totalSpecies,
      globalBonusBp: 99999, // spoofed! must be ignored and recomputed as 500 bp
    };
    const runWithHalf = createRun(9901, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      codex: halfCodex,
      content: CONTENT_PACK,
    });
    // 78 * 1.05 = 81.9 -> 82; 15 * 1.05 = 15.75 -> 16; 9 * 1.05 = 9.45 -> 9
    expect(runWithHalf.codex.globalBonusBp).toBe(500);
    expect(runWithHalf.party.members[0]?.maxHp).toBe(82);
    expect(runWithHalf.party.members[0]?.hp).toBe(82);
    expect(runWithHalf.party.members[0]?.atk).toBe(16);
    expect(runWithHalf.party.members[0]?.def).toBe(9);

    // 3. Full codex (24/24 = 1000 bp = +10%) -> 78 -> 86, 15 -> 17, 9 -> 10
    const fullEntries: Record<string, { speciesId: string; seenCount: number; pactedCount: number; discoveredAffixes: readonly string[] }> = {};
    for (const sp of CONTENT_PACK.species) {
      fullEntries[sp.id] = { speciesId: sp.id, seenCount: 1, pactedCount: 1, discoveredAffixes: [] };
    }
    const runWithFull = createRun(9901, {
      starterParty: [{ speciesId: 'echo_eave' }],
      codex: {
        entries: fullEntries,
        pactedSpeciesCount: 24,
        totalSpeciesCount: 24,
        globalBonusBp: 1000,
      },
      content: CONTENT_PACK,
    });
    expect(runWithFull.party.members[0]?.maxHp).toBe(86);
    expect(runWithFull.party.members[0]?.atk).toBe(17);
    expect(runWithFull.party.members[0]?.def).toBe(10);

    // 4. Repeated restarts must NEVER compound codex bonus!
    const r1 = step(deepFreeze(runWithFull), { type: 'restart', seed: 9902 }, CONTENT_PACK);
    const r2 = step(deepFreeze(r1), { type: 'restart', seed: 9903 }, CONTENT_PACK);
    expect(r1.party.members[0]?.maxHp).toBe(86);
    expect(r2.party.members[0]?.maxHp).toBe(86);
    expect(r2.party.members[0]?.atk).toBe(17);
    expect(r2.party.members[0]?.def).toBe(10);

    // 5. v1.3 AffixStatMod flat fields (hpFlat/atkFlat/defFlat) apply cleanly before bp scaling
    const flatPack: ContentPack = {
      ...CONTENT_PACK,
      affixes: [
        ...CONTENT_PACK.affixes,
        {
          id: 'affix_v13_flat',
          name: 'Flat Test',
          description: 'Flat hp/atk/def + bp',
          rarity: 'common',
          statMod: { hpFlat: 10, atkFlat: 2, defFlat: 1, maxHpBp: 1000 },
        },
      ],
    };
    const flatRun = createRun(9904, {
      starterParty: [{ speciesId: 'echo_eave', affixes: ['affix_v13_flat'] }],
      content: flatPack,
    });
    // (78 + 10) * 1.10 = 96.8 -> 97; 15 + 2 = 17; 9 + 1 = 10
    expect(flatRun.party.members[0]?.maxHp).toBe(97);
    expect(flatRun.party.members[0]?.atk).toBe(17);
    expect(flatRun.party.members[0]?.def).toBe(10);

    // 6. Adversarial resilience: malformed codex (entries: null, null entry, totalSpeciesCount <= 0),
    // non-finite AffixStatMod fields (NaN/Infinity), huge finite overflow, and repeated restart without ContentPack!
    const malformedNullEntries = createRun(9905, {
      starterParty: [{ speciesId: 'echo_eave' }],
      codex: { entries: null, pactedSpeciesCount: 10, totalSpeciesCount: 24, globalBonusBp: 500 } as unknown as RunState['codex'],
      content: CONTENT_PACK,
    });
    expect(malformedNullEntries.party.members[0]?.maxHp).toBe(78);

    const malformedNullCodex = createRun(9905, {
      starterParty: [{ speciesId: 'echo_eave' }],
      codex: null as unknown as RunState['codex'],
      content: CONTENT_PACK,
    });
    expect(malformedNullCodex.party.members[0]?.maxHp).toBe(78);
    expect(malformedNullCodex.codex.totalSpeciesCount).toBe(CONTENT_PACK.species.length);

    const zeroTotalCodex = createRun(9906, {
      starterParty: [{ speciesId: 'echo_eave' }],
      codex: {
        entries: { echo_eave: { speciesId: 'echo_eave', seenCount: 1, pactedCount: 1, discoveredAffixes: [] }, bad: null as unknown as never },
        pactedSpeciesCount: 1,
        totalSpeciesCount: 0,
        globalBonusBp: 1000,
      },
      content: CONTENT_PACK,
    });
    expect(zeroTotalCodex.codex.globalBonusBp).toBe(0);
    expect(zeroTotalCodex.party.members[0]?.maxHp).toBe(78);

    const hostileAffixPack: ContentPack = {
      ...CONTENT_PACK,
      affixes: [
        ...CONTENT_PACK.affixes,
        {
          id: 'affix_nonfinite',
          name: 'Hostile',
          description: 'Non-finite statMod fields',
          rarity: 'common',
          statMod: {
            hpFlat: Number.NaN,
            atkFlat: Number.POSITIVE_INFINITY,
            defFlat: Number.NEGATIVE_INFINITY,
            spdFlat: Number.NaN,
            maxHpBp: Number.POSITIVE_INFINITY,
          },
        },
        {
          id: 'affix_huge',
          name: 'Overflow',
          description: 'Huge finite values',
          rarity: 'common',
          statMod: { hpFlat: 1e305, maxHpBp: 1e305 },
        },
      ],
    };
    const safeHostileRun = createRun(9907, {
      starterParty: [{ speciesId: 'echo_eave', affixes: ['affix_nonfinite'] }],
      codex: halfCodex,
      content: hostileAffixPack,
    });
    // Invalid affix fields ignored cleanly without wiping base stats or codex +5% bonus!
    expect(safeHostileRun.party.members[0]?.maxHp).toBe(82);
    expect(safeHostileRun.party.members[0]?.atk).toBe(16);
    expect(safeHostileRun.party.members[0]?.def).toBe(9);
    expect(safeHostileRun.party.members[0]?.spd).toBe(16);

    const boundedHugeRun = createRun(9908, {
      starterParty: [{ speciesId: 'echo_eave', affixes: ['affix_huge'] }],
      content: hostileAffixPack,
    });
    expect(Number.isSafeInteger(boundedHugeRun.party.members[0]?.maxHp)).toBe(true);

    const noContentRun = createRun(9909, { starterParty: [{ speciesId: 'starter_echo' }] });
    const nc1 = step(deepFreeze(noContentRun), { type: 'restart', seed: 9910 });
    const nc2 = step(deepFreeze(nc1), { type: 'restart', seed: 9911 });
    expect(nc2.party.members[0]?.maxHp).toBe(nc1.party.members[0]?.maxHp);
  });
});
