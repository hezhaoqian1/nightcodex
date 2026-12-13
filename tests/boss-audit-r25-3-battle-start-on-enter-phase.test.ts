import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { computeIntegerSkillDamage } from '../src/sim/battle/damage';
import {
  STATUS_CORRODE,
  STATUS_ECHO,
  STATUS_VULNERABLE,
  getStatusStacks,
} from '../src/sim/battle/statuses';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type FloorEncounterEntry,
  type RunState,
  type SkillDef,
  type SpeciesDef,
} from '../src/sim/index';

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'right', dx: 1, dy: 0 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'up', dx: 0, dy: -1 },
];

const TEST_IDLE_ACTIVE: SkillDef = {
  id: 'test_r25_3_idle_active',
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

const TEST_STARTER_ON_ENTER_PUSH_P1: SkillDef = {
  id: 'test_r25_3_starter_push_p1',
  name: '入阵涤瘴潮',
  description: '入阵时以水行穿盾重击敌方前排并施加 2 层腐蚀。',
  element: 'water',
  trigger: 'on_enter',
  target: 'enemy_active',
  effect: 'damage',
  power: 60,
  cost: { type: 'none', amount: 0 },
  effects: [
    { kind: 'damage', power: 60, pierceShield: true },
    { kind: 'apply_status', statusId: STATUS_CORRODE, stacks: 2, target: 'target' },
  ],
};

const TEST_STARTER_ON_ENTER_LIGHT_TAP: SkillDef = {
  id: 'test_r25_3_starter_light_tap',
  name: '入阵微澜',
  description: '入阵时以木行轻击敌方前排，不触及首领换阶段阈值。',
  element: 'wood',
  trigger: 'on_enter',
  target: 'enemy_active',
  effect: 'damage',
  power: 5,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 5, pierceShield: true }],
};

const TEST_ALLY_ON_ENTER_EARTH_PIERCE_DEBUFF: SkillDef = {
  id: 'test_r25_3_ally_earth_pierce_debuff',
  name: '入阵厚土破印',
  description: '入阵时以土行穿盾打击敌方主战，并施加 3 层易伤与 2 层余响。',
  element: 'earth',
  trigger: 'on_enter',
  target: 'enemy_active',
  effect: 'damage',
  power: 20,
  cost: { type: 'none', amount: 0 },
  effects: [
    { kind: 'damage', power: 20, pierceShield: true },
    { kind: 'apply_status', statusId: STATUS_VULNERABLE, stacks: 3, target: 'target' },
    { kind: 'apply_status', statusId: STATUS_ECHO, stacks: 2, target: 'target' },
  ],
};

const TEST_ALLY2_ON_ENTER_EARTH_AOE_PUSH_P2: SkillDef = {
  id: 'test_r25_3_ally2_earth_aoe_push_p2',
  name: '入阵镇渊崩',
  description: '入阵时以土行穿盾冲击敌方全阵，并施加 2 层腐蚀。',
  element: 'earth',
  trigger: 'on_enter',
  target: 'enemy_all',
  effect: 'damage',
  power: 60,
  cost: { type: 'none', amount: 0 },
  effects: [
    { kind: 'damage', power: 60, pierceShield: true },
    { kind: 'apply_status', statusId: STATUS_CORRODE, stacks: 2, target: 'enemy_all' },
  ],
};

const TEST_ALLY3_ON_ENTER_METAL_PIERCE_DEBUFF: SkillDef = {
  id: 'test_r25_3_ally3_metal_pierce_debuff',
  name: '入阵金刃断木',
  description: '入阵时以金行穿盾打击敌方主战，并施加 2 层易伤。',
  element: 'metal',
  trigger: 'on_enter',
  target: 'enemy_active',
  effect: 'damage',
  power: 25,
  cost: { type: 'none', amount: 0 },
  effects: [
    { kind: 'damage', power: 25, pierceShield: true },
    { kind: 'apply_status', statusId: STATUS_VULNERABLE, stacks: 2, target: 'target' },
  ],
};

const TEST_BOSS_ON_HIT_LETHAL_COUNTER: SkillDef = {
  id: 'test_r25_3_boss_on_hit_counter',
  name: '赤瘴反噬',
  description: '受击扣血时以火行穿盾反击攻击者。',
  element: 'fire',
  trigger: 'on_hit',
  target: 'enemy_active',
  effect: 'damage',
  power: 45,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 45, pierceShield: true }],
};

const TEST_ADD_ON_HIT_LETHAL_COUNTER: SkillDef = {
  id: 'test_r25_3_add_on_hit_counter',
  name: '苔刺反击',
  description: '受击扣血时以木行穿盾反击敌方主战。',
  element: 'wood',
  trigger: 'on_hit',
  target: 'enemy_active',
  effect: 'damage',
  power: 45,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 45, pierceShield: true }],
};

const TEST_BOSS_ON_ENTER_LETHAL: SkillDef = {
  id: 'test_r25_3_boss_on_enter_lethal',
  name: '渊焰开阵斩',
  description: '入阵时以火行穿盾重击敌方主战。',
  element: 'fire',
  trigger: 'on_enter',
  target: 'enemy_active',
  effect: 'damage',
  power: 45,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 45, pierceShield: true }],
};

const TEST_PARTNER_ON_ENTER_TAP: SkillDef = {
  id: 'test_r25_3_partner_on_enter_tap',
  name: '渊伴潮袭',
  description: '入阵时以水行穿盾轻击敌方主战。',
  element: 'water',
  trigger: 'on_enter',
  target: 'enemy_active',
  effect: 'damage',
  power: 15,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 15, pierceShield: true }],
};

const TEST_SUMMON_FORBIDDEN_ON_ENTER: SkillDef = {
  id: 'test_r25_3_summon_forbidden_on_enter',
  name: '召仆禁发入阵',
  description: '首领换阶段召唤的增援不应在开场入阵循环中误触发此技能。',
  element: 'wood',
  trigger: 'on_enter',
  target: 'enemy_active',
  effect: 'damage',
  power: 30,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 30, pierceShield: true }],
};

const ALL_TEST_SKILLS: readonly SkillDef[] = [
  TEST_IDLE_ACTIVE,
  TEST_STARTER_ON_ENTER_PUSH_P1,
  TEST_STARTER_ON_ENTER_LIGHT_TAP,
  TEST_ALLY_ON_ENTER_EARTH_PIERCE_DEBUFF,
  TEST_ALLY2_ON_ENTER_EARTH_AOE_PUSH_P2,
  TEST_ALLY3_ON_ENTER_METAL_PIERCE_DEBUFF,
  TEST_BOSS_ON_HIT_LETHAL_COUNTER,
  TEST_ADD_ON_HIT_LETHAL_COUNTER,
  TEST_BOSS_ON_ENTER_LETHAL,
  TEST_PARTNER_ON_ENTER_TAP,
  TEST_SUMMON_FORBIDDEN_ON_ENTER,
];

function makeUnit(
  overrides: Partial<CreatureInstance> & { readonly uid: string },
): CreatureInstance {
  return {
    speciesId: 'corrode_silt',
    element: 'metal',
    clan: 'corrode',
    row: 'front',
    level: 5,
    hp: 200,
    maxHp: 200,
    shield: 0,
    atk: 30,
    def: 5,
    spd: 12,
    charge: 0,
    maxCharge: 4,
    weakness: 0,
    hostility: 20,
    skillIds: [TEST_IDLE_ACTIVE.id],
    affixes: [],
    statuses: [],
    ...overrides,
  };
}

function buildTestContent(params: {
  readonly bossSkillIds: readonly string[];
  readonly partnerSpeciesOverride?: Partial<SpeciesDef>;
  readonly summonMossOverride?: Partial<SpeciesDef>;
  readonly encounterSlots: NonNullable<FloorEncounterEntry['enemySlots']>;
}): ContentPack {
  const species = CONTENT_PACK.species.map((sp): SpeciesDef => {
    if (sp.id === 'corrode_fume') {
      return {
        ...sp,
        element: 'fire',
        baseStats: { maxHp: 200, atk: 25, def: 5, spd: 12 },
        startingShield: 0,
        skillIds: [...params.bossSkillIds],
      };
    }
    if (sp.id === 'corrode_abyss' && params.partnerSpeciesOverride !== undefined) {
      return {
        ...sp,
        ...params.partnerSpeciesOverride,
      };
    }
    if (sp.id === 'corrode_moss' && params.summonMossOverride !== undefined) {
      return {
        ...sp,
        ...params.summonMossOverride,
      };
    }
    return sp;
  });

  const testBossEncounter: FloorEncounterEntry = {
    encounterId: 'enc_f5_boss_abyss_fume',
    speciesId: 'corrode_fume',
    floorMin: 5,
    floorMax: 5,
    tier: 'boss',
    weight: 100,
    allowEvade: false,
    enemySlots: params.encounterSlots,
  };

  return {
    ...CONTENT_PACK,
    species,
    skills: [...CONTENT_PACK.skills, ...ALL_TEST_SKILLS],
    encounters: [
      testBossEncounter,
      ...CONTENT_PACK.encounters.filter(
        (entry) => !(entry.floorMin <= 5 && entry.floorMax >= 5 && entry.speciesId === 'corrode_fume'),
      ),
    ],
  };
}

function stageFloor5BossEntry(params: {
  readonly seed: number;
  readonly partyMembers: readonly CreatureInstance[];
  readonly content: ContentPack;
}): { readonly state: RunState; readonly moveDir: Direction } {
  const base = createRun(params.seed, {
    starterParty: [{ speciesId: 'corrode_silt' }],
    startingRelicIds: [],
    content: params.content,
    maxFloors: 5,
  });

  const { width, height, tiles, stairsPos } = base.dungeon;
  let foundPlayerPos: { readonly x: number; readonly y: number } | null = null;
  let foundEncounterPos: { readonly x: number; readonly y: number } | null = null;
  let foundDir: Direction | null = null;

  outer: for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      if (tiles[y * width + x] === 'wall') {
        continue;
      }
      if (x === stairsPos.x && y === stairsPos.y) {
        continue;
      }
      for (const candidate of DIRS) {
        const ex = x + candidate.dx;
        const ey = y + candidate.dy;
        if (ex < 0 || ey < 0 || ex >= width || ey >= height) {
          continue;
        }
        if (tiles[ey * width + ex] === 'wall') {
          continue;
        }
        if (ex === stairsPos.x && ey === stairsPos.y) {
          continue;
        }
        foundPlayerPos = { x, y };
        foundEncounterPos = { x: ex, y: ey };
        foundDir = candidate.dir;
        break outer;
      }
    }
  }

  if (foundPlayerPos === null || foundEncounterPos === null || foundDir === null) {
    throw new Error('Failed to find adjacent walkable floor tiles for boss entry test');
  }

  const nextVisible = [...base.dungeon.visible];
  const nextExplored = [...base.dungeon.explored];
  const pIdx = foundPlayerPos.y * width + foundPlayerPos.x;
  const eIdx = foundEncounterPos.y * width + foundEncounterPos.x;
  nextVisible[pIdx] = true;
  nextExplored[pIdx] = true;
  nextVisible[eIdx] = true;
  nextExplored[eIdx] = true;

  const bossEncounter: EncounterNode = {
    id: 'enc_f5_boss_abyss_fume',
    speciesId: 'corrode_fume',
    pos: foundEncounterPos,
    tier: 'boss',
    aiState: 'idle',
    aggroRadius: 0,
    resolved: false,
  };

  const state: RunState = {
    ...base,
    floor: 5,
    phase: 'explore',
    party: {
      ...base.party,
      activeIndex: 0,
      members: params.partyMembers,
    },
    dungeon: {
      ...base.dungeon,
      playerPos: foundPlayerPos,
      visible: nextVisible,
      explored: nextExplored,
      stairsUnlocked: false,
      encounters: [bossEncounter],
      shrines: [],
      sanctuaries: [],
      vaults: [],
    },
    lastEvents: [],
  };

  return { state, moveDir: foundDir };
}

describe('[R25-3][P1] Battle-start on_enter pipeline resolves boss phase transitions & refreshes bossHpFloor before replacement promotion and enemy on_enter', () => {
  it('Case 1: starter on_enter drops P1 f5_abyss_fume (fire->water) to P1 threshold + boss on_hit KOs starter -> P1->P2 resolves BEFORE promoted earth ally on_enter (unclamped, advantage vs water, debuffs survive P2 cleanseDebuffs)', () => {
    const content = buildTestContent({
      bossSkillIds: [TEST_BOSS_ON_HIT_LETHAL_COUNTER.id],
      encounterSlots: [{ speciesId: 'corrode_fume', row: 'front', levelScaleBp: 10000, extraShield: 0 }],
    });

    const starter = makeUnit({
      uid: 'ally_starter_r25_3_c1',
      element: 'water',
      row: 'front',
      hp: 10,
      maxHp: 100,
      shield: 0,
      atk: 80,
      def: 5,
      skillIds: [TEST_STARTER_ON_ENTER_PUSH_P1.id],
    });
    const replacement = makeUnit({
      uid: 'ally_earth_r25_3_c1',
      element: 'earth',
      row: 'back',
      hp: 200,
      maxHp: 200,
      shield: 0,
      atk: 30,
      def: 8,
      skillIds: [TEST_ALLY_ON_ENTER_EARTH_PIERCE_DEBUFF.id],
    });

    const { state, moveDir } = stageFloor5BossEntry({
      seed: 92531,
      partyMembers: [starter, replacement],
      content,
    });

    const entered = step(state, { type: 'move', dir: moveDir }, content);
    expect(entered.phase).toBe('battle');
    expect(entered.battle).not.toBeNull();
    expect(entered.party.activeIndex).toBe(1);
    expect(entered.party.members[0]?.hp).toBe(0);
    expect(entered.battle?.bossState?.archetypeId).toBe('f5_abyss_fume');
    expect(entered.battle?.bossState?.phase).toBe(2);

    const boss = entered.battle!.enemies.find(
      (enemy) => enemy.uid === entered.battle!.bossState!.bossUid,
    );
    expect(boss).toBeDefined();

    // P1->P2 transition must occur BEFORE active_switched and promoted ally's on_enter attack.
    const phaseChangedIdx = entered.lastEvents.findIndex(
      (ev) => ev.type === 'boss_phase_changed' && ev.fromPhase === 1 && ev.toPhase === 2,
    );
    const activeSwitchedIdx = entered.lastEvents.findIndex(
      (ev) => ev.type === 'active_switched' && ev.fromIndex === 0 && ev.toIndex === 1,
    );
    const replacementAttackIdx = entered.lastEvents.findIndex(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === replacement.uid &&
        ev.targetUid === boss!.uid,
    );

    expect(phaseChangedIdx).toBeGreaterThan(-1);
    expect(activeSwitchedIdx).toBeGreaterThan(phaseChangedIdx);
    expect(replacementAttackIdx).toBeGreaterThan(activeSwitchedIdx);

    const replacementAttack = entered.lastEvents[replacementAttackIdx];
    expect(replacementAttack?.type).toBe('attack_resolved');
    if (replacementAttack?.type === 'attack_resolved') {
      // Hits P2 WATER boss with earth advantage (NOT neutral vs stale P1 fire) and unclamped damage.
      const expectedDmg = computeIntegerSkillDamage({
        attackerAtk: replacement.atk,
        skillPower: 20,
        basePower: 20,
        attackElement: 'earth',
        defenderDef: 15, // P1 def 5 + P2 defDelta 10
        defenderElement: 'water',
        defenderRow: 'front',
      });
      expect(expectedDmg.relation).toBe('advantage');
      expect(replacementAttack.relation).toBe('advantage');
      expect(replacementAttack.damage).toBe(expectedDmg.totalDamage);
      expect(replacementAttack.damage).toBeGreaterThan(0);
      expect(boss!.hp).toBe(140 - expectedDmg.totalDamage);
      expect(boss!.hp).toBeLessThan(140);
      expect(boss!.hp).toBeGreaterThanOrEqual(90);
    }

    // Boss shifted to P2 water, P1 corrode cleansed, promoted ally's vulnerable + echo survived P2 cleanseDebuffs.
    expect(boss!.element).toBe('water');
    expect(boss!.def).toBe(15);
    expect(boss!.shield).toBe(40);
    expect(getStatusStacks(boss!, STATUS_CORRODE)).toBe(0);
    expect(getStatusStacks(boss!, STATUS_VULNERABLE)).toBe(3);
    expect(getStatusStacks(boss!, STATUS_ECHO)).toBe(2);

    // P2 summon was added and recorded in codex.
    expect(entered.battle!.enemies.some((e) => e.speciesId === 'corrode_moss')).toBe(true);
    expect(entered.codex.entries['corrode_moss']?.seenCount ?? 0).toBeGreaterThanOrEqual(1);
  });

  it('Case 2: starter survives pushing P1 boss to threshold, then boss on_enter KOs starter -> P1->P2 resolves BEFORE bench earth replacement promotes & attacks, original partner still fires on_enter, and newly summoned P2 add does NOT spuriously fire on_enter', () => {
    const content = buildTestContent({
      bossSkillIds: [TEST_BOSS_ON_ENTER_LETHAL.id],
      partnerSpeciesOverride: {
        baseStats: { maxHp: 180, atk: 20, def: 8, spd: 10 },
        startingShield: 0,
        skillIds: [TEST_PARTNER_ON_ENTER_TAP.id],
      },
      summonMossOverride: {
        baseStats: { maxHp: 200, atk: 20, def: 5, spd: 10 },
        startingShield: 0,
        skillIds: [TEST_SUMMON_FORBIDDEN_ON_ENTER.id],
      },
      encounterSlots: [
        { speciesId: 'corrode_fume', row: 'front', levelScaleBp: 10000, extraShield: 0 },
        { speciesId: 'corrode_abyss', row: 'back', levelScaleBp: 10000, extraShield: 0 },
      ],
    });

    const starter = makeUnit({
      uid: 'ally_starter_r25_3_c2',
      element: 'water',
      row: 'front',
      hp: 10,
      maxHp: 100,
      shield: 0,
      atk: 80,
      def: 5,
      skillIds: [TEST_STARTER_ON_ENTER_PUSH_P1.id],
    });
    const replacement = makeUnit({
      uid: 'ally_earth_r25_3_c2',
      element: 'earth',
      row: 'back',
      hp: 200,
      maxHp: 200,
      shield: 0,
      atk: 30,
      def: 8,
      skillIds: [TEST_ALLY_ON_ENTER_EARTH_PIERCE_DEBUFF.id],
    });

    const { state, moveDir } = stageFloor5BossEntry({
      seed: 92532,
      partyMembers: [starter, replacement],
      content,
    });

    const entered = step(state, { type: 'move', dir: moveDir }, content);
    expect(entered.phase).toBe('battle');
    expect(entered.battle).not.toBeNull();
    expect(entered.party.activeIndex).toBe(1);
    expect(entered.party.members[0]?.hp).toBe(0);
    expect(entered.party.members[1]?.hp).toBeGreaterThan(0);
    expect(entered.battle?.bossState?.phase).toBe(2);

    const boss = entered.battle!.enemies.find(
      (enemy) => enemy.uid === entered.battle!.bossState!.bossUid,
    );
    const partner = entered.battle!.enemies.find((enemy) => enemy.speciesId === 'corrode_abyss');
    const summonedAdd = entered.battle!.enemies.find((enemy) => enemy.speciesId === 'corrode_moss');
    expect(boss).toBeDefined();
    expect(partner).toBeDefined();
    expect(summonedAdd).toBeDefined();
    expect(entered.battle!.enemies).toHaveLength(3);

    const bossOnEnterIdx = entered.lastEvents.findIndex(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === boss!.uid &&
        ev.skillId === TEST_BOSS_ON_ENTER_LETHAL.id,
    );
    const phaseChangedIdx = entered.lastEvents.findIndex(
      (ev) => ev.type === 'boss_phase_changed' && ev.fromPhase === 1 && ev.toPhase === 2,
    );
    const summonIdx = entered.lastEvents.findIndex(
      (ev) => ev.type === 'boss_summoned' && ev.speciesId === 'corrode_moss',
    );
    const activeSwitchedIdx = entered.lastEvents.findIndex(
      (ev) => ev.type === 'active_switched' && ev.fromIndex === 0 && ev.toIndex === 1,
    );
    const replacementAttackIdx = entered.lastEvents.findIndex(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === replacement.uid &&
        ev.targetUid === boss!.uid,
    );
    const partnerOnEnterIdx = entered.lastEvents.findIndex(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === partner!.uid &&
        ev.skillId === TEST_PARTNER_ON_ENTER_TAP.id,
    );

    // Boss on_enter KOs starter -> P1->P2 + summon -> switch 0->1 -> replacement on_enter -> original partner on_enter.
    expect(bossOnEnterIdx).toBeGreaterThan(-1);
    expect(phaseChangedIdx).toBeGreaterThan(bossOnEnterIdx);
    expect(summonIdx).toBeGreaterThan(phaseChangedIdx);
    expect(activeSwitchedIdx).toBeGreaterThan(summonIdx);
    expect(replacementAttackIdx).toBeGreaterThan(activeSwitchedIdx);
    expect(partnerOnEnterIdx).toBeGreaterThan(replacementAttackIdx);

    const replacementAttack = entered.lastEvents[replacementAttackIdx];
    expect(replacementAttack?.type).toBe('attack_resolved');
    if (replacementAttack?.type === 'attack_resolved') {
      const expectedDmg = computeIntegerSkillDamage({
        attackerAtk: replacement.atk,
        skillPower: 20,
        basePower: 20,
        attackElement: 'earth',
        defenderDef: 15, // P1 def 5 + P2 defDelta 10
        defenderElement: 'water',
        defenderRow: 'front',
      });
      expect(expectedDmg.relation).toBe('advantage');
      expect(replacementAttack.relation).toBe('advantage');
      expect(replacementAttack.damage).toBe(expectedDmg.totalDamage);
      expect(boss!.hp).toBe(140 - expectedDmg.totalDamage);
    }

    // Newly summoned P2 corrode_moss must NOT spuriously trigger on_enter during initial enemy loop.
    expect(
      entered.lastEvents.some(
        (ev) =>
          ev.type === 'attack_resolved' &&
          ev.actorUid === summonedAdd!.uid &&
          ev.skillId === TEST_SUMMON_FORBIDDEN_ON_ENTER.id,
      ),
    ).toBe(false);

    expect(boss!.element).toBe('water');
    expect(getStatusStacks(boss!, STATUS_CORRODE)).toBe(0);
    expect(getStatusStacks(boss!, STATUS_VULNERABLE)).toBe(3);
    expect(getStatusStacks(boss!, STATUS_ECHO)).toBe(2);
  });

  it('Case 2B ([R32-3] parity): sole living starter pushes P1 boss to threshold and is KOed by boss on_enter -> immediate gameover with NO boss_phase_changed, NO boss_summoned, and NO codex pollution', () => {
    const content = buildTestContent({
      bossSkillIds: [TEST_BOSS_ON_ENTER_LETHAL.id],
      encounterSlots: [{ speciesId: 'corrode_fume', row: 'front', levelScaleBp: 10000, extraShield: 0 }],
    });

    const soleStarter = makeUnit({
      uid: 'ally_sole_r25_3_c2b',
      element: 'water',
      row: 'front',
      hp: 10,
      maxHp: 100,
      shield: 0,
      atk: 80,
      def: 5,
      skillIds: [TEST_STARTER_ON_ENTER_PUSH_P1.id],
    });

    const { state, moveDir } = stageFloor5BossEntry({
      seed: 92535,
      partyMembers: [soleStarter],
      content,
    });
    const cleanedCodexEntries = { ...state.codex.entries };
    delete cleanedCodexEntries['corrode_moss'];
    const preBattle: RunState = {
      ...state,
      codex: {
        ...state.codex,
        entries: cleanedCodexEntries,
      },
    };

    const entered = step(preBattle, { type: 'move', dir: moveDir }, content);
    expect(entered.phase).toBe('gameover');
    expect(entered.battle).toBeNull();
    expect(entered.party.members[0]?.hp).toBe(0);
    expect(entered.lastEvents.some((ev) => ev.type === 'boss_phase_changed')).toBe(false);
    expect(entered.lastEvents.some((ev) => ev.type === 'boss_summoned')).toBe(false);
    expect(entered.codex.entries['corrode_moss']).toBeUndefined();
  });

  it('Case 3: chained double-promotion on f5_abyss_fume (P1->P2 after starter KO, P2->P3 after 2nd ally KO by summoned add on_hit -> 3rd metal ally enters into P3 wood with bossHpFloor cleared)', () => {
    const content = buildTestContent({
      bossSkillIds: [TEST_BOSS_ON_HIT_LETHAL_COUNTER.id],
      summonMossOverride: {
        baseStats: { maxHp: 400, atk: 40, def: 5, spd: 10 },
        startingShield: 0,
        skillIds: [TEST_ADD_ON_HIT_LETHAL_COUNTER.id],
      },
      encounterSlots: [{ speciesId: 'corrode_fume', row: 'front', levelScaleBp: 10000, extraShield: 0 }],
    });

    const ally0 = makeUnit({
      uid: 'ally0_water_r25_3_c3',
      element: 'water',
      row: 'front',
      hp: 10,
      maxHp: 100,
      shield: 0,
      atk: 80,
      def: 5,
      skillIds: [TEST_STARTER_ON_ENTER_PUSH_P1.id],
    });
    const ally1 = makeUnit({
      uid: 'ally1_earth_r25_3_c3',
      element: 'earth',
      row: 'back',
      hp: 10,
      maxHp: 100,
      shield: 0,
      atk: 80,
      def: 5,
      skillIds: [TEST_ALLY2_ON_ENTER_EARTH_AOE_PUSH_P2.id],
    });
    const ally2 = makeUnit({
      uid: 'ally2_metal_r25_3_c3',
      element: 'metal',
      row: 'back',
      hp: 200,
      maxHp: 200,
      shield: 0,
      atk: 40,
      def: 8,
      skillIds: [TEST_ALLY3_ON_ENTER_METAL_PIERCE_DEBUFF.id],
    });

    const { state, moveDir } = stageFloor5BossEntry({
      seed: 92533,
      partyMembers: [ally0, ally1, ally2],
      content,
    });

    const entered = step(state, { type: 'move', dir: moveDir }, content);
    expect(entered.phase).toBe('battle');
    expect(entered.battle).not.toBeNull();
    expect(entered.party.activeIndex).toBe(2);
    expect(entered.party.members[0]?.hp).toBe(0);
    expect(entered.party.members[1]?.hp).toBe(0);
    expect(entered.party.members[2]?.hp).toBe(200);
    expect(entered.battle?.bossState?.phase).toBe(3);

    const boss = entered.battle!.enemies.find(
      (enemy) => enemy.uid === entered.battle!.bossState!.bossUid,
    );
    expect(boss).toBeDefined();

    // Verify full interleaved transition & promotion timeline:
    // ally0 hit -> P1->P2 -> switch 0->1 -> ally1 hit -> P2->P3 -> switch 1->2 -> ally2 hit
    const ally0HitIdx = entered.lastEvents.findIndex(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === ally0.uid && ev.targetUid === boss!.uid,
    );
    const p1ToP2Idx = entered.lastEvents.findIndex(
      (ev) => ev.type === 'boss_phase_changed' && ev.fromPhase === 1 && ev.toPhase === 2,
    );
    const switch0To1Idx = entered.lastEvents.findIndex(
      (ev) => ev.type === 'active_switched' && ev.fromIndex === 0 && ev.toIndex === 1,
    );
    const ally1HitIdx = entered.lastEvents.findIndex(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === ally1.uid && ev.targetUid === boss!.uid,
    );
    const p2ToP3Idx = entered.lastEvents.findIndex(
      (ev) => ev.type === 'boss_phase_changed' && ev.fromPhase === 2 && ev.toPhase === 3,
    );
    const switch1To2Idx = entered.lastEvents.findIndex(
      (ev) => ev.type === 'active_switched' && ev.fromIndex === 1 && ev.toIndex === 2,
    );
    const ally2HitIdx = entered.lastEvents.findIndex(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === ally2.uid && ev.targetUid === boss!.uid,
    );

    expect(ally0HitIdx).toBeGreaterThan(-1);
    expect(p1ToP2Idx).toBeGreaterThan(ally0HitIdx);
    expect(switch0To1Idx).toBeGreaterThan(p1ToP2Idx);
    expect(ally1HitIdx).toBeGreaterThan(switch0To1Idx);
    expect(p2ToP3Idx).toBeGreaterThan(ally1HitIdx);
    expect(switch1To2Idx).toBeGreaterThan(p2ToP3Idx);
    expect(ally2HitIdx).toBeGreaterThan(switch1To2Idx);

    // ally1 hit P2 water boss with earth advantage and clamped at P2 threshold 90 (140 -> 90 = 50 damage).
    const ally1Hit = entered.lastEvents[ally1HitIdx];
    expect(ally1Hit?.type).toBe('attack_resolved');
    if (ally1Hit?.type === 'attack_resolved') {
      expect(ally1Hit.relation).toBe('advantage');
      expect(ally1Hit.damage).toBe(50);
    }

    // ally2 hit P3 wood boss with metal advantage and bossHpFloor cleared -> hp drops strictly below 90!
    const ally2Hit = entered.lastEvents[ally2HitIdx];
    expect(ally2Hit?.type).toBe('attack_resolved');
    if (ally2Hit?.type === 'attack_resolved') {
      const expectedAlly2Dmg = computeIntegerSkillDamage({
        attackerAtk: ally2.atk,
        skillPower: 25,
        basePower: 25,
        attackElement: 'metal',
        defenderDef: 33, // P1 def 5 + P2 +10 + P3 +18
        defenderElement: 'wood',
        defenderRow: 'front',
      });
      expect(expectedAlly2Dmg.relation).toBe('advantage');
      expect(ally2Hit.relation).toBe('advantage');
      expect(ally2Hit.damage).toBe(expectedAlly2Dmg.totalDamage);
      expect(ally2Hit.damage).toBeGreaterThan(0);
      expect(boss!.hp).toBe(90 - expectedAlly2Dmg.totalDamage);
      expect(boss!.hp).toBeLessThan(90);
    }

    // Boss ended in P3 wood, P2 corrode was cleansed, ally2's vulnerable survived P3 cleanseDebuffs.
    expect(boss!.element).toBe('wood');
    expect(boss!.def).toBe(33);
    expect(getStatusStacks(boss!, STATUS_CORRODE)).toBe(0);
    expect(getStatusStacks(boss!, STATUS_VULNERABLE)).toBe(2);
  });

  it('Case 4: non-threshold boss entry preserves zero extra RNG draws and produces deterministic stateHash across repeated step() calls', () => {
    const content = buildTestContent({
      bossSkillIds: [TEST_PARTNER_ON_ENTER_TAP.id],
      encounterSlots: [{ speciesId: 'corrode_fume', row: 'front', levelScaleBp: 10000, extraShield: 0 }],
    });

    const lightStarter = makeUnit({
      uid: 'ally_light_r25_3_c4',
      element: 'wood',
      row: 'front',
      hp: 250,
      maxHp: 250,
      shield: 0,
      atk: 20,
      def: 8,
      skillIds: [TEST_STARTER_ON_ENTER_LIGHT_TAP.id],
    });
    const passiveFreeStarter = makeUnit({
      uid: 'ally_idle_r25_3_c4',
      element: 'wood',
      row: 'front',
      hp: 250,
      maxHp: 250,
      shield: 0,
      atk: 20,
      def: 8,
      skillIds: [TEST_IDLE_ACTIVE.id],
    });

    const stagedA = stageFloor5BossEntry({
      seed: 92534,
      partyMembers: [lightStarter],
      content,
    });
    const stagedB = stageFloor5BossEntry({
      seed: 92534,
      partyMembers: [lightStarter],
      content,
    });
    const stagedBaseline = stageFloor5BossEntry({
      seed: 92534,
      partyMembers: [passiveFreeStarter],
      content,
    });

    const enteredA = step(stagedA.state, { type: 'move', dir: stagedA.moveDir }, content);
    const enteredB = step(stagedB.state, { type: 'move', dir: stagedB.moveDir }, content);
    const enteredBaseline = step(
      stagedBaseline.state,
      { type: 'move', dir: stagedBaseline.moveDir },
      content,
    );

    expect(enteredA.phase).toBe('battle');
    expect(enteredA.battle?.bossState?.phase).toBe(1);
    expect(enteredA.lastEvents.some((ev) => ev.type === 'boss_phase_changed')).toBe(false);
    expect(enteredA.lastEvents.some((ev) => ev.type === 'boss_element_shifted')).toBe(false);
    expect(enteredA.lastEvents.some((ev) => ev.type === 'boss_summoned')).toBe(false);

    const bossA = enteredA.battle!.enemies.find(
      (enemy) => enemy.uid === enteredA.battle!.bossState!.bossUid,
    );
    expect(bossA).toBeDefined();
    expect(bossA!.element).toBe('fire');
    expect(bossA!.hp).toBeGreaterThan(140);
    expect(bossA!.hp).toBeLessThan(200);

    // Zero extra RNG draws when boss phase threshold is not crossed.
    expect(enteredA.rngState).toEqual(enteredBaseline.rngState);

    // Deterministic replay across repeated step() calls.
    expect(stateHash(enteredA)).toBe(stateHash(enteredB));
    expect(enteredA.lastEvents).toEqual(enteredB.lastEvents);
  });
});
