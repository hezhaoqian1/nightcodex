import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { buildEnemyIntents } from '../src/sim/battle/combat';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type RunState,
  type SkillDef,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD|RNG|DPS|EOT)\b/;

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label}: forbidden term`).toBeNull();
  expect(text, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label}: leaked undefined`).not.toContain('undefined');
  expect(text, `${label}: leaked NaN`).not.toContain('NaN');
  expect(text, `${label}: leaked Infinity`).not.toContain('Infinity');
  expect(text, `${label}: leaked __proto__`).not.toContain('__proto__');
  expect(text, `${label}: leaked constructor`).not.toContain('constructor');
  expect(text, `${label}: leaked prototype`).not.toContain('prototype');
  expect(text, `${label}: leaked toString`).not.toContain('toString');
  expect(text, `${label}: leaked valueOf`).not.toContain('valueOf');
  expect(text, `${label}: leaked star`).not.toContain('★');
}

function enterFirstBattle(
  seed = 14601,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'corrode_moss' },
    { speciesId: 'ember_shrine' },
    { speciesId: 'ember_candle' },
  ],
  content: ContentPack = CONTENT_PACK,
): RunState {
  const state = createRun(seed, {
    starterParty,
    maxFloors: 5,
    content,
  });
  const d = state.dungeon;
  const enc = d.encounters.find((e) => !e.resolved);
  if (!enc) {
    throw new Error('Expected at least one unresolved encounter');
  }
  const dirs = [
    { dir: 'right' as const, dx: 1, dy: 0 },
    { dir: 'left' as const, dx: -1, dy: 0 },
    { dir: 'down' as const, dx: 0, dy: 1 },
    { dir: 'up' as const, dx: 0, dy: -1 },
  ];
  for (const stepDir of dirs) {
    const ax = enc.pos.x - stepDir.dx;
    const ay = enc.pos.y - stepDir.dy;
    if (
      ax >= 0 &&
      ay >= 0 &&
      ax < d.width &&
      ay < d.height &&
      d.tiles[ay * d.width + ax] !== 'wall'
    ) {
      const positioned: RunState = {
        ...state,
        dungeon: { ...d, playerPos: { x: ax, y: ay } },
      };
      const next = step(positioned, { type: 'move', dir: stepDir.dir }, content);
      if (next.phase === 'battle') {
        return next;
      }
    }
  }
  throw new Error('Failed to enter battle');
}

function withLiveIntents(state: RunState, content: ContentPack): RunState {
  const battle = state.battle;
  if (!battle) {
    return state;
  }
  const active = state.party.members[state.party.activeIndex];
  const livingCount = state.party.members.filter((m) => m.hp > 0).length;
  return {
    ...state,
    battle: {
      ...battle,
      enemyIntents: buildEnemyIntents(
        battle.enemies,
        active,
        battle.turn,
        content,
        battle.skillCooldowns,
        livingCount,
        state.party.members,
        0,
        battle.bossState,
      ),
    },
  };
}

function makeForcedSwitchState(battleState: RunState): RunState {
  return {
    ...battleState,
    party: {
      ...battleState.party,
      activeIndex: 0,
      members: battleState.party.members.map((m, idx) =>
        idx === 0 ? { ...m, hp: 0 } : m,
      ),
    },
  };
}

function getStatusStacks(unit: CreatureInstance | undefined, statusId: string): number {
  if (!unit) return 0;
  if (statusId === 'weakness') return unit.weakness;
  return unit.statuses
    .filter((st) => st.id === statusId)
    .reduce((sum, st) => sum + st.stacks, 0);
}

const LIGHT_HIT_SKILL: SkillDef = {
  id: 'test_r146_light_hit',
  name: '轻击',
  description: '稳定低伤单体击打',
  element: 'earth',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'damage',
  power: 10,
  basePower: 10,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 10 }],
};

const PIERCE_LIGHT_HIT_SKILL: SkillDef = {
  id: 'test_r146_pierce_light_hit',
  name: '透甲轻刺',
  description: '穿盾低伤单体击打',
  element: 'earth',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'damage',
  power: 10,
  basePower: 10,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 10, pierceShield: true }],
};

const CALM_GUARD_SKILL: SkillDef = {
  id: 'test_r146_calm_guard',
  name: '静守',
  description: '仅自护不攻',
  element: 'earth',
  trigger: 'active',
  target: 'self',
  effect: 'shield',
  power: 4,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'shield', power: 4 }],
};

const HEAVY_LETHAL_SKILL: SkillDef = {
  id: 'test_r146_heavy_lethal',
  name: '沉锤绝击',
  description: '高伤致死单体击打',
  element: 'earth',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'damage',
  power: 140,
  basePower: 140,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 140 }],
};

const LIGHT_AOE_SKILL: SkillDef = {
  id: 'test_r146_light_aoe',
  name: '微尘横扫',
  description: '低伤全阵打击',
  element: 'earth',
  trigger: 'active',
  target: 'enemy_all',
  effect: 'damage',
  power: 10,
  basePower: 10,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 10 }],
};

function makeTestPack(extraSkills: readonly SkillDef[] = []): ContentPack {
  return {
    ...CONTENT_PACK,
    skills: [
      ...CONTENT_PACK.skills,
      LIGHT_HIT_SKILL,
      PIERCE_LIGHT_HIT_SKILL,
      CALM_GUARD_SKILL,
      HEAVY_LETHAL_SKILL,
      LIGHT_AOE_SKILL,
      ...extraSkills,
    ],
  };
}

function buildSwitchHitBattleState(opts: {
  readonly seed?: number;
  readonly activeSpeciesId?: string;
  readonly benchSpeciesId: string;
  readonly thirdSpeciesId?: string;
  readonly pack?: ContentPack;
  readonly enemySkillId?: string;
  readonly enemyAtk?: number;
  readonly enemySpd?: number;
  readonly enemyHostility?: number;
  readonly benchHp?: number;
  readonly benchMaxHp?: number;
  readonly benchShield?: number;
  readonly benchCharge?: number;
}): { readonly state: RunState; readonly pack: ContentPack } {
  const pack = opts.pack ?? makeTestPack();
  const base = enterFirstBattle(
    opts.seed ?? 14601,
    [
      { speciesId: opts.activeSpeciesId ?? 'corrode_moss' },
      { speciesId: opts.benchSpeciesId },
      { speciesId: opts.thirdSpeciesId ?? 'ember_candle' },
    ],
    pack,
  );
  const templateEnemy = base.battle!.enemies[0]!;
  const enemySkillId = opts.enemySkillId ?? LIGHT_HIT_SKILL.id;
  const foe: CreatureInstance = {
    ...templateEnemy,
    uid: `r146_foe_${opts.benchSpeciesId}`,
    row: 'front',
    hp: 200,
    maxHp: 200,
    atk: opts.enemyAtk ?? 20,
    def: 10,
    spd: opts.enemySpd ?? 1,
    shield: 0,
    weakness: 0,
    hostility: opts.enemyHostility ?? 30,
    statuses: [],
    skillIds: [enemySkillId],
  };
  const rawState: RunState = {
    ...base,
    party: {
      ...base.party,
      activeIndex: 0,
      members: [
        {
          ...base.party.members[0]!,
          spd: 30,
          hp: 120,
          maxHp: 120,
          def: 10,
          shield: 0,
          charge: 0,
          statuses: [],
        },
        {
          ...base.party.members[1]!,
          hp: opts.benchHp ?? 100,
          maxHp: opts.benchMaxHp ?? 140,
          def: 10,
          shield: opts.benchShield ?? 0,
          charge: opts.benchCharge ?? 0,
          weakness: 0,
          statuses: [],
        },
        {
          ...base.party.members[2]!,
          hp: 120,
          maxHp: 120,
          def: 10,
          shield: 0,
          charge: 0,
          statuses: [],
        },
      ],
    },
    battle: {
      ...base.battle!,
      enemies: [foe],
      enemyIntents: [],
    },
  };
  return { state: withLiveIntents(rawState, pack), pack };
}

describe('Wave R146-UX — Switch Forecast Bench on_hit Counter-Passive Clarity', () => {
  describe('(a) All 6 real CONTENT_PACK on_hit passives & 12 species with real step() parity', () => {
    const ALL_REAL_ON_HIT_CASES: ReadonlyArray<{
      readonly skillId: string;
      readonly skillName: string;
      readonly speciesIds: readonly string[];
      readonly expectedSummary: string;
      readonly verifyRealStep: (before: RunState, after: RunState) => void;
    }> = [
      {
        skillId: 'ember_flare',
        skillName: '灰龛返照',
        speciesIds: ['ember_shrine', 'ember_clay'],
        expectedSummary: '受击「灰龛返照」(+1烬)',
        verifyRealStep: (_before, after) => {
          expect(getStatusStacks(after.party.members[1]!, 'ember')).toBe(1);
        },
      },
      {
        skillId: 'uni_rubble_ward',
        skillName: '颓垣返盾',
        speciesIds: ['corrode_salt', 'echo_ocarina', 'corrode_soot', 'ember_hearth'],
        expectedSummary: '受击「颓垣返盾」(获盾/+1虚弱)',
        verifyRealStep: (before, after) => {
          expect(after.party.members[1]!.shield).toBe(before.party.members[1]!.shield + 7);
          expect(getStatusStacks(after.battle!.enemies[0]!, 'weakness')).toBe(1);
        },
      },
      {
        skillId: 'uni_tide_calm',
        skillName: '潮息返韵',
        speciesIds: ['echo_tide', 'echo_clepsydra', 'echo_vessel'],
        expectedSummary: '受击「潮息返韵」(回血/+1鸣/降敌意8)',
        verifyRealStep: (_before, after) => {
          expect(
            after.lastEvents.some(
              (ev) => ev.type === 'heal_resolved' && ev.amount === 6,
            ),
          ).toBe(true);
          expect(getStatusStacks(after.battle!.enemies[0]!, 'echo')).toBe(1);
          expect(after.battle!.enemies[0]!.hostility).toBe(22); // 30 - 8
        },
      },
      {
        skillId: 'corrode_lime',
        skillName: '冢灰反蚀',
        speciesIds: ['corrode_loam'],
        expectedSummary: '受击「冢灰反蚀」(+1蚀/+2易伤)',
        verifyRealStep: (_before, after) => {
          // +1 corrode applied on_hit ticks at enemy EOT (3 dmg, 1->0); +2 vulnerable decays 2->1 at enemy EOT
          expect(
            after.lastEvents.some(
              (ev) => ev.type === 'status_damage' && ev.statusId === 'corrode',
            ),
          ).toBe(true);
          expect(getStatusStacks(after.battle!.enemies[0]!, 'vulnerable')).toBe(1);
        },
      },
      {
        skillId: 'seal_glare',
        skillName: '鉴影反印',
        speciesIds: ['seal_mirror'],
        expectedSummary: '受击「鉴影反印」(+1充能/+2印)',
        verifyRealStep: (before, after) => {
          expect(after.party.members[1]!.charge).toBe(before.party.members[1]!.charge + 1);
          expect(getStatusStacks(after.battle!.enemies[0]!, 'seal')).toBe(2);
        },
      },
      {
        skillId: 'seal_arch_seal',
        skillName: '双阙合印',
        speciesIds: ['seal_gate'],
        expectedSummary: '受击「双阙合印」(获盾/+1充能/+1印/降敌意6)',
        verifyRealStep: (before, after) => {
          expect(after.party.members[1]!.shield).toBe(before.party.members[1]!.shield + 3);
          expect(after.party.members[1]!.charge).toBe(before.party.members[1]!.charge + 1);
          expect(getStatusStacks(after.battle!.enemies[0]!, 'seal')).toBe(1);
          expect(after.battle!.enemies[0]!.hostility).toBe(24); // 30 - 6
        },
      },
    ];

    it('covers every on_hit skill and every on_hit-owning species in CONTENT_PACK', () => {
      const packSkillIds = CONTENT_PACK.skills
        .filter((sk) => sk.trigger === 'on_hit')
        .map((sk) => sk.id)
        .sort();
      const testedSkillIds = ALL_REAL_ON_HIT_CASES.map((c) => c.skillId).sort();
      expect(testedSkillIds).toEqual(packSkillIds);

      const onHitSet = new Set(packSkillIds);
      const packSpeciesIds = CONTENT_PACK.species
        .filter((sp) => sp.skillIds.some((sid) => onHitSet.has(sid)))
        .map((sp) => sp.id)
        .sort();
      const testedSpeciesIds = ALL_REAL_ON_HIT_CASES.flatMap((c) => c.speciesIds).sort();
      expect(testedSpeciesIds).toEqual(packSpeciesIds);
      expect(testedSpeciesIds.length).toBe(12);
    });

    for (const tc of ALL_REAL_ON_HIT_CASES) {
      for (const speciesId of tc.speciesIds) {
        it(`surfaces exact ${tc.expectedSummary} for ${speciesId} (${tc.skillId}) with real step() parity and omits on forced switch`, () => {
          const { state, pack } = buildSwitchHitBattleState({
            benchSpeciesId: speciesId,
          });

          // 1. Voluntary switch forecast
          const vm = projectRunStateToViewModel(state, { content: pack });
          const forecast = vm.party[1]?.switchForecast;
          expect(forecast).toBeDefined();
          expect(forecast!.isForcedSwitch).toBe(false);
          expect(forecast!.lethalRisk).toBe(false);
          expect(forecast!.estimatedNetDamage).toBeGreaterThan(0);
          expect(forecast!.tooltip).toContain(` · ${tc.expectedSummary} · 招式：`);
          assertCleanPlayerCopy(forecast!.tooltip, `normal:${speciesId}:${tc.skillId}`);

          // 2. Real step() parity
          const after = step(state, { type: 'switch_active', memberIndex: 1 }, pack);
          expect(after.phase).toBe('battle');
          expect(after.party.activeIndex).toBe(1);
          tc.verifyRealStep(state, after);

          // 3. Forced switch MUST omit 受击「...」
          const forcedVm = projectRunStateToViewModel(makeForcedSwitchState(state), {
            content: pack,
          });
          const forcedForecast = forcedVm.party[1]?.switchForecast;
          expect(forcedForecast).toBeDefined();
          expect(forcedForecast!.isForcedSwitch).toBe(true);
          expect(forcedForecast!.tooltip).not.toContain('受击「');
          assertCleanPlayerCopy(forcedForecast!.tooltip, `forced:${speciesId}:${tc.skillId}`);
        });
      }
    }
  });

  describe('(b) Non-trigger suppression & survival parity against real step()', () => {
    it('suppresses 受击 when shield absorbs all damage (0 net damage), but shows 受击 when piercing damage penetrates shield', () => {
      const { state: baseState, pack } = buildSwitchHitBattleState({
        benchSpeciesId: 'seal_gate',
        benchShield: 100,
      });

      // Shield fully absorbs non-piercing hit -> 0 net damage -> NO 受击
      const shieldedVm = projectRunStateToViewModel(baseState, { content: pack });
      expect(shieldedVm.party[1]?.switchForecast?.estimatedNetDamage).toBe(0);
      expect(shieldedVm.party[1]?.switchForecast?.tooltip ?? '').not.toContain('受击「');
      const afterShielded = step(baseState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(afterShielded.party.members[1]!.charge).toBe(0);
      expect(getStatusStacks(afterShielded.battle!.enemies[0]!, 'seal')).toBe(0);

      // Piercing hit penetrates shield (net damage > 0) -> DOES trigger 受击
      const pierceState = withLiveIntents(
        {
          ...baseState,
          battle: {
            ...baseState.battle!,
            enemies: [
              {
                ...baseState.battle!.enemies[0]!,
                skillIds: [PIERCE_LIGHT_HIT_SKILL.id],
              },
            ],
            enemyIntents: [],
          },
        },
        pack,
      );
      const pierceVm = projectRunStateToViewModel(pierceState, { content: pack });
      expect(pierceVm.party[1]?.switchForecast?.estimatedNetDamage).toBeGreaterThan(0);
      expect(pierceVm.party[1]?.switchForecast?.tooltip ?? '').toContain(
        '受击「双阙合印」(获盾/+1充能/+1印/降敌意6)',
      );
      const afterPierce = step(pierceState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(afterPierce.party.members[1]!.charge).toBe(1);
      expect(getStatusStacks(afterPierce.battle!.enemies[0]!, 'seal')).toBe(1);
    });

    it('suppresses 受击 when enemy casts non-damaging skill, or only corrode/pending_echo damages bench', () => {
      const { state: calmState, pack } = buildSwitchHitBattleState({
        benchSpeciesId: 'ember_shrine',
        enemySkillId: CALM_GUARD_SKILL.id,
      });

      // 1. Enemy casts shield (0 damage) -> NO 受击
      const calmVm = projectRunStateToViewModel(calmState, { content: pack });
      expect(calmVm.party[1]?.switchForecast?.tooltip ?? '').not.toContain('受击「');
      const afterCalm = step(calmState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(getStatusStacks(afterCalm.party.members[1]!, 'ember')).toBe(0);

      // 2. Bench takes EOT corrode + enemy pending_echo ONLY (no direct attack) -> NO 受击
      const eotOnlyState = withLiveIntents(
        {
          ...calmState,
          party: {
            ...calmState.party,
            members: [
              calmState.party.members[0]!,
              {
                ...calmState.party.members[1]!,
                statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
              },
              calmState.party.members[2]!,
            ],
          },
          battle: {
            ...calmState.battle!,
            enemies: [
              {
                ...calmState.battle!.enemies[0]!,
                statuses: [{ id: 'pending_echo', stacks: 12, duration: 1 }],
              },
            ],
            enemyIntents: [],
          },
        },
        pack,
      );
      const eotVm = projectRunStateToViewModel(eotOnlyState, { content: pack });
      expect(eotVm.party[1]?.switchForecast?.estimatedNetDamage).toBeGreaterThan(0);
      expect(eotVm.party[1]?.switchForecast?.tooltip ?? '').not.toContain('受击「');
      const afterEot = step(eotOnlyState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(getStatusStacks(afterEot.party.members[1]!, 'ember')).toBe(0);
    });

    it('suppresses 受击 on lethalRisk (1-shot, 2nd-enemy KO after mid-turn on_hit, or EOT corrode KO), but shows 受击 when on_hit shield/heal saves bench', () => {
      // 1. Lethal 1-shot -> NO 受击
      const { state: oneShotState, pack } = buildSwitchHitBattleState({
        benchSpeciesId: 'corrode_salt',
        benchHp: 10,
        enemySkillId: HEAVY_LETHAL_SKILL.id,
        enemyAtk: 45,
      });
      const oneShotVm = projectRunStateToViewModel(oneShotState, { content: pack });
      expect(oneShotVm.party[1]?.switchForecast?.lethalRisk).toBe(true);
      expect(oneShotVm.party[1]?.switchForecast?.tooltip ?? '').not.toContain('受击「');

      // 2. Survives foe #1 (triggers uni_rubble_ward), then dies to foe #2 -> lethalRisk=true -> NO 受击
      const foe1 = oneShotState.battle!.enemies[0]!;
      const twoFoeLethalState = withLiveIntents(
        {
          ...oneShotState,
          party: {
            ...oneShotState.party,
            members: [
              oneShotState.party.members[0]!,
              { ...oneShotState.party.members[1]!, hp: 35, maxHp: 140, shield: 0 },
              oneShotState.party.members[2]!,
            ],
          },
          battle: {
            ...oneShotState.battle!,
            enemies: [
              { ...foe1, uid: 'r146_f1', spd: 5, atk: 15, skillIds: [LIGHT_HIT_SKILL.id] },
              { ...foe1, uid: 'r146_f2', row: 'back', spd: 2, atk: 50, skillIds: [HEAVY_LETHAL_SKILL.id] },
            ],
            enemyIntents: [],
          },
        },
        pack,
      );
      const twoFoeVm = projectRunStateToViewModel(twoFoeLethalState, { content: pack });
      expect(twoFoeVm.party[1]?.switchForecast?.lethalRisk).toBe(true);
      expect(twoFoeVm.party[1]?.switchForecast?.tooltip ?? '').not.toContain('受击「');

      // 3. Survives foe #1 (triggers ember_flare), then dies to EOT corrode -> lethalRisk=true -> NO 受击
      const { state: corrodeDieBase } = buildSwitchHitBattleState({
        benchSpeciesId: 'ember_shrine',
        benchHp: 16,
        enemyAtk: 14,
        pack,
      });
      const corrodeDieState = withLiveIntents(
        {
          ...corrodeDieBase,
          party: {
            ...corrodeDieBase.party,
            members: [
              corrodeDieBase.party.members[0]!,
              {
                ...corrodeDieBase.party.members[1]!,
                statuses: [{ id: 'corrode', stacks: 5, duration: 2 }], // dot = 11
              },
              corrodeDieBase.party.members[2]!,
            ],
          },
        },
        pack,
      );
      const afterCorrodeDie = step(corrodeDieState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(afterCorrodeDie.party.members[1]!.hp).toBe(0);
      const corrodeDieVm = projectRunStateToViewModel(corrodeDieState, { content: pack });
      expect(corrodeDieVm.party[1]?.switchForecast?.lethalRisk).toBe(true);
      expect(corrodeDieVm.party[1]?.switchForecast?.tooltip ?? '').not.toContain('受击「');

      // 4. Positive survival: foe #1 deals ~13 dmg, uni_rubble_ward (+7 shield) SAVES bench from foe #2!
      const savedByShieldState = withLiveIntents(
        {
          ...twoFoeLethalState,
          party: {
            ...twoFoeLethalState.party,
            members: [
              twoFoeLethalState.party.members[0]!,
              { ...twoFoeLethalState.party.members[1]!, hp: 20, maxHp: 140, shield: 0, def: 10 },
              twoFoeLethalState.party.members[2]!,
            ],
          },
          battle: {
            ...twoFoeLethalState.battle!,
            enemies: [
              { ...foe1, uid: 'r146_save_f1', spd: 5, atk: 20, skillIds: [LIGHT_HIT_SKILL.id] },
              { ...foe1, uid: 'r146_save_f2', row: 'back', spd: 2, atk: 20, skillIds: [LIGHT_HIT_SKILL.id] },
            ],
            enemyIntents: [],
          },
        },
        pack,
      );
      const afterSaved = step(savedByShieldState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(afterSaved.party.members[1]!.hp).toBeGreaterThan(0);
      const savedVm = projectRunStateToViewModel(savedByShieldState, { content: pack });
      expect(savedVm.party[1]?.switchForecast?.lethalRisk).toBe(false);
      expect(savedVm.party[1]?.switchForecast?.tooltip ?? '').toContain(
        '受击「颓垣返盾」(获盾/+1虚弱)',
      );
    });

    it('emits ZERO 受击「 for non-on_hit bench units', () => {
      const { state, pack } = buildSwitchHitBattleState({
        benchSpeciesId: 'ember_candle',
      });
      const vm = projectRunStateToViewModel(state, { content: pack });
      const tip = vm.party[1]?.switchForecast?.tooltip ?? '';
      expect(tip).not.toContain('受击「');
      expect(tip).toContain(' · 招式：');
      assertCleanPlayerCopy(tip, 'non-on-hit-bench');
    });

    it('respects charge_lock, oncePerBattle affix (affix_carved_vein), and same-turn oncePerBattle consumption matching step()', () => {
      // 1. charge_lock suppresses +1充能 on seal_glare & seal_arch_seal
      const { state: glareBase, pack } = buildSwitchHitBattleState({
        benchSpeciesId: 'seal_mirror',
      });
      const lockedGlareState = withLiveIntents(
        {
          ...glareBase,
          party: {
            ...glareBase.party,
            members: [
              glareBase.party.members[0]!,
              {
                ...glareBase.party.members[1]!,
                statuses: [{ id: 'charge_lock', stacks: 1, duration: 1 }],
              },
              glareBase.party.members[2]!,
            ],
          },
        },
        pack,
      );
      const afterLockedGlare = step(lockedGlareState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(afterLockedGlare.party.members[1]!.charge).toBe(0);
      expect(getStatusStacks(afterLockedGlare.battle!.enemies[0]!, 'seal')).toBe(2);
      const lockedGlareTip =
        projectRunStateToViewModel(lockedGlareState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(lockedGlareTip).toContain('受击「鉴影反印」(+2印)');
      expect(lockedGlareTip).not.toContain('+1充能');

      // 2. oncePerBattle affix_carved_vein (+1 seal once per battle): +3印 before consumption, +2印 after triggeredOnceKeys
      const affixState = withLiveIntents(
        {
          ...glareBase,
          party: {
            ...glareBase.party,
            members: [
              glareBase.party.members[0]!,
              { ...glareBase.party.members[1]!, affixes: ['affix_carved_vein'] },
              glareBase.party.members[2]!,
            ],
          },
          battle: { ...glareBase.battle!, triggeredOnceKeys: [] },
        },
        pack,
      );
      const afterAffix = step(affixState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(getStatusStacks(afterAffix.battle!.enemies[0]!, 'seal')).toBe(3);
      const consumedKeys = afterAffix.battle!.triggeredOnceKeys ?? [];
      expect(consumedKeys.length).toBeGreaterThan(0);

      const freshAffixTip =
        projectRunStateToViewModel(affixState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(freshAffixTip).toContain('受击「鉴影反印」(+1充能/+3印)');

      const consumedAffixState: RunState = {
        ...affixState,
        battle: { ...affixState.battle!, triggeredOnceKeys: consumedKeys },
      };
      const consumedAffixTip =
        projectRunStateToViewModel(consumedAffixState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(consumedAffixTip).toContain('受击「鉴影反印」(+1充能/+2印)');

      // 3. Same-turn consumption order: on_hit consumes affix_carved_vein (+2印) -> subsequent on_turn_end seal_rebound gets +1印 (not +2印)!
      const { state: archBase } = buildSwitchHitBattleState({
        benchSpeciesId: 'seal_gate',
        pack,
      });
      const chainOnceState = withLiveIntents(
        {
          ...archBase,
          party: {
            ...archBase.party,
            members: [
              archBase.party.members[0]!,
              {
                ...archBase.party.members[1]!,
                affixes: ['affix_carved_vein'],
                skillIds: ['seal_pillar_press', 'seal_arch_seal', 'seal_rebound'],
              },
              archBase.party.members[2]!,
            ],
          },
          battle: { ...archBase.battle!, triggeredOnceKeys: [] },
        },
        pack,
      );
      const afterChainOnce = step(chainOnceState, { type: 'switch_active', memberIndex: 1 }, pack);
      // seal_arch_seal (1+1=2) + seal_rebound (1) = 3 total seal
      expect(getStatusStacks(afterChainOnce.battle!.enemies[0]!, 'seal')).toBe(3);
      const chainOnceTip =
        projectRunStateToViewModel(chainOnceState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(chainOnceTip).toContain(
        '受击「双阙合印」(获盾/+1充能/+2印/降敌意6) · 回末「碑纹余震」(获盾/+1印)',
      );

      // 4. Clan status bonus relics: relic_seal_tablet (+2 seal) on seal_arch_seal (+1->+3印) & relic_corrode_censer (+1 corrode) on corrode_lime (+1->+2蚀)
      const relicSealState = withLiveIntents(
        {
          ...archBase,
          relics: [
            { id: 'relic_seal_tablet', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
            { id: 'relic_corrode_censer', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          ],
          battle: { ...archBase.battle!, triggeredOnceKeys: [] },
        },
        pack,
      );
      const afterRelicSeal = step(relicSealState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(getStatusStacks(afterRelicSeal.battle!.enemies[0]!, 'seal')).toBe(3);
      expect(
        projectRunStateToViewModel(relicSealState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '',
      ).toContain('受击「双阙合印」(获盾/+1充能/+3印/降敌意6)');

      const { state: limeBase } = buildSwitchHitBattleState({
        benchSpeciesId: 'corrode_loam',
        pack,
      });
      const relicCorrodeState = withLiveIntents(
        {
          ...limeBase,
          relics: [
            { id: 'relic_corrode_censer', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          ],
        },
        pack,
      );
      const afterRelicCorrode = step(relicCorrodeState, { type: 'switch_active', memberIndex: 1 }, pack);
      // +2 corrode ticks once at enemy EOT (2*3 = 6 dmg, decaying 2->1)
      expect(getStatusStacks(afterRelicCorrode.battle!.enemies[0]!, 'corrode')).toBe(1);
      expect(
        projectRunStateToViewModel(relicCorrodeState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '',
      ).toContain('受击「冢灰反蚀」(+2蚀/+2易伤)');
    });

    it('gates unaffordable charge/stacks/hp_pct costs, [null] effects, and 0-stack standalone detonate_status matching step()', () => {
      const chargeCostOnHit: SkillDef = {
        id: 'test_r146_charge_cost_on_hit',
        name: '蓄雷反震',
        description: '需2充能受击反震',
        element: 'metal',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'damage',
        power: 12,
        basePower: 12,
        cost: { type: 'charge', amount: 2 },
        effects: [{ kind: 'damage', power: 12 }],
      };
      const stackCostOnHit: SkillDef = {
        id: 'test_r146_stack_cost_on_hit',
        name: '引印反爆',
        description: '需攻方2印受击反爆',
        element: 'water',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'damage',
        power: 10,
        basePower: 10,
        cost: { type: 'stacks', amount: 2, statusId: 'seal', from: 'target' },
        effects: [
          {
            kind: 'detonate_status',
            statusId: 'seal',
            from: 'target',
            consumeAll: true,
            powerPerStack: 6,
            bonusEffect: 'weakness',
          },
        ],
      };
      const hpPctCostOnHit: SkillDef = {
        id: 'test_r146_hp_pct_on_hit',
        name: '燃血反护',
        description: '需高于半血方可受击反护',
        element: 'fire',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 9,
        cost: { type: 'hp_pct', amount: 5000 },
        effects: [{ kind: 'shield', power: 9 }],
      };
      const nullEffectsOnHit: SkillDef = {
        id: 'test_r146_null_effects_on_hit',
        name: '空效反击',
        description: '无效效果列表',
        element: 'earth',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [null as unknown as NonNullable<SkillDef['effects']>[number]],
      };
      const zeroDetonateOnHit: SkillDef = {
        id: 'test_r146_zero_detonate_on_hit',
        name: '空印反燃',
        description: '0印时不触发',
        element: 'water',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'damage',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [
          {
            kind: 'detonate_status',
            statusId: 'seal',
            from: 'target',
            consumeAll: true,
            powerPerStack: 6,
            bonusEffect: 'damage',
          },
        ],
      };
      const pack = makeTestPack([
        chargeCostOnHit,
        stackCostOnHit,
        hpPctCostOnHit,
        nullEffectsOnHit,
        zeroDetonateOnHit,
      ]);
      const { state: base } = buildSwitchHitBattleState({
        benchSpeciesId: 'ember_candle',
        pack,
      });

      // 1. Unaffordable charge(2) when charge=1 -> NO 受击
      const unmetChargeState = withLiveIntents(
        {
          ...base,
          party: {
            ...base.party,
            members: [
              base.party.members[0]!,
              { ...base.party.members[1]!, charge: 1, skillIds: ['ember_kindle', chargeCostOnHit.id] },
              base.party.members[2]!,
            ],
          },
        },
        pack,
      );
      expect(
        projectRunStateToViewModel(unmetChargeState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '',
      ).not.toContain('受击「');
      const afterUnmetCharge = step(unmetChargeState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(
        afterUnmetCharge.lastEvents.some(
          (ev) => ev.type === 'attack_resolved' && ev.skillId === chargeCostOnHit.id,
        ),
      ).toBe(false);

      // Met charge(2) -> shows 受击「蓄雷反震」(反击伤)
      const metChargeState: RunState = {
        ...unmetChargeState,
        party: {
          ...unmetChargeState.party,
          members: [
            unmetChargeState.party.members[0]!,
            { ...unmetChargeState.party.members[1]!, charge: 2 },
            unmetChargeState.party.members[2]!,
          ],
        },
      };
      expect(
        projectRunStateToViewModel(metChargeState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '',
      ).toContain('受击「蓄雷反震」(反击伤)');
      const afterMetCharge = step(metChargeState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(
        afterMetCharge.lastEvents.some(
          (ev) => ev.type === 'attack_resolved' && ev.skillId === chargeCostOnHit.id,
        ),
      ).toBe(true);

      // 2. Unaffordable stack cost (attacker has 0 seal) -> NO 受击; met (2 seal) -> shows 受击「引印反爆」(反击伤/虚弱)
      const unmetStackState = withLiveIntents(
        {
          ...base,
          party: {
            ...base.party,
            members: [
              base.party.members[0]!,
              { ...base.party.members[1]!, skillIds: ['ember_kindle', stackCostOnHit.id] },
              base.party.members[2]!,
            ],
          },
        },
        pack,
      );
      expect(
        projectRunStateToViewModel(unmetStackState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '',
      ).not.toContain('受击「');

      const metStackState = withLiveIntents(
        {
          ...unmetStackState,
          battle: {
            ...unmetStackState.battle!,
            enemies: [
              {
                ...unmetStackState.battle!.enemies[0]!,
                statuses: [{ id: 'seal', stacks: 2, duration: -1 }],
              },
            ],
          },
        },
        pack,
      );
      expect(
        projectRunStateToViewModel(metStackState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '',
      ).toContain('受击「引印反爆」(反击伤/虚弱)');

      // 3. Post-hit hp_pct cost check (50% of 100 = 50; starting at 55 -> drops below 50 after hit -> unaffordable; starting at 90 -> affordable!)
      const unmetHpPctState = withLiveIntents(
        {
          ...base,
          party: {
            ...base.party,
            members: [
              base.party.members[0]!,
              {
                ...base.party.members[1]!,
                hp: 55,
                maxHp: 100,
                skillIds: ['ember_kindle', hpPctCostOnHit.id],
              },
              base.party.members[2]!,
            ],
          },
        },
        pack,
      );
      expect(
        projectRunStateToViewModel(unmetHpPctState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '',
      ).not.toContain('受击「');
      const afterUnmetHpPct = step(unmetHpPctState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(afterUnmetHpPct.party.members[1]!.shield).toBe(0);

      const metHpPctState: RunState = {
        ...unmetHpPctState,
        party: {
          ...unmetHpPctState.party,
          members: [
            unmetHpPctState.party.members[0]!,
            { ...unmetHpPctState.party.members[1]!, hp: 90, maxHp: 100 },
            unmetHpPctState.party.members[2]!,
          ],
        },
      };
      expect(
        projectRunStateToViewModel(metHpPctState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '',
      ).toContain('受击「燃血反护」(获盾)');
      const afterMetHpPct = step(metHpPctState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(afterMetHpPct.party.members[1]!.shield).toBe(9);

      // 4. [null] effects -> NO 受击
      const nullEffState = withLiveIntents(
        {
          ...base,
          party: {
            ...base.party,
            members: [
              base.party.members[0]!,
              { ...base.party.members[1]!, skillIds: ['ember_kindle', nullEffectsOnHit.id] },
              base.party.members[2]!,
            ],
          },
        },
        pack,
      );
      expect(
        projectRunStateToViewModel(nullEffState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '',
      ).not.toContain('受击「');

      // 5. Standalone 0-stack detonate_status -> NO 受击 (and consumes 1/turn slot so trailing ember_flare does NOT fire, matching step()!)
      const zeroDetState = withLiveIntents(
        {
          ...base,
          party: {
            ...base.party,
            members: [
              base.party.members[0]!,
              {
                ...base.party.members[1]!,
                skillIds: ['ember_kindle', zeroDetonateOnHit.id, 'ember_flare'],
              },
              base.party.members[2]!,
            ],
          },
        },
        pack,
      );
      const afterZeroDet = step(zeroDetState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(getStatusStacks(afterZeroDet.party.members[1]!, 'ember')).toBe(0);
      expect(
        projectRunStateToViewModel(zeroDetState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '',
      ).not.toContain('受击「');
    });
  });

  describe('(c) Chronological ordering (离阵停回末 · 入场 · 受击 · 回末 · 招式：)', () => {
    it('renders all 5 clauses in strict chronological order and supports on_hit charge unlocking on_turn_end', () => {
      const chargeEotSkill: SkillDef = {
        id: 'test_r146_charge_eot_unlocked',
        name: '借气回响',
        description: '需1充能回末自盾',
        element: 'water',
        trigger: 'on_turn_end',
        target: 'self',
        effect: 'shield',
        power: 8,
        cost: { type: 'charge', amount: 1 },
        effects: [{ kind: 'shield', power: 8 }],
      };
      const pack = makeTestPack([chargeEotSkill]);
      const { state: base } = buildSwitchHitBattleState({
        activeSpeciesId: 'ember_brazier',
        benchSpeciesId: 'seal_gate',
        pack,
      });

      // Full 5-clause chain: active ember_brazier (on_turn_end) -> bench with seal_decree (on_enter) + seal_arch_seal (on_hit) + corrode_seep (on_turn_end)
      // Note: seal_decree grants +6 shield on enter, so enemy uses PIERCE_LIGHT_HIT_SKILL to guarantee net damage > 0!
      const fullChainState = withLiveIntents(
        {
          ...base,
          party: {
            ...base.party,
            members: [
              base.party.members[0]!,
              {
                ...base.party.members[1]!,
                skillIds: ['seal_pillar_press', 'seal_decree', 'seal_arch_seal', 'corrode_seep'],
              },
              base.party.members[2]!,
            ],
          },
          battle: {
            ...base.battle!,
            enemies: [
              {
                ...base.battle!.enemies[0]!,
                skillIds: [PIERCE_LIGHT_HIT_SKILL.id],
              },
            ],
          },
        },
        pack,
      );
      const fullTip =
        projectRunStateToViewModel(fullChainState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(fullTip).toContain(
        ' · 离阵停回末「鼓风炽铜」 · 入场「敕令镇殿」(获盾/+2印/降敌意8) · 受击「双阙合印」(获盾/+1充能/+1印/降敌意6) · 回末「夜露暗侵」(群伤/+1蚀) · 招式：',
      );
      assertCleanPlayerCopy(fullTip, 'full-5-clause-chain');

      // on_hit (seal_glare +1 charge) unlocks charge-1 on_turn_end on same turn!
      const unlockState = withLiveIntents(
        {
          ...base,
          party: {
            ...base.party,
            members: [
              { ...base.party.members[0]!, skillIds: ['corrode_spore'] },
              {
                ...base.party.members[1]!,
                charge: 0,
                skillIds: ['seal_wash', 'seal_glare', chargeEotSkill.id],
              },
              base.party.members[2]!,
            ],
          },
        },
        pack,
      );
      const afterUnlock = step(unlockState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(afterUnlock.party.members[1]!.shield).toBe(8);
      const unlockTip =
        projectRunStateToViewModel(unlockState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(unlockTip).toContain(' · 受击「鉴影反印」(+1充能/+2印) · 回末「借气回响」(获盾) · 招式：');
    });
  });

  describe('(d) Multi-enemy, multi-passive, fast-AoE, and enemy-EOT passive parity vs step()', () => {
    it('enforces max-1-on_hit-per-turn across 2 enemies & 2 on_hit passives, and skips unaffordable #1 to fire #2', () => {
      const costlyFirstOnHit: SkillDef = {
        id: 'test_r146_costly_first',
        name: '高耗反击',
        description: '需3充能',
        element: 'fire',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 5,
        cost: { type: 'charge', amount: 3 },
        effects: [{ kind: 'shield', power: 5 }],
      };
      const pack = makeTestPack([costlyFirstOnHit]);
      const { state: base } = buildSwitchHitBattleState({
        benchSpeciesId: 'ember_shrine',
        pack,
      });
      const foe1 = base.battle!.enemies[0]!;
      const foe2: CreatureInstance = { ...foe1, uid: 'r146_foe_two', row: 'back', spd: 1 };

      // 1. Two enemies hit bench owning [ember_flare, uni_rubble_ward] -> ONLY ember_flare triggers once!
      const dualPassiveState = withLiveIntents(
        {
          ...base,
          party: {
            ...base.party,
            members: [
              base.party.members[0]!,
              {
                ...base.party.members[1]!,
                skillIds: ['ember_kindle', 'ember_flare', 'uni_rubble_ward'],
              },
              base.party.members[2]!,
            ],
          },
          battle: { ...base.battle!, enemies: [foe1, foe2], enemyIntents: [] },
        },
        pack,
      );
      const afterDual = step(dualPassiveState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(getStatusStacks(afterDual.party.members[1]!, 'ember')).toBe(1);
      expect(afterDual.party.members[1]!.shield).toBe(0); // uni_rubble_ward did NOT fire!
      const dualTip =
        projectRunStateToViewModel(dualPassiveState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(dualTip).toContain(' · 受击「灰龛返照」(+1烬) · 招式：');
      expect(dualTip).not.toContain('颓垣返盾');

      // 2. Unaffordable #1 + affordable #2 -> #1 skipped without locking slot, #2 fires!
      const skipFirstState = withLiveIntents(
        {
          ...dualPassiveState,
          party: {
            ...dualPassiveState.party,
            members: [
              dualPassiveState.party.members[0]!,
              {
                ...dualPassiveState.party.members[1]!,
                charge: 0,
                skillIds: ['ember_kindle', costlyFirstOnHit.id, 'ember_flare'],
              },
              dualPassiveState.party.members[2]!,
            ],
          },
        },
        pack,
      );
      const afterSkip = step(skipFirstState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(getStatusStacks(afterSkip.party.members[1]!, 'ember')).toBe(1);
      const skipTip =
        projectRunStateToViewModel(skipFirstState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(skipTip).toContain(' · 受击「灰龛返照」(+1烬) · 招式：');
      expect(skipTip).not.toContain('高耗反击');
    });

    it('captures fast pre-switch AoE on_hit and enemy EOT damaging passive on_hit with exact step() parity', () => {
      const { state: base, pack } = buildSwitchHitBattleState({
        benchSpeciesId: 'corrode_salt',
      });

      // 1. Faster enemy (spd=50 > active spd=30) casts AoE before switch -> bench takes AoE, triggers uni_rubble_ward, then switches in!
      const fastAoeState = withLiveIntents(
        {
          ...base,
          battle: {
            ...base.battle!,
            enemies: [
              {
                ...base.battle!.enemies[0]!,
                spd: 50,
                skillIds: [LIGHT_AOE_SKILL.id],
              },
            ],
            enemyIntents: [],
          },
        },
        pack,
      );
      const afterFastAoe = step(fastAoeState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(afterFastAoe.party.activeIndex).toBe(1);
      expect(afterFastAoe.party.members[1]!.shield).toBe(7);
      expect(getStatusStacks(afterFastAoe.battle!.enemies[0]!, 'weakness')).toBe(1);
      const fastAoeTip =
        projectRunStateToViewModel(fastAoeState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(fastAoeTip).toContain(' · 受击「颓垣返盾」(获盾/+1虚弱) · 招式：');

      // 2. Enemy casts calm guard (0 dmg active), then enemy on_turn_end corrode_seep damages bench -> triggers uni_rubble_ward!
      const enemyEotState = withLiveIntents(
        {
          ...base,
          battle: {
            ...base.battle!,
            enemies: [
              {
                ...base.battle!.enemies[0]!,
                spd: 1,
                skillIds: [CALM_GUARD_SKILL.id, 'corrode_seep'],
              },
            ],
            enemyIntents: [],
          },
        },
        pack,
      );
      const afterEnemyEot = step(enemyEotState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(afterEnemyEot.party.members[1]!.shield).toBe(7);
      expect(getStatusStacks(afterEnemyEot.battle!.enemies[0]!, 'weakness')).toBe(1);
      const enemyEotTip =
        projectRunStateToViewModel(enemyEotState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(enemyEotTip).toContain(' · 受击「颓垣返盾」(获盾/+1虚弱) · 招式：');
    });

    it('matches real step() when Boss Charged Ultimate damages bench (surviving shows 受击, lethal suppresses) and when faster foe KOs active', () => {
      // 1. Boss Charged Ultimate (remainingTurns=1) hits surviving bench -> shows 受击; lethal ult -> suppresses 受击
      const { state: bossBase, pack } = buildSwitchHitBattleState({
        benchSpeciesId: 'seal_gate',
        enemySkillId: CALM_GUARD_SKILL.id,
        benchHp: 120,
        benchMaxHp: 140,
      });
      const bossEnemy = bossBase.battle!.enemies[0]!;
      const bossUltState = withLiveIntents(
        {
          ...bossBase,
          battle: {
            ...bossBase.battle!,
            isBoss: true,
            bossState: {
              archetypeId: 'f3_abyss',
              bossUid: bossEnemy.uid,
              phase: 1,
              maxPhases: 2,
              phaseThresholdsBp: [5000],
              turnsSinceCharge: 0,
              summonCount: 0,
              charge: {
                ultimateId: 'boss_abyss_deluge',
                element: 'earth',
                targetRow: 'front',
                basePower: 22,
                pierceShield: true,
                remainingTurns: 1,
                totalTurns: 1,
                interruptKinds: ['counter_element'],
                backlashDamageBp: 1000,
                backlashWeakness: 1,
                backlashVulnerable: 1,
              },
            },
          },
        },
        pack,
      );
      const afterBossUlt = step(bossUltState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(afterBossUlt.party.members[1]!.hp).toBeGreaterThan(0);
      expect(afterBossUlt.party.members[1]!.charge).toBe(1);
      expect(getStatusStacks(afterBossUlt.battle!.enemies[0]!, 'seal')).toBe(1);
      const bossUltVm = projectRunStateToViewModel(bossUltState, { content: pack });
      expect(bossUltVm.party[1]?.switchForecast?.lethalRisk).toBe(false);
      expect(bossUltVm.party[1]?.switchForecast?.tooltip ?? '').toContain(
        ' · 受击「双阙合印」(获盾/+1充能/+1印/降敌意6) · 招式：',
      );

      // Lethal Boss Ult (benchHp=5) -> lethalRisk=true -> NO 受击
      const lethalBossUltState = withLiveIntents(
        {
          ...bossUltState,
          party: {
            ...bossUltState.party,
            members: [
              bossUltState.party.members[0]!,
              { ...bossUltState.party.members[1]!, hp: 5 },
              bossUltState.party.members[2]!,
            ],
          },
        },
        pack,
      );
      const lethalBossVm = projectRunStateToViewModel(lethalBossUltState, { content: pack });
      expect(lethalBossVm.party[1]?.switchForecast?.lethalRisk).toBe(true);
      expect(lethalBossVm.party[1]?.switchForecast?.tooltip ?? '').not.toContain('受击「');

      // 2. Faster enemy KOs active (slot 0) -> slot 1 auto-promotes and takes slow hit (shows 受击), slot 2 untouched (NO 受击)
      const { state: koBase } = buildSwitchHitBattleState({
        benchSpeciesId: 'ember_shrine',
        thirdSpeciesId: 'corrode_salt',
        pack,
      });
      const templateFoe = koBase.battle!.enemies[0]!;
      const fastKoState = withLiveIntents(
        {
          ...koBase,
          party: {
            ...koBase.party,
            members: [
              { ...koBase.party.members[0]!, hp: 1, spd: 5 },
              { ...koBase.party.members[1]!, hp: 120, spd: 10 },
              { ...koBase.party.members[2]!, hp: 120, spd: 10 },
            ],
          },
          battle: {
            ...koBase.battle!,
            enemies: [
              { ...templateFoe, uid: 'r146_fast_ko', spd: 50, atk: 40, skillIds: [LIGHT_HIT_SKILL.id] },
              { ...templateFoe, uid: 'r146_slow_hit', row: 'back', spd: 1, atk: 20, skillIds: [LIGHT_HIT_SKILL.id] },
            ],
            enemyIntents: [],
          },
        },
        pack,
      );
      const afterFastKoSlot1 = step(fastKoState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(afterFastKoSlot1.party.activeIndex).toBe(1);
      expect(getStatusStacks(afterFastKoSlot1.party.members[1]!, 'ember')).toBe(1);
      const fastKoVm = projectRunStateToViewModel(fastKoState, { content: pack });
      expect(fastKoVm.party[1]?.switchForecast?.tooltip ?? '').toContain(
        ' · 受击「灰龛返照」(+1烬) · 招式：',
      );
      expect(fastKoVm.party[2]?.switchForecast?.tooltip ?? '').not.toContain('受击「');
    });
  });

  describe('(e) Boundary, hostile-Proxy, sparse-array, TOCTOU, and redline guards', () => {
    it('survives sparse skillIds/effects, hostile throwing getters, revoked Proxy, and single-read flipping cost across 2 enemies', () => {
      let costReads = 0;
      const flipCostSkill: SkillDef = {
        id: 'test_r146_flip_cost_on_hit',
        name: '瞬变反击',
        description: '翻转费用测试',
        element: 'earth',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 6,
        cost: { type: 'charge', amount: 3 },
        effects: [{ kind: 'shield', power: 6 }],
      };
      Object.defineProperty(flipCostSkill, 'cost', {
        enumerable: true,
        configurable: true,
        get() {
          costReads += 1;
          return costReads === 1 ? { type: 'charge', amount: 3 } : { type: 'none', amount: 0 };
        },
      });

      const throwingSkill: SkillDef = {
        id: 'test_r146_throwing_on_hit',
        name: '异常反击',
        description: '抛错字段测试',
        element: 'earth',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 6,
        cost: { type: 'none', amount: 0 },
        effects: [],
      };
      const badEff = {};
      Object.defineProperty(badEff, 'kind', {
        enumerable: true,
        get() {
          throw new Error('hostile effect kind');
        },
      });
      const revoked = Proxy.revocable({ kind: 'shield', power: 9 }, {});
      revoked.revoke();

      const sparseEffects: unknown[] = [];
      sparseEffects[2] = badEff;
      sparseEffects[4] = revoked.proxy;
      sparseEffects[6] = { kind: 'shield', power: 5 };
      Object.defineProperty(throwingSkill, 'effects', {
        enumerable: true,
        configurable: true,
        value: sparseEffects,
      });

      const pack = makeTestPack([flipCostSkill, throwingSkill]);
      const { state: base } = buildSwitchHitBattleState({
        benchSpeciesId: 'ember_candle',
        pack,
      });
      const foe1 = base.battle!.enemies[0]!;
      const foe2: CreatureInstance = { ...foe1, uid: 'r146_hostile_f2', row: 'back', spd: 1 };

      // 1. Flipping cost across 2 enemy hits: read strictly once (charge:3 unaffordable -> never flips to none!)
      const flipState = withLiveIntents(
        {
          ...base,
          party: {
            ...base.party,
            members: [
              base.party.members[0]!,
              { ...base.party.members[1]!, charge: 0, skillIds: ['ember_kindle', flipCostSkill.id] },
              base.party.members[2]!,
            ],
          },
          battle: { ...base.battle!, enemies: [foe1, foe2], enemyIntents: [] },
        },
        pack,
      );
      const flipTip =
        projectRunStateToViewModel(flipState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(costReads).toBe(1);
      expect(flipTip).not.toContain('瞬变反击');

      // 2. Sparse skillIds + sparse effects containing throwing getter + revoked Proxy + valid shield
      const sparseSkillIds: string[] = [];
      sparseSkillIds[1] = 'ember_kindle';
      sparseSkillIds[3] = throwingSkill.id;
      const sparseState = withLiveIntents(
        {
          ...base,
          party: {
            ...base.party,
            members: [
              base.party.members[0]!,
              { ...base.party.members[1]!, skillIds: sparseSkillIds },
              base.party.members[2]!,
            ],
          },
        },
        pack,
      );
      const sparseTip =
        projectRunStateToViewModel(sparseState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(sparseTip).toContain('受击「异常反击」(获盾)');
      assertCleanPlayerCopy(sparseTip, 'sparse-hostile-revoked');
    });

    it('sanitizes unsafe prototype & literal skill names / statusIds on 受击 records', () => {
      const unsafeNames = [
        '__proto__',
        'constructor',
        'prototype',
        'toString',
        'valueOf',
        'undefined',
        'NaN',
        'Infinity',
      ] as const;

      const unsafeSkills: SkillDef[] = unsafeNames.map((bad, idx) => ({
        id: idx === 0 ? 'toString' : `test_r146_safe_on_hit_${idx}`,
        name: bad,
        description: 'unsafe label test',
        element: 'earth',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'apply_status',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [
          { kind: 'apply_status', statusId: bad, stacks: 2, target: 'target' },
          { kind: 'apply_status', statusId: 'seal', stacks: Number.NaN, target: 'target' },
          { kind: 'calm_hostility', delta: Number.NaN },
          { kind: 'gain_charge', amount: Number.POSITIVE_INFINITY },
        ],
      }));
      const pack = makeTestPack(unsafeSkills);
      const { state: base } = buildSwitchHitBattleState({
        benchSpeciesId: 'ember_candle',
        pack,
      });

      for (const sk of unsafeSkills) {
        const s = withLiveIntents(
          {
            ...base,
            party: {
              ...base.party,
              members: [
                base.party.members[0]!,
                { ...base.party.members[1]!, skillIds: ['ember_kindle', sk.id] },
                base.party.members[2]!,
              ],
            },
          },
          pack,
        );
        const tip =
          projectRunStateToViewModel(s, { content: pack }).party[1]?.switchForecast?.tooltip ?? '';
        assertCleanPlayerCopy(tip, `unsafe-on-hit:${sk.id}:${sk.name}`);
        if (sk.id === 'toString') {
          expect(tip).toContain('受击「受击被动」');
          expect(tip).not.toContain('受击「受击被动」(');
        } else {
          expect(tip).toContain(`受击「${sk.id}」`);
        }
      }
    });

    it('enforces static redlines and sim-index import boundary on src/ui/liveAdapter.ts', () => {
      const adapterPath = path.join(WORKTREE_ROOT, 'src', 'ui', 'liveAdapter.ts');
      const src = fs.readFileSync(adapterPath, 'utf8');
      expect(src).not.toMatch(/:\s*any\b|\bas\s+any\b/);
      expect(src).not.toMatch(/@ts-ignore|@ts-expect-error|eslint-disable/);
      expect(src).not.toContain('Math.random');
      expect(src).not.toMatch(/#FFFFFF|#000000/i);
      expect(src).not.toContain('★');
      expect(src).not.toContain('掉血');
      expect(src).not.toContain('innerHTML');
      expect(src).not.toMatch(ENG_STAT_RE);
      expect(findForbiddenTerm(src)).toBeNull();

      const simImports = src.match(/from\s+['"]\.\.\/sim\/[^'"]+['"]/g) ?? [];
      expect(simImports.length).toBeGreaterThan(0);
      for (const imp of simImports) {
        expect(imp).toBe("from '../sim/index'");
      }
    });
  });

  describe('7. Audit R1 closures ([P1-1..4] & [P2-1..3])', () => {
    it('[P1-1] strips control chars & unbalanced brackets, rejects redline/forbidden names, and never emits untrimmed or non-canonical statusIds', () => {
      const bracketedNameSkill: SkillDef = {
        id: 'test_r146_p1_1_brackets',
        name: '反击」\n\u0000(伪造',
        description: 'control & bracket chars',
        element: 'earth',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 4,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 4 }],
      };
      const controlOnlySkill: SkillDef = {
        id: 'toString',
        name: '\u0000\u0007\n',
        description: 'control-only name',
        element: 'earth',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 4,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 4 }],
      };
      const redlineNameSkill: SkillDef = {
        id: 'test_r146_p1_1_redline_name',
        name: '掉血★HP反击',
        description: 'redline name',
        element: 'earth',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 4,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 4 }],
      };
      const forbiddenNameSkill: SkillDef = {
        id: 'test_r146_p1_1_forbidden_name',
        name: '收服反击',
        description: 'forbidden term name',
        element: 'earth',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 4,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 4 }],
      };
      const badStatusSkill: SkillDef = {
        id: 'test_r146_p1_1_bad_status',
        name: '伪状反击',
        description: 'redline & space-padded statusId',
        element: 'earth',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'apply_status',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [
          { kind: 'apply_status', statusId: 'HP', stacks: 2, target: 'target' },
          { kind: 'apply_status', statusId: '掉血', stacks: 1, target: 'target' },
          { kind: 'apply_status', statusId: ' seal ', stacks: 2, target: 'target' },
        ],
      };

      const pack = makeTestPack([
        bracketedNameSkill,
        controlOnlySkill,
        redlineNameSkill,
        forbiddenNameSkill,
        badStatusSkill,
      ]);
      const { state: base } = buildSwitchHitBattleState({
        benchSpeciesId: 'ember_candle',
        pack,
      });

      const makeWithBenchSkill = (skillId: string): RunState =>
        withLiveIntents(
          {
            ...base,
            party: {
              ...base.party,
              members: [
                base.party.members[0]!,
                { ...base.party.members[1]!, skillIds: ['ember_kindle', skillId] },
                base.party.members[2]!,
              ],
            },
          },
          pack,
        );

      const bracketTip =
        projectRunStateToViewModel(makeWithBenchSkill(bracketedNameSkill.id), { content: pack })
          .party[1]?.switchForecast?.tooltip ?? '';
      assertCleanPlayerCopy(bracketTip, 'p1-1:brackets');
      expect(bracketTip).not.toMatch(/[\u0000-\u001f\u007f]/);
      expect(bracketTip).toContain('受击「反击伪造」(获盾)');

      const ctrlTip =
        projectRunStateToViewModel(makeWithBenchSkill(controlOnlySkill.id), { content: pack })
          .party[1]?.switchForecast?.tooltip ?? '';
      assertCleanPlayerCopy(ctrlTip, 'p1-1:control-only');
      expect(ctrlTip).not.toMatch(/[\u0000-\u001f\u007f]/);
      expect(ctrlTip).toContain('受击「受击被动」(获盾)');

      const redlineTip =
        projectRunStateToViewModel(makeWithBenchSkill(redlineNameSkill.id), { content: pack })
          .party[1]?.switchForecast?.tooltip ?? '';
      assertCleanPlayerCopy(redlineTip, 'p1-1:redline-name');
      expect(redlineTip).toContain('受击「test_r146_p1_1_redline_name」(获盾)');

      const forbiddenTip =
        projectRunStateToViewModel(makeWithBenchSkill(forbiddenNameSkill.id), { content: pack })
          .party[1]?.switchForecast?.tooltip ?? '';
      assertCleanPlayerCopy(forbiddenTip, 'p1-1:forbidden-name');
      expect(forbiddenTip).toContain('受击「test_r146_p1_1_forbidden_name」(获盾)');

      const badStatusState = makeWithBenchSkill(badStatusSkill.id);
      const afterReal = step(badStatusState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(getStatusStacks(afterReal.battle!.enemies[0]!, 'seal')).toBe(0);
      const statusTip =
        projectRunStateToViewModel(badStatusState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      assertCleanPlayerCopy(statusTip, 'p1-1:bad-status');
      expect(statusTip).not.toContain('+2印');
      expect(statusTip).not.toContain('HP');
      expect(statusTip).not.toContain('掉血');
      expect(statusTip).toContain('受击「伪状反击」');
      expect(statusTip).not.toContain('受击「伪状反击」(');
    });

    it('[P1-2] reads shared on_hit SkillDef.cost at most once across active + multiple bench simulations', () => {
      let costReads = 0;
      const sharedFlipSkill = {
        id: 'test_r146_p1_2_shared_flip',
        name: '共享瞬变',
        description: 'TOCTOU shared cost probe',
        element: 'earth',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 5,
        effects: [{ kind: 'shield', power: 5 }],
        get cost() {
          costReads += 1;
          return costReads === 1
            ? { type: 'charge' as const, amount: 3 }
            : { type: 'none' as const, amount: 0 };
        },
      } as unknown as SkillDef;

      const pack = makeTestPack([sharedFlipSkill]);
      const { state: base } = buildSwitchHitBattleState({
        benchSpeciesId: 'ember_candle',
        thirdSpeciesId: 'corrode_moss',
        enemySkillId: LIGHT_AOE_SKILL.id,
        enemySpd: 50,
        benchCharge: 0,
        pack,
      });

      const s = withLiveIntents(
        {
          ...base,
          party: {
            ...base.party,
            activeIndex: 0,
            members: [
              { ...base.party.members[0]!, charge: 0, spd: 10, skillIds: ['ember_kindle', sharedFlipSkill.id] },
              { ...base.party.members[1]!, charge: 0, spd: 10, skillIds: ['ember_kindle', sharedFlipSkill.id] },
              { ...base.party.members[2]!, charge: 0, spd: 10, skillIds: ['ember_kindle', sharedFlipSkill.id] },
            ],
          },
        },
        pack,
      );

      const vm = projectRunStateToViewModel(s, { content: pack });
      expect(costReads).toBe(1);
      expect(vm.party[1]?.switchForecast?.tooltip ?? '').not.toContain('共享瞬变');
      expect(vm.party[2]?.switchForecast?.tooltip ?? '').not.toContain('共享瞬变');
    });

    it('[P1-3] array element inside effects consumes 1/turn on_hit slot matching real step() without emitting false summary', () => {
      const arrayEffOnHit: SkillDef = {
        id: 'test_r146_p1_3_arr_eff',
        name: '阵元占槽',
        description: 'array element inside effects',
        element: 'earth',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [[1] as unknown as NonNullable<SkillDef['effects']>[number]],
      };
      const pack = makeTestPack([arrayEffOnHit]);
      const { state: base } = buildSwitchHitBattleState({
        benchSpeciesId: 'ember_candle',
        pack,
      });

      const s = withLiveIntents(
        {
          ...base,
          party: {
            ...base.party,
            members: [
              base.party.members[0]!,
              {
                ...base.party.members[1]!,
                skillIds: ['ember_kindle', arrayEffOnHit.id, 'ember_flare'],
              },
              base.party.members[2]!,
            ],
          },
        },
        pack,
      );

      const afterReal = step(s, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(getStatusStacks(afterReal.party.members[1]!, 'ember')).toBe(0);

      const tip =
        projectRunStateToViewModel(s, { content: pack }).party[1]?.switchForecast?.tooltip ?? '';
      assertCleanPlayerCopy(tip, 'p1-3:array-eff');
      expect(tip).not.toContain('灰龛返照');
      expect(tip).not.toContain('阵元占槽');
    });

    it('[P1-4] suppresses bare 受击 label when standalone gain_charge on_hit passive is completely blocked by charge_lock', () => {
      const soleChargeSkill: SkillDef = {
        id: 'test_r146_p1_4_sole_charge',
        name: '仅蓄能反击',
        description: 'standalone gain_charge on_hit',
        element: 'earth',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'gain_charge', amount: 1 }],
      };
      const pack = makeTestPack([soleChargeSkill]);
      const { state: base } = buildSwitchHitBattleState({
        benchSpeciesId: 'ember_candle',
        benchCharge: 0,
        pack,
      });

      const lockedState = withLiveIntents(
        {
          ...base,
          party: {
            ...base.party,
            members: [
              base.party.members[0]!,
              {
                ...base.party.members[1]!,
                charge: 0,
                statuses: [{ id: 'charge_lock', stacks: 1, duration: 1 }],
                skillIds: ['ember_kindle', soleChargeSkill.id],
              },
              base.party.members[2]!,
            ],
          },
        },
        pack,
      );

      const afterLocked = step(lockedState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(afterLocked.party.members[1]!.charge).toBe(0);

      const lockedTip =
        projectRunStateToViewModel(lockedState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      assertCleanPlayerCopy(lockedTip, 'p1-4:locked');
      expect(lockedTip).not.toContain('仅蓄能反击');

      const unlockedState = withLiveIntents(
        {
          ...lockedState,
          party: {
            ...lockedState.party,
            members: [
              lockedState.party.members[0]!,
              { ...lockedState.party.members[1]!, statuses: [] },
              lockedState.party.members[2]!,
            ],
          },
        },
        pack,
      );
      const unlockedTip =
        projectRunStateToViewModel(unlockedState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(unlockedTip).toContain('受击「仅蓄能反击」(+1充能)');
    });

    it('[P2-1] preserves 获盾/回血/反击伤 tags when power is 0 (clamped to 1 by real effects.ts)', () => {
      const zeroPowerOnHit: SkillDef = {
        id: 'test_r146_p2_1_zero_power',
        name: '零威反护',
        description: 'power:0 clamped to 1',
        element: 'earth',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'damage',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [
          { kind: 'shield', power: 0 },
          { kind: 'heal', power: 0 },
          { kind: 'damage', power: 0 },
        ],
      };
      const pack = makeTestPack([zeroPowerOnHit]);
      const { state: base } = buildSwitchHitBattleState({
        benchSpeciesId: 'ember_candle',
        benchHp: 90,
        benchMaxHp: 120,
        pack,
      });

      const s = withLiveIntents(
        {
          ...base,
          party: {
            ...base.party,
            members: [
              base.party.members[0]!,
              { ...base.party.members[1]!, shield: 0, skillIds: ['ember_kindle', zeroPowerOnHit.id] },
              base.party.members[2]!,
            ],
          },
        },
        pack,
      );

      const afterReal = step(s, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(afterReal.party.members[1]!.shield).toBeGreaterThanOrEqual(1);
      expect(afterReal.battle!.enemies[0]!.hp).toBeLessThan(s.battle!.enemies[0]!.hp);

      const tip =
        projectRunStateToViewModel(s, { content: pack }).party[1]?.switchForecast?.tooltip ?? '';
      assertCleanPlayerCopy(tip, 'p2-1:zero-power');
      expect(tip).toContain('受击「零威反护」(反击伤/获盾/回血)');
    });

    it('[P2-2] triggers bench on_hit summary in Path 2 non-exact/stale enemyIntent fallback', () => {
      const { state: base, pack } = buildSwitchHitBattleState({
        benchSpeciesId: 'seal_gate',
        benchCharge: 0,
      });
      const staleIntents = base.battle!.enemyIntents.map((intent, idx) =>
        idx === 0 ? { ...intent, estimatedDamage: intent.estimatedDamage + 1 } : intent,
      );
      const staleState: RunState = {
        ...base,
        battle: {
          ...base.battle!,
          enemyIntents: staleIntents,
        },
      };

      const afterReal = step(staleState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(afterReal.party.members[1]!.charge).toBe(1);
      expect(afterReal.party.members[1]!.shield).toBeGreaterThanOrEqual(3);

      const tip =
        projectRunStateToViewModel(staleState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      assertCleanPlayerCopy(tip, 'p2-2:path2');
      expect(tip).toContain('受击「双阙合印」(获盾/+1充能/+1印/降敌意6)');
    });

    it('[P2-3] preserves true chronological clause order for pre-switch fast AoE (受击 before 入场) and Enemy-EOT on_hit (回末 before 受击)', () => {
      const { state: eotBase, pack: eotPack } = buildSwitchHitBattleState({
        benchSpeciesId: 'seal_gate',
        enemySkillId: CALM_GUARD_SKILL.id,
        enemyAtk: 90,
        benchCharge: 0,
      });
      const eotState = withLiveIntents(
        {
          ...eotBase,
          party: {
            ...eotBase.party,
            members: [
              eotBase.party.members[0]!,
              {
                ...eotBase.party.members[1]!,
                charge: 0,
                skillIds: ['ember_kindle', 'seal_arch_seal', 'ember_stoke'],
              },
              eotBase.party.members[2]!,
            ],
          },
          battle: {
            ...eotBase.battle!,
            enemies: eotBase.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, atk: 90, skillIds: [CALM_GUARD_SKILL.id, 'corrode_seep'] } : e,
            ),
          },
        },
        eotPack,
      );

      const afterEot = step(eotState, { type: 'switch_active', memberIndex: 1 }, eotPack);
      expect(afterEot.party.members[1]!.charge).toBe(1);

      const eotTip =
        projectRunStateToViewModel(eotState, { content: eotPack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      assertCleanPlayerCopy(eotTip, 'p2-3:post-eot');
      const idxEot = eotTip.indexOf('回末「鼓风炽铜」');
      const idxHitAfterEot = eotTip.indexOf('受击「双阙合印」');
      expect(idxEot).toBeGreaterThan(-1);
      expect(idxHitAfterEot).toBeGreaterThan(-1);
      expect(idxHitAfterEot).toBeGreaterThan(idxEot);

      const { state: preBase, pack: prePack } = buildSwitchHitBattleState({
        benchSpeciesId: 'seal_gate',
        enemySkillId: LIGHT_AOE_SKILL.id,
        enemySpd: 60,
      });
      const preState = withLiveIntents(
        {
          ...preBase,
          party: {
            ...preBase.party,
            members: [
              { ...preBase.party.members[0]!, spd: 10 },
              {
                ...preBase.party.members[1]!,
                spd: 10,
                skillIds: ['ember_kindle', 'seal_arch_seal', 'echo_toll'],
              },
              preBase.party.members[2]!,
            ],
          },
        },
        prePack,
      );

      const preTip =
        projectRunStateToViewModel(preState, { content: prePack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      assertCleanPlayerCopy(preTip, 'p2-3:pre-enter');
      const idxHitPre = preTip.indexOf('受击「双阙合印」');
      const idxEnter = preTip.indexOf('入场「石磬沉响」');
      expect(idxHitPre).toBeGreaterThan(-1);
      expect(idxEnter).toBeGreaterThan(idxHitPre);
    });
  });

  describe('8. Audit R2 closures ([P1-1..2] & [P2-1])', () => {
    it('[R2-P1-1] keeps 入场 before 受击 when fast foe KOs active and auto-promotes bench before 2nd fast foe or enemy on_hit counter', () => {
      const enemyCounterSkill: SkillDef = {
        id: 'test_r146_r2_foe_counter',
        name: '针锋反刺',
        description: '敌受击反伤',
        element: 'earth',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'damage',
        power: 12,
        basePower: 12,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 12 }],
      };
      const pack = makeTestPack([enemyCounterSkill]);
      const { state: base } = buildSwitchHitBattleState({
        benchSpeciesId: 'seal_gate',
        enemySkillId: LIGHT_HIT_SKILL.id,
        enemyAtk: 30,
        enemySpd: 50,
        pack,
      });
      const templateEnemy = base.battle!.enemies[0]!;
      const fastFoe1: CreatureInstance = {
        ...templateEnemy,
        uid: 'r2_fast_foe_1',
        row: 'front',
        hp: 160,
        maxHp: 160,
        atk: 30,
        spd: 50,
        skillIds: [LIGHT_HIT_SKILL.id],
      };
      const fastFoe2: CreatureInstance = {
        ...templateEnemy,
        uid: 'r2_fast_foe_2',
        row: 'front',
        hp: 160,
        maxHp: 160,
        atk: 20,
        spd: 40,
        skillIds: [LIGHT_HIT_SKILL.id],
      };

      const twoFastState = withLiveIntents(
        {
          ...base,
          party: {
            ...base.party,
            activeIndex: 0,
            members: [
              { ...base.party.members[0]!, hp: 1, maxHp: 100, shield: 0, spd: 5 },
              {
                ...base.party.members[1]!,
                hp: 120,
                maxHp: 120,
                shield: 0,
                spd: 10,
                skillIds: ['ember_kindle', 'echo_toll', 'seal_arch_seal'],
              },
              base.party.members[2]!,
            ],
          },
          battle: {
            ...base.battle!,
            enemies: [fastFoe1, fastFoe2],
          },
        },
        pack,
      );

      const tipTwoFast =
        projectRunStateToViewModel(twoFastState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      assertCleanPlayerCopy(tipTwoFast, 'r2-p1-1:two-fast');
      const idxEnterTwo = tipTwoFast.indexOf('入场「石磬沉响」');
      const idxHitTwo = tipTwoFast.indexOf('受击「双阙合印」');
      expect(idxEnterTwo).toBeGreaterThan(-1);
      expect(idxHitTwo).toBeGreaterThan(idxEnterTwo);

      const counterState = withLiveIntents(
        {
          ...twoFastState,
          battle: {
            ...twoFastState.battle!,
            enemies: [{ ...fastFoe1, skillIds: [LIGHT_HIT_SKILL.id, enemyCounterSkill.id] }],
          },
        },
        pack,
      );
      const tipCounter =
        projectRunStateToViewModel(counterState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      assertCleanPlayerCopy(tipCounter, 'r2-p1-1:on-enter-counter');
      const idxEnterCounter = tipCounter.indexOf('入场「石磬沉响」');
      const idxHitCounter = tipCounter.indexOf('受击「双阙合印」');
      expect(idxEnterCounter).toBeGreaterThan(-1);
      expect(idxHitCounter).toBeGreaterThan(idxEnterCounter);
    });

    it('[R2-P1-2] does not emit spurious bare 入场 for on_enter with effects: [[1]] and no chargeGain', () => {
      const arrEnterNoCharge: SkillDef = {
        id: 'test_r146_r2_arr_enter',
        name: '数组入场',
        description: 'array element inside on_enter effects',
        element: 'earth',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [[1] as unknown as NonNullable<SkillDef['effects']>[number]],
      };
      const arrEnterWithCharge: SkillDef = {
        id: 'test_r146_r2_arr_enter_charge',
        name: '数组蓄能入场',
        description: 'array element with chargeGain',
        element: 'earth',
        trigger: 'on_enter',
        target: 'self',
        effect: 'shield',
        power: 0,
        chargeGain: 1,
        cost: { type: 'none', amount: 0 },
        effects: [[1] as unknown as NonNullable<SkillDef['effects']>[number]],
      };
      const pack = makeTestPack([arrEnterNoCharge, arrEnterWithCharge]);
      const { state: base } = buildSwitchHitBattleState({
        benchSpeciesId: 'ember_candle',
        enemySkillId: CALM_GUARD_SKILL.id,
        pack,
      });

      const sNoCharge = withLiveIntents(
        {
          ...base,
          party: {
            ...base.party,
            members: [
              base.party.members[0]!,
              { ...base.party.members[1]!, skillIds: ['ember_kindle', arrEnterNoCharge.id] },
              base.party.members[2]!,
            ],
          },
        },
        pack,
      );
      const tipNoCharge =
        projectRunStateToViewModel(sNoCharge, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      assertCleanPlayerCopy(tipNoCharge, 'r2-p1-2:no-charge');
      expect(tipNoCharge).not.toContain('数组入场');

      const sWithCharge = withLiveIntents(
        {
          ...base,
          party: {
            ...base.party,
            members: [
              base.party.members[0]!,
              { ...base.party.members[1]!, charge: 0, skillIds: ['ember_kindle', arrEnterWithCharge.id] },
              base.party.members[2]!,
            ],
          },
        },
        pack,
      );
      const tipWithCharge =
        projectRunStateToViewModel(sWithCharge, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      assertCleanPlayerCopy(tipWithCharge, 'r2-p1-2:with-charge');
      expect(tipWithCharge).toContain('入场「数组蓄能入场」(+1充能)');
    });

    it('[R2-P2-1] rejects prototype-key statusId (__proto__/constructor/prototype) in apply_status matching real step() no-op', () => {
      const protoStatusSkill: SkillDef = {
        id: 'test_r146_r2_proto_status',
        name: '原型伪状',
        description: 'unsafe prototype key statusId',
        element: 'earth',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'apply_status',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'apply_status', statusId: '__proto__', stacks: 2, target: 'target' }],
      };
      const pack = makeTestPack([protoStatusSkill]);
      const { state: base } = buildSwitchHitBattleState({
        benchSpeciesId: 'ember_candle',
        pack,
      });

      const s = withLiveIntents(
        {
          ...base,
          party: {
            ...base.party,
            members: [
              base.party.members[0]!,
              { ...base.party.members[1]!, skillIds: ['ember_kindle', protoStatusSkill.id] },
              base.party.members[2]!,
            ],
          },
        },
        pack,
      );

      const afterReal = step(s, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(afterReal.battle!.enemies[0]!.statuses).toEqual([]);

      const tip =
        projectRunStateToViewModel(s, { content: pack }).party[1]?.switchForecast?.tooltip ?? '';
      assertCleanPlayerCopy(tip, 'r2-p2-1:proto-status');
      expect(tip).not.toContain('原型伪状');
    });
  });
});
