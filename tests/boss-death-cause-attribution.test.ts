import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

function descendToFloor(initial: RunState, targetFloor: number, content: ContentPack): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    const unlocked: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
      },
    };
    state = step(unlocked, { type: 'descend' }, content);
  }
  return state;
}

function stepIntoEncounter(
  state: RunState,
  targetEncounter: EncounterNode,
  content: ContentPack = CONTENT_PACK,
): RunState {
  const approachDirs: readonly { readonly dx: number; readonly dy: number; readonly dir: Direction }[] = [
    { dx: 0, dy: 1, dir: 'up' },
    { dx: 0, dy: -1, dir: 'down' },
    { dx: 1, dy: 0, dir: 'left' },
    { dx: -1, dy: 0, dir: 'right' },
  ];
  const spot = approachDirs.find((d) => {
    const x = targetEncounter.pos.x + d.dx;
    const y = targetEncounter.pos.y + d.dy;
    return (
      x >= 0 &&
      x < state.dungeon.width &&
      y >= 0 &&
      y < state.dungeon.height &&
      state.dungeon.tiles[y * state.dungeon.width + x] !== 'wall' &&
      !state.dungeon.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y)
    );
  });
  if (spot === undefined) {
    throw new Error(`No open adjacent tile found for encounter ${targetEncounter.id}`);
  }
  const staged: RunState = {
    ...state,
    dungeon: {
      ...state.dungeon,
      playerPos: {
        x: targetEncounter.pos.x + spot.dx,
        y: targetEncounter.pos.y + spot.dy,
      },
      encounters: state.dungeon.encounters.map((e) =>
        e.id === targetEncounter.id ? e : { ...e, resolved: true },
      ),
    },
  };
  const entered = step(staged, { type: 'move', dir: spot.dir }, content);
  if (entered.phase !== 'battle' || entered.battle === null) {
    throw new Error(`Expected battle phase after stepping into ${targetEncounter.id}`);
  }
  return entered;
}

function enter3FAbyssBossBattle(): RunState {
  for (let seed = 1; seed <= 300; seed += 1) {
    const run = createRun(seed, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const floor3 = descendToFloor(run, 3, CONTENT_PACK);
    const bossEnc = floor3.dungeon.encounters.find(
      (e) => !e.resolved && e.tier === 'boss' && e.speciesId === 'corrode_abyss',
    );
    if (bossEnc !== undefined) {
      return stepIntoEncounter(floor3, bossEnc, CONTENT_PACK);
    }
  }
  throw new Error('Expected a deterministic seed with 3F corrode_abyss boss encounter');
}

describe('Boss Battle Death-Cause Attribution', () => {
  it('attributes 3F Boss battle defeat to Boss lead (corrode_abyss) when escort (corrode_rust) lands the killing blow', () => {
    const bossBattle = enter3FAbyssBossBattle();
    expect(bossBattle.battle).not.toBeNull();
    expect(bossBattle.battle!.isBoss).toBe(true);
    expect(bossBattle.battle!.enemies[0]?.speciesId).toBe('corrode_abyss');
    expect(bossBattle.battle!.enemies[1]?.speciesId).toBe('corrode_rust');

    const bossLead = bossBattle.battle!.enemies[0]!;
    const escort = bossBattle.battle!.enemies[1]!;
    const activeAlly = bossBattle.party.members[0]!;

    // Stage: escort (corrode_rust) acts fastest and lands a guaranteed lethal hit; Boss acts last.
    const staged: RunState = {
      ...bossBattle,
      party: {
        ...bossBattle.party,
        activeIndex: 0,
        members: [
          {
            ...activeAlly,
            hp: 1,
            shield: 0,
            def: 0,
            spd: 1,
            statuses: [],
          },
        ],
      },
      battle: {
        ...bossBattle.battle!,
        enemies: [
          { ...bossLead, spd: 2 },
          { ...escort, hp: Math.max(10, escort.hp), atk: 200, spd: 99, charge: 0 },
        ],
      },
    };

    const gameover = step(staged, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(gameover.phase).toBe('gameover');
    expect(gameover.battle).toBeNull();

    // Confirm the killing blow actually came from the escort (corrode_rust), not the Boss lead.
    const escortAttack = gameover.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === escort.uid && ev.targetUid === activeAlly.uid,
    );
    expect(escortAttack).toBeDefined();

    // Death cause MUST credit the Boss lead ('corrode_abyss'), NOT the escort ('corrode_rust').
    expect(gameover.stats.deathCause).toBe('corrode_abyss');
    expect(gameover.stats.deathCause).not.toBe('corrode_rust');
    expect(gameover.stats.deathFloor).toBe(3);

    const vm = projectRunStateToViewModel(gameover, { content: CONTENT_PACK });
    expect(vm.settlement?.deathCauseName).toBe('渊蚀兽');
  });

  it('attributes 3F Boss battle defeat to Boss lead (corrode_abyss) when a real phase-2 summoned add (corrode_silt) lands the killing blow', () => {
    const bossBattle = enter3FAbyssBossBattle();
    const bossLead = bossBattle.battle!.enemies[0]!;
    const escort = bossBattle.battle!.enemies[1]!;
    const activeAlly = bossBattle.party.members[0]!;

    // Trigger a REAL Phase 2 boss_summoned (corrode_silt) by knocking corrode_abyss across its 50% HP threshold.
    const thresholdSetup: RunState = {
      ...bossBattle,
      party: {
        ...bossBattle.party,
        activeIndex: 0,
        members: [
          {
            ...activeAlly,
            hp: 500,
            maxHp: 500,
            shield: 200,
            atk: 25,
            spd: 99,
          },
        ],
      },
      battle: {
        ...bossBattle.battle!,
        enemies: [
          { ...bossLead, hp: Math.ceil(bossLead.maxHp * 0.55), shield: 0, spd: 1 },
          { ...escort, hp: 0, shield: 0, spd: 1 },
        ],
      },
    };

    const afterPhase2 = step(
      thresholdSetup,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterPhase2.phase).toBe('battle');
    expect(afterPhase2.battle).not.toBeNull();
    expect(afterPhase2.lastEvents.some((ev) => ev.type === 'boss_summoned' && ev.speciesId === 'corrode_silt')).toBe(
      true,
    );

    const summon = afterPhase2.battle!.enemies.find((e) => e.speciesId === 'corrode_silt' && e.hp > 0);
    expect(summon).toBeDefined();

    // Now let the real summoned corrode_silt act fastest and land the killing blow.
    const lethalSummonSetup: RunState = {
      ...afterPhase2,
      party: {
        ...afterPhase2.party,
        activeIndex: 0,
        members: [
          {
            ...afterPhase2.party.members[0]!,
            hp: 1,
            shield: 0,
            def: 0,
            spd: 1,
            statuses: [],
          },
        ],
      },
      battle: {
        ...afterPhase2.battle!,
        enemies: afterPhase2.battle!.enemies.map((e) =>
          e.uid === summon!.uid
            ? { ...e, atk: 200, spd: 99, charge: 0 }
            : { ...e, spd: 2 },
        ),
      },
    };

    const gameover = step(
      lethalSummonSetup,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(gameover.phase).toBe('gameover');
    expect(gameover.battle).toBeNull();

    const summonAttack = gameover.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === summon!.uid,
    );
    expect(summonAttack).toBeDefined();

    // Death cause MUST credit Boss lead ('corrode_abyss'), NOT summoned add ('corrode_silt').
    expect(gameover.stats.deathCause).toBe('corrode_abyss');
    expect(gameover.stats.deathCause).not.toBe('corrode_silt');

    const vm = projectRunStateToViewModel(gameover, { content: CONTENT_PACK });
    expect(vm.settlement?.deathCauseName).toBe('渊蚀兽');
  });

  it('attributes handleSwitchActive on_enter passive-counter KO in a Boss battle to the Boss lead', () => {
    const enterPoke: SkillDef = {
      id: 'test_boss_enter_poke',
      name: '入场轻刺',
      description: '测试入场轻刺',
      element: 'metal',
      clan: 'echo',
      trigger: 'on_enter',
      target: 'enemy_active',
      effect: 'damage',
      power: 50,
      basePower: 5,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 5 }],
    };
    const lethalCounter: SkillDef = {
      id: 'test_boss_lethal_counter',
      name: '棘甲反震',
      description: '测试反震',
      element: 'earth',
      clan: 'corrode',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'damage',
      power: 300,
      basePower: 40,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 40 }],
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, enterPoke, lethalCounter],
    };

    const bossBattle = enter3FAbyssBossBattle();
    const bossLead = bossBattle.battle!.enemies[0]!;
    const escort = bossBattle.battle!.enemies[1]!;
    const ally0 = bossBattle.party.members[0]!;
    const ally1: CreatureInstance = {
      ...ally0,
      uid: 'ally_switch_in_1',
      row: 'back',
      hp: 1,
      shield: 0,
      def: 0,
      skillIds: [enterPoke.id],
    };

    const staged: RunState = {
      ...bossBattle,
      party: {
        ...bossBattle.party,
        activeIndex: 0,
        members: [{ ...ally0, hp: 0, shield: 0 }, ally1],
      },
      battle: {
        ...bossBattle.battle!,
        enemies: [
          { ...bossLead, shield: 0, skillIds: [...bossLead.skillIds, lethalCounter.id] },
          escort,
        ],
      },
    };

    const gameover = step(staged, { type: 'switch_active', memberIndex: 1 }, customPack);
    expect(gameover.phase).toBe('gameover');
    expect(gameover.battle).toBeNull();
    expect(gameover.stats.deathCause).toBe('corrode_abyss');
    expect(gameover.stats.deathCause).not.toBe('passive_counter');
  });

  it('preserves exact killer speciesId attribution in non-boss 2-enemy battles (common/elite unchanged)', () => {
    const run = createRun(20261201, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const commonEnc = run.dungeon.encounters.find((e) => !e.resolved && e.tier !== 'boss');
    expect(commonEnc).toBeDefined();

    const battle = stepIntoEncounter(run, commonEnc!, CONTENT_PACK);
    expect(battle.battle).not.toBeNull();
    expect(battle.battle!.isBoss).toBe(false);

    const activeAlly = battle.party.members[0]!;
    const leadBase = battle.battle!.enemies[0]!;
    const enemy0: CreatureInstance = {
      ...leadBase,
      uid: 'nonboss_lead_0',
      speciesId: 'echo_eave',
      row: 'front',
      hp: 100,
      maxHp: 100,
      shield: 0,
      atk: 10,
      spd: 2,
      skillIds: ['echo_chime'],
    };
    const enemy1: CreatureInstance = {
      ...leadBase,
      uid: 'nonboss_partner_1',
      speciesId: 'corrode_rust',
      row: 'back',
      hp: 100,
      maxHp: 100,
      shield: 0,
      atk: 200,
      spd: 99,
      charge: 0,
      skillIds: ['corrode_gnaw'],
    };

    // Case A: non-boss partner (enemies[1] = corrode_rust) lands killing blow -> MUST attribute 'corrode_rust'
    const stagedPartnerKill: RunState = {
      ...battle,
      party: {
        ...battle.party,
        activeIndex: 0,
        members: [{ ...activeAlly, hp: 1, shield: 0, def: 0, spd: 1, statuses: [] }],
      },
      battle: {
        ...battle.battle!,
        isBoss: false,
        enemies: [enemy0, enemy1],
      },
    };
    const partnerGameover = step(
      stagedPartnerKill,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(partnerGameover.phase).toBe('gameover');
    expect(partnerGameover.stats.deathCause).toBe('corrode_rust');
    expect(partnerGameover.stats.deathCause).not.toBe('echo_eave');

    // Case B: non-boss lead (enemies[0] = echo_eave) lands killing blow -> MUST attribute 'echo_eave'
    const stagedLeadKill: RunState = {
      ...battle,
      party: {
        ...battle.party,
        activeIndex: 0,
        members: [{ ...activeAlly, hp: 1, shield: 0, def: 0, spd: 1, statuses: [] }],
      },
      battle: {
        ...battle.battle!,
        isBoss: false,
        enemies: [
          { ...enemy0, atk: 200, spd: 99, charge: 0 },
          { ...enemy1, spd: 2 },
        ],
      },
    };
    const leadGameover = step(
      stagedLeadKill,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(leadGameover.phase).toBe('gameover');
    expect(leadGameover.stats.deathCause).toBe('echo_eave');
  });
});
