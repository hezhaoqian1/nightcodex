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
  type EnemyIntent,
  type RunState,
  type SkillDef,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const FORBIDDEN_DROP_BLOOD = '\u6389\u8840';
const FORBIDDEN_STAR = '\u2605';
const FORBIDDEN_IP_PREFIX = 'po' + 'ke';
const FORBIDDEN_IP_PREFIX_RE = new RegExp('\\b' + FORBIDDEN_IP_PREFIX, 'i');
const FORBIDDEN_ANY_RE = new RegExp(':\\s*an' + 'y\\b|\\bas\\s+an' + 'y\\b|<an' + 'y>');
const FORBIDDEN_SUPPRESS_RE = new RegExp(
  '@ts-' + 'ignore|@ts-expect-' + 'error|eslint-' + 'disable',
);
const FORBIDDEN_MATH_RANDOM_RE = new RegExp('\\bMath\\.' + 'random\\b');
const FORBIDDEN_HEX_RE = new RegExp('#(?:' + 'FFF' + 'FFF|' + '000' + '000)\\b', 'i');
const SLANG_RE = new RegExp(
  '(?:普攻|' +
    FORBIDDEN_DROP_BLOOD +
    '|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)',
);
const ENG_STAT_RE = new RegExp(
  '\\b(?:' +
    ['H' + 'P', 'A' + 'TK', 'D' + 'EF', 'S' + 'PD', 'R' + 'NG', 'D' + 'PS', 'E' + 'OT'].join('|') +
    ')\\b',
);
const CTRL_CHAR_RE = /[\u0000-\u001F\u007F]/;

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label}: forbidden term`).toBeNull();
  expect(text, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label}: control chars`).not.toMatch(CTRL_CHAR_RE);
  expect(text, `${label}: leaked undefined`).not.toContain('undefined');
  expect(text, `${label}: leaked NaN`).not.toContain('NaN');
  expect(text, `${label}: leaked Infinity`).not.toContain('Infinity');
  expect(text, `${label}: leaked __proto__`).not.toContain('__proto__');
  expect(text, `${label}: leaked constructor`).not.toContain('constructor');
  expect(text, `${label}: leaked prototype`).not.toContain('prototype');
  expect(text, `${label}: leaked star`).not.toContain(FORBIDDEN_STAR);
  expect(text.toLowerCase(), `${label}: leaked forbidden prefix`).not.toMatch(FORBIDDEN_IP_PREFIX_RE);
}

function enterFirstBattle(
  seed = 15001,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'seal_stele' },
    { speciesId: 'corrode_moss' },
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

function makeNonAttackingFoe(
  template: CreatureInstance,
  overrides: Partial<CreatureInstance> = {},
): CreatureInstance {
  return {
    ...template,
    uid: 'foe_r150_0',
    speciesId: 'seal_stele',
    clan: 'seal',
    element: 'earth',
    row: 'front',
    hp: 200,
    maxHp: 200,
    shield: 0,
    atk: 14,
    def: 8,
    spd: 5,
    charge: 0,
    maxCharge: 4,
    weakness: 0,
    statuses: [],
    affixes: [],
    powerScaleBp: 10000,
    skillIds: ['seal_bulwark'],
    ...overrides,
  };
}

function makeCustomBattleState(
  base: RunState,
  opts: {
    readonly activeIndex?: number;
    readonly partyOverrides?: ReadonlyArray<Partial<CreatureInstance> | undefined>;
    readonly enemies: readonly CreatureInstance[];
    readonly enemyIntents?: readonly EnemyIntent[];
    readonly relics?: RunState['relics'];
    readonly bossState?: NonNullable<RunState['battle']>['bossState'];
  },
): RunState {
  const activeIndex = opts.activeIndex ?? base.party.activeIndex;
  const members = base.party.members.map((m, idx) => {
    const ov = opts.partyOverrides?.[idx];
    return {
      ...m,
      row: idx === activeIndex ? ('front' as const) : ('back' as const),
      hp: 80,
      maxHp: 80,
      shield: 0,
      atk: 4,
      def: 8,
      spd: 15,
      charge: 0,
      maxCharge: 4,
      weakness: 0,
      statuses: [],
      affixes: [],
      powerScaleBp: 10000,
      skillIds: [],
      ...ov,
    };
  });
  const enemyIntents: readonly EnemyIntent[] =
    opts.enemyIntents ??
    opts.enemies.map((e) => ({
      actorUid: e.uid,
      skillId: 'seal_bulwark',
      targetSide: 'enemy' as const,
      targetRow: 'front' as const,
      estimatedDamage: 0,
    }));
  return {
    ...base,
    ...(opts.relics !== undefined ? { relics: opts.relics } : {}),
    party: {
      ...base.party,
      activeIndex,
      members,
    },
    battle: {
      ...base.battle!,
      enemies: opts.enemies,
      enemyIntents,
      pactTargetUid: opts.enemies.find((e) => e !== undefined && e.hp > 0)?.uid ?? null,
      ...(opts.bossState !== undefined ? { bossState: opts.bossState } : {}),
    },
  };
}

/**
 * Active ally casts `basic_strike` (0 self shield/heal/passives, tiny atk 4 vs 200-hp foe),
 * enemy casts `seal_bulwark` (self-shield only, 0 player damage).
 * Therefore 100% of player HP & shield loss during `step()` comes strictly from turn-end effects!
 */
function runPureTurnEndStep(state: RunState, content: ContentPack = CONTENT_PACK): RunState {
  return step(state, { type: 'use_skill', skillIndex: 0 }, content);
}

describe('Wave R150-UX: computeUnitEotWarning Enemy on_turn_end Damaging Passive Clarity', () => {
  describe('(1) All 4 real CONTENT_PACK damaging enemy on_turn_end passives — exact step() parity', () => {
    it('corrode_seep (夜露暗侵): damages BOTH active (front 100%) AND bench (back 60%) with pre-damage +1 corrode shred, matching step() bit-for-bit', () => {
      const base = enterFirstBattle(15011);
      const foe = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_corrode_seep',
        clan: 'corrode',
        element: 'water',
        atk: 16,
        skillIds: ['seal_bulwark', 'corrode_seep'],
      });

      const state = makeCustomBattleState(base, {
        activeIndex: 0,
        partyOverrides: [
          { hp: 60, maxHp: 80, shield: 0, def: 10, element: 'fire' }, // water advantage vs fire
          { hp: 60, maxHp: 80, shield: 0, def: 10, element: 'earth' }, // neutral back row
          { hp: 60, maxHp: 80, shield: 0, def: 10, element: 'wood' }, // water disadvantage vs wood
        ],
        enemies: [foe],
      });

      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      const after = runPureTurnEndStep(state);

      for (let i = 0; i < 3; i += 1) {
        const actualLoss = 60 - after.party.members[i]!.hp;
        const warn = vm.party[i]?.eotWarning;
        expect(actualLoss, `slot ${i} actual loss > 0`).toBeGreaterThan(0);
        expect(warn, `slot ${i} eotWarning defined`).toBeDefined();
        expect(warn?.corrodeDamage).toBe(0);
        expect(warn?.echoDamage).toBe(0);
        expect(warn?.totalDamage).toBe(actualLoss);
        expect(warn?.netHpDamage).toBe(actualLoss);
        expect(warn?.lethalRisk).toBe(false);
        expect(warn?.badgeLabel).toBe(`末-${actualLoss}`);
        expect(warn?.tooltip).toContain('夜露暗侵');
        assertCleanPlayerCopy(warn!.tooltip, `corrode_seep slot ${i} tooltip`);
        assertCleanPlayerCopy(warn!.badgeLabel, `corrode_seep slot ${i} badge`);
      }

      // Back-row bench takes strictly less damage than front active (same element/def control)
      const sameElemState = makeCustomBattleState(base, {
        activeIndex: 0,
        partyOverrides: [
          { hp: 60, maxHp: 80, shield: 0, def: 10, element: 'earth' },
          { hp: 60, maxHp: 80, shield: 0, def: 10, element: 'earth' },
          { hp: 60, maxHp: 80, shield: 0, def: 10, element: 'earth' },
        ],
        enemies: [foe],
      });
      const vmSame = projectRunStateToViewModel(sameElemState, { content: CONTENT_PACK });
      const afterSame = runPureTurnEndStep(sameElemState);
      const frontLoss = 60 - afterSame.party.members[0]!.hp;
      const backLoss = 60 - afterSame.party.members[1]!.hp;
      expect(frontLoss).toBeGreaterThan(backLoss);
      expect(vmSame.party[0]?.eotWarning?.totalDamage).toBe(frontLoss);
      expect(vmSame.party[1]?.eotWarning?.totalDamage).toBe(backLoss);
      expect(vmSame.party[2]?.eotWarning?.totalDamage).toBe(backLoss);
    });

    it('corrode_seep with pre-existing player corrode & vulnerable decays player statuses before passive damage', () => {
      const base = enterFirstBattle(15012);
      const foe = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_corrode_seep_status',
        clan: 'corrode',
        element: 'water',
        atk: 18,
        skillIds: ['seal_bulwark', 'corrode_seep'],
      });
      const state = makeCustomBattleState(base, {
        activeIndex: 0,
        partyOverrides: [
          {
            hp: 70,
            maxHp: 80,
            shield: 0,
            def: 12,
            element: 'earth',
            statuses: [
              { id: 'corrode', stacks: 3, duration: 3 },
              { id: 'vulnerable', stacks: 2, duration: 2 },
            ],
          },
          {
            hp: 70,
            maxHp: 80,
            shield: 0,
            def: 12,
            element: 'earth',
            statuses: [{ id: 'vulnerable', stacks: 1, duration: 1 }],
          },
          { hp: 70, maxHp: 80, shield: 0, def: 12, element: 'earth' },
        ],
        enemies: [foe],
      });

      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      const after = runPureTurnEndStep(state);

      for (let i = 0; i < 3; i += 1) {
        const actualLoss = 70 - after.party.members[i]!.hp;
        expect(vm.party[i]?.eotWarning?.totalDamage, `slot ${i} totalDamage`).toBe(actualLoss);
        expect(vm.party[i]?.eotWarning?.netHpDamage, `slot ${i} netHpDamage`).toBe(actualLoss);
      }
      expect(vm.party[0]?.eotWarning?.corrodeDamage).toBe(7); // floor((3*9+2)/4) = 7
      expect(vm.party[0]?.eotWarning?.tooltip).toContain('侵蚀 7');
      expect(vm.party[0]?.eotWarning?.tooltip).toContain('夜露暗侵');
    });

    it('echo_wind (断檐余鸣): solo active gets direct hit + immediate 35% pending_echo discharge; 3-ally party hits first living bench full dmg + discharges echo onto active', () => {
      // (a) Solo active (no living back ally -> rowTarget 'back' falls back to active)
      const baseSolo = enterFirstBattle(15013, [{ speciesId: 'seal_stele' }]);
      const foeSolo = makeNonAttackingFoe(baseSolo.battle!.enemies[0]!, {
        uid: 'foe_echo_wind_solo',
        clan: 'echo',
        element: 'metal',
        atk: 16,
        skillIds: ['seal_bulwark', 'echo_wind'],
      });
      const soloState = makeCustomBattleState(baseSolo, {
        activeIndex: 0,
        partyOverrides: [{ hp: 70, maxHp: 80, shield: 0, def: 10, element: 'wood' }],
        enemies: [foeSolo],
      });
      const vmSolo = projectRunStateToViewModel(soloState, { content: CONTENT_PACK });
      const afterSolo = runPureTurnEndStep(soloState);
      const actualSoloLoss = 70 - afterSolo.party.members[0]!.hp;
      const soloWarn = vmSolo.party[0]?.eotWarning;
      expect(soloWarn).toBeDefined();
      expect(soloWarn?.corrodeDamage).toBe(0);
      expect(soloWarn?.echoDamage).toBeGreaterThan(0);
      expect(soloWarn?.totalDamage).toBe(actualSoloLoss);
      expect(soloWarn?.netHpDamage).toBe(actualSoloLoss);
      expect(soloWarn?.tooltip).toContain('断檐余鸣');
      expect(soloWarn?.tooltip).toContain('敌方余响');
      assertCleanPlayerCopy(soloWarn!.tooltip, 'echo_wind solo tooltip');

      // (b) 3-ally party: rowTarget 'back' hits bench [1] at full damage, then discharges 35% pending_echo onto active [0]; bench [2] untouched
      const baseParty = enterFirstBattle(15014);
      const foeParty = makeNonAttackingFoe(baseParty.battle!.enemies[0]!, {
        uid: 'foe_echo_wind_party',
        clan: 'echo',
        element: 'metal',
        atk: 16,
        skillIds: ['seal_bulwark', 'echo_wind'],
      });
      const partyState = makeCustomBattleState(baseParty, {
        activeIndex: 0,
        partyOverrides: [
          { hp: 70, maxHp: 80, shield: 0, def: 10, element: 'earth' },
          { hp: 70, maxHp: 80, shield: 0, def: 10, element: 'wood' },
          { hp: 70, maxHp: 80, shield: 0, def: 10, element: 'earth' },
        ],
        enemies: [foeParty],
      });
      const vmParty = projectRunStateToViewModel(partyState, { content: CONTENT_PACK });
      const afterParty = runPureTurnEndStep(partyState);
      const activeLoss = 70 - afterParty.party.members[0]!.hp;
      const bench1Loss = 70 - afterParty.party.members[1]!.hp;
      const bench2Loss = 70 - afterParty.party.members[2]!.hp;

      expect(activeLoss).toBeGreaterThan(0);
      expect(bench1Loss).toBeGreaterThan(0);
      expect(bench2Loss).toBe(0);

      expect(vmParty.party[0]?.eotWarning?.echoDamage).toBe(activeLoss);
      expect(vmParty.party[0]?.eotWarning?.totalDamage).toBe(activeLoss);
      expect(vmParty.party[1]?.eotWarning?.echoDamage).toBe(0);
      expect(vmParty.party[1]?.eotWarning?.totalDamage).toBe(bench1Loss);
      expect(vmParty.party[1]?.eotWarning?.tooltip).toContain('断檐余鸣');
      expect(vmParty.party[2]?.eotWarning).toBeUndefined();
    });

    it('seal_flutter (散简暗落): exact step() parity on solo active and first living bench in 3-ally party', () => {
      const baseSolo = enterFirstBattle(15015, [{ speciesId: 'seal_stele' }]);
      const foeSolo = makeNonAttackingFoe(baseSolo.battle!.enemies[0]!, {
        uid: 'foe_seal_flutter_solo',
        clan: 'seal',
        element: 'wood',
        atk: 15,
        skillIds: ['seal_bulwark', 'seal_flutter'],
      });
      const soloState = makeCustomBattleState(baseSolo, {
        activeIndex: 0,
        partyOverrides: [{ hp: 70, maxHp: 80, shield: 0, def: 9, element: 'earth' }],
        enemies: [foeSolo],
      });
      const vmSolo = projectRunStateToViewModel(soloState, { content: CONTENT_PACK });
      const afterSolo = runPureTurnEndStep(soloState);
      const actualSoloLoss = 70 - afterSolo.party.members[0]!.hp;
      expect(actualSoloLoss).toBeGreaterThan(0);
      expect(vmSolo.party[0]?.eotWarning?.totalDamage).toBe(actualSoloLoss);
      expect(vmSolo.party[0]?.eotWarning?.netHpDamage).toBe(actualSoloLoss);
      expect(vmSolo.party[0]?.eotWarning?.tooltip).toContain('散简暗落');
      assertCleanPlayerCopy(vmSolo.party[0]!.eotWarning!.tooltip, 'seal_flutter solo tooltip');

      // 3-ally party: hits bench [1] only
      const baseParty = enterFirstBattle(15016);
      const foeParty = makeNonAttackingFoe(baseParty.battle!.enemies[0]!, {
        uid: 'foe_seal_flutter_party',
        clan: 'seal',
        element: 'wood',
        atk: 15,
        skillIds: ['seal_bulwark', 'seal_flutter'],
      });
      const partyState = makeCustomBattleState(baseParty, {
        activeIndex: 0,
        partyOverrides: [
          { hp: 70, maxHp: 80, shield: 0, def: 9, element: 'earth' },
          { hp: 70, maxHp: 80, shield: 0, def: 9, element: 'earth' },
          { hp: 70, maxHp: 80, shield: 0, def: 9, element: 'earth' },
        ],
        enemies: [foeParty],
      });
      const vmParty = projectRunStateToViewModel(partyState, { content: CONTENT_PACK });
      const afterParty = runPureTurnEndStep(partyState);
      expect(70 - afterParty.party.members[0]!.hp).toBe(0);
      expect(70 - afterParty.party.members[1]!.hp).toBe(vmParty.party[1]?.eotWarning?.totalDamage);
      expect(70 - afterParty.party.members[2]!.hp).toBe(0);
      expect(vmParty.party[0]?.eotWarning).toBeUndefined();
      expect(vmParty.party[1]?.eotWarning?.tooltip).toContain('散简暗落');
      expect(vmParty.party[2]?.eotWarning).toBeUndefined();
    });

    it('ember_glimmer (残盏微焰): exact step() parity including ember missing-hp/stack bonus, enemy corrode pre-damage hp drop, weakness & defensive relic scaling', () => {
      const baseSolo = enterFirstBattle(15017, [{ speciesId: 'seal_stele' }]);
      const defRelic = CONTENT_PACK.relics.find((r) => {
        const trigs = r.downside ? [...r.effects, r.downside] : r.effects;
        return trigs.some(
          (t) => t.hook === 'on_damaged' && t.op.op === 'reduce_damage_taken_bp' && t.op.value > 0,
        );
      });
      expect(defRelic).toBeDefined();

      // Enemy has 2 stacks ember, 2 stacks corrode (takes 6 corrode DoT before ember_glimmer fires -> lower hp -> higher missing-hp ember bonus!),
      // and 1 stack weakness! Player uses non-attacking skill so enemy hp drops strictly from corrode!
      const foe = makeNonAttackingFoe(baseSolo.battle!.enemies[0]!, {
        uid: 'foe_ember_glimmer',
        clan: 'ember',
        element: 'fire',
        hp: 50,
        maxHp: 120,
        atk: 18,
        weakness: 1,
        statuses: [
          { id: 'ember', stacks: 2, duration: 3 },
          { id: 'corrode', stacks: 2, duration: 2 },
        ],
        skillIds: ['seal_bulwark', 'ember_glimmer'],
      });
      const state = makeCustomBattleState(baseSolo, {
        activeIndex: 0,
        relics: defRelic
          ? [{ id: defRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 }]
          : [],
        partyOverrides: [
          {
            hp: 70,
            maxHp: 80,
            shield: 0,
            def: 8,
            element: 'metal',
            skillIds: ['seal_bulwark'], // non-attack so enemy HP doesn't change from player hit!
          },
        ],
        enemies: [foe],
      });
      // Give player active a non-damaging, non-shielding turn by using enemy hp high enough with basic_strike OR seal_bulwark shield tracking
      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      const after = step(state, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      // Player cast seal_bulwark (+22 shield), then ember_glimmer hit shield!
      const actualBlockedByShield = 22 - after.party.members[0]!.shield;
      const actualHpLoss = 70 - after.party.members[0]!.hp;
      const actualTotal = actualBlockedByShield + actualHpLoss;

      expect(actualTotal).toBeGreaterThan(0);
      expect(vm.party[0]?.eotWarning?.totalDamage).toBe(actualTotal);
      expect(vm.party[0]?.eotWarning?.netHpDamage).toBe(actualTotal);
      expect(vm.party[0]?.eotWarning?.tooltip).toContain('残盏微焰');
      assertCleanPlayerCopy(vm.party[0]!.eotWarning!.tooltip, 'ember_glimmer tooltip');
    });
  });

  describe('(2) Lethal risk (末·致死!) & shield-saving clarity (active + bench + pierceShield)', () => {
    it('flags lethalRisk (末·致死!) on low-hp active & bench with 0 corrode and 0 pending_echo, and flips to safe when shield saves by 1 hp', () => {
      const base = enterFirstBattle(15021);
      const foe = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_lethal_seep',
        clan: 'corrode',
        element: 'water',
        atk: 16,
        skillIds: ['seal_bulwark', 'corrode_seep'],
      });

      // Probe exact damage first
      const probeState = makeCustomBattleState(base, {
        activeIndex: 0,
        partyOverrides: [
          { hp: 60, maxHp: 80, shield: 0, def: 8, element: 'earth' },
          { hp: 60, maxHp: 80, shield: 0, def: 8, element: 'earth' },
          { hp: 60, maxHp: 80, shield: 0, def: 8, element: 'earth' },
        ],
        enemies: [foe],
      });
      const probeAfter = runPureTurnEndStep(probeState);
      const frontDmg = 60 - probeAfter.party.members[0]!.hp;
      const backDmg = 60 - probeAfter.party.members[1]!.hp;
      expect(frontDmg).toBeGreaterThan(0);
      expect(backDmg).toBeGreaterThan(0);

      // Exact lethal on BOTH active (hp === frontDmg) and bench [1] (hp === backDmg), while bench [2] has shield saving it!
      const lethalState = makeCustomBattleState(base, {
        activeIndex: 0,
        partyOverrides: [
          { hp: frontDmg, maxHp: 80, shield: 0, def: 8, element: 'earth' },
          { hp: backDmg, maxHp: 80, shield: 0, def: 8, element: 'earth' },
          { hp: 1, maxHp: 80, shield: backDmg, def: 8, element: 'earth' },
        ],
        enemies: [foe],
      });
      const vmLethal = projectRunStateToViewModel(lethalState, { content: CONTENT_PACK });

      expect(vmLethal.party[0]?.eotWarning?.lethalRisk).toBe(true);
      expect(vmLethal.party[0]?.eotWarning?.badgeLabel).toBe('末·致死!');
      expect(vmLethal.party[0]?.eotWarning?.netHpDamage).toBe(frontDmg);
      expect(vmLethal.party[0]?.eotWarning?.tooltip).toContain('致死');

      expect(vmLethal.party[1]?.eotWarning?.lethalRisk).toBe(true);
      expect(vmLethal.party[1]?.eotWarning?.badgeLabel).toBe('末·致死!');
      expect(vmLethal.party[1]?.eotWarning?.netHpDamage).toBe(backDmg);

      expect(vmLethal.party[2]?.eotWarning?.lethalRisk).toBe(false);
      expect(vmLethal.party[2]?.eotWarning?.badgeLabel).toBe(`末·盾抵${backDmg}`);
      expect(vmLethal.party[2]?.eotWarning?.netHpDamage).toBe(0);
      expect(vmLethal.party[2]?.eotWarning?.tooltip).toContain(`护盾抵消 ${backDmg}，净损 0 气血`);

      const afterLethal = runPureTurnEndStep(lethalState);
      expect(afterLethal.party.members[0]!.hp).toBe(0);
      expect(afterLethal.party.members[1]!.hp).toBe(0);
      expect(afterLethal.party.members[2]!.hp).toBe(1);
      expect(afterLethal.party.members[2]!.shield).toBe(0);

      // Shield saves active by exactly 1 hp (hp === frontDmg - 1, shield === 2 -> netHp === frontDmg - 2 < hp)
      const savedState = makeCustomBattleState(base, {
        activeIndex: 0,
        partyOverrides: [
          { hp: Math.max(1, frontDmg - 1), maxHp: 80, shield: 2, def: 8, element: 'earth' },
          { hp: 60, maxHp: 80, shield: 0, def: 8, element: 'earth' },
          { hp: 60, maxHp: 80, shield: 0, def: 8, element: 'earth' },
        ],
        enemies: [foe],
      });
      const vmSaved = projectRunStateToViewModel(savedState, { content: CONTENT_PACK });
      expect(vmSaved.party[0]?.eotWarning?.lethalRisk).toBe(false);
      expect(vmSaved.party[0]?.eotWarning?.netHpDamage).toBe(Math.max(0, frontDmg - 2));
      const afterSaved = runPureTurnEndStep(savedState);
      expect(afterSaved.party.members[0]!.hp).toBe(1);
    });

    it('respects pierceShield: true on enemy on_turn_end passive — ignores shield and marks lethalRisk accurately', () => {
      const pierceSkill: SkillDef = {
        id: 'r150_pierce_eot',
        name: '穿甲寒刃',
        description: '回合末穿盾打击主战。',
        element: 'metal',
        clan: 'seal',
        trigger: 'on_turn_end',
        target: 'enemy_active',
        effect: 'damage',
        power: 80,
        basePower: 10,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 10, pierceShield: true }],
      };
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, pierceSkill],
      };
      const base = enterFirstBattle(15022, undefined, customPack);
      const foe = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_pierce_eot',
        atk: 16,
        skillIds: ['seal_bulwark', pierceSkill.id],
      });
      const state = makeCustomBattleState(base, {
        activeIndex: 0,
        partyOverrides: [
          { hp: 8, maxHp: 80, shield: 50, def: 10, element: 'earth' },
          { hp: 60, maxHp: 80, shield: 0, def: 10, element: 'earth' },
          { hp: 60, maxHp: 80, shield: 0, def: 10, element: 'earth' },
        ],
        enemies: [foe],
      });

      const vm = projectRunStateToViewModel(state, { content: customPack });
      const warn = vm.party[0]?.eotWarning;
      expect(warn).toBeDefined();
      expect(warn?.netHpDamage).toBe(warn?.totalDamage);
      expect(warn?.netHpDamage).toBeGreaterThanOrEqual(8);
      expect(warn?.lethalRisk).toBe(true);
      expect(warn?.badgeLabel).toBe('末·致死!');
      expect(warn?.tooltip).toContain('穿盾净损');
      assertCleanPlayerCopy(warn!.tooltip, 'pierceShield tooltip');
      // Bench not targeted by enemy_active without rowTarget 'back'
      expect(vm.party[1]?.eotWarning).toBeUndefined();

      const after = runPureTurnEndStep(state, customPack);
      expect(after.party.members[0]!.hp).toBe(0);
      expect(after.party.members[0]!.shield).toBe(50);
    });
  });

  describe('(3) Non-trigger suppression (corrode KO, unaffordable cost, targeting, non-damaging passives)', () => {
    it('omits enemy on_turn_end passive when enemy dies to its own corrode DoT before on_turn_end fires', () => {
      const noopSkill: SkillDef = {
        id: 'r150_noop_turn',
        name: '静息守势',
        description: '静息无伤害无护盾。',
        element: 'earth',
        trigger: 'active',
        target: 'self',
        effect: 'heal',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'calm_hostility', delta: 0 }],
      };
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, noopSkill],
      };
      const base = enterFirstBattle(15031, undefined, customPack);
      const dyingFoe = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_dying_seep',
        hp: 6, // 2 stacks corrode -> 6 dmg -> faints BEFORE corrode_seep!
        maxHp: 120,
        shield: 0,
        statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
        skillIds: [noopSkill.id, 'corrode_seep'],
      });
      const survivorFoe = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_survivor_plain',
        row: 'back',
        hp: 200,
        maxHp: 200,
        skillIds: [noopSkill.id],
      });
      const state = makeCustomBattleState(base, {
        activeIndex: 0,
        partyOverrides: [
          { hp: 50, maxHp: 80, shield: 0, skillIds: [noopSkill.id] },
          { hp: 50, maxHp: 80, shield: 0 },
          { hp: 50, maxHp: 80, shield: 0 },
        ],
        enemies: [dyingFoe, survivorFoe],
        enemyIntents: [
          { actorUid: dyingFoe.uid, skillId: noopSkill.id, targetSide: 'enemy', targetRow: 'front', estimatedDamage: 0 },
          { actorUid: survivorFoe.uid, skillId: noopSkill.id, targetSide: 'enemy', targetRow: 'back', estimatedDamage: 0 },
        ],
      });

      const vm = projectRunStateToViewModel(state, { content: customPack });
      expect(vm.party[0]?.eotWarning).toBeUndefined();
      expect(vm.party[1]?.eotWarning).toBeUndefined();
      expect(vm.party[2]?.eotWarning).toBeUndefined();

      const after = step(state, { type: 'use_skill', skillIndex: 0 }, customPack);
      expect(after.party.members[0]!.hp).toBe(50);
      expect(after.party.members[1]!.hp).toBe(50);
    });

    it('suppresses unaffordable charge, hp_pct, and stacks passive costs and fires when affordable', () => {
      const chargePassive: SkillDef = {
        id: 'r150_charge_eot',
        name: '蓄雷余击',
        description: '耗 2 充能打击主战。',
        element: 'metal',
        trigger: 'on_turn_end',
        target: 'enemy_active',
        effect: 'damage',
        power: 64,
        basePower: 8,
        cost: { type: 'charge', amount: 2 },
        effects: [{ kind: 'damage', power: 8 }],
      };
      const hpPctPassive: SkillDef = {
        id: 'r150_hp_pct_eot',
        name: '燃血余焰',
        description: '耗 50% 气血打击主战。',
        element: 'fire',
        clan: 'ember',
        trigger: 'on_turn_end',
        target: 'enemy_active',
        effect: 'damage',
        power: 64,
        basePower: 8,
        cost: { type: 'hp_pct', amount: 5000 },
        effects: [{ kind: 'damage', power: 8 }],
      };
      const stacksPassive: SkillDef = {
        id: 'r150_stacks_eot',
        name: '裂印余震',
        description: '耗目标 2 层印记打击主战。',
        element: 'earth',
        clan: 'seal',
        trigger: 'on_turn_end',
        target: 'enemy_active',
        effect: 'damage',
        power: 64,
        basePower: 8,
        cost: { type: 'stacks', amount: 2, statusId: 'seal', from: 'target' },
        effects: [{ kind: 'damage', power: 8 }],
      };
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, chargePassive, hpPctPassive, stacksPassive],
      };
      const base = enterFirstBattle(15032, undefined, customPack);

      // (a) charge cost: 1 < 2 -> suppressed; 2 >= 2 -> active only, NOT bench
      const foeChargeLow = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_charge_low',
        charge: 1,
        skillIds: ['seal_bulwark', chargePassive.id],
      });
      const vmChargeLow = projectRunStateToViewModel(
        makeCustomBattleState(base, { enemies: [foeChargeLow] }),
        { content: customPack },
      );
      expect(vmChargeLow.party[0]?.eotWarning).toBeUndefined();
      expect(vmChargeLow.party[1]?.eotWarning).toBeUndefined();

      const foeChargeOk = { ...foeChargeLow, charge: 2 };
      const stateChargeOk = makeCustomBattleState(base, { enemies: [foeChargeOk] });
      const vmChargeOk = projectRunStateToViewModel(stateChargeOk, { content: customPack });
      const afterChargeOk = runPureTurnEndStep(stateChargeOk, customPack);
      expect(vmChargeOk.party[0]?.eotWarning?.totalDamage).toBe(80 - afterChargeOk.party.members[0]!.hp);
      expect(vmChargeOk.party[1]?.eotWarning).toBeUndefined();

      // (b) hp_pct cost: hp 50 <= 50% of 100 -> suppressed; hp 60 > 50 -> fires (recoil drops hp 60 -> 10 before ember dmg!)
      const foeHpLow = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_hp_low',
        clan: 'ember',
        hp: 50,
        maxHp: 100,
        skillIds: ['seal_bulwark', hpPctPassive.id],
      });
      const vmHpLow = projectRunStateToViewModel(
        makeCustomBattleState(base, { enemies: [foeHpLow] }),
        { content: customPack },
      );
      expect(vmHpLow.party[0]?.eotWarning).toBeUndefined();

      const foeHpOk = { ...foeHpLow, hp: 60 };
      const stateHpOk = makeCustomBattleState(base, {
        partyOverrides: [{ skillIds: ['seal_bulwark'] }],
        enemies: [foeHpOk],
      });
      const vmHpOk = projectRunStateToViewModel(stateHpOk, { content: customPack });
      const afterHpOk = step(stateHpOk, { type: 'use_skill', skillIndex: 0 }, customPack);
      const actualHpPctDmg = 22 - afterHpOk.party.members[0]!.shield + (80 - afterHpOk.party.members[0]!.hp);
      expect(vmHpOk.party[0]?.eotWarning?.totalDamage).toBe(actualHpPctDmg);

      // (c) stacks cost: seal 1 < 2 -> suppressed; seal 2 >= 2 -> fires
      const foeStacks = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_stacks',
        skillIds: ['seal_bulwark', stacksPassive.id],
      });
      const vmStacksLow = projectRunStateToViewModel(
        makeCustomBattleState(base, {
          partyOverrides: [{ statuses: [{ id: 'seal', stacks: 1, duration: 3 }] }],
          enemies: [foeStacks],
        }),
        { content: customPack },
      );
      expect(vmStacksLow.party[0]?.eotWarning).toBeUndefined();

      const stateStacksOk = makeCustomBattleState(base, {
        partyOverrides: [{ statuses: [{ id: 'seal', stacks: 2, duration: 3 }] }],
        enemies: [foeStacks],
      });
      const vmStacksOk = projectRunStateToViewModel(stateStacksOk, { content: customPack });
      const afterStacksOk = runPureTurnEndStep(stateStacksOk, customPack);
      expect(vmStacksOk.party[0]?.eotWarning?.totalDamage).toBe(80 - afterStacksOk.party.members[0]!.hp);
    });

    it('keeps eotWarning undefined for non-damaging enemy on_turn_end passives (seal_rebound, ember_stoke, uni_ink_mist, ember_bath, echo_xiao_lull)', () => {
      const base = enterFirstBattle(15033);
      const nonDamagingIds = ['seal_rebound', 'ember_stoke', 'uni_ink_mist', 'ember_bath', 'echo_xiao_lull'];
      for (const sid of nonDamagingIds) {
        const foe = makeNonAttackingFoe(base.battle!.enemies[0]!, {
          uid: `foe_${sid}`,
          skillIds: ['seal_bulwark', sid],
        });
        const vm = projectRunStateToViewModel(
          makeCustomBattleState(base, { enemies: [foe] }),
          { content: CONTENT_PACK },
        );
        expect(vm.party[0]?.eotWarning, `${sid} active`).toBeUndefined();
        expect(vm.party[1]?.eotWarning, `${sid} bench`).toBeUndefined();
      }
    });
  });

  describe('(4) Combined corrode + enemy on_turn_end passive + pending_echo shield-order parity vs step()', () => {
    it('matches exact step() shield-absorption order: player corrode -> enemy passive (strip/damage/pierce) -> enemy pending_echo', () => {
      const base = enterFirstBattle(15041);
      const foe0 = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_combo_0',
        clan: 'corrode',
        element: 'water',
        atk: 16,
        statuses: [{ id: 'pending_echo', stacks: 6, duration: 1 }],
        skillIds: ['seal_bulwark', 'corrode_seep'],
      });
      const state = makeCustomBattleState(base, {
        activeIndex: 0,
        partyOverrides: [
          {
            hp: 50,
            maxHp: 80,
            shield: 8, // absorbs 5 corrode + 3 of corrode_seep -> 0 left for remaining passive + 6 echo!
            def: 10,
            element: 'earth',
            statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
          },
          { hp: 50, maxHp: 80, shield: 2, def: 10, element: 'earth' },
          { hp: 50, maxHp: 80, shield: 0, def: 10, element: 'earth' },
        ],
        enemies: [foe0],
      });

      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      const after = runPureTurnEndStep(state);

      const activeWarn = vm.party[0]?.eotWarning;
      expect(activeWarn).toBeDefined();
      const actualActiveHpLoss = 50 - after.party.members[0]!.hp;
      const actualActiveShieldLoss = 8 - after.party.members[0]!.shield;
      expect(activeWarn?.corrodeDamage).toBe(5);
      expect(activeWarn?.echoDamage).toBe(6);
      expect(activeWarn?.totalDamage).toBe(actualActiveHpLoss + actualActiveShieldLoss);
      expect(activeWarn?.netHpDamage).toBe(actualActiveHpLoss);
      expect(activeWarn?.tooltip).toContain('侵蚀 5');
      expect(activeWarn?.tooltip).toContain('夜露暗侵');
      expect(activeWarn?.tooltip).toContain('敌方余响 6');
      expect(activeWarn?.tooltip).toContain(`护盾抵消 ${actualActiveShieldLoss}`);
      assertCleanPlayerCopy(activeWarn!.tooltip, 'combined active tooltip');

      const benchWarn = vm.party[1]?.eotWarning;
      expect(benchWarn).toBeDefined();
      const actualBenchHpLoss = 50 - after.party.members[1]!.hp;
      const actualBenchShieldLoss = 2 - after.party.members[1]!.shield;
      expect(benchWarn?.corrodeDamage).toBe(0);
      expect(benchWarn?.echoDamage).toBe(0);
      expect(benchWarn?.totalDamage).toBe(actualBenchHpLoss + actualBenchShieldLoss);
      expect(benchWarn?.netHpDamage).toBe(actualBenchHpLoss);
    });

    it('handles strip_shield + multi-hit damage + detonate_status on_turn_end passive with exact step() parity', () => {
      const stripAndMultiHit: SkillDef = {
        id: 'r150_strip_multihit',
        name: '碎甲连袭',
        description: '剥盾并连击两次。',
        element: 'metal',
        trigger: 'on_turn_end',
        target: 'enemy_active',
        effect: 'damage',
        power: 64,
        basePower: 6,
        cost: { type: 'none', amount: 0 },
        effects: [
          { kind: 'strip_shield', power: 10 },
          { kind: 'damage', power: 6, hits: 2 },
        ],
      };
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, stripAndMultiHit],
      };
      const base = enterFirstBattle(15042, undefined, customPack);
      const foe = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_strip_multi',
        atk: 14,
        skillIds: ['seal_bulwark', stripAndMultiHit.id],
      });
      const state = makeCustomBattleState(base, {
        activeIndex: 0,
        partyOverrides: [{ hp: 60, maxHp: 80, shield: 12, def: 10, element: 'earth' }],
        enemies: [foe],
      });

      const vm = projectRunStateToViewModel(state, { content: customPack });
      const after = runPureTurnEndStep(state, customPack);
      const actualHpLoss = 60 - after.party.members[0]!.hp;
      // 10 shield stripped (not damage), remaining 2 shield absorbs 2 of the 2-hit damage!
      expect(vm.party[0]?.eotWarning?.netHpDamage).toBe(actualHpLoss);
      expect(vm.party[0]?.eotWarning?.totalDamage).toBe(actualHpLoss + 2);
      expect(vm.party[0]?.eotWarning?.tooltip).toContain('护盾抵消 2');
    });

    it('preserves exact backward-compatible tooltip wording when passiveDamage === 0', () => {
      const base = enterFirstBattle(15043);
      const foe = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_plain_echo',
        statuses: [{ id: 'pending_echo', stacks: 6, duration: 1 }],
        skillIds: ['seal_bulwark'],
      });
      const state = makeCustomBattleState(base, {
        activeIndex: 0,
        partyOverrides: [
          { hp: 50, shield: 0, statuses: [{ id: 'corrode', stacks: 2, duration: 3 }] },
          { hp: 50, shield: 0, statuses: [{ id: 'corrode', stacks: 2, duration: 3 }] },
          { hp: 50, shield: 0, statuses: [] },
        ],
        enemies: [foe],
      });
      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      expect(vm.party[0]?.eotWarning?.tooltip).toBe(
        '回合末预计受创 11（侵蚀 5 + 敌方余响 6） · 净损 11 气血',
      );
      expect(vm.party[1]?.eotWarning?.tooltip).toBe(
        '回合末侵蚀余毒预计受创 5（2 层） · 净损 5 气血',
      );
      expect(vm.party[2]?.eotWarning).toBeUndefined();
    });
  });

  describe('(5) Boundary, hostile Proxy/sparse/throwing inputs & zero-redline static check', () => {
    it('completes in < 20ms on 2,000,000-element sparse enemies / skillIds / effects / statuses without crashing', () => {
      const sparseEffects: unknown[] = new Array(2_000_000);
      sparseEffects[0] = { kind: 'damage', power: 6 };
      const sparseSkill: SkillDef = {
        id: 'r150_sparse_eot',
        name: '荒林暗风',
        description: '稀疏效果测试。',
        element: 'wood',
        trigger: 'on_turn_end',
        target: 'enemy_all',
        effect: 'damage',
        power: 48,
        basePower: 6,
        cost: { type: 'none', amount: 0 },
        effects: sparseEffects as SkillDef['effects'],
      };
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, sparseSkill],
      };
      const base = enterFirstBattle(15051, undefined, customPack);

      const sparseSkillIds: string[] = new Array(2_000_000);
      sparseSkillIds[0] = sparseSkill.id;
      const sparseStatuses: CreatureInstance['statuses'][number][] = new Array(2_000_000);
      sparseStatuses[0] = { id: 'pending_echo', stacks: 4, duration: 1 };

      const sparseEnemy = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_sparse',
        skillIds: sparseSkillIds,
        statuses: sparseStatuses,
      });
      const sparseEnemies: CreatureInstance[] = new Array(2_000_000);
      sparseEnemies[0] = sparseEnemy;

      // (a) 2,000,000-element sparse skillIds + effects + statuses on full 3-ally party (< 20ms)
      const denseEnemiesState = makeCustomBattleState(base, {
        enemies: [sparseEnemy],
        enemyIntents: [
          {
            actorUid: sparseEnemy.uid,
            skillId: 'seal_bulwark',
            targetSide: 'enemy',
            targetRow: 'front',
            estimatedDamage: 0,
          },
        ],
      });

      // Warm up content index once on non-sparse base so we measure pure sparse scan latency
      projectRunStateToViewModel(base, { content: customPack });

      const t0 = performance.now();
      const vm = projectRunStateToViewModel(denseEnemiesState, { content: customPack });
      const elapsedMs = performance.now() - t0;

      expect(elapsedMs).toBeLessThan(20);
      expect(vm.party[0]?.eotWarning).toBeDefined();
      expect(vm.party[0]?.eotWarning?.totalDamage).toBeGreaterThan(0);

      // (b) 2,000,000-element sparse battle.enemies (bounded at 16 in computeUnitEotWarning)
      const soloBase = enterFirstBattle(15054, [{ speciesId: 'seal_stele' }], customPack);
      const sparseEnemiesState: RunState = {
        ...makeCustomBattleState(soloBase, {
          enemies: [sparseEnemy],
          enemyIntents: [
            {
              actorUid: sparseEnemy.uid,
              skillId: 'seal_bulwark',
              targetSide: 'enemy',
              targetRow: 'front',
              estimatedDamage: 0,
            },
          ],
        }),
        battle: {
          ...soloBase.battle!,
          enemies: sparseEnemies,
          enemyIntents: [
            {
              actorUid: sparseEnemy.uid,
              skillId: 'seal_bulwark',
              targetSide: 'enemy',
              targetRow: 'front',
              estimatedDamage: 0,
            },
          ],
          pactTargetUid: sparseEnemy.uid,
        },
      };
      const t1 = performance.now();
      const vmSparseEnemies = projectRunStateToViewModel(sparseEnemiesState, { content: customPack });
      const elapsedSparseEnemiesMs = performance.now() - t1;
      expect(elapsedSparseEnemiesMs).toBeLessThan(20);
      expect(vmSparseEnemies.party[0]?.eotWarning).toBeDefined();
      expect(vmSparseEnemies.party[0]?.eotWarning?.totalDamage).toBeGreaterThan(0);
    });

    it('survives revoked Proxy enemies, revoked Proxy skill effects/cost, and throwing getters without throwing', () => {
      const base = enterFirstBattle(15052);
      const revEnemy = Proxy.revocable(
        makeNonAttackingFoe(base.battle!.enemies[0]!, { skillIds: ['corrode_seep'] }),
        {},
      );
      revEnemy.revoke();

      const revCost = Proxy.revocable({ type: 'none', amount: 0 }, {});
      revCost.revoke();
      const revEffects = Proxy.revocable([{ kind: 'damage', power: 8 }], {});
      revEffects.revoke();

      const hostileSkill: SkillDef = {
        id: 'r150_hostile_skill',
        name: '破碎残章',
        description: '测试。',
        element: 'water',
        trigger: 'on_turn_end',
        target: 'enemy_all',
        effect: 'damage',
        power: 32,
        basePower: 4,
        cost: revCost.proxy as unknown as SkillDef['cost'],
        effects: revEffects.proxy as unknown as SkillDef['effects'],
      };
      const throwingSkill = {
        id: 'r150_throwing_skill',
        get trigger(): SkillDef['trigger'] {
          return 'on_turn_end';
        },
        get name(): string {
          throw new Error('boom name');
        },
        get effects(): SkillDef['effects'] {
          throw new Error('boom effects');
        },
        get cost(): SkillDef['cost'] {
          throw new Error('boom cost');
        },
        target: 'enemy_all' as const,
        element: 'water' as const,
        effect: 'damage' as const,
        power: 32,
        description: '',
      } as unknown as SkillDef;

      const throwingFoe = {
        ...makeNonAttackingFoe(base.battle!.enemies[0]!, { uid: 'foe_throw' }),
        get hp(): number {
          return 100;
        },
        get shield(): number {
          throw new Error('boom shield');
        },
        get statuses(): CreatureInstance['statuses'] {
          throw new Error('boom statuses');
        },
        skillIds: ['corrode_seep', hostileSkill.id, throwingSkill.id],
      } as unknown as CreatureInstance;

      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, hostileSkill, throwingSkill],
      };

      const revEnemiesArr = Proxy.revocable([makeNonAttackingFoe(base.battle!.enemies[0]!)], {});
      revEnemiesArr.revoke();

      const revEnemiesState: RunState = {
        ...base,
        battle: {
          ...base.battle!,
          enemies: revEnemiesArr.proxy as unknown as CreatureInstance[],
          enemyIntents: [],
          pactTargetUid: null,
        },
      };
      expect(() =>
        projectRunStateToViewModel(revEnemiesState, { content: customPack }),
      ).not.toThrow();

      const mixedHostileState: RunState = {
        ...base,
        battle: {
          ...base.battle!,
          enemies: [revEnemy.proxy, throwingFoe],
          enemyIntents: [],
          pactTargetUid: null,
        },
      };
      expect(() =>
        projectRunStateToViewModel(mixedHostileState, { content: customPack }),
      ).not.toThrow();
    });

    it('sanitizes unsafe control-char / redline passive names to safe fallback label', () => {
      const unsafeSkill: SkillDef = {
        id: 'H' + 'P_' + FORBIDDEN_IP_PREFIX + '_bad_id',
        name:
          '\u0000' +
          'H' +
          'P ' +
          'A' +
          'TK ' +
          FORBIDDEN_IP_PREFIX +
          FORBIDDEN_STAR +
          FORBIDDEN_DROP_BLOOD +
          '__proto__',
        description: '测试。',
        element: 'water',
        trigger: 'on_turn_end',
        target: 'enemy_all',
        effect: 'damage',
        power: 48,
        basePower: 6,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 6 }],
      };
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, unsafeSkill],
      };
      const base = enterFirstBattle(15053, undefined, customPack);
      const foe = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_unsafe_name',
        skillIds: ['seal_bulwark', unsafeSkill.id],
      });
      const vm = projectRunStateToViewModel(
        makeCustomBattleState(base, { enemies: [foe] }),
        { content: customPack },
      );
      const warn = vm.party[0]?.eotWarning;
      expect(warn).toBeDefined();
      expect(warn?.tooltip).toContain('敌方回末被动');
      assertCleanPlayerCopy(warn!.tooltip, 'sanitized fallback tooltip');
      assertCleanPlayerCopy(warn!.badgeLabel, 'sanitized fallback badge');
    });

    it('passes zero-redline static check on src/ui/liveAdapter.ts', () => {
      const src = fs.readFileSync(path.join(WORKTREE_ROOT, 'src/ui/liveAdapter.ts'), 'utf8');
      expect(src).not.toMatch(FORBIDDEN_ANY_RE);
      expect(src).not.toMatch(FORBIDDEN_SUPPRESS_RE);
      expect(src).not.toMatch(FORBIDDEN_MATH_RANDOM_RE);
      expect(src).not.toMatch(FORBIDDEN_HEX_RE);
      expect(src).not.toContain(FORBIDDEN_STAR);
      expect(src).not.toContain(FORBIDDEN_DROP_BLOOD);
      expect(src.toLowerCase()).not.toMatch(FORBIDDEN_IP_PREFIX_RE);
      expect(src).not.toMatch(ENG_STAT_RE);
      expect(src).not.toMatch(/\binnerHTML\b/);
      // Sim imports ONLY from '../sim/index'
      const simImports = src.match(/from\s+['"]\.\.\/sim\/[^'"]+['"]/g) ?? [];
      for (const imp of simImports) {
        expect(imp).toBe("from '../sim/index'");
      }
    });
  });

  describe('(6) Unified R150 + [R163-Play-2] + Batch 12Y integration parity', () => {
    it('emits 末·盾抵N and names the enemy on_turn_end passive (夜露暗侵 / 残盏微焰) with 护盾抵消 N，净损 0 气血 when ally shield fully absorbs passive damage (step() parity)', () => {
      // (a) corrode_seep (夜露暗侵) fully absorbed on both active (front) and bench (back)
      const base = enterFirstBattle(15061);
      const foeSeep = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_r163_seep',
        clan: 'corrode',
        element: 'water',
        atk: 16,
        skillIds: ['seal_bulwark', 'corrode_seep'],
      });
      const probeSeep = makeCustomBattleState(base, {
        activeIndex: 0,
        partyOverrides: [
          { hp: 60, maxHp: 80, shield: 0, def: 10, element: 'earth' },
          { hp: 60, maxHp: 80, shield: 0, def: 10, element: 'earth' },
          { hp: 60, maxHp: 80, shield: 0, def: 10, element: 'earth' },
        ],
        enemies: [foeSeep],
      });
      const afterProbeSeep = runPureTurnEndStep(probeSeep);
      const frontSeepDmg = 60 - afterProbeSeep.party.members[0]!.hp;
      const backSeepDmg = 60 - afterProbeSeep.party.members[1]!.hp;
      expect(frontSeepDmg).toBeGreaterThan(0);
      expect(backSeepDmg).toBeGreaterThan(0);

      const shieldedSeepState = makeCustomBattleState(base, {
        activeIndex: 0,
        partyOverrides: [
          { hp: 40, maxHp: 80, shield: frontSeepDmg + 3, def: 10, element: 'earth' },
          { hp: 1, maxHp: 80, shield: backSeepDmg, def: 10, element: 'earth' },
          { hp: 40, maxHp: 80, shield: 0, def: 10, element: 'earth' },
        ],
        enemies: [foeSeep],
      });
      const vmSeep = projectRunStateToViewModel(shieldedSeepState, { content: CONTENT_PACK });
      const afterShieldedSeep = runPureTurnEndStep(shieldedSeepState);

      const activeWarn = vmSeep.party[0]?.eotWarning;
      expect(activeWarn).toBeDefined();
      expect(activeWarn?.totalDamage).toBe(frontSeepDmg);
      expect(activeWarn?.netHpDamage).toBe(0);
      expect(activeWarn?.lethalRisk).toBe(false);
      expect(activeWarn?.badgeLabel).toBe(`末·盾抵${frontSeepDmg}`);
      expect(activeWarn?.tooltip).toContain('夜露暗侵');
      expect(activeWarn?.tooltip).toContain(`护盾抵消 ${frontSeepDmg}，净损 0 气血`);
      assertCleanPlayerCopy(activeWarn!.badgeLabel, 'r150+r163 seep active badge');
      assertCleanPlayerCopy(activeWarn!.tooltip, 'r150+r163 seep active tooltip');
      expect(afterShieldedSeep.party.members[0]!.hp).toBe(40);
      expect(afterShieldedSeep.party.members[0]!.shield).toBe(3);

      const benchWarn = vmSeep.party[1]?.eotWarning;
      expect(benchWarn).toBeDefined();
      expect(benchWarn?.totalDamage).toBe(backSeepDmg);
      expect(benchWarn?.netHpDamage).toBe(0);
      expect(benchWarn?.lethalRisk).toBe(false);
      expect(benchWarn?.badgeLabel).toBe(`末·盾抵${backSeepDmg}`);
      expect(benchWarn?.tooltip).toContain('夜露暗侵');
      expect(benchWarn?.tooltip).toContain(`护盾抵消 ${backSeepDmg}，净损 0 气血`);
      assertCleanPlayerCopy(benchWarn!.badgeLabel, 'r150+r163 seep bench badge');
      assertCleanPlayerCopy(benchWarn!.tooltip, 'r150+r163 seep bench tooltip');
      expect(afterShieldedSeep.party.members[1]!.hp).toBe(1);
      expect(afterShieldedSeep.party.members[1]!.shield).toBe(0);

      // (b) ember_glimmer (残盏微焰) fully absorbed on targeted bench ally
      const foeGlimmer = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_r163_glimmer',
        clan: 'ember',
        element: 'fire',
        hp: 80,
        maxHp: 120,
        atk: 16,
        statuses: [{ id: 'ember', stacks: 2, duration: 3 }],
        skillIds: ['seal_bulwark', 'ember_glimmer'],
      });
      const probeGlimmer = makeCustomBattleState(base, {
        activeIndex: 0,
        partyOverrides: [
          { hp: 60, maxHp: 80, shield: 0, def: 10, element: 'earth' },
          { hp: 60, maxHp: 80, shield: 0, def: 10, element: 'earth' },
          { hp: 60, maxHp: 80, shield: 0, def: 10, element: 'earth' },
        ],
        enemies: [foeGlimmer],
      });
      const afterProbeGlimmer = runPureTurnEndStep(probeGlimmer);
      const glimmerDmg = 60 - afterProbeGlimmer.party.members[1]!.hp;
      expect(glimmerDmg).toBeGreaterThan(0);

      const shieldedGlimmerState = makeCustomBattleState(base, {
        activeIndex: 0,
        partyOverrides: [
          { hp: 60, maxHp: 80, shield: 0, def: 10, element: 'earth' },
          { hp: 15, maxHp: 80, shield: glimmerDmg + 2, def: 10, element: 'earth' },
          { hp: 60, maxHp: 80, shield: 0, def: 10, element: 'earth' },
        ],
        enemies: [foeGlimmer],
      });
      const vmGlimmer = projectRunStateToViewModel(shieldedGlimmerState, { content: CONTENT_PACK });
      const afterShieldedGlimmer = runPureTurnEndStep(shieldedGlimmerState);
      const glimmerWarn = vmGlimmer.party[1]?.eotWarning;
      expect(glimmerWarn).toBeDefined();
      expect(glimmerWarn?.totalDamage).toBe(glimmerDmg);
      expect(glimmerWarn?.netHpDamage).toBe(0);
      expect(glimmerWarn?.lethalRisk).toBe(false);
      expect(glimmerWarn?.badgeLabel).toBe(`末·盾抵${glimmerDmg}`);
      expect(glimmerWarn?.tooltip).toContain('残盏微焰');
      expect(glimmerWarn?.tooltip).toContain(`护盾抵消 ${glimmerDmg}，净损 0 气血`);
      assertCleanPlayerCopy(glimmerWarn!.badgeLabel, 'r150+r163 glimmer badge');
      assertCleanPlayerCopy(glimmerWarn!.tooltip, 'r150+r163 glimmer tooltip');
      expect(afterShieldedGlimmer.party.members[1]!.hp).toBe(15);
      expect(afterShieldedGlimmer.party.members[1]!.shield).toBe(2);
    });

    it('emits 末·致死! and lethalRisk === true when combined corrode + enemy on_turn_end passive exceeds remaining health (step() parity)', () => {
      const base = enterFirstBattle(15062);
      const foeSeep = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_r163_combo_lethal',
        clan: 'corrode',
        element: 'water',
        atk: 16,
        skillIds: ['seal_bulwark', 'corrode_seep'],
      });
      // Probe exact combined damage with corrode 2 stacks (5 dmg) + corrode_seep + shield 3
      const probeState = makeCustomBattleState(base, {
        activeIndex: 0,
        partyOverrides: [
          {
            hp: 60,
            maxHp: 80,
            shield: 3,
            def: 10,
            element: 'earth',
            statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
          },
          { hp: 60, maxHp: 80, shield: 0, def: 10, element: 'earth' },
          { hp: 60, maxHp: 80, shield: 0, def: 10, element: 'earth' },
        ],
        enemies: [foeSeep],
      });
      const probeAfter = runPureTurnEndStep(probeState);
      const netCombinedLoss = 60 - probeAfter.party.members[0]!.hp;
      expect(netCombinedLoss).toBeGreaterThan(5);

      // Exact lethal threshold: hp === netCombinedLoss
      const lethalComboState = makeCustomBattleState(base, {
        activeIndex: 0,
        partyOverrides: [
          {
            hp: netCombinedLoss,
            maxHp: 80,
            shield: 3,
            def: 10,
            element: 'earth',
            statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
          },
          { hp: 60, maxHp: 80, shield: 0, def: 10, element: 'earth' },
          { hp: 60, maxHp: 80, shield: 0, def: 10, element: 'earth' },
        ],
        enemies: [foeSeep],
      });
      const vmLethal = projectRunStateToViewModel(lethalComboState, { content: CONTENT_PACK });
      const warn = vmLethal.party[0]?.eotWarning;
      expect(warn).toBeDefined();
      expect(warn?.corrodeDamage).toBe(5);
      expect(warn?.netHpDamage).toBe(netCombinedLoss);
      expect(warn?.totalDamage).toBe(netCombinedLoss + 3);
      expect(warn?.lethalRisk).toBe(true);
      expect(warn?.badgeLabel).toBe('末·致死!');
      expect(warn?.tooltip).toContain('侵蚀 5');
      expect(warn?.tooltip).toContain('夜露暗侵');
      expect(warn?.tooltip).toContain('致死风险');
      assertCleanPlayerCopy(warn!.badgeLabel, 'r150+r163 combo lethal badge');
      assertCleanPlayerCopy(warn!.tooltip, 'r150+r163 combo lethal tooltip');

      const afterLethal = runPureTurnEndStep(lethalComboState);
      expect(afterLethal.party.members[0]!.hp).toBe(0);
      expect(afterLethal.party.members[0]!.shield).toBe(0);
    });

    it('matches Batch 12Y maxHp 1_000_000 clamp on hp_pct passive cost, floors fractional health, and fails closed on revoked Proxy enemy/skill', () => {
      const hpPctPassive: SkillDef = {
        id: 'r150_b12y_hp_pct_eot',
        name: '焚骨余烬',
        description: '耗 20% 气血打击主战。',
        element: 'fire',
        clan: 'ember',
        trigger: 'on_turn_end',
        target: 'enemy_active',
        effect: 'damage',
        power: 64,
        basePower: 8,
        cost: { type: 'hp_pct', amount: 2000 },
        effects: [{ kind: 'damage', power: 8 }],
      };
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, hpPctPassive],
      };
      const base = enterFirstBattle(15063, undefined, customPack);

      // (a) Batch 12Y maxHp clamp (1_000_000): raw maxHp = 5_000_000 -> clamped 20% cost = 200_000 (NOT 1_000_000!)
      // Enemy with hp = 200_001 > 200_000 CAN afford and fire; enemy with hp = 200_000 CANNOT afford!
      const foeClampedAffordable = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_b12y_ok',
        clan: 'ember',
        element: 'fire',
        hp: 200_001,
        maxHp: 5_000_000,
        atk: 16,
        skillIds: ['seal_bulwark', hpPctPassive.id],
      });
      const stateAffordable = makeCustomBattleState(base, {
        activeIndex: 0,
        partyOverrides: [
          { hp: 70, maxHp: 80, shield: 0, def: 10, element: 'earth', skillIds: ['seal_bulwark'] },
          { hp: 70, maxHp: 80, shield: 0, def: 10, element: 'earth' },
          { hp: 70, maxHp: 80, shield: 0, def: 10, element: 'earth' },
        ],
        enemies: [foeClampedAffordable],
      });
      const vmAffordable = projectRunStateToViewModel(stateAffordable, { content: customPack });
      const afterAffordable = step(stateAffordable, { type: 'use_skill', skillIndex: 0 }, customPack);
      const actualDmgAffordable =
        22 - afterAffordable.party.members[0]!.shield + (70 - afterAffordable.party.members[0]!.hp);
      expect(actualDmgAffordable).toBeGreaterThan(0);
      expect(vmAffordable.party[0]?.eotWarning?.totalDamage).toBe(actualDmgAffordable);
      expect(vmAffordable.party[0]?.eotWarning?.tooltip).toContain('焚骨余烬');

      const foeClampedUnaffordable = { ...foeClampedAffordable, uid: 'foe_b12y_low', hp: 200_000 };
      const stateUnaffordable = makeCustomBattleState(base, {
        activeIndex: 0,
        partyOverrides: [
          { hp: 70, maxHp: 80, shield: 0, def: 10, element: 'earth', skillIds: ['seal_bulwark'] },
          { hp: 70, maxHp: 80, shield: 0, def: 10, element: 'earth' },
          { hp: 70, maxHp: 80, shield: 0, def: 10, element: 'earth' },
        ],
        enemies: [foeClampedUnaffordable],
      });
      const vmUnaffordable = projectRunStateToViewModel(stateUnaffordable, { content: customPack });
      const afterUnaffordable = step(stateUnaffordable, { type: 'use_skill', skillIndex: 0 }, customPack);
      expect(vmUnaffordable.party[0]?.eotWarning).toBeUndefined();
      expect(afterUnaffordable.party.members[0]!.shield).toBe(22);
      expect(afterUnaffordable.party.members[0]!.hp).toBe(70);

      // (b) Fractional health flooring parity:
      // - Enemy with hp: 1.9 and hp_pct cost 1 (maxHp: 10, bp: 2000 -> cost 2; or maxHp: 5, bp: 2000 -> cost 1):
      //   floor(1.9) = 1 <= 1 -> unaffordable; floor(2.9) = 2 > 1 -> affordable!
      const foeFracLow = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_frac_low',
        clan: 'ember',
        element: 'fire',
        hp: 1.9,
        maxHp: 5,
        atk: 16,
        skillIds: ['seal_bulwark', hpPctPassive.id],
      });
      const vmFracLow = projectRunStateToViewModel(
        makeCustomBattleState(base, { enemies: [foeFracLow] }),
        { content: customPack },
      );
      expect(vmFracLow.party[0]?.eotWarning).toBeUndefined();

      const foeFracOk = { ...foeFracLow, uid: 'foe_frac_ok', hp: 2.9 };
      const vmFracOk = projectRunStateToViewModel(
        makeCustomBattleState(base, { enemies: [foeFracOk] }),
        { content: customPack },
      );
      expect(vmFracOk.party[0]?.eotWarning).toBeDefined();
      expect(vmFracOk.party[0]?.eotWarning?.totalDamage).toBeGreaterThan(0);

      // - Ally with fractional health 0.5 (living -> clamped to 1) vs corrode_seep:
      //   unshielded -> lethal (末·致死!), fully shielded -> non-lethal (末·盾抵N)
      const foePlainSeep = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_frac_seep',
        clan: 'corrode',
        element: 'water',
        atk: 14,
        skillIds: ['seal_bulwark', 'corrode_seep'],
      });
      const vmAllyFracLethal = projectRunStateToViewModel(
        makeCustomBattleState(base, {
          partyOverrides: [{ hp: 0.5, maxHp: 80, shield: 0, def: 10, element: 'earth' }],
          enemies: [foePlainSeep],
        }),
        { content: customPack },
      );
      expect(vmAllyFracLethal.party[0]?.eotWarning?.lethalRisk).toBe(true);
      expect(vmAllyFracLethal.party[0]?.eotWarning?.badgeLabel).toBe('末·致死!');

      const vmAllyFracShielded = projectRunStateToViewModel(
        makeCustomBattleState(base, {
          partyOverrides: [{ hp: 0.5, maxHp: 80, shield: 40, def: 10, element: 'earth' }],
          enemies: [foePlainSeep],
        }),
        { content: customPack },
      );
      const fracShieldWarn = vmAllyFracShielded.party[0]?.eotWarning;
      expect(fracShieldWarn?.lethalRisk).toBe(false);
      expect(fracShieldWarn?.netHpDamage).toBe(0);
      expect(fracShieldWarn?.badgeLabel).toBe(`末·盾抵${fracShieldWarn!.totalDamage}`);

      // (c) Revoked Proxy enemy & revoked Proxy skill / cost / effects fail closed without throwing
      const revFoe = Proxy.revocable(foeClampedAffordable, {});
      revFoe.revoke();
      const revSkill = Proxy.revocable(hpPctPassive, {});
      revSkill.revoke();
      const revHpPctCost = Proxy.revocable({ type: 'hp_pct' as const, amount: 2000 }, {});
      revHpPctCost.revoke();
      const revHpPctEffects = Proxy.revocable([{ kind: 'damage' as const, power: 8 }], {});
      revHpPctEffects.revoke();
      const revFieldsSkill: SkillDef = {
        ...hpPctPassive,
        id: 'r150_b12y_rev_fields_eot',
        cost: revHpPctCost.proxy as unknown as SkillDef['cost'],
        effects: revHpPctEffects.proxy as unknown as SkillDef['effects'],
      };
      const revPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, revSkill.proxy, revFieldsSkill],
      };
      const foeWithRevSkill = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_rev_skill',
        skillIds: ['seal_bulwark', hpPctPassive.id, revFieldsSkill.id],
      });
      const revBase = makeCustomBattleState(base, {
        enemies: [foeWithRevSkill],
        enemyIntents: [],
      });
      const revState: RunState = {
        ...revBase,
        battle: {
          ...revBase.battle!,
          enemies: [revFoe.proxy, foeWithRevSkill],
          enemyIntents: [],
          pactTargetUid: null,
        },
      };
      expect(() => {
        const vmRev = projectRunStateToViewModel(revState, { content: revPack });
        expect(vmRev.party[0]?.eotWarning).toBeUndefined();
      }).not.toThrow();
    });
  });
});
