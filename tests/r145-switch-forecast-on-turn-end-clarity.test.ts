import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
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
  seed = 14501,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'corrode_moss' },
    { speciesId: 'seal_stele' },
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

describe('Wave R145 — Switch Forecast on_turn_end Passive Clarity & Active Pause Notice', () => {
  describe('(a) All 9 real on_turn_end skills from CONTENT_PACK with real step() parity', () => {
    const ALL_REAL_ON_TURN_END_CASES: ReadonlyArray<{
      readonly speciesId: string;
      readonly skillId: string;
      readonly skillName: string;
      readonly expectedSummary: string;
      readonly verifyRealStep: (before: RunState, after: RunState) => void;
    }> = [
      {
        speciesId: 'corrode_abyss',
        skillId: 'corrode_seep',
        skillName: '夜露暗侵',
        expectedSummary: '回末「夜露暗侵」(群伤/+1蚀)',
        verifyRealStep: (_before, after) => {
          expect(
            after.lastEvents.some(
              (ev) => ev.type === 'attack_resolved' && ev.skillId === 'corrode_seep',
            ),
          ).toBe(true);
          // corrode_seep applies +1 corrode before enemy turn-end corrode tick (which deals 3 dmg and ticks 1->0)
          expect(
            after.lastEvents.some(
              (ev) => ev.type === 'status_damage' && ev.statusId === 'corrode',
            ),
          ).toBe(true);
        },
      },
      {
        speciesId: 'seal_stele',
        skillId: 'seal_rebound',
        skillName: '碑纹余震',
        expectedSummary: '回末「碑纹余震」(获盾/+1印)',
        verifyRealStep: (before, after) => {
          expect(after.party.members[1]!.shield).toBe(before.party.members[1]!.shield + 10);
          const frontEnemy =
            after.battle!.enemies.find((e) => e.row === 'front' && e.hp > 0) ??
            after.battle!.enemies[0]!;
          expect(getStatusStacks(frontEnemy, 'seal')).toBe(1);
        },
      },
      {
        speciesId: 'echo_eave',
        skillId: 'echo_wind',
        skillName: '断檐余鸣',
        expectedSummary: '回末「断檐余鸣」(越排伤/+1鸣)',
        verifyRealStep: (_before, after) => {
          expect(
            after.lastEvents.some(
              (ev) => ev.type === 'attack_resolved' && ev.skillId === 'echo_wind',
            ),
          ).toBe(true);
          const backEnemy =
            after.battle!.enemies.find((e) => e.row === 'back' && e.hp > 0) ??
            after.battle!.enemies[0]!;
          expect(getStatusStacks(backEnemy, 'echo')).toBe(1);
        },
      },
      {
        speciesId: 'ember_brazier',
        skillId: 'ember_stoke',
        skillName: '鼓风炽铜',
        expectedSummary: '回末「鼓风炽铜」(获盾/+1烬)',
        verifyRealStep: (before, after) => {
          expect(after.party.members[1]!.shield).toBe(before.party.members[1]!.shield + 7);
          expect(getStatusStacks(after.party.members[1]!, 'ember')).toBe(1);
        },
      },
      {
        speciesId: 'seal_ink',
        skillId: 'uni_ink_mist',
        skillName: '松烟安澜',
        expectedSummary: '回末「松烟安澜」(全队回血/降敌意6)',
        verifyRealStep: (before, after) => {
          expect(after.party.members[1]!.hp).toBe(before.party.members[1]!.hp + 6);
          expect(after.party.members[0]!.hp).toBe(before.party.members[0]!.hp + 6);
          for (const foe of after.battle!.enemies) {
            if (foe.hp > 0) {
              expect(foe.hostility).toBe(24); // 30 - 6
            }
          }
        },
      },
      {
        speciesId: 'seal_slip',
        skillId: 'seal_flutter',
        skillName: '散简暗落',
        expectedSummary: '回末「散简暗落」(越排伤/+1印/降敌意4)',
        verifyRealStep: (_before, after) => {
          expect(
            after.lastEvents.some(
              (ev) => ev.type === 'attack_resolved' && ev.skillId === 'seal_flutter',
            ),
          ).toBe(true);
          const backEnemy =
            after.battle!.enemies.find((e) => e.row === 'back' && e.hp > 0) ??
            after.battle!.enemies[0]!;
          expect(getStatusStacks(backEnemy, 'seal')).toBe(1);
          expect(backEnemy.hostility).toBe(26); // 30 - 4
        },
      },
      {
        speciesId: 'ember_spring',
        skillId: 'ember_bath',
        skillName: '热汤渡薪',
        expectedSummary: '回末「热汤渡薪」(全队回血/+1烬/降敌意4)',
        verifyRealStep: (before, after) => {
          expect(after.party.members[1]!.hp).toBe(before.party.members[1]!.hp + 3);
          expect(getStatusStacks(after.party.members[0]!, 'ember')).toBe(1);
          expect(getStatusStacks(after.party.members[1]!, 'ember')).toBe(1);
          for (const foe of after.battle!.enemies) {
            if (foe.hp > 0) {
              expect(foe.hostility).toBe(26); // 30 - 4
            }
          }
        },
      },
      {
        speciesId: 'ember_lamp',
        skillId: 'ember_glimmer',
        skillName: '残盏微焰',
        expectedSummary: '回末「残盏微焰」(越排伤/+1烬)',
        verifyRealStep: (_before, after) => {
          expect(
            after.lastEvents.some(
              (ev) => ev.type === 'attack_resolved' && ev.skillId === 'ember_glimmer',
            ),
          ).toBe(true);
          expect(getStatusStacks(after.party.members[1]!, 'ember')).toBe(1);
        },
      },
      {
        speciesId: 'echo_xiao',
        skillId: 'echo_xiao_lull',
        skillName: '竹箫镇澜',
        expectedSummary: '回末「竹箫镇澜」(+1鸣/降敌意6)',
        verifyRealStep: (_before, after) => {
          const frontEnemy =
            after.battle!.enemies.find((e) => e.row === 'front' && e.hp > 0) ??
            after.battle!.enemies[0]!;
          expect(getStatusStacks(frontEnemy, 'echo')).toBe(1);
          expect(frontEnemy.hostility).toBe(24); // 30 - 6
        },
      },
    ];

    it('covers every on_turn_end skill present in CONTENT_PACK', () => {
      const packIds = CONTENT_PACK.skills
        .filter((sk) => sk.trigger === 'on_turn_end')
        .map((sk) => sk.id)
        .sort();
      const testedIds = ALL_REAL_ON_TURN_END_CASES.map((c) => c.skillId).sort();
      expect(testedIds).toEqual(packIds);
    });

    for (const tc of ALL_REAL_ON_TURN_END_CASES) {
      it(`surfaces exact ${tc.expectedSummary} for ${tc.speciesId} in voluntary & forced switch matching real step()`, () => {
        const calmFoeSkill: SkillDef = {
          id: `test_r145_calm_foe_${tc.skillId}`,
          name: '静守',
          description: '仅自护',
          element: 'earth',
          trigger: 'active',
          target: 'self',
          effect: 'shield',
          power: 0,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'shield', power: 0 }],
        };
        const testPack: ContentPack = {
          ...CONTENT_PACK,
          skills: [...CONTENT_PACK.skills, calmFoeSkill],
        };
        const base = enterFirstBattle(
          14501,
          [
            { speciesId: 'corrode_moss' },
            { speciesId: tc.speciesId },
            { speciesId: 'ember_candle' },
          ],
          testPack,
        );
        const templateEnemy = base.battle!.enemies[0]!;
        const frontEnemy: CreatureInstance = {
          ...templateEnemy,
          uid: `r145_front_${tc.skillId}`,
          row: 'front',
          hp: 150,
          maxHp: 150,
          shield: 0,
          spd: 1,
          hostility: 30,
          statuses: [],
          skillIds: [calmFoeSkill.id],
        };
        const backEnemy: CreatureInstance = {
          ...templateEnemy,
          uid: `r145_back_${tc.skillId}`,
          row: 'back',
          hp: 150,
          maxHp: 150,
          shield: 0,
          spd: 1,
          hostility: 30,
          statuses: [],
          skillIds: [calmFoeSkill.id],
        };

        const normalState: RunState = {
          ...base,
          party: {
            ...base.party,
            activeIndex: 0,
            members: [
              { ...base.party.members[0]!, spd: 30, hp: 80, maxHp: 120, shield: 0, statuses: [] },
              { ...base.party.members[1]!, hp: 80, maxHp: 120, shield: 0, statuses: [] },
              { ...base.party.members[2]!, hp: 80, maxHp: 120, shield: 0, statuses: [] },
            ],
          },
          battle: {
            ...base.battle!,
            enemies: [frontEnemy, backEnemy],
            enemyIntents: [],
          },
        };

        // 1. Voluntary switch ViewModel
        const normalVm = projectRunStateToViewModel(normalState, { content: testPack });
        const normalForecast = normalVm.party[1]?.switchForecast;
        expect(normalForecast).toBeDefined();
        expect(normalForecast!.isForcedSwitch).toBe(false);
        expect(normalForecast!.lethalRisk).toBe(false);
        expect(normalForecast!.tooltip).toContain(` · ${tc.expectedSummary} · 招式：`);
        expect(normalForecast!.tooltip).not.toContain('离阵停回末');
        assertCleanPlayerCopy(normalForecast!.tooltip, `normal:${tc.skillId}`);

        // 2. Real step() parity on voluntary switch
        const afterNormal = step(
          normalState,
          { type: 'switch_active', memberIndex: 1 },
          testPack,
        );
        expect(afterNormal.phase).toBe('battle');
        expect(afterNormal.party.activeIndex).toBe(1);
        tc.verifyRealStep(normalState, afterNormal);

        // 3. Forced switch ViewModel
        const forcedState = makeForcedSwitchState(normalState);
        const forcedVm = projectRunStateToViewModel(forcedState, { content: testPack });
        const forcedForecast = forcedVm.party[1]?.switchForecast;
        expect(forcedForecast).toBeDefined();
        expect(forcedForecast!.isForcedSwitch).toBe(true);
        expect(forcedForecast!.tooltip).toContain(` · ${tc.expectedSummary} · 招式：`);
        expect(forcedForecast!.tooltip).not.toContain('离阵停回末');
        assertCleanPlayerCopy(forcedForecast!.tooltip, `forced:${tc.skillId}`);
      });
    }
  });

  describe('(b) Byte-for-byte identity when neither active nor bench has on_turn_end', () => {
    it('emits ZERO 回末「 and ZERO 离阵停回末 for non-on_turn_end active/bench pairs in voluntary & forced switch', () => {
      const battleState = enterFirstBattle(14502, [
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
        { speciesId: 'seal_edict' },
      ]);

      const normalVm = projectRunStateToViewModel(battleState, { content: CONTENT_PACK });
      expect(normalVm.party[0]?.switchForecast).toBeUndefined();
      const tip1 = normalVm.party[1]?.switchForecast?.tooltip ?? '';
      const tip2 = normalVm.party[2]?.switchForecast?.tooltip ?? '';
      expect(tip1).not.toContain('回末「');
      expect(tip1).not.toContain('离阵停回末');
      expect(tip1).toContain(' · 招式：');
      expect(tip2).not.toContain('回末「');
      expect(tip2).not.toContain('离阵停回末');
      expect(tip2).toContain(' · 入场「敕令镇殿」(获盾/+2印/降敌意8) · 招式：');
      assertCleanPlayerCopy(tip1, 'non-eot-1');
      assertCleanPlayerCopy(tip2, 'non-eot-2');

      const forcedVm = projectRunStateToViewModel(makeForcedSwitchState(battleState), {
        content: CONTENT_PACK,
      });
      expect(forcedVm.party[1]?.switchForecast?.tooltip ?? '').not.toContain('回末「');
      expect(forcedVm.party[1]?.switchForecast?.tooltip ?? '').not.toContain('离阵停回末');
      expect(forcedVm.party[2]?.switchForecast?.tooltip ?? '').not.toContain('回末「');
      expect(forcedVm.party[2]?.switchForecast?.tooltip ?? '').not.toContain('离阵停回末');
    });
  });

  describe('(c) Voluntary survival vs lethalRisk & pre-turn-end death suppression', () => {
    it('suppresses 回末 when bench dies to enemy direct hit, pre-turn-end corrode, or enemy turn-end pending_echo, but shows it when own shield saves bench', () => {
      const base = enterFirstBattle(14503, [
        { speciesId: 'corrode_moss' },
        { speciesId: 'seal_stele' },
        { speciesId: 'ember_candle' },
      ]);
      const baseEnemy = base.battle!.enemies[0]!;
      const calmSkill: SkillDef = {
        id: 'test_r145_calm_enemy',
        name: '静观',
        description: '无伤技能',
        element: 'earth',
        trigger: 'active',
        target: 'self',
        effect: 'shield',
        power: 2,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 2 }],
      };
      const heavyHitSkill: SkillDef = {
        id: 'test_r145_heavy_hit',
        name: '重击',
        description: '致死重击',
        element: 'wood',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: 120,
        basePower: 120,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 120 }],
      };
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, calmSkill, heavyHitSkill],
      };

      // 1. Bench dies to slower enemy direct attack BEFORE turn-end -> lethalRisk=true -> NO 回末
      const directLethalState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            { ...base.party.members[0]!, spd: 30, hp: 120, maxHp: 120, shield: 0 },
            { ...base.party.members[1]!, hp: 10, maxHp: 120, shield: 0, statuses: [] },
            { ...base.party.members[2]!, hp: 120, maxHp: 120, shield: 0 },
          ],
        },
        battle: {
          ...base.battle!,
          enemies: [
            {
              ...baseEnemy,
              uid: 'r145_killer',
              row: 'front',
              hp: 150,
              maxHp: 150,
              atk: 40,
              spd: 5,
              statuses: [],
              skillIds: [heavyHitSkill.id],
            },
          ],
          enemyIntents: [
            {
              actorUid: 'r145_killer',
              skillId: heavyHitSkill.id,
              targetSide: 'player',
              targetRow: 'front',
              estimatedDamage: 80,
            },
          ],
        },
      };
      const directVm = projectRunStateToViewModel(directLethalState, { content: customPack });
      expect(directVm.party[1]?.switchForecast?.lethalRisk).toBe(true);
      expect(directVm.party[1]?.switchForecast?.tooltip ?? '').not.toContain('回末「');

      // 2. Bench survives enemy turn, dies to pre-turn-end corrode DoT BEFORE on_turn_end -> NO 回末 (matching step())
      const corrodeLethalState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            { ...base.party.members[0]!, spd: 30, hp: 120, maxHp: 120, shield: 0 },
            {
              ...base.party.members[1]!,
              hp: 4,
              maxHp: 120,
              shield: 0,
              statuses: [{ id: 'corrode', stacks: 3, duration: 2 }], // dot = floor((27+2)/4) = 7 >= 4
            },
            { ...base.party.members[2]!, hp: 120, maxHp: 120, shield: 0 },
          ],
        },
        battle: {
          ...base.battle!,
          enemies: [
            {
              ...baseEnemy,
              uid: 'r145_calm',
              row: 'front',
              hp: 150,
              maxHp: 150,
              spd: 5,
              statuses: [],
              skillIds: [calmSkill.id],
            },
          ],
          enemyIntents: [
            {
              actorUid: 'r145_calm',
              skillId: calmSkill.id,
              targetSide: 'enemy',
              targetRow: 'front',
              estimatedDamage: 0,
            },
          ],
        },
      };
      const afterCorrodeStep = step(
        corrodeLethalState,
        { type: 'switch_active', memberIndex: 1 },
        customPack,
      );
      expect(afterCorrodeStep.party.members[1]!.hp).toBe(0);
      expect(getStatusStacks(afterCorrodeStep.battle!.enemies[0]!, 'seal')).toBe(0);
      const corrodeVm = projectRunStateToViewModel(corrodeLethalState, { content: customPack });
      expect(corrodeVm.party[1]?.switchForecast?.lethalRisk).toBe(true);
      expect(corrodeVm.party[1]?.switchForecast?.tooltip ?? '').not.toContain('回末「');

      // 3. Bench triggers seal_rebound (+10 shield), THEN dies to enemy pending_echo (35) -> lethalRisk=true -> NO 回末
      const echoLethalState: RunState = {
        ...corrodeLethalState,
        party: {
          ...corrodeLethalState.party,
          members: [
            corrodeLethalState.party.members[0]!,
            { ...base.party.members[1]!, hp: 15, maxHp: 120, shield: 0, statuses: [] },
            corrodeLethalState.party.members[2]!,
          ],
        },
        battle: {
          ...corrodeLethalState.battle!,
          enemies: [
            {
              ...corrodeLethalState.battle!.enemies[0]!,
              statuses: [{ id: 'pending_echo', stacks: 35, duration: 1 }],
            },
          ],
        },
      };
      const echoLethalVm = projectRunStateToViewModel(echoLethalState, { content: customPack });
      expect(echoLethalVm.party[1]?.switchForecast?.lethalRisk).toBe(true);
      expect(echoLethalVm.party[1]?.switchForecast?.tooltip ?? '').not.toContain('回末「');

      // 4. Bench (hp=15, shield=0) triggers seal_rebound (+10 shield -> 10 shield) which SAVES bench from enemy pending_echo (20 -> 10 net dmg -> 5 hp left!)
      const shieldSavedState: RunState = {
        ...echoLethalState,
        battle: {
          ...echoLethalState.battle!,
          enemies: [
            {
              ...echoLethalState.battle!.enemies[0]!,
              statuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
            },
          ],
        },
      };
      const afterSavedStep = step(
        shieldSavedState,
        { type: 'switch_active', memberIndex: 1 },
        customPack,
      );
      expect(afterSavedStep.party.members[1]!.hp).toBe(5);
      const savedVm = projectRunStateToViewModel(shieldSavedState, { content: customPack });
      expect(savedVm.party[1]?.switchForecast?.lethalRisk).toBe(false);
      expect(savedVm.party[1]?.switchForecast?.tooltip ?? '').toContain(
        '回末「碑纹余震」(获盾/+1印)',
      );
    });

    it('omits 回末 when faster enemy KOs active ally (auto-promoting slot 1 so slot 2 never enters) or outgoing pending_echo finishes all enemies', () => {
      const base = enterFirstBattle(14504, [
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
        { speciesId: 'seal_stele' },
      ]);
      const fastKiller: CreatureInstance = {
        ...base.battle!.enemies[0]!,
        uid: 'r145_fast_killer',
        row: 'front',
        hp: 140,
        maxHp: 140,
        atk: 45,
        spd: 50,
        statuses: [],
        skillIds: ['ember_kindle'],
      };
      const koActiveState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            { ...base.party.members[0]!, hp: 1, maxHp: 100, shield: 0, spd: 5 },
            { ...base.party.members[1]!, hp: 100, maxHp: 100, shield: 0, spd: 10 },
            { ...base.party.members[2]!, hp: 100, maxHp: 100, shield: 0, spd: 10 },
          ],
        },
        battle: {
          ...base.battle!,
          enemies: [fastKiller],
          enemyIntents: [
            {
              actorUid: fastKiller.uid,
              skillId: 'ember_kindle',
              targetSide: 'player',
              targetRow: 'front',
              estimatedDamage: 40,
            },
          ],
        },
      };
      const koActiveVm = projectRunStateToViewModel(koActiveState, { content: CONTENT_PACK });
      expect(koActiveVm.party[2]?.switchForecast?.tooltip ?? '').not.toContain('回末「');

      // Outgoing active pending_echo kills sole low-vitality enemy -> battle ends before turn-end -> NO 回末
      const echoWinState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            {
              ...base.party.members[0]!,
              hp: 100,
              maxHp: 100,
              spd: 30,
              statuses: [{ id: 'pending_echo', stacks: 30, duration: 1 }],
            },
            { ...base.party.members[1]!, hp: 100, maxHp: 100 },
            { ...base.party.members[2]!, hp: 100, maxHp: 100 },
          ],
        },
        battle: {
          ...base.battle!,
          enemies: [{ ...fastKiller, hp: 5, shield: 0, spd: 1 }],
          enemyIntents: [],
        },
      };
      const echoWinVm = projectRunStateToViewModel(echoWinState, { content: CONTENT_PACK });
      expect(echoWinVm.party[2]?.switchForecast?.tooltip ?? '').not.toContain('回末「');
    });
  });

  describe('(d) Active front unit on_turn_end pause notice (离阵停回末)', () => {
    it('shows 离阵停回末「鼓风炽铜」 on voluntary switch, coexists cleanly with bench 回末, and omits on forced switch', () => {
      const base = enterFirstBattle(14505, [
        { speciesId: 'ember_brazier' },
        { speciesId: 'corrode_abyss' },
        { speciesId: 'ember_candle' },
      ]);
      const state: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            { ...base.party.members[0]!, spd: 30, hp: 120, maxHp: 120, shield: 0 },
            { ...base.party.members[1]!, hp: 120, maxHp: 120, shield: 0 },
            { ...base.party.members[2]!, hp: 120, maxHp: 120, shield: 0 },
          ],
        },
        battle: {
          ...base.battle!,
          enemies: base.battle!.enemies.map((e) => ({ ...e, hp: 160, maxHp: 160, spd: 1 })),
          enemyIntents: [],
        },
      };

      const normalVm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      const benchAbyssTip = normalVm.party[1]?.switchForecast?.tooltip ?? '';
      const benchCandleTip = normalVm.party[2]?.switchForecast?.tooltip ?? '';

      // Both active pause AND bench on_turn_end shown cleanly in chronological order
      expect(benchAbyssTip).toContain(' · 离阵停回末「鼓风炽铜」 · 回末「夜露暗侵」(群伤/+1蚀) · 招式：');
      assertCleanPlayerCopy(benchAbyssTip, 'active-pause-plus-bench-eot');

      // Active pause shown even when bench has NO on_turn_end passive
      expect(benchCandleTip).toContain(' · 离阵停回末「鼓风炽铜」 · 招式：');
      expect(benchCandleTip).not.toContain(' · 回末「');
      assertCleanPlayerCopy(benchCandleTip, 'active-pause-only');

      // Forced switch (active already fainted): MUST omit 离阵停回末, still show bench 回末!
      const forcedVm = projectRunStateToViewModel(makeForcedSwitchState(state), {
        content: CONTENT_PACK,
      });
      const forcedAbyssTip = forcedVm.party[1]?.switchForecast?.tooltip ?? '';
      const forcedCandleTip = forcedVm.party[2]?.switchForecast?.tooltip ?? '';
      expect(forcedAbyssTip).not.toContain('离阵停回末');
      expect(forcedAbyssTip).toContain(' · 回末「夜露暗侵」(群伤/+1蚀) · 招式：');
      expect(forcedCandleTip).not.toContain('离阵停回末');
      expect(forcedCandleTip).not.toContain('回末「');
      assertCleanPlayerCopy(forcedAbyssTip, 'forced-no-active-pause');
    });

    it('omits 离阵停回末 when faster AoE KOs bench before switch OR in 2-ally party when bench dies and active auto-promotes back to front before turn-end', () => {
      const aoeKillerSkill: SkillDef = {
        id: 'test_r145_aoe_killer',
        name: '疾风横扫',
        description: '先手全阵打击',
        element: 'fire',
        trigger: 'active',
        target: 'enemy_all',
        effect: 'damage',
        power: 60,
        basePower: 60,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 60 }],
      };
      const heavySingleSkill: SkillDef = {
        id: 'test_r145_heavy_single',
        name: '后手重斩',
        description: '后手单体致死',
        element: 'fire',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: 120,
        basePower: 120,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 120 }],
      };
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, aoeKillerSkill, heavySingleSkill],
      };

      // Case 1: Faster AoE KOs low-vitality bench before switch -> active ember_brazier stays in front and STILL triggers 鼓风炽铜!
      const base3 = enterFirstBattle(14506, [
        { speciesId: 'ember_brazier' },
        { speciesId: 'ember_candle' },
        { speciesId: 'corrode_moss' },
      ]);
      const fastAoeState: RunState = {
        ...base3,
        party: {
          ...base3.party,
          activeIndex: 0,
          members: [
            { ...base3.party.members[0]!, spd: 5, hp: 200, maxHp: 200, shield: 0, statuses: [] },
            { ...base3.party.members[1]!, spd: 5, hp: 1, maxHp: 100, shield: 0, statuses: [] },
            { ...base3.party.members[2]!, spd: 5, hp: 200, maxHp: 200, shield: 0, statuses: [] },
          ],
        },
        battle: {
          ...base3.battle!,
          enemies: [
            {
              ...base3.battle!.enemies[0]!,
              uid: 'r145_fast_aoe',
              row: 'front',
              hp: 160,
              maxHp: 160,
              atk: 30,
              spd: 50,
              skillIds: [aoeKillerSkill.id],
            },
          ],
          enemyIntents: [
            {
              actorUid: 'r145_fast_aoe',
              skillId: aoeKillerSkill.id,
              targetSide: 'player',
              targetRow: 'all',
              estimatedDamage: 40,
            },
          ],
        },
      };
      const afterFastAoe = step(fastAoeState, { type: 'switch_active', memberIndex: 1 }, customPack);
      expect(afterFastAoe.party.activeIndex).toBe(0);
      expect(getStatusStacks(afterFastAoe.party.members[0]!, 'ember')).toBe(1);
      const fastAoeVm = projectRunStateToViewModel(fastAoeState, { content: customPack });
      expect(fastAoeVm.party[1]?.switchForecast?.tooltip ?? '').not.toContain('离阵停回末');

      // Case 2: 2-ally party where bench dies to slower enemy -> active ember_brazier auto-promotes BACK to front and triggers 鼓风炽铜!
      const base2 = enterFirstBattle(14507, [
        { speciesId: 'ember_brazier' },
        { speciesId: 'ember_candle' },
      ]);
      const bounceBackState: RunState = {
        ...base2,
        party: {
          ...base2.party,
          activeIndex: 0,
          members: [
            { ...base2.party.members[0]!, spd: 30, hp: 200, maxHp: 200, shield: 0, statuses: [] },
            { ...base2.party.members[1]!, spd: 10, hp: 1, maxHp: 100, shield: 0, statuses: [] },
          ],
        },
        battle: {
          ...base2.battle!,
          enemies: [
            {
              ...base2.battle!.enemies[0]!,
              uid: 'r145_slow_killer',
              row: 'front',
              hp: 160,
              maxHp: 160,
              atk: 40,
              spd: 5,
              skillIds: [heavySingleSkill.id],
            },
          ],
          enemyIntents: [
            {
              actorUid: 'r145_slow_killer',
              skillId: heavySingleSkill.id,
              targetSide: 'player',
              targetRow: 'front',
              estimatedDamage: 80,
            },
          ],
        },
      };
      const afterBounce = step(bounceBackState, { type: 'switch_active', memberIndex: 1 }, customPack);
      expect(afterBounce.party.activeIndex).toBe(0);
      expect(getStatusStacks(afterBounce.party.members[0]!, 'ember')).toBe(1);
      const bounceVm = projectRunStateToViewModel(bounceBackState, { content: customPack });
      expect(bounceVm.party[1]?.switchForecast?.tooltip ?? '').not.toContain('离阵停回末');
    });

    it('joins multiple distinct active on_turn_end names and deduplicates identical names', () => {
      const base = enterFirstBattle(14508, [
        { speciesId: 'ember_brazier' },
        { speciesId: 'corrode_moss' },
      ]);
      const multiState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            {
              ...base.party.members[0]!,
              spd: 30,
              hp: 140,
              maxHp: 140,
              skillIds: ['ember_stoke', 'echo_wind', 'ember_stoke'],
            },
            { ...base.party.members[1]!, hp: 140, maxHp: 140 },
          ],
        },
        battle: {
          ...base.battle!,
          enemies: base.battle!.enemies.map((e) => ({ ...e, hp: 160, maxHp: 160, spd: 1 })),
          enemyIntents: [],
        },
      };
      const vm = projectRunStateToViewModel(multiState, { content: CONTENT_PACK });
      const tip = vm.party[1]?.switchForecast?.tooltip ?? '';
      expect(tip).toContain(' · 离阵停回末「鼓风炽铜、断檐余鸣」 · 招式：');
      assertCleanPlayerCopy(tip, 'multi-active-pause');
    });
  });

  describe('(e) Unaffordable costs, charge_lock, detonate_status 0-stack guard, strip_shield + damage, relics & oncePerBattle', () => {
    it('gates charge / hp_pct / back-row stacks costs accurately in voluntary & forced switch matching step()', () => {
      const chargeEot: SkillDef = {
        id: 'test_r145_charge_eot',
        name: '蓄雷回末',
        description: '需2充能回末',
        element: 'metal',
        trigger: 'on_turn_end',
        target: 'enemy_active',
        effect: 'damage',
        power: 10,
        basePower: 10,
        cost: { type: 'charge', amount: 2 },
        effects: [{ kind: 'damage', power: 10 }],
      };
      const hpPctEot: SkillDef = {
        id: 'test_r145_hp_eot',
        name: '燃血回末',
        description: '需30%血回末',
        element: 'fire',
        trigger: 'on_turn_end',
        target: 'ally_all',
        effect: 'heal',
        power: 8,
        cost: { type: 'hp_pct', amount: 3000 },
        effects: [
          { kind: 'shield', power: 6 },
          { kind: 'heal', power: 8 },
          { kind: 'gain_charge', amount: 1 },
        ],
      };
      const backStackEot: SkillDef = {
        id: 'test_r145_back_stack_eot',
        name: '引印回末',
        description: '需敌后排2印回末',
        element: 'water',
        trigger: 'on_turn_end',
        target: 'enemy_active',
        rowTarget: 'back',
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
            bonusEffect: 'damage',
          },
          { kind: 'gain_charge', amount: 2 },
        ],
      };
      const calmCostEnemySkill: SkillDef = {
        id: 'test_r145_calm_cost_enemy',
        name: '静守',
        description: '仅自护',
        element: 'earth',
        trigger: 'active',
        target: 'self',
        effect: 'shield',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 0 }],
      };
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, calmCostEnemySkill, chargeEot, hpPctEot, backStackEot],
      };

      const base = enterFirstBattle(
        14509,
        [
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        customPack,
      );
      const templateEnemy = base.battle!.enemies[0]!;
      const frontEnemy: CreatureInstance = {
        ...templateEnemy,
        uid: 'r145_cost_front',
        row: 'front',
        hp: 140,
        maxHp: 140,
        spd: 1,
        statuses: [{ id: 'seal', stacks: 3, duration: -1 }],
        skillIds: [calmCostEnemySkill.id],
      };
      const backEnemyNoSeal: CreatureInstance = {
        ...templateEnemy,
        uid: 'r145_cost_back',
        row: 'back',
        hp: 140,
        maxHp: 140,
        spd: 1,
        statuses: [],
        skillIds: [calmCostEnemySkill.id],
      };

      // Unmet: charge=1 < 2, hp=30 <= 30, back enemy has 0 seal
      const unmetState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            { ...base.party.members[0]!, spd: 30, hp: 100, maxHp: 100 },
            {
              ...base.party.members[1]!,
              hp: 30,
              maxHp: 100,
              charge: 1,
              skillIds: [
                'ember_kindle',
                chargeEot.id,
                hpPctEot.id,
                backStackEot.id,
              ],
            },
          ],
        },
        battle: {
          ...base.battle!,
          enemies: [frontEnemy, backEnemyNoSeal],
          enemyIntents: [],
        },
      };
      for (const s of [unmetState, makeForcedSwitchState(unmetState)]) {
        const tip = projectRunStateToViewModel(s, { content: customPack }).party[1]?.switchForecast?.tooltip ?? '';
        expect(tip).not.toContain('回末「');
      }
      const afterUnmet = step(unmetState, { type: 'switch_active', memberIndex: 1 }, customPack);
      expect(
        afterUnmet.lastEvents.some(
          (ev) =>
            (ev.type === 'attack_resolved' &&
              (ev.skillId === chargeEot.id || ev.skillId === backStackEot.id)) ||
            ev.type === 'heal_resolved',
        ),
      ).toBe(false);

      // Met: charge=2, hp=31 > 30, back enemy has 2 seal
      const metState: RunState = {
        ...unmetState,
        party: {
          ...unmetState.party,
          members: [
            unmetState.party.members[0]!,
            { ...unmetState.party.members[1]!, hp: 31, maxHp: 100, charge: 2 },
          ],
        },
        battle: {
          ...unmetState.battle!,
          enemies: [
            frontEnemy,
            { ...backEnemyNoSeal, statuses: [{ id: 'seal', stacks: 2, duration: -1 }] },
          ],
        },
      };
      for (const s of [metState, makeForcedSwitchState(metState)]) {
        const tip = projectRunStateToViewModel(s, { content: customPack }).party[1]?.switchForecast?.tooltip ?? '';
        expect(tip).toContain(
          '回末「蓄雷回末」(回末伤)、回末「燃血回末」(全队护盾/全队回血/全队充能)、回末「引印回末」(越排伤/+2充能)',
        );
        assertCleanPlayerCopy(tip, 'met-multi-eot');
      }
      const afterMet = step(metState, { type: 'switch_active', memberIndex: 1 }, customPack);
      expect(
        afterMet.lastEvents.some((ev) => ev.type === 'attack_resolved' && ev.skillId === chargeEot.id),
      ).toBe(true);
      expect(afterMet.lastEvents.some((ev) => ev.type === 'heal_resolved')).toBe(true);
      expect(
        afterMet.lastEvents.some(
          (ev) => ev.type === 'attack_resolved' && ev.skillId === backStackEot.id,
        ),
      ).toBe(true);
    });

    it('enforces charge_lock gating on gain_charge & chargeGain, detonate_status 0-stack guard, and strip_shield + damage non-mutual-exclusion', () => {
      const chargeGainSelfSkill: SkillDef = {
        id: 'test_r145_self_charge_eot',
        name: '聚气回末',
        description: '回末护盾并自充能',
        element: 'water',
        trigger: 'on_turn_end',
        target: 'self',
        effect: 'shield',
        power: 6,
        chargeGain: 1,
        cost: { type: 'none', amount: 0 },
        effects: [
          { kind: 'shield', power: 6 },
          { kind: 'gain_charge', amount: 1 },
        ],
      };
      const chargeGainAllSkill: SkillDef = {
        id: 'test_r145_all_charge_eot',
        name: '全阵聚气',
        description: '回末全队充能',
        element: 'water',
        trigger: 'on_turn_end',
        target: 'ally_all',
        effect: 'heal',
        power: 4,
        cost: { type: 'none', amount: 0 },
        effects: [
          { kind: 'heal', power: 4 },
          { kind: 'gain_charge', amount: 1 },
        ],
      };
      const detonateZeroGuardSkill: SkillDef = {
        id: 'test_r145_detonate_zero_eot',
        name: '引印空爆',
        description: '有印才爆伤并致虚弱，另有护盾',
        element: 'earth',
        trigger: 'on_turn_end',
        target: 'enemy_active',
        effect: 'shield',
        power: 6,
        cost: { type: 'none', amount: 0 },
        effects: [
          {
            kind: 'detonate_status',
            statusId: 'seal',
            from: 'target',
            consumeAll: true,
            powerPerStack: 8,
            bonusEffect: 'weakness',
          },
          { kind: 'shield', power: 6 },
        ],
      };
      const stripPlusDamageSkill: SkillDef = {
        id: 'test_r145_strip_and_dmg_eot',
        name: '裂甲追击',
        description: '破盾后追加穿盾伤并降敌意',
        element: 'metal',
        trigger: 'on_turn_end',
        target: 'enemy_active',
        effect: 'damage',
        power: 10,
        basePower: 10,
        cost: { type: 'none', amount: 0 },
        effects: [
          { kind: 'strip_shield', power: 10 },
          { kind: 'damage', power: 10, pierceShield: true },
          { kind: 'calm_hostility', delta: -5 },
          { kind: 'apply_status', statusId: 'seal', stacks: 2, target: 'target' },
        ],
      };
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [
          ...CONTENT_PACK.skills,
          chargeGainSelfSkill,
          chargeGainAllSkill,
          detonateZeroGuardSkill,
          stripPlusDamageSkill,
        ],
      };

      const base = enterFirstBattle(14510, [
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ]);
      const baseEnemy = {
        ...base.battle!.enemies[0]!,
        hp: 150,
        maxHp: 150,
        shield: 10,
        spd: 1,
        statuses: [],
      };

      // 1. charge_lock suppresses +2充能 (both gain_charge & top-level chargeGain) and suppresses 全队充能 when ALL allies locked
      const allLockedState: RunState = {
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
              statuses: [{ id: 'charge_lock', stacks: 1, duration: 1 }],
            },
            {
              ...base.party.members[1]!,
              hp: 120,
              maxHp: 120,
              charge: 0,
              statuses: [{ id: 'charge_lock', stacks: 1, duration: 1 }],
              skillIds: [chargeGainSelfSkill.id, chargeGainAllSkill.id],
            },
          ],
        },
        battle: { ...base.battle!, enemies: [baseEnemy], enemyIntents: [] },
      };
      for (const s of [allLockedState, makeForcedSwitchState(allLockedState)]) {
        const tip = projectRunStateToViewModel(s, { content: customPack }).party[1]?.switchForecast?.tooltip ?? '';
        expect(tip).toContain('回末「聚气回末」(获盾)');
        expect(tip).not.toContain('充能');
        expect(tip).toContain('回末「全阵聚气」(全队回血)');
      }
      // Real step() parity: bench stays at charge 0 under charge_lock!
      const afterLocked = step(allLockedState, { type: 'switch_active', memberIndex: 1 }, customPack);
      expect(afterLocked.party.members[1]!.charge).toBe(0);

      // When active ally is unlocked (only bench locked), 全队充能 DOES appear on voluntary switch (active still alive on bench),
      // while bench's self +2充能 stays suppressed!
      const halfLockedState: RunState = {
        ...allLockedState,
        party: {
          ...allLockedState.party,
          members: [
            { ...allLockedState.party.members[0]!, statuses: [] },
            allLockedState.party.members[1]!,
          ],
        },
      };
      const halfLockedTip =
        projectRunStateToViewModel(halfLockedState, { content: customPack }).party[1]
          ?.switchForecast?.tooltip ?? '';
      expect(halfLockedTip).toContain('回末「聚气回末」(获盾)');
      expect(halfLockedTip).not.toContain('+2充能');
      expect(halfLockedTip).toContain('回末「全阵聚气」(全队回血/全队充能)');

      // When bench is unlocked, +2充能 appears!
      const unlockedState: RunState = {
        ...allLockedState,
        party: {
          ...allLockedState.party,
          members: [
            { ...allLockedState.party.members[0]!, statuses: [] },
            { ...allLockedState.party.members[1]!, statuses: [] },
          ],
        },
      };
      for (const s of [unlockedState, makeForcedSwitchState(unlockedState)]) {
        const tip = projectRunStateToViewModel(s, { content: customPack }).party[1]?.switchForecast?.tooltip ?? '';
        expect(tip).toContain('回末「聚气回末」(获盾/+2充能)');
      }

      // 2. detonate_status 0-stack guard: enemy has 0 seal -> ONLY (获盾), NO 回末伤 or 虚弱; with 2 seal -> (回末伤/获盾/虚弱)!
      const zeroSealState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            { ...base.party.members[0]!, spd: 30, hp: 120, maxHp: 120 },
            {
              ...base.party.members[1]!,
              hp: 120,
              maxHp: 120,
              skillIds: [detonateZeroGuardSkill.id, stripPlusDamageSkill.id],
            },
          ],
        },
        battle: { ...base.battle!, enemies: [baseEnemy], enemyIntents: [] },
      };
      for (const s of [zeroSealState, makeForcedSwitchState(zeroSealState)]) {
        const tip = projectRunStateToViewModel(s, { content: customPack }).party[1]?.switchForecast?.tooltip ?? '';
        expect(tip).toContain('回末「引印空爆」(获盾)');
        expect(tip).not.toContain('回末伤');
        expect(tip).not.toContain('虚弱');
        // 3. strip_shield + damage non-mutual-exclusion, capped at 3 tags (破盾/穿盾伤/+2印, drops 降敌意5)
        expect(tip).toContain('回末「裂甲追击」(破盾/穿盾伤/+2印)');
        expect(tip).not.toContain('降敌意5');
        assertCleanPlayerCopy(tip, 'zero-det-and-strip-dmg');
      }

      const withSealState: RunState = {
        ...zeroSealState,
        battle: {
          ...zeroSealState.battle!,
          enemies: [{ ...baseEnemy, statuses: [{ id: 'seal', stacks: 2, duration: -1 }] }],
        },
      };
      for (const s of [withSealState, makeForcedSwitchState(withSealState)]) {
        const tip = projectRunStateToViewModel(s, { content: customPack }).party[1]?.switchForecast?.tooltip ?? '';
        expect(tip).toContain('回末「引印空爆」(回末伤/获盾/虚弱)');
        assertCleanPlayerCopy(tip, 'nonzero-det');
      }
    });

    it('reflects clan_status_bonus relics (relic_seal_tablet, relic_corrode_censer) and oncePerBattle affix (affix_carved_vein) matching step()', () => {
      const base = enterFirstBattle(14511, [
        { speciesId: 'corrode_moss' },
        { speciesId: 'seal_stele' },
        { speciesId: 'corrode_abyss' },
      ]);
      const relicState: RunState = {
        ...base,
        relics: [
          { id: 'relic_seal_tablet', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          { id: 'relic_corrode_censer', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ],
        party: {
          ...base.party,
          activeIndex: 0,
          members: base.party.members.map((m, idx) =>
            idx === 0 ? { ...m, spd: 30, hp: 140, maxHp: 140 } : { ...m, hp: 140, maxHp: 140 },
          ),
        },
        battle: {
          ...base.battle!,
          enemies: base.battle!.enemies.map((e) => ({
            ...e,
            hp: 160,
            maxHp: 160,
            spd: 1,
            statuses: [],
          })),
          enemyIntents: [],
        },
      };

      const afterSealSwitch = step(
        relicState,
        { type: 'switch_active', memberIndex: 1 },
        CONTENT_PACK,
      );
      expect(getStatusStacks(afterSealSwitch.battle!.enemies[0]!, 'seal')).toBe(3);

      for (const s of [relicState, makeForcedSwitchState(relicState)]) {
        const vm = projectRunStateToViewModel(s, { content: CONTENT_PACK });
        expect(vm.party[1]?.switchForecast?.tooltip ?? '').toContain('回末「碑纹余震」(获盾/+3印)');
        expect(vm.party[2]?.switchForecast?.tooltip ?? '').toContain('回末「夜露暗侵」(群伤/+2蚀)');
      }

      // oncePerBattle affix_carved_vein (+1 seal once per battle): +2印 before consumption, +1印 after triggeredOnceKeys
      const affixState: RunState = {
        ...relicState,
        relics: [],
        party: {
          ...relicState.party,
          members: [
            relicState.party.members[0]!,
            { ...relicState.party.members[1]!, affixes: ['affix_carved_vein'] },
            relicState.party.members[2]!,
          ],
        },
        battle: { ...relicState.battle!, triggeredOnceKeys: [] },
      };
      const afterAffix = step(affixState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
      expect(getStatusStacks(afterAffix.battle!.enemies[0]!, 'seal')).toBe(2);
      const consumedKeys = afterAffix.battle!.triggeredOnceKeys ?? [];
      expect(consumedKeys.length).toBeGreaterThan(0);

      for (const s of [affixState, makeForcedSwitchState(affixState)]) {
        expect(
          projectRunStateToViewModel(s, { content: CONTENT_PACK }).party[1]?.switchForecast
            ?.tooltip ?? '',
        ).toContain('回末「碑纹余震」(获盾/+2印)');
      }

      const consumedAffixState: RunState = {
        ...affixState,
        battle: { ...affixState.battle!, triggeredOnceKeys: consumedKeys },
      };
      for (const s of [consumedAffixState, makeForcedSwitchState(consumedAffixState)]) {
        expect(
          projectRunStateToViewModel(s, { content: CONTENT_PACK }).party[1]?.switchForecast
            ?.tooltip ?? '',
        ).toContain('回末「碑纹余震」(获盾/+1印)');
      }
    });
  });

  describe('(f) Hostile getters, single-read TOCTOU, and prototype/literal label sanitization', () => {
    it('sanitizes prototype keys & literal labels (__proto__, constructor, prototype, toString, valueOf, undefined, NaN, Infinity) cleanly', () => {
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

      const skills: SkillDef[] = unsafeNames.map((bad, idx) => ({
        id: idx === 0 ? 'toString' : `test_r145_safe_id_${idx}`,
        name: bad,
        description: 'unsafe name & status',
        element: 'earth',
        trigger: 'on_turn_end',
        target: 'enemy_active',
        effect: 'apply_status',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [
          null as unknown as NonNullable<SkillDef['effects']>[number],
          { kind: 'apply_status', statusId: bad, stacks: 2, target: 'target' },
          { kind: 'apply_status', statusId: 'seal', stacks: Number.NaN, target: 'target' },
          { kind: 'calm_hostility', delta: Number.NaN },
          { kind: 'gain_charge', amount: Number.POSITIVE_INFINITY },
        ],
      }));
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, ...skills],
      };

      const base = enterFirstBattle(14512, [
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ]);

      for (const sk of skills) {
        const state: RunState = {
          ...base,
          party: {
            ...base.party,
            activeIndex: 0,
            members: [
              { ...base.party.members[0]!, spd: 30, hp: 120, maxHp: 120, skillIds: [sk.id] },
              { ...base.party.members[1]!, hp: 120, maxHp: 120, skillIds: [sk.id] },
            ],
          },
          battle: {
            ...base.battle!,
            enemies: base.battle!.enemies.map((e) => ({ ...e, hp: 150, maxHp: 150, spd: 1 })),
            enemyIntents: [],
          },
        };
        for (const s of [state, makeForcedSwitchState(state)]) {
          const tip = projectRunStateToViewModel(s, { content: customPack }).party[1]?.switchForecast?.tooltip ?? '';
          assertCleanPlayerCopy(tip, `unsafe:${sk.id}:${sk.name}`);
          if (sk.id === 'toString') {
            expect(tip).toContain('回末「回末被动」');
            expect(tip).not.toContain('回末「回末被动」(');
            if (!s.party.members[0]!.hp) {
              expect(tip).not.toContain('离阵停回末');
            } else {
              expect(tip).toContain('离阵停回末「回末被动」');
            }
          } else {
            expect(tip).toContain(`回末「${sk.id}」`);
          }
        }
      }
    });

    it('reads flipping def.cost, def.rowTarget, eff.statusId, eff.stacks, eff.delta strictly once and survives throwing getters without phantom tags', () => {
      let costReads = 0;
      const flipCostSkill: SkillDef = {
        id: 'test_r145_flip_cost',
        name: '瞬变回末',
        description: '翻转费用',
        element: 'earth',
        trigger: 'on_turn_end',
        target: 'self',
        effect: 'shield',
        power: 8,
        cost: { type: 'charge', amount: 3 },
        effects: [{ kind: 'shield', power: 8 }],
      };
      Object.defineProperty(flipCostSkill, 'cost', {
        enumerable: true,
        get() {
          if ((new Error().stack ?? '').includes('computeUnitSwitchForecast')) {
            costReads += 1;
            return costReads === 1 ? { type: 'charge', amount: 3 } : { type: 'none', amount: 0 };
          }
          return { type: 'charge', amount: 3 };
        },
      });

      let rowTargetReads = 0;
      let statusIdReads = 0;
      let stacksReads = 0;
      let deltaReads = 0;
      const flipStatusEff: Record<string, unknown> = { kind: 'apply_status', target: 'target' };
      Object.defineProperty(flipStatusEff, 'statusId', {
        enumerable: true,
        get() {
          if ((new Error().stack ?? '').includes('computeUnitSwitchForecast')) {
            statusIdReads += 1;
            return statusIdReads === 1 ? 'echo' : '__proto__';
          }
          return 'echo';
        },
      });
      Object.defineProperty(flipStatusEff, 'stacks', {
        enumerable: true,
        get() {
          if ((new Error().stack ?? '').includes('computeUnitSwitchForecast')) {
            stacksReads += 1;
            return stacksReads === 1 ? 2 : Number.NaN;
          }
          return 2;
        },
      });
      const flipCalmEff: Record<string, unknown> = { kind: 'calm_hostility' };
      Object.defineProperty(flipCalmEff, 'delta', {
        enumerable: true,
        get() {
          if ((new Error().stack ?? '').includes('computeUnitSwitchForecast')) {
            deltaReads += 1;
            return deltaReads === 1 ? -5 : Number.NaN;
          }
          return -5;
        },
      });
      const singleReadSkill: SkillDef = {
        id: 'test_r145_single_read',
        name: '单读回末',
        description: '单读检验',
        element: 'metal',
        trigger: 'on_turn_end',
        target: 'enemy_active',
        effect: 'apply_status',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [
          flipStatusEff as unknown as NonNullable<SkillDef['effects']>[number],
          flipCalmEff as unknown as NonNullable<SkillDef['effects']>[number],
        ],
      };
      Object.defineProperty(singleReadSkill, 'rowTarget', {
        enumerable: true,
        get() {
          if ((new Error().stack ?? '').includes('computeUnitSwitchForecast')) {
            rowTargetReads += 1;
            if (rowTargetReads === 1) return undefined;
            throw new Error('second rowTarget read');
          }
          return undefined;
        },
      });

      const throwCostSkill: SkillDef = {
        id: 'test_r145_throw_cost',
        name: '裂费回末',
        description: '抛错费用',
        element: 'water',
        trigger: 'on_turn_end',
        target: 'self',
        effect: 'shield',
        power: 8,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 8 }],
      };
      Object.defineProperty(throwCostSkill, 'cost', {
        enumerable: true,
        get() {
          throw new Error('hostile cost getter');
        },
      });

      const throwClanSkill: SkillDef = {
        id: 'test_r145_throw_clan',
        name: '裂族回末',
        description: '抛错族属',
        element: 'water',
        clan: 'seal',
        trigger: 'on_turn_end',
        target: 'self',
        effect: 'shield',
        power: 8,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'shield', power: 8 }],
      };
      Object.defineProperty(throwClanSkill, 'clan', {
        enumerable: true,
        get() {
          if ((new Error().stack ?? '').includes('computeUnitSwitchForecast')) {
            throw new Error('hostile clan getter');
          }
          return 'seal';
        },
      });

      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [
          ...CONTENT_PACK.skills,
          flipCostSkill,
          singleReadSkill,
          throwCostSkill,
          throwClanSkill,
        ],
      };

      const base = enterFirstBattle(14513, [
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
        { speciesId: 'seal_stele' },
      ]);
      const state: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            { ...base.party.members[0]!, spd: 30, hp: 120, maxHp: 120 },
            {
              ...base.party.members[1]!,
              hp: 120,
              maxHp: 120,
              charge: 0,
              skillIds: [
                flipCostSkill.id,
                flipCostSkill.id,
                singleReadSkill.id,
                throwCostSkill.id,
                throwClanSkill.id,
              ],
            },
            { ...base.party.members[2]!, hp: 120, maxHp: 120 },
          ],
        },
        battle: {
          ...base.battle!,
          enemies: base.battle!.enemies.map((e) => ({ ...e, hp: 150, maxHp: 150, spd: 1 })),
          enemyIntents: [],
        },
      };

      for (const s of [state, makeForcedSwitchState(state)]) {
        costReads = 0;
        rowTargetReads = 0;
        statusIdReads = 0;
        stacksReads = 0;
        deltaReads = 0;
        const tip = projectRunStateToViewModel(s, { content: customPack }).party[1]?.switchForecast?.tooltip ?? '';
        expect(costReads).toBe(1);
        expect(rowTargetReads).toBe(1);
        expect(statusIdReads).toBe(1);
        expect(stacksReads).toBe(1);
        expect(deltaReads).toBe(1);
        expect(tip).toContain('回末「单读回末」(+2鸣/降敌意5)');
        expect(tip).not.toContain('瞬变回末');
        expect(tip).not.toContain('裂费回末');
        expect(tip).not.toContain('裂族回末');
        assertCleanPlayerCopy(tip, 'toctou-and-throw');
      }
    });

    it('handles self-detonate 0-stack guard, sequential forced-switch status chains, dual on_enter + on_turn_end order, and throwing skillIds/affixes/maxCharge getters', () => {
      const selfDetShieldEot: SkillDef = {
        id: 'test_r145_self_det_shield',
        name: '化烬护身',
        description: '引爆自身烬化盾',
        element: 'fire',
        trigger: 'on_turn_end',
        target: 'ally_all',
        effect: 'shield',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [
          {
            kind: 'detonate_status',
            statusId: 'ember',
            from: 'self',
            consumeAll: true,
            powerPerStack: 6,
            bonusEffect: 'shield',
          },
        ],
      };
      const consumeEmberEot: SkillDef = {
        id: 'test_r145_consume_ember2',
        name: '二烬续燃',
        description: '需自身2烬回末获盾',
        element: 'fire',
        trigger: 'on_turn_end',
        target: 'self',
        effect: 'shield',
        power: 8,
        cost: { type: 'stacks', amount: 2, statusId: 'ember', from: 'self' },
        effects: [{ kind: 'shield', power: 8 }],
      };
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, selfDetShieldEot, consumeEmberEot],
      };

      const base = enterFirstBattle(
        14514,
        [
          { speciesId: 'ember_brazier' },
          { speciesId: 'seal_edict' },
          { speciesId: 'corrode_moss' },
        ],
        customPack,
      );
      const slowEnemies = base.battle!.enemies.map((e) => ({ ...e, hp: 160, maxHp: 160, spd: 1 }));

      // 1. Self detonate with 0 ember -> omitted completely matching [AUD-11R-1] & step() (0 shield, 0 events);
      // with 2 ember -> (获盾) AND drains ember so consumeEmberEot does NOT appear!
      const zeroSelfDetState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            { ...base.party.members[0]!, spd: 30, hp: 120, maxHp: 120 },
            {
              ...base.party.members[1]!,
              hp: 120,
              maxHp: 120,
              shield: 0,
              statuses: [],
              skillIds: [selfDetShieldEot.id],
            },
            { ...base.party.members[2]!, hp: 120, maxHp: 120 },
          ],
        },
        battle: { ...base.battle!, enemies: slowEnemies, enemyIntents: [] },
      };
      const afterZeroSelfDet = step(
        zeroSelfDetState,
        { type: 'switch_active', memberIndex: 1 },
        customPack,
      );
      expect(afterZeroSelfDet.party.members[1]!.shield).toBe(0);
      expect(
        afterZeroSelfDet.lastEvents.some(
          (ev) => ev.type === 'attack_resolved' && ev.skillId === selfDetShieldEot.id,
        ),
      ).toBe(false);
      for (const s of [zeroSelfDetState, makeForcedSwitchState(zeroSelfDetState)]) {
        const tip = projectRunStateToViewModel(s, { content: customPack }).party[1]?.switchForecast?.tooltip ?? '';
        expect(tip).not.toContain('化烬护身');
        expect(tip).not.toContain(' · 回末「');
      }

      // Paired fizzled standalone detonate + real on_turn_end emits ONLY the active passive without dangling separator
      const pairedFizzleState: RunState = {
        ...zeroSelfDetState,
        party: {
          ...zeroSelfDetState.party,
          members: [
            zeroSelfDetState.party.members[0]!,
            {
              ...zeroSelfDetState.party.members[1]!,
              skillIds: [selfDetShieldEot.id, 'seal_rebound'],
            },
            zeroSelfDetState.party.members[2]!,
          ],
        },
      };
      for (const s of [pairedFizzleState, makeForcedSwitchState(pairedFizzleState)]) {
        const tip = projectRunStateToViewModel(s, { content: customPack }).party[1]?.switchForecast?.tooltip ?? '';
        expect(tip).toContain('回末「碑纹余震」(获盾/+1印)');
        expect(tip).not.toContain('化烬护身');
        expect(tip).not.toContain('、回末「');
      }

      const twoEmberDetState: RunState = {
        ...zeroSelfDetState,
        party: {
          ...zeroSelfDetState.party,
          members: [
            zeroSelfDetState.party.members[0]!,
            {
              ...zeroSelfDetState.party.members[1]!,
              statuses: [{ id: 'ember', stacks: 2, duration: -1 }],
              skillIds: [selfDetShieldEot.id, consumeEmberEot.id],
            },
            zeroSelfDetState.party.members[2]!,
          ],
        },
      };
      for (const s of [twoEmberDetState, makeForcedSwitchState(twoEmberDetState)]) {
        const tip = projectRunStateToViewModel(s, { content: customPack }).party[1]?.switchForecast?.tooltip ?? '';
        expect(tip).toContain('回末「化烬护身」(获盾)');
        expect(tip).not.toContain('全队护盾');
        expect(tip).not.toContain('二烬续燃');
      }

      // 2. Active pause + bench on_enter + bench on_turn_end all present in exact chronological order
      const dualPassiveState: RunState = {
        ...zeroSelfDetState,
        party: {
          ...zeroSelfDetState.party,
          members: [
            zeroSelfDetState.party.members[0]!,
            {
              ...zeroSelfDetState.party.members[1]!,
              skillIds: ['seal_etch', 'seal_decree', 'seal_rebound'],
            },
            zeroSelfDetState.party.members[2]!,
          ],
        },
      };
      const dualTip =
        projectRunStateToViewModel(dualPassiveState, { content: customPack }).party[1]
          ?.switchForecast?.tooltip ?? '';
      expect(dualTip).toContain(
        ' · 离阵停回末「鼓风炽铜」 · 入场「敕令镇殿」(获盾/+2印/降敌意8) · 回末「碑纹余震」(获盾/+1印) · 招式：',
      );
      assertCleanPlayerCopy(dualTip, 'dual-enter-and-eot');

      // 3. Throwing affixes & maxCharge on forced switch preserves base tags without throwing
      const hostileMember: CreatureInstance = {
        ...base.party.members[1]!,
        hp: 120,
        maxHp: 120,
        skillIds: ['seal_rebound', 'corrode_seep'],
      };
      Object.defineProperty(hostileMember, 'affixes', {
        enumerable: true,
        get() {
          if ((new Error().stack ?? '').includes('formatBenchOnTurnEndPassiveSummary')) {
            throw new Error('hostile affixes');
          }
          return [];
        },
      });
      Object.defineProperty(hostileMember, 'maxCharge', {
        enumerable: true,
        get() {
          if ((new Error().stack ?? '').includes('formatBenchOnTurnEndPassiveSummary')) {
            throw new Error('hostile maxCharge');
          }
          return 4;
        },
      });
      const hostileActive: CreatureInstance = {
        ...base.party.members[0]!,
        hp: 120,
        maxHp: 120,
      };
      Object.defineProperty(hostileActive, 'skillIds', {
        enumerable: true,
        get() {
          if ((new Error().stack ?? '').includes('formatActiveOnTurnEndPauseSummary')) {
            throw new Error('hostile active skillIds');
          }
          return ['ember_stoke'];
        },
      });
      const hostileState: RunState = {
        ...zeroSelfDetState,
        party: {
          ...zeroSelfDetState.party,
          members: [hostileActive, hostileMember, zeroSelfDetState.party.members[2]!],
        },
      };
      const forcedHostileTip =
        projectRunStateToViewModel(makeForcedSwitchState(hostileState), { content: customPack })
          .party[1]?.switchForecast?.tooltip ?? '';
      expect(forcedHostileTip).toContain('回末「碑纹余震」(获盾/+1印)、回末「夜露暗侵」(群伤/+1蚀)');
      const normalHostileTip =
        projectRunStateToViewModel(hostileState, { content: customPack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(normalHostileTip).not.toContain('离阵停回末');
      assertCleanPlayerCopy(forcedHostileTip, 'forced-hostile-getters');
      assertCleanPlayerCopy(normalHostileTip, 'normal-hostile-getters');
    });
  });

  describe('(g) Fast-path structure & static redline compliance on src/ui/liveAdapter.ts', () => {
    it('hoists formatOnTurnEndRecordToSummary, formatBenchOnTurnEndPassiveSummary, formatActiveOnTurnEndPauseSummary and keeps liveAdapter.ts redline-clean', () => {
      const src = fs.readFileSync(path.resolve(WORKTREE_ROOT, 'src/ui/liveAdapter.ts'), 'utf8');
      expect(src).toContain('function formatOnTurnEndRecordToSummary(');
      expect(src).toContain('function formatBenchOnTurnEndPassiveSummary(');
      expect(src).toContain('function formatActiveOnTurnEndPauseSummary(');
      const fnStart = src.indexOf('function formatBenchOnTurnEndPassiveSummary(');
      expect(fnStart).toBeGreaterThan(0);
      const fnHead = src.slice(fnStart, fnStart + 500);
      expect(fnHead).toContain('if (simResult.benchOnTurnEndSimulated === true)');

      expect(src).not.toMatch(ENG_STAT_RE);
      expect(src).not.toMatch(SLANG_RE);
      expect(src).not.toMatch(/from\s+['"]\.\.\/sim\/(?:battle|boss)\//);
      expect(src).not.toMatch(/\bMath\.random\b/);
      expect(src).not.toMatch(/@ts-ignore|@ts-expect-error|eslint-disable/);
      expect(src).not.toMatch(/:\s*any\b|\bas\s+any\b|<any>/);
      expect(src).not.toContain('★');
      expect(findForbiddenTerm(src)).toBeNull();
    });
  });

  describe('(h) Audit 4-category hardening: [AUD-11R-1] maxCharge parity, stacks-cost TOCTOU, & 64-cap sparse Proxy bounds', () => {
    function createTrackedSparseArrayProxy<T>(
      length: number,
      entries: ReadonlyArray<readonly [number, T]>,
    ): {
      readonly proxy: readonly T[];
      readonly getNumericGetCount: () => number;
      readonly getTotalNumericAccesses: () => number;
      readonly didTouchIndex: (index: number) => boolean;
      readonly reset: () => void;
    } {
      const backing: T[] = [];
      backing.length = length;
      for (const [idx, val] of entries) {
        backing[idx] = val;
      }
      let numericGetCount = 0;
      let numericHasCount = 0;
      let numericOwnDescCount = 0;
      const touched = new Set<number>();
      const recordIdx = (prop: string | symbol): number | null => {
        if (typeof prop !== 'string') return null;
        if (!/^(?:0|[1-9]\d*)$/.test(prop)) return null;
        const n = Number(prop);
        if (!Number.isSafeInteger(n)) return null;
        touched.add(n);
        return n;
      };
      const proxy = new Proxy(backing, {
        get(target, prop, receiver): unknown {
          if (recordIdx(prop) !== null) {
            numericGetCount += 1;
          }
          return Reflect.get(target, prop, receiver);
        },
        has(target, prop): boolean {
          if (recordIdx(prop) !== null) {
            numericHasCount += 1;
          }
          return Reflect.has(target, prop);
        },
        getOwnPropertyDescriptor(target, prop): PropertyDescriptor | undefined {
          if (recordIdx(prop) !== null) {
            numericOwnDescCount += 1;
          }
          return Reflect.getOwnPropertyDescriptor(target, prop);
        },
      });
      return {
        proxy,
        getNumericGetCount: () => numericGetCount,
        getTotalNumericAccesses: () => numericGetCount + numericHasCount + numericOwnDescCount,
        didTouchIndex: (index: number) => touched.has(index),
        reset: () => {
          numericGetCount = 0;
          numericHasCount = 0;
          numericOwnDescCount = 0;
          touched.clear();
        },
      };
    }

    it('enforces [AUD-11R-1] benchUnit.maxCharge & activeUnit.maxCharge <= 1 read and throwing safety across multi on_turn_end charge skills', () => {
      const eotSelfCharge: SkillDef = {
        id: 'test_r145_h_self_charge',
        name: '回末蓄势',
        description: '回末自身获充能',
        element: 'metal',
        trigger: 'on_turn_end',
        target: 'self',
        effect: 'shield',
        power: 5,
        chargeGain: 1,
        cost: { type: 'none', amount: 0 },
        effects: [
          { kind: 'shield', power: 5 },
          { kind: 'gain_charge', amount: 1 },
        ],
      };
      const eotAllCharge: SkillDef = {
        id: 'test_r145_h_all_charge',
        name: '全阵聚灵',
        description: '回末全队充能',
        element: 'water',
        trigger: 'on_turn_end',
        target: 'ally_all',
        effect: 'heal',
        power: 3,
        cost: { type: 'charge', amount: 2 },
        effects: [
          { kind: 'heal', power: 3 },
          { kind: 'gain_charge', amount: 1 },
        ],
      };
      const pack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, eotSelfCharge, eotAllCharge],
      };
      const base = enterFirstBattle(
        14521,
        [
          { speciesId: 'ember_brazier' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'seal_stele' },
        ],
        pack,
      );
      const slowEnemies = base.battle!.enemies.map((e) => ({ ...e, hp: 160, maxHp: 160, spd: 1 }));

      // 1. Single-read verification (<= 1 read of benchUnit.maxCharge & activeUnit.maxCharge in voluntary & forced switch)
      let benchMaxChargeReads = 0;
      let activeMaxChargeReads = 0;
      const countedActive: CreatureInstance = {
        ...base.party.members[0]!,
        hp: 120,
        maxHp: 120,
        spd: 30,
        charge: 1,
      };
      Object.defineProperty(countedActive, 'maxCharge', {
        enumerable: true,
        get() {
          activeMaxChargeReads += 1;
          return 4;
        },
      });
      const countedBench: CreatureInstance = {
        ...base.party.members[1]!,
        hp: 120,
        maxHp: 120,
        charge: 0,
        skillIds: [eotSelfCharge.id, eotAllCharge.id],
      };
      Object.defineProperty(countedBench, 'maxCharge', {
        enumerable: true,
        get() {
          benchMaxChargeReads += 1;
          return 4;
        },
      });
      const countedState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [countedActive, countedBench, base.party.members[2]!],
        },
        battle: { ...base.battle!, enemies: slowEnemies, enemyIntents: [] },
      };

      for (const s of [countedState, makeForcedSwitchState(countedState)]) {
        benchMaxChargeReads = 0;
        activeMaxChargeReads = 0;
        const tip = projectRunStateToViewModel(s, { content: pack }).party[1]?.switchForecast?.tooltip ?? '';
        expect(benchMaxChargeReads).toBeLessThanOrEqual(1);
        expect(activeMaxChargeReads).toBeLessThanOrEqual(1);
        expect(tip).toContain('回末「回末蓄势」(获盾/+2充能)、回末「全阵聚灵」(全队回血/全队充能)');
        assertCleanPlayerCopy(tip, 'maxCharge-single-read');
      }

      // 2. Throwing benchUnit.maxCharge & activeUnit.maxCharge getters never crash and repair safely to 3
      const makeThrowingMaxChargeUnit = (
        src: CreatureInstance,
        hpOverride?: number,
      ): CreatureInstance => {
        const copy: CreatureInstance = {
          ...src,
          ...(hpOverride !== undefined ? { hp: hpOverride } : {}),
        };
        Object.defineProperty(copy, 'maxCharge', {
          enumerable: true,
          get() {
            throw new Error('throwing maxCharge');
          },
        });
        return copy;
      };
      const throwingVoluntaryState: RunState = {
        ...countedState,
        party: {
          ...countedState.party,
          members: [
            makeThrowingMaxChargeUnit(base.party.members[0]!, 120),
            makeThrowingMaxChargeUnit({
              ...base.party.members[1]!,
              hp: 120,
              maxHp: 120,
              charge: 0,
              skillIds: [eotSelfCharge.id, eotAllCharge.id],
            }),
            base.party.members[2]!,
          ],
        },
      };
      const throwingForcedState: RunState = {
        ...countedState,
        party: {
          ...countedState.party,
          activeIndex: 0,
          members: [
            makeThrowingMaxChargeUnit(base.party.members[0]!, 0),
            makeThrowingMaxChargeUnit({
              ...base.party.members[1]!,
              hp: 120,
              maxHp: 120,
              charge: 0,
              skillIds: [eotSelfCharge.id, eotAllCharge.id],
            }),
            base.party.members[2]!,
          ],
        },
      };
      for (const s of [throwingVoluntaryState, throwingForcedState]) {
        let tip = '';
        expect(() => {
          tip = projectRunStateToViewModel(s, { content: pack }).party[1]?.switchForecast?.tooltip ?? '';
        }).not.toThrow();
        expect(tip).toContain('回末「回末蓄势」(获盾/+2充能)、回末「全阵聚灵」(全队回血/全队充能)');
        assertCleanPlayerCopy(tip, 'maxCharge-throwing');
      }
    });

    it('reads stacks-cost detonate_status effect getters strictly once (voluntary & forced) and omits standalone 0-stack target detonate matching step()', () => {
      let kindReads = 0;
      let statusIdReads = 0;
      let fromReads = 0;
      const flipDetEff: Record<string, unknown> = {
        powerPerStack: 6,
        consumeAll: true,
        bonusEffect: 'weakness',
      };
      Object.defineProperty(flipDetEff, 'kind', {
        enumerable: true,
        get() {
          if ((new Error().stack ?? '').includes('computeUnitSwitchForecast')) {
            kindReads += 1;
            return kindReads === 1 ? 'detonate_status' : 'heal';
          }
          return 'detonate_status';
        },
      });
      Object.defineProperty(flipDetEff, 'statusId', {
        enumerable: true,
        get() {
          if ((new Error().stack ?? '').includes('computeUnitSwitchForecast')) {
            statusIdReads += 1;
            return statusIdReads === 1 ? 'seal' : '__proto__';
          }
          return 'seal';
        },
      });
      Object.defineProperty(flipDetEff, 'from', {
        enumerable: true,
        get() {
          if ((new Error().stack ?? '').includes('computeUnitSwitchForecast')) {
            fromReads += 1;
            return fromReads === 1 ? 'target' : 'self';
          }
          return 'target';
        },
      });
      const stackDetEot: SkillDef = {
        id: 'test_r145_h_stack_det_toctou',
        name: '单读引印',
        description: '需敌1印引爆',
        element: 'earth',
        trigger: 'on_turn_end',
        target: 'enemy_active',
        effect: 'damage',
        power: 0,
        cost: { type: 'stacks', amount: 1, statusId: 'seal', from: 'target' },
        effects: [flipDetEff as unknown as NonNullable<SkillDef['effects']>[number]],
      };
      const standaloneTargetDetEot: SkillDef = {
        id: 'test_r145_h_target_det_zero',
        name: '空印孤爆',
        description: '引爆敌全阵印记',
        element: 'earth',
        trigger: 'on_turn_end',
        target: 'enemy_all',
        effect: 'damage',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [
          {
            kind: 'detonate_status',
            statusId: 'seal',
            from: 'target',
            consumeAll: true,
            powerPerStack: 8,
            bonusEffect: 'weakness',
          },
        ],
      };
      const pack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, stackDetEot, standaloneTargetDetEot],
      };
      const base = enterFirstBattle(
        14522,
        [{ speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }],
        pack,
      );
      const foeWithSeal: CreatureInstance = {
        ...base.battle!.enemies[0]!,
        hp: 160,
        maxHp: 160,
        spd: 1,
        statuses: [{ id: 'seal', stacks: 2, duration: -1 }],
      };
      const toctouState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            { ...base.party.members[0]!, spd: 30, hp: 120, maxHp: 120 },
            {
              ...base.party.members[1]!,
              hp: 120,
              maxHp: 120,
              skillIds: [stackDetEot.id],
            },
          ],
        },
        battle: { ...base.battle!, enemies: [foeWithSeal], enemyIntents: [] },
      };

      for (const s of [toctouState, makeForcedSwitchState(toctouState)]) {
        kindReads = 0;
        statusIdReads = 0;
        fromReads = 0;
        const tip = projectRunStateToViewModel(s, { content: pack }).party[1]?.switchForecast?.tooltip ?? '';
        expect(kindReads).toBe(1);
        expect(statusIdReads).toBe(1);
        expect(fromReads).toBe(1);
        expect(tip).toContain('回末「单读引印」(回末伤/虚弱)');
        assertCleanPlayerCopy(tip, 'stacks-det-toctou');
      }

      // Standalone enemy_all target detonate with 0 seal omitted completely matching step(); shown with >=1 seal
      const zeroTargetDetState: RunState = {
        ...toctouState,
        party: {
          ...toctouState.party,
          members: [
            toctouState.party.members[0]!,
            { ...toctouState.party.members[1]!, skillIds: [standaloneTargetDetEot.id] },
          ],
        },
        battle: {
          ...toctouState.battle!,
          enemies: [{ ...foeWithSeal, statuses: [] }],
        },
      };
      const afterZeroStep = step(zeroTargetDetState, { type: 'switch_active', memberIndex: 1 }, pack);
      expect(
        afterZeroStep.lastEvents.some(
          (ev) => ev.type === 'attack_resolved' && ev.skillId === standaloneTargetDetEot.id,
        ),
      ).toBe(false);
      for (const s of [zeroTargetDetState, makeForcedSwitchState(zeroTargetDetState)]) {
        const tip = projectRunStateToViewModel(s, { content: pack }).party[1]?.switchForecast?.tooltip ?? '';
        expect(tip).not.toContain('空印孤爆');
        expect(tip).not.toContain('回末「');
      }
      const stackedTargetDetState: RunState = {
        ...zeroTargetDetState,
        battle: { ...zeroTargetDetState.battle!, enemies: [foeWithSeal] },
      };
      for (const s of [stackedTargetDetState, makeForcedSwitchState(stackedTargetDetState)]) {
        const tip = projectRunStateToViewModel(s, { content: pack }).party[1]?.switchForecast?.tooltip ?? '';
        expect(tip).toContain('回末「空印孤爆」(群伤/虚弱)');
      }
    });

    it('enforces 64-cap sparse Proxy bounds & hasOwnProperty guards across effects, skillIds, statuses, and party.members with 0 throws', () => {
      // 1. Sparse def.effects (length 10_000, [135, shield]) for both none-cost & stacks-cost on_turn_end (voluntary & forced)
      const sparseEffectsEmpty = createTrackedSparseArrayProxy<
        NonNullable<SkillDef['effects']>[number]
      >(10_000, [[135, { kind: 'shield', power: 20 }]]);
      const sparseEffectsValidHead = createTrackedSparseArrayProxy<
        NonNullable<SkillDef['effects']>[number]
      >(10_000, [
        [0, { kind: 'shield', power: 10 }],
        [135, { kind: 'damage', power: 50 }],
      ]);
      const sparseEffectsStackCost = createTrackedSparseArrayProxy<
        NonNullable<SkillDef['effects']>[number]
      >(10_000, [
        [
          135,
          {
            kind: 'detonate_status',
            statusId: 'ember',
            from: 'self',
            consumeAll: true,
            powerPerStack: 10,
            bonusEffect: 'shield',
          },
        ],
      ]);

      const sparseNoneSkill: SkillDef = {
        id: 'test_r145_h_sparse_eff_none',
        name: '稀效回末',
        description: '稀疏效果测试',
        element: 'earth',
        trigger: 'on_turn_end',
        target: 'self',
        effect: 'shield',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: sparseEffectsEmpty.proxy as NonNullable<SkillDef['effects']>,
      };
      const sparseHeadSkill: SkillDef = {
        id: 'test_r145_h_sparse_eff_head',
        name: '首效稀阵',
        description: '首元素有效稀疏测试',
        element: 'earth',
        trigger: 'on_turn_end',
        target: 'self',
        effect: 'shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: sparseEffectsValidHead.proxy as NonNullable<SkillDef['effects']>,
      };
      const sparseStackSkill: SkillDef = {
        id: 'test_r145_h_sparse_eff_stack',
        name: '稀效燃烬',
        description: '层数费用稀疏效果测试',
        element: 'fire',
        trigger: 'on_turn_end',
        target: 'self',
        effect: 'shield',
        power: 0,
        cost: { type: 'stacks', amount: 1, statusId: 'ember', from: 'self' },
        effects: sparseEffectsStackCost.proxy as NonNullable<SkillDef['effects']>,
      };
      const allChargeEot: SkillDef = {
        id: 'test_r145_h_sparse_all_charge',
        name: '稀阵聚气',
        description: '全队充能',
        element: 'water',
        trigger: 'on_turn_end',
        target: 'ally_all',
        effect: 'shield',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'gain_charge', amount: 1 }],
      };
      const selfEmberDetEot: SkillDef = {
        id: 'test_r145_h_sparse_ember_det',
        name: '稀烬空爆',
        description: '引爆自身烬',
        element: 'fire',
        trigger: 'on_turn_end',
        target: 'self',
        effect: 'shield',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [
          {
            kind: 'detonate_status',
            statusId: 'ember',
            from: 'self',
            consumeAll: true,
            powerPerStack: 6,
            bonusEffect: 'shield',
          },
        ],
      };

      const pack: ContentPack = {
        ...CONTENT_PACK,
        skills: [
          ...CONTENT_PACK.skills,
          sparseNoneSkill,
          sparseHeadSkill,
          sparseStackSkill,
          allChargeEot,
          selfEmberDetEot,
        ],
      };
      const base = enterFirstBattle(
        14523,
        [
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
          { speciesId: 'seal_stele' },
        ],
        pack,
      );
      const slowEnemies = base.battle!.enemies.map((e) => ({
        ...e,
        element: 'earth' as const,
        hp: 160,
        maxHp: 160,
        spd: 1,
        statuses: [],
      }));

      // (1a) Empty-head sparse def.effects (none cost): numericGetCount === 0, totalNumericAccesses <= 64, !didTouchIndex(135)
      const sparseEffNoneState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            { ...base.party.members[0]!, spd: 30, hp: 120, maxHp: 120 },
            { ...base.party.members[1]!, hp: 120, maxHp: 120, skillIds: [sparseNoneSkill.id] },
            { ...base.party.members[2]!, hp: 120, maxHp: 120 },
          ],
        },
        battle: {
          ...base.battle!,
          enemies: slowEnemies,
          enemyIntents: [],
          maxPactAttempts: 0,
        },
      };
      for (const s of [sparseEffNoneState, makeForcedSwitchState(sparseEffNoneState)]) {
        sparseEffectsEmpty.reset();
        let tip = '';
        expect(() => {
          tip = projectRunStateToViewModel(s, { content: pack }).party[1]?.switchForecast?.tooltip ?? '';
        }).not.toThrow();
        expect(tip).not.toContain('(获盾)');
        expect(tip).not.toContain('稀效回末');
        expect(sparseEffectsEmpty.getNumericGetCount()).toBe(0);
        expect(sparseEffectsEmpty.getTotalNumericAccesses()).toBeLessThanOrEqual(64);
        expect(sparseEffectsEmpty.didTouchIndex(135)).toBe(false);
      }
      // Also verify with pact setup hint enabled (full battle projection): still 0 numeric gets & never touches 135
      sparseEffectsEmpty.reset();
      expect(() => {
        projectRunStateToViewModel(
          { ...sparseEffNoneState, battle: { ...base.battle!, enemies: slowEnemies, enemyIntents: [] } },
          { content: pack },
        );
      }).not.toThrow();
      expect(sparseEffectsEmpty.getNumericGetCount()).toBe(0);
      expect(sparseEffectsEmpty.didTouchIndex(135)).toBe(false);

      // (1b) Valid index-0 + hole + index-135 def.effects: numericGetCount <= 1, totalNumericAccesses <= 65, !didTouchIndex(135)
      const sparseEffHeadState: RunState = {
        ...sparseEffNoneState,
        party: {
          ...sparseEffNoneState.party,
          members: [
            sparseEffNoneState.party.members[0]!,
            { ...sparseEffNoneState.party.members[1]!, skillIds: [sparseHeadSkill.id] },
            sparseEffNoneState.party.members[2]!,
          ],
        },
      };
      for (const s of [sparseEffHeadState, makeForcedSwitchState(sparseEffHeadState)]) {
        sparseEffectsValidHead.reset();
        let tip = '';
        expect(() => {
          tip = projectRunStateToViewModel(s, { content: pack }).party[1]?.switchForecast?.tooltip ?? '';
        }).not.toThrow();
        expect(tip).toContain('回末「首效稀阵」(获盾)');
        expect(tip).not.toContain('回末伤');
        expect(sparseEffectsValidHead.getNumericGetCount()).toBeLessThanOrEqual(1);
        expect(sparseEffectsValidHead.getTotalNumericAccesses()).toBeLessThanOrEqual(65);
        expect(sparseEffectsValidHead.didTouchIndex(135)).toBe(false);
      }

      // (1c) Empty-head sparse def.effects with stacks cost (single-pass voluntary & forced!): numericGetCount === 0, totalNumericAccesses <= 64
      const sparseEffStackState: RunState = {
        ...sparseEffNoneState,
        party: {
          ...sparseEffNoneState.party,
          members: [
            sparseEffNoneState.party.members[0]!,
            {
              ...sparseEffNoneState.party.members[1]!,
              statuses: [{ id: 'ember', stacks: 2, duration: -1 }],
              skillIds: [sparseStackSkill.id],
            },
            sparseEffNoneState.party.members[2]!,
          ],
        },
      };
      for (const s of [sparseEffStackState, makeForcedSwitchState(sparseEffStackState)]) {
        sparseEffectsStackCost.reset();
        let tip = '';
        expect(() => {
          tip = projectRunStateToViewModel(s, { content: pack }).party[1]?.switchForecast?.tooltip ?? '';
        }).not.toThrow();
        expect(tip).not.toContain('(获盾)');
        expect(tip).not.toContain('稀效燃烬');
        expect(sparseEffectsStackCost.getNumericGetCount()).toBe(0);
        expect(sparseEffectsStackCost.getTotalNumericAccesses()).toBeLessThanOrEqual(64);
        expect(sparseEffectsStackCost.didTouchIndex(135)).toBe(false);
      }

      // (2) Sparse benchUnit.skillIds (length 10_000, [135, 'seal_rebound']):
      //     unconditional across entire projectRunStateToViewModel -> 0 numeric gets, !didTouchIndex(135);
      //     scoped to formatBenchOnTurnEndPassiveSummary -> totalNumericAccesses <= 64!
      const sparseBenchSkillsUncond = createTrackedSparseArrayProxy<string>(10_000, [
        [135, 'seal_rebound'],
      ]);
      const sparseBenchSkillsState: RunState = {
        ...sparseEffNoneState,
        party: {
          ...sparseEffNoneState.party,
          members: [
            sparseEffNoneState.party.members[0]!,
            {
              ...sparseEffNoneState.party.members[1]!,
              skillIds: sparseBenchSkillsUncond.proxy as string[],
            },
            sparseEffNoneState.party.members[2]!,
          ],
        },
      };
      for (const s of [sparseBenchSkillsState, makeForcedSwitchState(sparseBenchSkillsState)]) {
        sparseBenchSkillsUncond.reset();
        let tip = '';
        expect(() => {
          tip = projectRunStateToViewModel(s, { content: pack }).party[1]?.switchForecast?.tooltip ?? '';
        }).not.toThrow();
        expect(tip).not.toContain('碑纹余震');
        expect(sparseBenchSkillsUncond.getNumericGetCount()).toBe(0);
        expect(sparseBenchSkillsUncond.didTouchIndex(135)).toBe(false);
      }

      const sparseBenchSkillsScoped = createTrackedSparseArrayProxy<string>(10_000, [
        [135, 'seal_rebound'],
      ]);
      const scopedBenchMember: CreatureInstance = { ...sparseEffNoneState.party.members[1]! };
      Object.defineProperty(scopedBenchMember, 'skillIds', {
        enumerable: true,
        get() {
          if ((new Error().stack ?? '').includes('formatBenchOnTurnEndPassiveSummary')) {
            return sparseBenchSkillsScoped.proxy;
          }
          return ['corrode_ooze'];
        },
      });
      const scopedBenchState: RunState = makeForcedSwitchState({
        ...sparseEffNoneState,
        party: {
          ...sparseEffNoneState.party,
          members: [
            sparseEffNoneState.party.members[0]!,
            scopedBenchMember,
            sparseEffNoneState.party.members[2]!,
          ],
        },
      });
      const scopedBenchTip =
        projectRunStateToViewModel(scopedBenchState, { content: pack }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(scopedBenchTip).not.toContain('碑纹余震');
      expect(sparseBenchSkillsScoped.getNumericGetCount()).toBe(0);
      expect(sparseBenchSkillsScoped.getTotalNumericAccesses()).toBeLessThanOrEqual(64);
      expect(sparseBenchSkillsScoped.didTouchIndex(135)).toBe(false);

      // (3) Sparse activeUnit.skillIds in formatActiveOnTurnEndPauseSummary:
      //     empty head [135, 'ember_stoke'] -> 0 gets, <= 64 total accesses;
      //     valid index 0 [0, 'ember_stoke'], [135, 'seal_rebound'] -> <= 1 get, <= 65 total accesses, omits 碑纹余震!
      const sparseActiveSkillsEmpty = createTrackedSparseArrayProxy<string>(10_000, [
        [135, 'ember_stoke'],
      ]);
      const sparseActiveMemberEmpty: CreatureInstance = { ...sparseEffNoneState.party.members[0]! };
      Object.defineProperty(sparseActiveMemberEmpty, 'skillIds', {
        enumerable: true,
        get() {
          if ((new Error().stack ?? '').includes('formatActiveOnTurnEndPauseSummary')) {
            return sparseActiveSkillsEmpty.proxy;
          }
          return ['corrode_ooze'];
        },
      });
      const sparseActiveTip1 =
        projectRunStateToViewModel(
          {
            ...sparseEffNoneState,
            party: {
              ...sparseEffNoneState.party,
              members: [
                sparseActiveMemberEmpty,
                { ...sparseEffNoneState.party.members[1]!, skillIds: ['corrode_ooze'] },
              ],
            },
          },
          { content: pack },
        ).party[1]?.switchForecast?.tooltip ?? '';
      expect(sparseActiveTip1).not.toContain('离阵停回末');
      expect(sparseActiveSkillsEmpty.getNumericGetCount()).toBe(0);
      expect(sparseActiveSkillsEmpty.getTotalNumericAccesses()).toBeLessThanOrEqual(64);
      expect(sparseActiveSkillsEmpty.didTouchIndex(135)).toBe(false);

      const sparseActiveSkillsHead = createTrackedSparseArrayProxy<string>(10_000, [
        [0, 'ember_stoke'],
        [135, 'seal_rebound'],
      ]);
      const sparseActiveMemberHead: CreatureInstance = { ...sparseEffNoneState.party.members[0]! };
      Object.defineProperty(sparseActiveMemberHead, 'skillIds', {
        enumerable: true,
        get() {
          if ((new Error().stack ?? '').includes('formatActiveOnTurnEndPauseSummary')) {
            return sparseActiveSkillsHead.proxy;
          }
          return ['ember_stoke'];
        },
      });
      const sparseActiveTip2 =
        projectRunStateToViewModel(
          {
            ...sparseEffNoneState,
            party: {
              ...sparseEffNoneState.party,
              members: [
                sparseActiveMemberHead,
                { ...sparseEffNoneState.party.members[1]!, skillIds: ['corrode_ooze'] },
              ],
            },
          },
          { content: pack },
        ).party[1]?.switchForecast?.tooltip ?? '';
      expect(sparseActiveTip2).toContain('离阵停回末「鼓风炽铜」');
      expect(sparseActiveTip2).not.toContain('碑纹余震');
      expect(sparseActiveSkillsHead.getNumericGetCount()).toBeLessThanOrEqual(1);
      expect(sparseActiveSkillsHead.getTotalNumericAccesses()).toBeLessThanOrEqual(65);
      expect(sparseActiveSkillsHead.didTouchIndex(135)).toBe(false);

      // (4) Sparse benchUnit.statuses (length 10_000, [135, ember: 3]) -> 0 gets, !didTouchIndex(135), no phantom detonate!
      const sparseStatuses = createTrackedSparseArrayProxy<CreatureInstance['statuses'][number]>(
        10_000,
        [[135, { id: 'ember', stacks: 3, duration: -1 }]],
      );
      const sparseStatusState: RunState = {
        ...sparseEffNoneState,
        party: {
          ...sparseEffNoneState.party,
          members: [
            sparseEffNoneState.party.members[0]!,
            {
              ...sparseEffNoneState.party.members[1]!,
              statuses: sparseStatuses.proxy as CreatureInstance['statuses'],
              skillIds: [selfEmberDetEot.id],
            },
            sparseEffNoneState.party.members[2]!,
          ],
        },
      };
      for (const s of [sparseStatusState, makeForcedSwitchState(sparseStatusState)]) {
        sparseStatuses.reset();
        let tip = '';
        expect(() => {
          tip = projectRunStateToViewModel(s, { content: pack }).party[1]?.switchForecast?.tooltip ?? '';
        }).not.toThrow();
        expect(tip).not.toContain('稀烬空爆');
        expect(sparseStatuses.getNumericGetCount()).toBe(0);
        expect(sparseStatuses.didTouchIndex(135)).toBe(false);
      }

      // (5) Sparse state.party.members in forced-switch ally_all gain_charge (bench charge-locked, unlocked ally at index 135)
      const unlockedFarAlly: CreatureInstance = {
        ...sparseEffNoneState.party.members[2]!,
        uid: 'r145_far_unlocked_ally',
        hp: 100,
        maxHp: 100,
        statuses: [],
      };
      const sparseMembersTracker = createTrackedSparseArrayProxy<CreatureInstance>(10_000, [
        [135, unlockedFarAlly],
      ]);
      const lockedBench: CreatureInstance = {
        ...sparseEffNoneState.party.members[1]!,
        hp: 120,
        maxHp: 120,
        statuses: [{ id: 'charge_lock', stacks: 1, duration: 1 }],
        skillIds: [allChargeEot.id],
      };
      const forcedPartyProxy = {
        ...sparseEffNoneState.party,
        activeIndex: 0,
        members: [
          { ...sparseEffNoneState.party.members[0]!, hp: 0 },
          lockedBench,
          {
            ...sparseEffNoneState.party.members[2]!,
            hp: 100,
            maxHp: 100,
            statuses: [{ id: 'charge_lock', stacks: 1, duration: 1 }],
          },
        ],
      };
      const originalForcedMembers = forcedPartyProxy.members;
      Object.defineProperty(forcedPartyProxy, 'members', {
        enumerable: true,
        get() {
          if ((new Error().stack ?? '').includes('formatBenchOnTurnEndPassiveSummary')) {
            return sparseMembersTracker.proxy;
          }
          return originalForcedMembers;
        },
      });
      const sparseMembersTip =
        projectRunStateToViewModel(
          { ...sparseEffNoneState, party: forcedPartyProxy },
          { content: pack },
        ).party[1]?.switchForecast?.tooltip ?? '';
      expect(sparseMembersTip).not.toContain('全队充能');
      expect(sparseMembersTracker.getNumericGetCount()).toBe(0);
      expect(sparseMembersTracker.getTotalNumericAccesses()).toBeLessThanOrEqual(64);
      expect(sparseMembersTracker.didTouchIndex(135)).toBe(false);

      // (6) Throwing .length Proxy on def.effects & benchUnit.skillIds & statuses -> 0 throws, fails closed cleanly
      const throwingLengthProxy = new Proxy(['seal_rebound'], {
        get(target, prop, receiver) {
          if (prop === 'length') {
            throw new Error('throwing length');
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      const throwingEffectsSkill: SkillDef = {
        ...sparseNoneSkill,
        id: 'test_r145_h_throw_len_eff',
        name: '抛长回末',
        effects: throwingLengthProxy as unknown as NonNullable<SkillDef['effects']>,
      };
      const packThrowLen: ContentPack = { ...pack, skills: [...pack.skills, throwingEffectsSkill] };
      const throwLenState: RunState = {
        ...sparseEffNoneState,
        party: {
          ...sparseEffNoneState.party,
          members: [
            sparseEffNoneState.party.members[0]!,
            {
              ...sparseEffNoneState.party.members[1]!,
              skillIds: [throwingEffectsSkill.id],
              statuses: throwingLengthProxy as unknown as CreatureInstance['statuses'],
            },
            sparseEffNoneState.party.members[2]!,
          ],
        },
      };
      for (const s of [throwLenState, makeForcedSwitchState(throwLenState)]) {
        let tip = '';
        expect(() => {
          tip = projectRunStateToViewModel(s, { content: packThrowLen }).party[1]?.switchForecast?.tooltip ?? '';
        }).not.toThrow();
        expect(tip).not.toContain('抛长回末');
        assertCleanPlayerCopy(tip, 'throwing-length-proxy');
      }
    });
  });

  describe('Round-2 Audit [P1-1]..[P1-4] & [P2-1]..[P2-3] strict step() parity & hostile Proxy closures', () => {
    const createBaseBattleState = (): RunState =>
      enterFirstBattle(14599, [
        { speciesId: 'corrode_moss' },
        { speciesId: 'seal_stele' },
        { speciesId: 'ember_candle' },
      ]);
    const makeUnit = (
      speciesId: string,
      uid: string,
      row: 'front' | 'back',
      overrides: Partial<CreatureInstance> = {},
    ): CreatureInstance => {
      const sp = CONTENT_PACK.species.find((s) => s.id === speciesId) ?? CONTENT_PACK.species[0]!;
      return {
        uid,
        speciesId: sp.id,
        clan: sp.clan,
        element: sp.element,
        level: 1,
        hp: sp.baseStats.maxHp,
        maxHp: sp.baseStats.maxHp,
        atk: sp.baseStats.atk,
        def: sp.baseStats.def,
        spd: sp.baseStats.spd,
        shield: 0,
        charge: 0,
        maxCharge: 3,
        weakness: 0,
        hostility: 0,
        row,
        skillIds: [...sp.skillIds],
        affixes: [],
        statuses: [],
        ...overrides,
      };
    };
    const createTrackedSparseArrayProxy = <T,>(
      length: number,
      entries: ReadonlyArray<readonly [number, T]>,
    ): {
      readonly proxy: T[];
      getTotalNumericAccesses: () => number;
    } => {
      const map = new Map<number, T>(entries);
      let totalNumericAccesses = 0;
      const target = [] as T[];
      const isIndexKey = (prop: string | symbol): number | null => {
        if (typeof prop !== 'string') return null;
        const n = Number(prop);
        return Number.isInteger(n) && n >= 0 && String(n) === prop ? n : null;
      };
      const proxy = new Proxy(target, {
        get(_t, prop, receiver) {
          if (prop === 'length') return length;
          const idx = isIndexKey(prop);
          if (idx !== null) {
            totalNumericAccesses += 1;
            return map.get(idx);
          }
          return Reflect.get(target, prop, receiver);
        },
        has(_t, prop) {
          const idx = isIndexKey(prop);
          if (idx !== null) {
            totalNumericAccesses += 1;
            return map.has(idx);
          }
          return Reflect.has(target, prop);
        },
        getOwnPropertyDescriptor(_t, prop) {
          if (prop === 'length') {
            return { value: length, writable: true, enumerable: false, configurable: false };
          }
          const idx = isIndexKey(prop);
          if (idx !== null) {
            totalNumericAccesses += 1;
            if (!map.has(idx)) return undefined;
            return { value: map.get(idx), writable: true, enumerable: true, configurable: true };
          }
          return Reflect.getOwnPropertyDescriptor(target, prop);
        },
      });
      return { proxy, getTotalNumericAccesses: () => totalNumericAccesses };
    };

    it('[P1-1] forced switch propagates post-on_enter state to formatBenchOnTurnEndPassiveSummary (oncePerBattle, battle-winning on_enter, lethal enemy on_hit counter, unlocked stacks)', () => {
      const base = createBaseBattleState();
      const slowFoe = makeUnit('seal_stele', 'foe_p11', 'front', {
        hp: 160,
        maxHp: 160,
        shield: 0,
        spd: 1,
        statuses: [],
      });

      // (1) oncePerBattle affix_carved_vein consumed by seal_decree on_enter -> seal_rebound MUST show +1印 (not +2印!)
      const benchOnce = makeUnit('seal_stele', 'bench_p11_once', 'back', {
        hp: 140,
        maxHp: 140,
        spd: 20,
        affixes: ['affix_carved_vein'],
        skillIds: ['seal_decree', 'seal_rebound'],
      });
      const forcedOnceState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [{ ...base.party.members[0]!, hp: 0 }, benchOnce, base.party.members[2]!],
        },
        battle: {
          ...base.battle!,
          enemies: [slowFoe],
          enemyIntents: [],
        },
      };
      const steppedOnce = step(forcedOnceState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
      expect(steppedOnce.battle?.triggeredOnceKeys?.some((k) => k.includes('affix_carved_vein'))).toBe(true);
      const forcedOnceTip =
        projectRunStateToViewModel(forcedOnceState, { content: CONTENT_PACK }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(forcedOnceTip).toContain('入场「敕令镇殿」(获盾/+3印/降敌意8)');
      expect(forcedOnceTip).toContain('回末「碑纹余震」(获盾/+1印)');
      expect(forcedOnceTip).not.toContain('回末「碑纹余震」(获盾/+2印)');

      // (2) on_enter kills sole 1-HP enemy -> battle ends immediately, NO phantom 回末
      const lethalEnterSkill: SkillDef = {
        id: 'test_r145_p11_lethal_enter',
        name: '入场斩敌',
        clan: 'ember',
        element: 'fire',
        trigger: 'on_enter',
        target: 'enemy_active',
        effect: 'damage',
        power: 50,
        cost: { type: 'none', amount: 0 },
        description: '入场造成高额伤害。',
        effects: [{ kind: 'damage', power: 50 }],
      };
      const pack2: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, lethalEnterSkill],
      };
      const oneHpFoe = makeUnit('seal_stele', 'foe_p11_1hp', 'front', {
        hp: 1,
        maxHp: 100,
        shield: 0,
        spd: 1,
        statuses: [],
      });
      const forcedWinState: RunState = {
        ...forcedOnceState,
        party: {
          ...forcedOnceState.party,
          members: [
            { ...base.party.members[0]!, hp: 0 },
            { ...benchOnce, affixes: [], skillIds: [lethalEnterSkill.id, 'seal_rebound'] },
            base.party.members[2]!,
          ],
        },
        battle: {
          ...base.battle!,
          enemies: [oneHpFoe],
          enemyIntents: [],
        },
      };
      const steppedWin = step(forcedWinState, { type: 'switch_active', memberIndex: 1 }, pack2);
      expect(steppedWin.phase).toBe('explore');
      const forcedWinTip =
        projectRunStateToViewModel(forcedWinState, { content: pack2 }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(forcedWinTip).not.toContain('回末「碑纹余震」');

      // (3) Bench dies to enemy on_hit counter during forced on_enter -> NO phantom 回末
      const thornyCounter: SkillDef = {
        id: 'test_r145_p11_thorns',
        name: '反棘重击',
        clan: 'seal',
        element: 'earth',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'damage',
        power: 200,
        cost: { type: 'none', amount: 0 },
        description: '受击时反击200伤害。',
        effects: [{ kind: 'damage', power: 200 }],
      };
      const pack3: ContentPack = {
        ...pack2,
        skills: [...pack2.skills, thornyCounter],
      };
      const thornyFoe = makeUnit('seal_stele', 'foe_p11_thorny', 'front', {
        hp: 200,
        maxHp: 200,
        shield: 0,
        spd: 1,
        skillIds: [thornyCounter.id],
      });
      const forcedDieState: RunState = {
        ...forcedWinState,
        party: {
          ...forcedWinState.party,
          members: [
            { ...base.party.members[0]!, hp: 0 },
            { ...benchOnce, hp: 1, shield: 0, affixes: [], skillIds: [lethalEnterSkill.id, 'seal_rebound'] },
            base.party.members[2]!,
          ],
        },
        battle: {
          ...base.battle!,
          enemies: [thornyFoe],
          enemyIntents: [],
        },
      };
      const steppedDie = step(forcedDieState, { type: 'switch_active', memberIndex: 1 }, pack3);
      expect(steppedDie.party.members[1]!.hp).toBe(0);
      const forcedDieTip =
        projectRunStateToViewModel(forcedDieState, { content: pack3 }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(forcedDieTip).not.toContain('回末「碑纹余震」');

      // (4) on_enter supplies 2 seal stacks unlocking on_turn_end stacks cost -> MUST surface 回末
      const unlockByEnterSkill: SkillDef = {
        id: 'test_r145_p11_unlock_seal2',
        name: '回末引印',
        clan: 'seal',
        element: 'earth',
        trigger: 'on_turn_end',
        target: 'enemy_active',
        effect: 'damage',
        power: 16,
        cost: { type: 'stacks', amount: 2, statusId: 'seal', from: 'target' },
        description: '耗敌2印记造成伤害。',
        effects: [{ kind: 'damage', power: 16 }],
      };
      const pack4: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, unlockByEnterSkill],
      };
      const forcedUnlockState: RunState = {
        ...forcedOnceState,
        party: {
          ...forcedOnceState.party,
          members: [
            { ...base.party.members[0]!, hp: 0 },
            { ...benchOnce, affixes: [], skillIds: ['seal_decree', unlockByEnterSkill.id] },
            base.party.members[2]!,
          ],
        },
        battle: {
          ...base.battle!,
          enemies: [slowFoe],
          enemyIntents: [],
        },
      };
      const steppedUnlock = step(forcedUnlockState, { type: 'switch_active', memberIndex: 1 }, pack4);
      expect(steppedUnlock.battle?.enemies[0]?.statuses.find((s) => s.id === 'seal')?.stacks).toBe(2);
      const forcedUnlockTip =
        projectRunStateToViewModel(forcedUnlockState, { content: pack4 }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(forcedUnlockTip).toContain('回末「回末引印」(回末伤)');
    });

    it('[P1-2] active 离阵停回末 suppresses on lethal active corrode, unaffordable/throwing cost, non-object/sparse-empty effects, and standalone 0-stack detonate_status', () => {
      const base = createBaseBattleState();
      const calmFoe = makeUnit('seal_stele', 'foe_p12_calm', 'front', {
        hp: 180,
        maxHp: 180,
        spd: 1,
        statuses: [],
      });

      // (1) Lethal active corrode (hp=4, shield=0, corrode=3 -> DoT=7 kills active BEFORE on_turn_end)
      const lethalCorrodeActive = makeUnit('ember_brazier', 'act_p12_corrode', 'front', {
        hp: 4,
        maxHp: 120,
        shield: 0,
        spd: 20,
        statuses: [{ id: 'corrode', stacks: 3, duration: 2 }],
        skillIds: ['ember_stoke'],
      });
      const lethalCorrodeState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [lethalCorrodeActive, base.party.members[1]!, base.party.members[2]!],
        },
        battle: {
          ...base.battle!,
          enemies: [calmFoe],
          enemyIntents: [],
        },
      };
      const switchedLethal = step(lethalCorrodeState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
      expect(switchedLethal.party.members[0]!.hp).toBe(0);
      const lethalCorrodeTip =
        projectRunStateToViewModel(lethalCorrodeState, { content: CONTENT_PACK }).party[1]
          ?.switchForecast?.tooltip ?? '';
      expect(lethalCorrodeTip).not.toContain('离阵停回末');

      // (2) Unaffordable hp_pct / charge / throwing cost / empty [null] effects / standalone 0-stack detonate_status
      const hpCostPauseSkill: SkillDef = {
        id: 'test_r145_p12_hppct',
        name: '燃血回末',
        clan: 'ember',
        element: 'fire',
        trigger: 'on_turn_end',
        target: 'self',
        effect: 'shield',
        power: 10,
        cost: { type: 'hp_pct', amount: 3000 },
        description: '耗30%气血获盾。',
        effects: [{ kind: 'shield', power: 10 }],
      };
      const chargeCostPauseSkill: SkillDef = {
        id: 'test_r145_p12_chg3',
        name: '满能回末',
        clan: 'seal',
        element: 'earth',
        trigger: 'on_turn_end',
        target: 'self',
        effect: 'shield',
        power: 10,
        cost: { type: 'charge', amount: 3 },
        description: '耗3充能获盾。',
        effects: [{ kind: 'shield', power: 10 }],
      };
      const throwCostPauseSkill: SkillDef = {
        ...chargeCostPauseSkill,
        id: 'test_r145_p12_throw_cost',
        name: '抛耗回末',
        get cost(): SkillDef['cost'] {
          throw new Error('hostile pause cost');
        },
      };
      const nullEffectsPauseSkill: SkillDef = {
        ...chargeCostPauseSkill,
        id: 'test_r145_p12_null_eff',
        name: '空效回末',
        cost: { type: 'none', amount: 0 },
        effects: [null as unknown as NonNullable<SkillDef['effects']>[number]],
      };
      const zeroDetonatePauseSkill: SkillDef = {
        ...chargeCostPauseSkill,
        id: 'test_r145_p12_zero_det',
        name: '空烬孤爆',
        cost: { type: 'none', amount: 0 },
        effects: [
          {
            kind: 'detonate_status',
            from: 'self',
            statusId: 'ember',
            powerPerStack: 8,
            consumeAll: true,
          },
        ],
      };
      const packP12: ContentPack = {
        ...CONTENT_PACK,
        skills: [
          ...CONTENT_PACK.skills,
          hpCostPauseSkill,
          chargeCostPauseSkill,
          throwCostPauseSkill,
          nullEffectsPauseSkill,
          zeroDetonatePauseSkill,
        ],
      };
      const gatedActive = makeUnit('ember_brazier', 'act_p12_gated', 'front', {
        hp: 20,
        maxHp: 100,
        charge: 0,
        maxCharge: 2,
        spd: 20,
        statuses: [{ id: 'charge_lock', stacks: 2, duration: 2 }],
        skillIds: [
          hpCostPauseSkill.id,
          chargeCostPauseSkill.id,
          throwCostPauseSkill.id,
          nullEffectsPauseSkill.id,
          zeroDetonatePauseSkill.id,
        ],
      });
      const gatedState: RunState = {
        ...lethalCorrodeState,
        party: {
          ...lethalCorrodeState.party,
          members: [gatedActive, base.party.members[1]!, base.party.members[2]!],
        },
      };
      const gatedTip =
        projectRunStateToViewModel(gatedState, { content: packP12 }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(gatedTip).not.toContain('离阵停回末');
    });

    it('[P1-3] non-object / all-hole sparse def.effects skips cost deduction, chargeGain, downstream unlock, and phantom 回末 (voluntary & forced)', () => {
      const base = createBaseBattleState();
      const calmFoe = makeUnit('seal_stele', 'foe_p13', 'front', {
        hp: 180,
        maxHp: 180,
        spd: 1,
      });
      const nullEffChargeSkill: SkillDef = {
        id: 'test_r145_p13_null_chg',
        name: '空效蓄能',
        clan: 'ember',
        element: 'fire',
        trigger: 'on_turn_end',
        target: 'self',
        effect: 'shield',
        power: 0,
        cost: { type: 'hp_pct', amount: 3000 },
        chargeGain: 2,
        description: '非对象效果不应触发。',
        effects: [null as unknown as NonNullable<SkillDef['effects']>[number]],
      };
      const need2ShieldSkill: SkillDef = {
        id: 'test_r145_p13_need2',
        name: '二能回末',
        clan: 'seal',
        element: 'earth',
        trigger: 'on_turn_end',
        target: 'self',
        effect: 'shield',
        power: 10,
        cost: { type: 'charge', amount: 2 },
        description: '耗2能获盾。',
        effects: [{ kind: 'shield', power: 10 }],
      };
      const packP13: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, nullEffChargeSkill, need2ShieldSkill],
      };
      const benchP13 = makeUnit('seal_stele', 'bench_p13', 'back', {
        hp: 100,
        maxHp: 100,
        charge: 0,
        maxCharge: 4,
        spd: 20,
        skillIds: [nullEffChargeSkill.id, need2ShieldSkill.id],
      });
      const volState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [base.party.members[0]!, benchP13, base.party.members[2]!],
        },
        battle: {
          ...base.battle!,
          enemies: [calmFoe],
          enemyIntents: [],
        },
      };
      const stepped = step(volState, { type: 'switch_active', memberIndex: 1 }, packP13);
      expect(stepped.party.members[1]!.hp).toBe(100);
      expect(stepped.party.members[1]!.charge).toBe(0);
      expect(stepped.party.members[1]!.shield).toBe(0);

      for (const s of [volState, makeForcedSwitchState(volState)]) {
        const tip =
          projectRunStateToViewModel(s, { content: packP13 }).party[1]?.switchForecast?.tooltip ?? '';
        expect(tip).not.toContain('空效蓄能');
        expect(tip).not.toContain('二能回末');
      }
    });

    it('[P1-4] revoked Proxy elements inside def.effects & unit.statuses never crash projectRunStateToViewModel or drop living bench units from vm.party', () => {
      const base = createBaseBattleState();
      const calmFoe = makeUnit('seal_stele', 'foe_p14', 'front', {
        hp: 180,
        maxHp: 180,
        spd: 1,
      });
      const revEff = Proxy.revocable({ kind: 'damage', power: 10 }, {});
      revEff.revoke();
      const revStatus = Proxy.revocable({ id: 'ember', stacks: 2, duration: -1 }, {});
      revStatus.revoke();
      const revSkill: SkillDef = {
        id: 'test_r145_p14_rev_eff',
        name: '撤代回末',
        clan: 'seal',
        element: 'earth',
        trigger: 'on_turn_end',
        target: 'self',
        effect: 'shield',
        power: 8,
        cost: { type: 'none', amount: 0 },
        description: '首项撤销代理、次项获盾。',
        effects: [
          revEff.proxy as unknown as NonNullable<SkillDef['effects']>[number],
          { kind: 'shield', power: 8 },
        ],
      };
      const packP14: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, revSkill],
      };
      const benchP14 = makeUnit('seal_stele', 'bench_p14', 'back', {
        hp: 120,
        maxHp: 120,
        spd: 20,
        statuses: [revStatus.proxy as unknown as CreatureInstance['statuses'][number]],
        skillIds: [revSkill.id],
      });
      const volState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [base.party.members[0]!, benchP14, base.party.members[2]!],
        },
        battle: {
          ...base.battle!,
          enemies: [calmFoe],
          enemyIntents: [],
        },
      };
      for (const s of [volState, makeForcedSwitchState(volState)]) {
        const vm = projectRunStateToViewModel(s, { content: packP14 });
        expect(vm.party.length).toBe(3);
        expect(vm.party[1]?.switchForecast?.tooltip ?? '').toContain('回末「撤代回末」(获盾)');
      }
    });

    it('[P2-1] invalid detonate_status.from is a no-op matching effects.ts:907 (never kills target enemy or drops downstream apply_status)', () => {
      const base = createBaseBattleState();
      const oneHpSealFoe = makeUnit('seal_stele', 'foe_p21', 'front', {
        hp: 1,
        maxHp: 100,
        shield: 0,
        spd: 1,
        statuses: [{ id: 'seal', stacks: 2, duration: -1 }],
      });
      const badFromSkill: SkillDef = {
        id: 'test_r145_p21_bad_from',
        name: '错源引爆',
        clan: 'seal',
        element: 'earth',
        trigger: 'on_turn_end',
        target: 'enemy_active',
        effect: 'damage',
        power: 0,
        cost: { type: 'none', amount: 0 },
        description: '非法来源引爆应空过并继续施加印记。',
        effects: [
          {
            kind: 'detonate_status',
            from: 'invalid' as unknown as 'target',
            statusId: 'seal',
            powerPerStack: 50,
            consumeAll: true,
          },
          { kind: 'apply_status', statusId: 'seal', stacks: 1, target: 'target' },
        ],
      };
      const packP21: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, badFromSkill],
      };
      const benchP21 = makeUnit('seal_stele', 'bench_p21', 'back', {
        hp: 120,
        maxHp: 120,
        spd: 20,
        skillIds: [badFromSkill.id],
      });
      const volState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [base.party.members[0]!, benchP21, base.party.members[2]!],
        },
        battle: {
          ...base.battle!,
          enemies: [oneHpSealFoe],
          enemyIntents: [],
        },
      };
      const stepped = step(volState, { type: 'switch_active', memberIndex: 1 }, packP21);
      expect(stepped.battle?.enemies[0]?.hp).toBe(1);
      expect(stepped.battle?.enemies[0]?.statuses.find((s) => s.id === 'seal')?.stacks).toBe(3);

      const tip =
        projectRunStateToViewModel(volState, { content: packP21 }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(tip).toContain('回末「错源引爆」(+1印)');
    });

    it('[P2-2] apply_status pending_echo caps at 99 matching effects.ts:841 and positive fractional stacks/amount (0.5) clamp to 1 in tags', () => {
      const base = createBaseBattleState();
      const calmFoe = makeUnit('seal_stele', 'foe_p22', 'front', {
        element: 'water',
        def: 0,
        hp: 200,
        maxHp: 200,
        shield: 1,
        spd: 1,
      });
      const fracAndCapSkill: SkillDef = {
        id: 'test_r145_p22_frac_cap',
        name: '微叠余响',
        clan: 'echo',
        element: 'water',
        trigger: 'on_turn_end',
        target: 'enemy_active',
        effect: 'damage',
        power: 0,
        cost: { type: 'none', amount: 0 },
        description: '小数层数归1，余响层数上限99。',
        effects: [
          { kind: 'apply_status', statusId: 'ember', stacks: 0.5, target: 'self' },
          { kind: 'gain_charge', amount: 0.5 },
          { kind: 'apply_status', statusId: 'pending_echo', stacks: 200, target: 'self' },
        ],
      };
      const packP22: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, fracAndCapSkill],
      };
      const benchP22 = makeUnit('echo_well', 'bench_p22', 'back', {
        hp: 120,
        maxHp: 120,
        charge: 0,
        maxCharge: 4,
        spd: 20,
        skillIds: [fracAndCapSkill.id],
      });
      const volState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [base.party.members[0]!, benchP22, base.party.members[2]!],
        },
        battle: {
          ...base.battle!,
          enemies: [calmFoe],
          enemyIntents: [],
        },
      };
      const stepped = step(volState, { type: 'switch_active', memberIndex: 1 }, packP22);
      expect(stepped.party.members[1]!.statuses.find((s) => s.id === 'ember')?.stacks).toBe(1);
      expect(stepped.party.members[1]!.charge).toBe(1);
      const echoAppliedEv = stepped.lastEvents.find(
        (ev) => ev.type === 'status_applied' && ev.statusId === 'pending_echo',
      );
      expect(echoAppliedEv && 'stacks' in echoAppliedEv ? echoAppliedEv.stacks : undefined).toBe(99);

      for (const s of [volState, makeForcedSwitchState(volState)]) {
        const tip =
          projectRunStateToViewModel(s, { content: packP22 }).party[1]?.switchForecast?.tooltip ?? '';
        expect(tip).toContain('+1烬');
        expect(tip).toContain('+1充能');
        expect(tip).toContain('+99余响');
        expect(tip).not.toContain('+200余响');
      }
    });

    it('[P2-3] forced formatBenchOnTurnEndPassiveSummary single-reads & bounds 10M sparse affixes/relics and formatActiveOnTurnEndPauseSummary uses sim-snapshotted active unit', () => {
      const base = createBaseBattleState();
      const calmFoe = makeUnit('seal_stele', 'foe_p23', 'front', {
        hp: 180,
        maxHp: 180,
        spd: 1,
      });
      const dualApplySkill: SkillDef = {
        id: 'test_r145_p23_dual_apply',
        name: '双叠印记',
        clan: 'seal',
        element: 'earth',
        trigger: 'on_turn_end',
        target: 'enemy_active',
        effect: 'damage',
        power: 0,
        cost: { type: 'none', amount: 0 },
        description: '连续两次施加印记。',
        effects: [
          { kind: 'apply_status', statusId: 'seal', stacks: 1, target: 'target' },
          { kind: 'apply_status', statusId: 'seal', stacks: 1, target: 'target' },
        ],
      };
      const packP23: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, dualApplySkill],
      };

      // (1) Single-read TOCTOU + 10M sparse affixes DoS guard on forced switch
      const sparseAffixes = createTrackedSparseArrayProxy<string>(10_000_000, [
        [0, 'affix_carved_vein'],
      ]);
      let scopedAffixReads = 0;
      const benchP23 = makeUnit('seal_stele', 'bench_p23', 'back', {
        hp: 120,
        maxHp: 120,
        spd: 20,
        skillIds: [dualApplySkill.id],
      });
      Object.defineProperty(benchP23, 'affixes', {
        enumerable: true,
        configurable: true,
        get() {
          if ((new Error().stack ?? '').includes('formatBenchOnTurnEndPassiveSummary')) {
            scopedAffixReads += 1;
            return scopedAffixReads === 1 ? sparseAffixes.proxy : [];
          }
          return [];
        },
      });
      const forcedSparseState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [{ ...base.party.members[0]!, hp: 0 }, benchP23, base.party.members[2]!],
        },
        battle: {
          ...base.battle!,
          enemies: [calmFoe],
          enemyIntents: [],
        },
      };
      const t0 = performance.now();
      const sparseTip =
        projectRunStateToViewModel(forcedSparseState, { content: packP23 }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(performance.now() - t0).toBeLessThan(100);
      expect(scopedAffixReads).toBe(1);
      expect(sparseAffixes.getTotalNumericAccesses()).toBeLessThanOrEqual(66);
      // 1st apply_status gets +1 from affix_carved_vein (once/battle) -> 2 + 1 = +3印
      expect(sparseTip).toContain('回末「双叠印记」(+3印)');

      // (2) formatActiveOnTurnEndPauseSummary uses sim-snapshotted active unit (0 re-reads of state.party.activeIndex)
      let activeIdxReadsInPause = 0;
      const activeWithEot = makeUnit('ember_brazier', 'act_p23_eot', 'front', {
        hp: 120,
        maxHp: 120,
        spd: 20,
        skillIds: ['ember_stoke'],
      });
      const partyWithFlippingActiveIdx = {
        ...base.party,
        members: [activeWithEot, base.party.members[1]!, base.party.members[2]!],
      };
      Object.defineProperty(partyWithFlippingActiveIdx, 'activeIndex', {
        enumerable: true,
        configurable: true,
        get() {
          if ((new Error().stack ?? '').includes('formatActiveOnTurnEndPauseSummary')) {
            activeIdxReadsInPause += 1;
            return 2;
          }
          return 0;
        },
      });
      const pauseSnapState: RunState = {
        ...base,
        party: partyWithFlippingActiveIdx as RunState['party'],
        battle: {
          ...base.battle!,
          enemies: [calmFoe],
          enemyIntents: [],
        },
      };
      const pauseSnapTip =
        projectRunStateToViewModel(pauseSnapState, { content: CONTENT_PACK }).party[1]
          ?.switchForecast?.tooltip ?? '';
      expect(activeIdxReadsInPause).toBe(0);
      expect(pauseSnapTip).toContain('离阵停回末「鼓风炽铜」');
    });

    it('[R2-P1-1] pausedActiveContext.statuses does NOT alias live simMemberStatuses[activeIndex] when incoming bench ember_spring (ember_bath) applies ally_all ember or kills all enemies', () => {
      const base = createBaseBattleState();
      const calmFoe = makeUnit('seal_stele', 'foe_r2p11', 'front', {
        hp: 200,
        maxHp: 200,
        spd: 1,
        statuses: [],
      });
      const needEmberShield: SkillDef = {
        id: 'test_r145_r2p11_need_ember',
        name: '燃烬守势',
        clan: 'ember',
        element: 'fire',
        trigger: 'on_turn_end',
        target: 'self',
        effect: 'shield',
        power: 12,
        cost: { type: 'stacks', amount: 1, statusId: 'ember', from: 'self' },
        description: '耗1烬获盾。',
        effects: [{ kind: 'shield', power: 12 }],
      };
      const detEmberShield: SkillDef = {
        id: 'test_r145_r2p11_det_ember',
        name: '孤烬爆盾',
        clan: 'ember',
        element: 'fire',
        trigger: 'on_turn_end',
        target: 'self',
        effect: 'shield',
        power: 0,
        cost: { type: 'none', amount: 0 },
        description: '引爆自身烬获盾。',
        effects: [
          {
            kind: 'detonate_status',
            from: 'self',
            statusId: 'ember',
            powerPerStack: 6,
            consumeAll: true,
            bonusEffect: 'shield',
          },
        ],
      };
      const needCorrodeShield: SkillDef = {
        id: 'test_r145_r2p11_need_corrode',
        name: '余蚀凝壁',
        clan: 'corrode',
        element: 'water',
        trigger: 'on_turn_end',
        target: 'self',
        effect: 'shield',
        power: 10,
        cost: { type: 'stacks', amount: 1, statusId: 'corrode', from: 'self' },
        description: '耗1侵蚀获盾。',
        effects: [{ kind: 'shield', power: 10 }],
      };
      const packR2P11: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, needEmberShield, detEmberShield, needCorrodeShield],
      };

      // (1) Active has 0 ember (and 1 seal so simMemberStatuses[activeIndex] is non-empty too!);
      //     slot 1 is REAL ember_spring (`ember_bath` applies +1 ember to ally_all at turn end)
      for (const activeStatuses of [
        [] as CreatureInstance['statuses'],
        [{ id: 'seal', stacks: 1, duration: -1 }] as CreatureInstance['statuses'],
      ]) {
        const activeZeroEmber = makeUnit('ember_candle', 'act_r2p11', 'front', {
          hp: 120,
          maxHp: 120,
          shield: 1,
          spd: 20,
          statuses: activeStatuses,
          skillIds: [needEmberShield.id, detEmberShield.id],
        });
        const benchSpring = makeUnit('ember_spring', 'bench_r2p11_spring', 'back', {
          hp: 120,
          maxHp: 120,
          spd: 20,
        });
        const benchStele = makeUnit('seal_stele', 'bench_r2p11_stele', 'back', {
          hp: 120,
          maxHp: 120,
          spd: 20,
        });
        const state: RunState = {
          ...base,
          party: {
            ...base.party,
            activeIndex: 0,
            members: [activeZeroEmber, benchSpring, benchStele],
          },
          battle: {
            ...base.battle!,
            enemies: [calmFoe],
            enemyIntents: [],
          },
        };
        const vm = projectRunStateToViewModel(state, { content: packR2P11 });
        expect(vm.party[2]?.switchForecast?.tooltip ?? '').not.toContain('离阵停回末');
        expect(vm.party[1]?.switchForecast?.tooltip ?? '').not.toContain('离阵停回末');
      }

      // (2) Active has 1 corrode (if active stays, corrode ticks 1 -> 0 BEFORE on_turn_end so needCorrodeShield NEVER fires!);
      //     incoming bench kills sole 1-HP enemy during bench on_turn_end (skipping bench corrode tick on active)
      const active1Corrode = makeUnit('corrode_moss', 'act_r2p11_c1', 'front', {
        hp: 120,
        maxHp: 120,
        spd: 20,
        statuses: [{ id: 'corrode', stacks: 1, duration: 2 }],
        skillIds: [needCorrodeShield.id],
      });
      const benchSeep = makeUnit('corrode_abyss', 'bench_r2p11_seep', 'back', {
        hp: 120,
        maxHp: 120,
        spd: 20,
      });
      const oneHpFoe = makeUnit('seal_stele', 'foe_r2p11_1hp', 'front', {
        hp: 1,
        maxHp: 100,
        shield: 0,
        spd: 1,
      });
      const killEotState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [active1Corrode, benchSeep, base.party.members[2]!],
        },
        battle: {
          ...base.battle!,
          enemies: [oneHpFoe],
          enemyIntents: [],
        },
      };
      const killEotTip =
        projectRunStateToViewModel(killEotState, { content: packR2P11 }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(killEotTip).not.toContain('离阵停回末');
    });

    it('[R2-P1-2] formatActiveOnTurnEndPauseSummary keeps exact step() parity on same-skill apply+detonate, same-skill charge_lock+gain_charge, and enemy_all apply_status unlocking back-row skill #2', () => {
      const base = createBaseBattleState();
      const frontFoe = makeUnit('seal_stele', 'foe_r2p12_f', 'front', {
        hp: 200,
        maxHp: 200,
        spd: 1,
        statuses: [],
      });
      const backFoe = makeUnit('seal_stele', 'foe_r2p12_b', 'back', {
        hp: 200,
        maxHp: 200,
        spd: 1,
        statuses: [],
      });

      // (1) Same-skill apply_status('ember', 2, 'self') + detonate_status('ember', 'self', consumeAll: true)
      //     must NOT leak unconsumed +2 ember into Skill #1 (`二烬续盾`)!
      const applyThenDet: SkillDef = {
        id: 'test_r145_r2p12_apply_det',
        name: '聚散余焰',
        clan: 'ember',
        element: 'fire',
        trigger: 'on_turn_end',
        target: 'self',
        effect: 'shield',
        power: 0,
        cost: { type: 'none', amount: 0 },
        description: '先叠2烬再全爆获盾。',
        effects: [
          { kind: 'apply_status', statusId: 'ember', stacks: 2, target: 'self' },
          {
            kind: 'detonate_status',
            from: 'self',
            statusId: 'ember',
            powerPerStack: 5,
            consumeAll: true,
            bonusEffect: 'shield',
          },
        ],
      };
      const need2EmberShield: SkillDef = {
        id: 'test_r145_r2p12_need2_ember',
        name: '二烬续盾',
        clan: 'ember',
        element: 'fire',
        trigger: 'on_turn_end',
        target: 'self',
        effect: 'shield',
        power: 20,
        cost: { type: 'stacks', amount: 2, statusId: 'ember', from: 'self' },
        description: '耗2烬获20盾。',
        effects: [{ kind: 'shield', power: 20 }],
      };

      // (2) Same-skill apply_status('charge_lock', 1, 'self') + gain_charge(2)
      //     must block gain_charge so Skill #1 (`二能雷盾`) stays locked!
      const lockThenCharge: SkillDef = {
        id: 'test_r145_r2p12_lock_chg',
        name: '封气试蓄',
        clan: 'seal',
        element: 'earth',
        trigger: 'on_turn_end',
        target: 'self',
        effect: 'shield',
        power: 0,
        cost: { type: 'none', amount: 0 },
        description: '先封充能再试蓄2能。',
        effects: [
          { kind: 'apply_status', statusId: 'charge_lock', stacks: 1, target: 'self' },
          { kind: 'gain_charge', amount: 2 },
        ],
      };
      const need2ChargeShield: SkillDef = {
        id: 'test_r145_r2p12_need2_chg',
        name: '二能雷盾',
        clan: 'seal',
        element: 'earth',
        trigger: 'on_turn_end',
        target: 'self',
        effect: 'shield',
        power: 20,
        cost: { type: 'charge', amount: 2 },
        description: '耗2能获20盾。',
        effects: [{ kind: 'shield', power: 20 }],
      };

      // (3) enemy_all apply_status('seal', 2, 'enemy_all') updates back-row enemy too, unlocking Skill #1 (`后排引印`)!
      const aoeSealEot: SkillDef = {
        id: 'test_r145_r2p12_aoe_seal',
        name: '全阵落印',
        clan: 'seal',
        element: 'earth',
        trigger: 'on_turn_end',
        target: 'enemy_all',
        effect: 'damage',
        power: 0,
        cost: { type: 'none', amount: 0 },
        description: '对全体敌兽施加2层印记。',
        effects: [{ kind: 'apply_status', statusId: 'seal', stacks: 2, target: 'enemy_all' }],
      };
      const backRowConsumeSeal: SkillDef = {
        id: 'test_r145_r2p12_back_seal',
        name: '后排引印',
        clan: 'seal',
        element: 'earth',
        trigger: 'on_turn_end',
        target: 'enemy_active',
        rowTarget: 'back',
        effect: 'shield',
        power: 15,
        cost: { type: 'stacks', amount: 2, statusId: 'seal', from: 'target' },
        description: '耗后排敌兽2层印记获盾。',
        effects: [{ kind: 'shield', power: 15 }],
      };
      const calmActionSkill: SkillDef = {
        id: 'test_r145_r2p12_calm_act',
        name: '静息蓄势',
        clan: 'seal',
        element: 'earth',
        trigger: 'active',
        target: 'self',
        effect: 'shield',
        power: 1,
        cost: { type: 'none', amount: 0 },
        description: '静息1盾。',
        effects: [{ kind: 'shield', power: 1 }],
      };
      const packR2P12: ContentPack = {
        ...CONTENT_PACK,
        skills: [
          ...CONTENT_PACK.skills,
          applyThenDet,
          need2EmberShield,
          lockThenCharge,
          need2ChargeShield,
          aoeSealEot,
          backRowConsumeSeal,
          calmActionSkill,
        ],
      };

      // Subcase 1
      const s1: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            makeUnit('ember_brazier', 'act_r2p12_1', 'front', {
              hp: 120,
              maxHp: 120,
              shield: 0,
              spd: 20,
              statuses: [],
              skillIds: [calmActionSkill.id, applyThenDet.id, need2EmberShield.id],
            }),
            base.party.members[1]!,
            base.party.members[2]!,
          ],
        },
        battle: { ...base.battle!, enemies: [frontFoe], enemyIntents: [] },
      };
      const stay1 = step(s1, { type: 'use_skill', skillIndex: 0 }, packR2P12);
      expect(stay1.party.members[0]!.statuses.find((s) => s.id === 'ember')?.stacks ?? 0).toBe(0);
      expect(stay1.party.members[0]!.shield).toBeLessThan(20);
      const tip1 =
        projectRunStateToViewModel(s1, { content: packR2P12 }).party[1]?.switchForecast?.tooltip ??
        '';
      expect(tip1).toContain('离阵停回末「聚散余焰」');
      expect(tip1).not.toContain('二烬续盾');

      // Subcase 2
      const s2: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            makeUnit('seal_stele', 'act_r2p12_2', 'front', {
              hp: 120,
              maxHp: 120,
              shield: 0,
              charge: 0,
              maxCharge: 4,
              spd: 20,
              statuses: [],
              skillIds: [calmActionSkill.id, lockThenCharge.id, need2ChargeShield.id],
            }),
            base.party.members[1]!,
            base.party.members[2]!,
          ],
        },
        battle: { ...base.battle!, enemies: [frontFoe], enemyIntents: [] },
      };
      const stay2 = step(s2, { type: 'use_skill', skillIndex: 0 }, packR2P12);
      expect(stay2.party.members[0]!.shield).toBeLessThan(15);
      const tip2 =
        projectRunStateToViewModel(s2, { content: packR2P12 }).party[1]?.switchForecast?.tooltip ??
        '';
      expect(tip2).toContain('离阵停回末「封气试蓄」');
      expect(tip2).not.toContain('二能雷盾');

      // Subcase 3
      const s3: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            makeUnit('seal_stele', 'act_r2p12_3', 'front', {
              hp: 120,
              maxHp: 120,
              shield: 0,
              spd: 20,
              statuses: [],
              skillIds: [calmActionSkill.id, aoeSealEot.id, backRowConsumeSeal.id],
            }),
            base.party.members[1]!,
            base.party.members[2]!,
          ],
        },
        battle: { ...base.battle!, enemies: [frontFoe, backFoe], enemyIntents: [] },
      };
      const stay3 = step(s3, { type: 'use_skill', skillIndex: 0 }, packR2P12);
      expect(stay3.party.members[0]!.shield).toBeGreaterThanOrEqual(15);
      const tip3 =
        projectRunStateToViewModel(s3, { content: packR2P12 }).party[1]?.switchForecast?.tooltip ??
        '';
      expect(tip3).toContain('离阵停回末「全阵落印、后排引印」');
    });

    it('[R2-P1-3] throwing benchUnit.affixes getter & revoked Proxy element in state.relics never crash resolvePreviewAttackerMods or evict bench units on voluntary & forced on_enter + on_turn_end', () => {
      const base = createBaseBattleState();
      const calmFoe = makeUnit('seal_stele', 'foe_r2p13', 'front', {
        hp: 200,
        maxHp: 200,
        spd: 1,
        statuses: [],
      });
      const hostileBench = makeUnit('seal_stele', 'bench_r2p13', 'back', {
        hp: 120,
        maxHp: 120,
        spd: 20,
        skillIds: ['seal_decree', 'seal_rebound'],
      });
      Object.defineProperty(hostileBench, 'affixes', {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error('hostile bench affixes');
        },
      });
      const revRelic = Proxy.revocable(
        { id: 'relic_seal_tablet', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        {},
      );
      revRelic.revoke();
      const volState: RunState = {
        ...base,
        relics: [
          revRelic.proxy as unknown as RunState['relics'][number],
          { id: 'relic_seal_tablet', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ],
        party: {
          ...base.party,
          activeIndex: 0,
          members: [base.party.members[0]!, hostileBench, base.party.members[2]!],
        },
        battle: {
          ...base.battle!,
          enemies: [calmFoe],
          enemyIntents: [],
        },
      };
      for (const s of [volState, makeForcedSwitchState(volState)]) {
        const vm = projectRunStateToViewModel(s, { content: CONTENT_PACK });
        expect(vm.party.length).toBe(3);
        const tip = vm.party[1]?.switchForecast?.tooltip ?? '';
        expect(tip).toContain('入场「敕令镇殿」');
        expect(tip).toContain('回末「碑纹余震」');
      }
    });

    it('[R3-P1-1] flushDeferredEnemyCastCascade promotes slot 2 when faster enemy on_break KOs auto-promoted slot 1 with deferredDamaged empty', () => {
      const base = createBaseBattleState();
      const heavySingle: SkillDef = {
        id: 'test_r145_r3p11_heavy',
        name: '裂甲重击',
        clan: 'seal',
        element: 'earth',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: 80,
        cost: { type: 'none', amount: 0 },
        description: '造成80伤害。',
        effects: [{ kind: 'damage', power: 80 }],
      };
      const breakKill: SkillDef = {
        id: 'test_r145_r3p11_break_kill',
        name: '破壁追斩',
        clan: 'seal',
        element: 'earth',
        trigger: 'on_break',
        target: 'enemy_active',
        effect: 'damage',
        power: 120,
        cost: { type: 'none', amount: 0 },
        description: '破盾后追加120伤害。',
        effects: [{ kind: 'damage', power: 120 }],
      };
      const packR3P11: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, heavySingle, breakKill],
      };
      const slot0 = makeUnit('ember_candle', 'ally_r3p11_0', 'front', {
        hp: 5,
        maxHp: 100,
        shield: 5,
        spd: 5,
      });
      const slot1 = makeUnit('corrode_moss', 'ally_r3p11_1', 'back', {
        hp: 5,
        maxHp: 100,
        shield: 0,
        spd: 5,
      });
      const slot2 = makeUnit('seal_stele', 'ally_r3p11_2', 'back', {
        hp: 100,
        maxHp: 100,
        shield: 0,
        spd: 5,
        skillIds: ['seal_etch', 'seal_rebound'],
      });
      const fastFoe = makeUnit('seal_stele', 'foe_r3p11', 'front', {
        hp: 200,
        maxHp: 200,
        spd: 50,
        skillIds: [heavySingle.id, breakKill.id],
      });
      const seedTurnState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [{ ...slot0, hp: 500, maxHp: 500, shield: 0 }, slot1, slot2],
        },
        battle: {
          ...base.battle!,
          enemies: [fastFoe],
          enemyIntents: [],
        },
      };
      const liveIntents =
        step(seedTurnState, { type: 'use_skill', skillIndex: 0 }, packR3P11).battle?.enemyIntents ??
        [];
      expect(liveIntents.length).toBeGreaterThan(0);
      const state: RunState = {
        ...base,
        party: { ...base.party, activeIndex: 0, members: [slot0, slot1, slot2] },
        battle: {
          ...base.battle!,
          enemies: [fastFoe],
          enemyIntents: liveIntents,
        },
      };
      const stepped = step(state, { type: 'switch_active', memberIndex: 2 }, packR3P11);
      expect(stepped.party.activeIndex).toBe(2);
      expect(stepped.party.members[2]!.shield).toBe(10);
      expect(stepped.battle?.enemies[0]?.statuses.find((s) => s.id === 'seal')?.stacks).toBe(1);

      const tip =
        projectRunStateToViewModel(state, { content: packR3P11 }).party[2]?.switchForecast
          ?.tooltip ?? '';
      expect(tip).toContain('回末「碑纹余震」(获盾/+1印)');
    });

    it('[R3-P1-2] COW detachPausedActiveStatuses protects pausedActiveContext.statuses against active self-status mutations during post-snapshot enemy EOT AoE on_hit cascade', () => {
      const base = createBaseBattleState();
      const onHitEmber2: SkillDef = {
        id: 'test_r145_r3p12_onhit_ember2',
        name: '受击蓄烬',
        clan: 'ember',
        element: 'fire',
        trigger: 'on_hit',
        target: 'self',
        effect: 'shield',
        power: 0,
        cost: { type: 'none', amount: 0 },
        description: '受击获得2层烬。',
        effects: [{ kind: 'apply_status', statusId: 'ember', stacks: 2, target: 'self' }],
      };
      const need2EmberEot: SkillDef = {
        id: 'test_r145_r3p12_need2_ember',
        name: '二烬回末',
        clan: 'ember',
        element: 'fire',
        trigger: 'on_turn_end',
        target: 'self',
        effect: 'shield',
        power: 15,
        cost: { type: 'stacks', amount: 2, statusId: 'ember', from: 'self' },
        description: '耗2烬获15盾。',
        effects: [{ kind: 'shield', power: 15 }],
      };
      const enemyEotAoe: SkillDef = {
        id: 'test_r145_r3p12_foe_eot_aoe',
        name: '敌回末群蚀',
        clan: 'corrode',
        element: 'water',
        trigger: 'on_turn_end',
        target: 'enemy_all',
        effect: 'damage',
        power: 8,
        cost: { type: 'none', amount: 0 },
        description: '回合末对敌方全体造成8伤害。',
        effects: [{ kind: 'damage', power: 8 }],
      };
      const calmAct: SkillDef = {
        id: 'test_r145_r3p12_calm_act',
        name: '静息蓄势',
        clan: 'seal',
        element: 'earth',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: 0,
        cost: { type: 'none', amount: 0 },
        description: '静息。',
        effects: [{ kind: 'calm_hostility', delta: 1 }],
      };
      const packR3P12: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, onHitEmber2, need2EmberEot, enemyEotAoe, calmAct],
      };
      const activeUnit = makeUnit('ember_brazier', 'act_r3p12', 'front', {
        hp: 120,
        maxHp: 120,
        shield: 0,
        spd: 20,
        statuses: [{ id: 'seal', stacks: 1, duration: -1 }],
        skillIds: [calmAct.id, onHitEmber2.id, need2EmberEot.id],
      });
      const foeEot = makeUnit('corrode_abyss', 'foe_r3p12', 'front', {
        hp: 200,
        maxHp: 200,
        spd: 1,
        skillIds: [calmAct.id, enemyEotAoe.id],
      });
      const state: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [activeUnit, base.party.members[1]!, base.party.members[2]!],
        },
        battle: {
          ...base.battle!,
          enemies: [foeEot],
          enemyIntents: [
            {
              actorUid: foeEot.uid,
              skillId: calmAct.id,
              targetSide: 'enemy',
              estimatedDamage: 0,
              targetRow: 'front',
            },
          ],
        },
      };
      // Staying in real step(): player on_turn_end runs BEFORE enemy on_turn_end -> active has 0 ember -> shield stays 0
      const stayed = step(state, { type: 'use_skill', skillIndex: 0 }, packR3P12);
      expect(stayed.party.members[0]!.shield).toBe(0);

      const tip =
        projectRunStateToViewModel(state, { content: packR3P12 }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(tip).not.toContain('离阵停回末');

      // [R4-P2-1] sibling strip_shield breakWeaknessSelfStacks COW guard
      const onHitStrip: SkillDef = {
        id: 'test_r145_r4p21_onhit_strip',
        name: '受击卸甲',
        clan: 'seal',
        element: 'earth',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'strip_shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        description: '受击破除敌方护盾。',
        effects: [{ kind: 'strip_shield', power: 10 }],
      };
      const needWeakEot: SkillDef = {
        id: 'test_r145_r4p21_need_weak',
        name: '虚弱回末',
        clan: 'seal',
        element: 'earth',
        trigger: 'on_turn_end',
        target: 'self',
        effect: 'shield',
        power: 15,
        cost: { type: 'stacks', amount: 1, statusId: 'weakness', from: 'self' },
        description: '耗1虚弱获15盾。',
        effects: [{ kind: 'shield', power: 15 }],
      };
      const selfBreakWeakRelic = {
        ...CONTENT_PACK.relics[0]!,
        id: 'test_r145_r4p21_break_self_weak',
        effects: [
          {
            hook: 'on_break' as const,
            op: { op: 'apply_weakness' as const, target: 'self' as const, stacks: 1 },
          },
        ],
      };
      const packR4 = {
        ...packR3P12,
        skills: [...packR3P12.skills, onHitStrip, needWeakEot],
        relics: [...packR3P12.relics, selfBreakWeakRelic],
      };
      const activeStrip = makeUnit('seal_stele', 'act_r4p21', 'front', {
        hp: 120,
        maxHp: 120,
        shield: 0,
        weakness: 0,
        spd: 20,
        statuses: [{ id: 'seal', stacks: 1, duration: -1 }],
        skillIds: [calmAct.id, onHitStrip.id, needWeakEot.id],
      });
      const shieldedFoe = makeUnit('corrode_abyss', 'foe_r4p21', 'front', {
        hp: 200,
        maxHp: 200,
        shield: 5,
        spd: 1,
        skillIds: [calmAct.id, enemyEotAoe.id],
      });
      const stateR4: RunState = {
        ...state,
        relics: [
          {
            id: selfBreakWeakRelic.id,
            active: true,
            charges: 0,
            maxCharges: null,
            triggeredCount: 0,
          },
        ],
        party: {
          ...state.party,
          activeIndex: 0,
          members: [activeStrip, base.party.members[1]!, base.party.members[2]!],
        },
        battle: {
          ...state.battle!,
          enemies: [shieldedFoe],
          enemyIntents: [
            {
              actorUid: shieldedFoe.uid,
              skillId: calmAct.id,
              targetSide: 'enemy',
              estimatedDamage: 0,
              targetRow: 'front',
            },
          ],
        },
      };
      const stayedR4 = step(stateR4, { type: 'use_skill', skillIndex: 0 }, packR4);
      expect(stayedR4.party.members[0]!.shield).toBe(0);
      const tipR4 =
        projectRunStateToViewModel(stateR4, { content: packR4 }).party[1]?.switchForecast
          ?.tooltip ?? '';
      expect(tipR4).not.toContain('离阵停回末');
    });
  });
});
