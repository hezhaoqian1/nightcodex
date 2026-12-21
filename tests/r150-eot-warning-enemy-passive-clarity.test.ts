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

    it('[6581c9e6 P1-1] tracks mid-EOT player faint, active promotion, row/target redirect, and multi-hit break-on-faint in 1:1 parity with step()', () => {
      const base = enterFirstBattle(1506581);

      // Repro 1A: Bench slot 1 dies to corrode -> seal_flutter redirects and KILLS bench slot 2
      const foeSealSlip = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_r150_repro1a',
        speciesId: 'seal_slip',
        clan: 'seal',
        element: 'wood',
        atk: 18,
        skillIds: ['seal_bulwark', 'seal_flutter'],
      });
      const st1A = makeCustomBattleState(base, {
        partyOverrides: [
          { hp: 60, maxHp: 80, shield: 0, def: 8, element: 'metal', row: 'front' },
          {
            hp: 3,
            maxHp: 80,
            shield: 0,
            def: 8,
            element: 'earth',
            row: 'back',
            statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
          },
          { hp: 8, maxHp: 80, shield: 0, def: 8, element: 'earth', row: 'back' },
        ],
        enemies: [foeSealSlip],
      });
      const vm1A = projectRunStateToViewModel(st1A, { content: CONTENT_PACK });
      const after1A = step(st1A, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      // Verify step() killed both slot 1 & slot 2
      expect(after1A.party.members[1]!.hp).toBe(0);
      expect(after1A.party.members[2]!.hp).toBe(0);
      // liveAdapter MUST warn lethal on slot 2 (not undefined) and NOT inflate dead slot 1 with phantom seal_flutter!
      expect(vm1A.party[2]?.eotWarning?.lethalRisk).toBe(true);
      expect(vm1A.party[2]?.eotWarning?.badgeLabel).toBe('末·致死!');
      expect(vm1A.party[1]?.eotWarning?.totalDamage).toBe(5);

      // Repro 1B: Real duo corrode_abyss + seal_slip -> corrode_seep kills slot 1, seal_flutter redirects & KILLS slot 2
      const foeAbyss = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_r150_repro1b_0',
        speciesId: 'corrode_abyss',
        clan: 'corrode',
        element: 'water',
        atk: 16,
        skillIds: ['seal_bulwark', 'corrode_seep'],
      });
      const foeSlip1B = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_r150_repro1b_1',
        speciesId: 'seal_slip',
        clan: 'seal',
        element: 'wood',
        atk: 18,
        skillIds: ['seal_bulwark', 'seal_flutter'],
      });
      const st1B = makeCustomBattleState(base, {
        partyOverrides: [
          { hp: 60, maxHp: 80, shield: 0, def: 8, element: 'metal', row: 'front' },
          { hp: 3, maxHp: 80, shield: 0, def: 8, element: 'earth', row: 'back' },
          { hp: 10, maxHp: 80, shield: 0, def: 8, element: 'earth', row: 'back' },
        ],
        enemies: [foeAbyss, foeSlip1B],
      });
      const vm1B = projectRunStateToViewModel(st1B, { content: CONTENT_PACK });
      const after1B = step(st1B, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      expect(after1B.party.members[1]!.hp).toBe(0);
      expect(after1B.party.members[2]!.hp).toBe(0);
      expect(vm1B.party[2]?.eotWarning?.lethalRisk).toBe(true);
      expect(vm1B.party[2]?.eotWarning?.badgeLabel).toBe('末·致死!');
      expect(vm1B.party[1]?.eotWarning?.tooltip).not.toContain('散简暗落');

      // Repro 1C: Active dies to corrode -> bench slot 1 promoted to front, takes front corrode_seep + pending_echo and DIES
      const foeEchoSeep = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_r150_repro1c',
        speciesId: 'corrode_abyss',
        clan: 'corrode',
        element: 'water',
        atk: 16,
        skillIds: ['seal_bulwark', 'corrode_seep'],
        statuses: [{ id: 'pending_echo', stacks: 12, duration: 1 }],
      });
      const st1C = makeCustomBattleState(base, {
        partyOverrides: [
          {
            hp: 3,
            maxHp: 80,
            shield: 0,
            def: 8,
            element: 'metal',
            row: 'front',
            statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
          },
          { hp: 15, maxHp: 80, shield: 0, def: 8, element: 'fire', row: 'back' },
          { hp: 60, maxHp: 80, shield: 0, def: 8, element: 'metal', row: 'back' },
        ],
        enemies: [foeEchoSeep],
      });
      const vm1C = projectRunStateToViewModel(st1C, { content: CONTENT_PACK });
      const after1C = step(st1C, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      expect(after1C.party.members[0]!.hp).toBe(0);
      expect(after1C.party.members[1]!.hp).toBe(0);
      expect(vm1C.party[1]?.eotWarning?.lethalRisk).toBe(true);
      expect(vm1C.party[1]?.eotWarning?.badgeLabel).toBe('末·致死!');
      expect(vm1C.party[1]?.eotWarning?.echoDamage).toBe(12);

      // Multi-hit break-on-faint: hits=3 killing a 5-HP ally MUST stop on hit 1 (NOT inflate 3x dmg & echo)
      const multiHitSkill: SkillDef = {
        id: 'r150_6581_multihit_eot',
        name: '三叠碎响',
        description: 'test',
        element: 'metal',
        clan: 'echo',
        trigger: 'on_turn_end',
        target: 'enemy_active',
        effect: 'damage',
        power: 15,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 15, hits: 3, echoRatioBp: 5000 }],
      };
      const multiPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, multiHitSkill],
      };
      const foeMulti = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_r150_multihit',
        clan: 'echo',
        element: 'metal',
        atk: 18,
        skillIds: ['seal_bulwark', multiHitSkill.id],
      });
      const stMulti = makeCustomBattleState(base, {
        partyOverrides: [
          { hp: 5, maxHp: 80, shield: 0, def: 8, element: 'earth', row: 'front' },
          { hp: 50, maxHp: 80, shield: 0, def: 8, element: 'earth', row: 'back' },
          { hp: 50, maxHp: 80, shield: 0, def: 8, element: 'earth', row: 'back' },
        ],
        enemies: [foeMulti],
      });
      const vmMulti = projectRunStateToViewModel(stMulti, { content: multiPack });
      const afterMulti = step(stMulti, { type: 'use_skill', skillIndex: 0 }, multiPack);
      const actualBench1Loss = 50 - afterMulti.party.members[1]!.hp;
      expect(actualBench1Loss).toBeGreaterThan(0);
      expect(vmMulti.party[0]?.eotWarning?.totalDamage).toBeLessThan(35);
      expect(vmMulti.party[1]?.eotWarning?.echoDamage).toBe(actualBench1Loss);
    });

    it('[6581c9e6 P1-2] cascades enemy on_break (uni_root_crack) after on_turn_end or pending_echo shield-break so lethal turns never show false-safe / 末·盾抵N', () => {
      const base = enterFirstBattle(1506582);

      // Repro 2A: corrode_seep breaks shield -> uni_root_crack deals wood advantage dmg and KILLS active ally
      const foeSeepBreak = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_r150_repro2a',
        clan: 'corrode',
        element: 'water',
        atk: 16,
        skillIds: ['seal_bulwark', 'corrode_seep', 'uni_root_crack'],
      });
      const st2A = makeCustomBattleState(base, {
        partyOverrides: [
          { hp: 15, maxHp: 80, shield: 2, def: 8, element: 'earth', row: 'front' },
          { hp: 60, maxHp: 80, shield: 0, def: 8, element: 'metal', row: 'back' },
          { hp: 60, maxHp: 80, shield: 0, def: 8, element: 'metal', row: 'back' },
        ],
        enemies: [foeSeepBreak],
      });
      const vm2A = projectRunStateToViewModel(st2A, { content: CONTENT_PACK });
      const after2A = step(st2A, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      expect(after2A.party.members[0]!.hp).toBe(0);
      expect(vm2A.party[0]?.eotWarning?.lethalRisk).toBe(true);
      expect(vm2A.party[0]?.eotWarning?.badgeLabel).toBe('末·致死!');

      // Repro 2B: pending_echo: 5 breaks 5 shield -> uni_root_crack deals 15 wood dmg and KILLS active ally
      const foeEchoBreak = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_r150_repro2b',
        clan: 'echo',
        element: 'wood',
        atk: 18,
        skillIds: ['seal_bulwark', 'uni_root_crack'],
        statuses: [{ id: 'pending_echo', stacks: 5, duration: 1 }],
      });
      const st2B = makeCustomBattleState(base, {
        partyOverrides: [
          { hp: 15, maxHp: 80, shield: 5, def: 8, element: 'earth', row: 'front' },
          { hp: 60, maxHp: 80, shield: 0, def: 8, element: 'metal', row: 'back' },
          { hp: 60, maxHp: 80, shield: 0, def: 8, element: 'metal', row: 'back' },
        ],
        enemies: [foeEchoBreak],
      });
      const vm2B = projectRunStateToViewModel(st2B, { content: CONTENT_PACK });
      const after2B = step(st2B, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      expect(after2B.party.members[0]!.hp).toBe(0);
      expect(vm2B.party[0]?.eotWarning?.lethalRisk).toBe(true);
      expect(vm2B.party[0]?.eotWarning?.badgeLabel).toBe('末·致死!');
      expect(vm2B.party[0]?.eotWarning?.badgeLabel).not.toContain('盾抵');
    });

    it('[6581c9e6 P2-1] applies f5_abyss_fume P1->P2 corrode phase transition skillIds replacement before on_turn_end (zero phantom 夜露暗侵)', () => {
      const base = enterFirstBattle(1506583);
      const bossMaxHp = 200;
      const p2Thresh = Math.floor((bossMaxHp * 7000) / 10000);
      const bossFume = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'boss_f5_abyss_fume_p21',
        speciesId: 'corrode_fume',
        clan: 'corrode',
        element: 'metal',
        hp: p2Thresh + 3,
        maxHp: bossMaxHp,
        shield: 0,
        atk: 18,
        skillIds: ['seal_bulwark', 'corrode_seep'],
        statuses: [{ id: 'corrode', stacks: 10, duration: 3 }],
      });
      const stBoss = makeCustomBattleState(base, {
        partyOverrides: [
          {
            hp: 60,
            maxHp: 80,
            shield: 0,
            def: 8,
            element: 'metal',
            row: 'front',
            skillIds: ['seal_bulwark'],
          },
          { hp: 60, maxHp: 80, shield: 0, def: 8, element: 'metal', row: 'back' },
          { hp: 60, maxHp: 80, shield: 0, def: 8, element: 'metal', row: 'back' },
        ],
        enemies: [bossFume],
        bossState: {
          archetypeId: 'f5_abyss_fume',
          bossUid: bossFume.uid,
          phase: 1,
          maxPhases: 3,
          phaseThresholdsBp: [7000, 3500],
          charge: null,
          turnsSinceCharge: 0,
          summonCount: 0,
          elementShiftIndex: 0,
          interruptedCount: 0,
          ultimatesUnleashed: 0,
        } as unknown as NonNullable<RunState['battle']>['bossState'],
      });
      const afterBoss = step(stBoss, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      // Confirm step() transitioned phase 1->2 on EOT corrode and dealt 0 EOT damage (corrode_seep dropped)
      expect(afterBoss.battle?.bossState?.phase).toBe(2);
      expect(afterBoss.party.members[0]!.hp).toBe(60);
      expect(afterBoss.party.members[1]!.hp).toBe(60);
      expect(afterBoss.party.members[2]!.hp).toBe(60);

      const vmBoss = projectRunStateToViewModel(stBoss, { content: CONTENT_PACK });
      expect(vmBoss.party[0]?.eotWarning).toBeUndefined();
      expect(vmBoss.party[1]?.eotWarning).toBeUndefined();
      expect(vmBoss.party[2]?.eotWarning).toBeUndefined();
    });

    it('[6581c9e6 P2-2] detects on_turn_end apply_status pending_echo (alone & alongside corrode_seep) and single-reads unit.statuses', () => {
      const base = enterFirstBattle(1506584);
      const echoGenSkill: SkillDef = {
        id: 'r150_6581_apply_pending_echo',
        name: '幽鸣蓄响',
        description: 'test',
        element: 'metal',
        clan: 'echo',
        trigger: 'on_turn_end',
        target: 'self',
        effect: 'apply_status',
        power: 0,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'apply_status', statusId: 'pending_echo', stacks: 15, target: 'self' }],
      };
      const echoPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, echoGenSkill],
      };

      // Case A: alone -> kills 14-HP active ally
      const foeEchoOnly = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_r150_p22_only',
        clan: 'echo',
        element: 'metal',
        atk: 14,
        skillIds: ['seal_bulwark', echoGenSkill.id],
      });
      const stOnly = makeCustomBattleState(base, {
        partyOverrides: [
          { hp: 14, maxHp: 80, shield: 0, def: 8, element: 'earth', row: 'front' },
          { hp: 60, maxHp: 80, shield: 0, def: 8, element: 'earth', row: 'back' },
        ],
        enemies: [foeEchoOnly],
      });
      const afterOnly = step(stOnly, { type: 'use_skill', skillIndex: 0 }, echoPack);
      expect(afterOnly.party.members[0]!.hp).toBe(0);
      const vmOnly = projectRunStateToViewModel(stOnly, { content: echoPack });
      expect(vmOnly.party[0]?.eotWarning?.echoDamage).toBe(15);
      expect(vmOnly.party[0]?.eotWarning?.lethalRisk).toBe(true);

      // Case B: alongside corrode_seep -> pending_echo synced into simEnemy.pendingEcho
      const foeBoth = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_r150_p22_both',
        clan: 'corrode',
        element: 'water',
        atk: 14,
        skillIds: ['seal_bulwark', 'corrode_seep', echoGenSkill.id],
      });
      const stBoth = makeCustomBattleState(base, {
        partyOverrides: [
          { hp: 14, maxHp: 80, shield: 0, def: 8, element: 'earth', row: 'front' },
          { hp: 60, maxHp: 80, shield: 0, def: 8, element: 'earth', row: 'back' },
        ],
        enemies: [foeBoth],
      });
      const vmBoth = projectRunStateToViewModel(stBoth, { content: echoPack });
      expect(vmBoth.party[0]?.eotWarning?.echoDamage).toBe(15);
      expect(vmBoth.party[0]?.eotWarning?.lethalRisk).toBe(true);

      // Case C: explicit getter counter verifying single-read of unit.statuses inside computeUnitEotWarning (1-member party)
      const stFast = makeCustomBattleState(base, {
        partyOverrides: [
          {
            hp: 40,
            maxHp: 80,
            shield: 0,
            def: 8,
            element: 'earth',
            row: 'front',
            statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
          },
        ],
        enemies: [
          makeNonAttackingFoe(base.battle!.enemies[0]!, {
            uid: 'foe_r150_p22_single_read',
            skillIds: ['seal_bulwark'],
            statuses: [{ id: 'pending_echo', stacks: 6, duration: 1 }],
          }),
        ],
      });
      let eotStatusesReads = 0;
      const origStatuses = stFast.party.members[0]!.statuses;
      const trackedActive: CreatureInstance = { ...stFast.party.members[0]! };
      Object.defineProperty(trackedActive, 'statuses', {
        enumerable: true,
        configurable: true,
        get() {
          const stack = new Error().stack ?? '';
          if (
            stack.includes('computeUnitEotWarning') ||
            stack.includes('simulateEnemyTurnEndPassivesForWarning')
          ) {
            eotStatusesReads += 1;
          }
          return origStatuses;
        },
      });
      const stTracked: RunState = {
        ...stFast,
        party: { ...stFast.party, activeIndex: 0, members: [trackedActive] },
      };
      const vmTracked = projectRunStateToViewModel(stTracked, { content: CONTENT_PACK });
      expect(vmTracked.party[0]?.eotWarning?.corrodeDamage).toBe(5);
      expect(vmTracked.party[0]?.eotWarning?.echoDamage).toBe(6);
      expect(eotStatusesReads).toBe(1);
    });

    it('[6581c9e6 R2-P1-1] runs sim when enemy has on_turn_end strip_shield + on_break (uni_root_crack) even with pending_echo === 0', () => {
      const base = enterFirstBattle(1506585);
      const stripOnlySkill: SkillDef = {
        id: 'r150_6581_r2_strip_only_eot',
        name: '裂盾残响',
        description: 'test',
        element: 'earth',
        clan: 'seal',
        trigger: 'on_turn_end',
        target: 'enemy_active',
        effect: 'strip_shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'strip_shield', power: 10 }],
      };
      const packWithStrip: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, stripOnlySkill],
      };
      const foe = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_r150_r2_p11',
        clan: 'seal',
        element: 'earth',
        atk: 16,
        skillIds: ['seal_bulwark', stripOnlySkill.id, 'uni_root_crack'],
        statuses: [],
      });
      const st = makeCustomBattleState(base, {
        partyOverrides: [
          { hp: 10, maxHp: 80, shield: 5, def: 8, element: 'earth', row: 'front' },
          { hp: 60, maxHp: 80, shield: 0, def: 8, element: 'earth', row: 'back' },
        ],
        enemies: [foe],
      });
      const after = runPureTurnEndStep(st, packWithStrip);
      expect(after.party.members[0]!.hp).toBe(0);

      const vm = projectRunStateToViewModel(st, { content: packWithStrip });
      expect(vm.party[0]?.eotWarning).toBeDefined();
      expect(vm.party[0]?.eotWarning?.lethalRisk).toBe(true);
      expect(vm.party[0]?.eotWarning?.badgeLabel).toBe('末·致死!');
      expect(vm.party[0]?.eotWarning?.totalDamage).toBeGreaterThanOrEqual(10);
      expect(vm.party[0]?.eotWarning?.tooltip).toContain('裂石断根');
    });

    it('[6581c9e6 R2-P1-2] boss corrode phase transition preserves weakness (清异留弱) and cleanses pending_echo on sim & fast path (f3_abyss, f5_abyss_fume, f5_warden_brazier)', () => {
      const base = enterFirstBattle(1506586);
      const bossMaxHp = 200;
      const p2Thresh = Math.floor((bossMaxHp * 7000) / 10000);

      // (A) Real 3F Boss f3_abyss P1->P2: retains corrode_seep AND preserves weakness: 5 (-60% dmg)
      const f3Boss = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'boss_f3_abyss_r2_p12',
        speciesId: 'corrode_abyss',
        clan: 'corrode',
        element: 'water',
        hp: p2Thresh + 3,
        maxHp: bossMaxHp,
        shield: 0,
        atk: 18,
        weakness: 5,
        skillIds: ['seal_bulwark', 'corrode_seep'],
        statuses: [
          { id: 'corrode', stacks: 10, duration: 10 },
          { id: 'weakness', stacks: 5, duration: 5 },
        ],
      });
      const makeF3State = (activeHp: number): RunState => {
        const stF3Base = makeCustomBattleState(base, {
          partyOverrides: [
            { hp: activeHp, maxHp: 80, shield: 0, def: 8, element: 'fire', row: 'front', atk: 1 },
            { hp: 60, maxHp: 80, shield: 0, def: 8, element: 'earth', row: 'back' },
          ],
          enemies: [f3Boss],
          bossState: {
            archetypeId: 'f3_abyss',
            bossUid: f3Boss.uid,
            phase: 1,
            maxPhases: 3,
            phaseThresholdsBp: [7000, 3500],
            charge: null,
            turnsSinceCharge: 0,
            summonCount: 0,
            elementShiftIndex: 0,
            interruptedCount: 0,
            ultimatesUnleashed: 0,
          } as unknown as NonNullable<RunState['battle']>['bossState'],
        });
        return {
          ...stF3Base,
          floor: 3,
          battle: { ...stF3Base.battle!, isBoss: true },
        };
      };
      const probeF3After = runPureTurnEndStep(makeF3State(60), CONTENT_PACK);
      expect(probeF3After.battle?.bossState?.phase).toBe(2);
      const actualF3Loss = 60 - probeF3After.party.members[0]!.hp;
      expect(actualF3Loss).toBeGreaterThan(0);

      // Set hp = actualF3Loss + 1 -> survives at 1 HP in step(), must NOT emit false-lethal!
      const stF3 = makeF3State(actualF3Loss + 1);
      const afterF3 = runPureTurnEndStep(stF3, CONTENT_PACK);
      expect(afterF3.party.members[0]!.hp).toBe(1);
      const vmF3 = projectRunStateToViewModel(stF3, { content: CONTENT_PACK });
      expect(vmF3.party[0]?.eotWarning?.totalDamage).toBe(actualF3Loss);
      expect(vmF3.party[0]?.eotWarning?.lethalRisk).toBe(false);

      // (B) Real 5F Boss f5_abyss_fume P1->P2: drops corrode_seep AND cleanses pending_echo
      const f5Fume = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'boss_f5_fume_r2_p12',
        speciesId: 'corrode_fume',
        clan: 'corrode',
        element: 'water',
        hp: p2Thresh + 3,
        maxHp: bossMaxHp,
        shield: 0,
        atk: 18,
        skillIds: ['seal_bulwark', 'corrode_seep'],
        statuses: [
          { id: 'corrode', stacks: 10, duration: 10 },
          { id: 'pending_echo', stacks: 15, duration: 1 },
        ],
      });
      const stF5FumeBase = makeCustomBattleState(base, {
        partyOverrides: [
          { hp: 10, maxHp: 80, shield: 0, def: 8, element: 'earth', row: 'front', atk: 1 },
          { hp: 60, maxHp: 80, shield: 0, def: 8, element: 'earth', row: 'back' },
        ],
        enemies: [f5Fume],
        bossState: {
          archetypeId: 'f5_abyss_fume',
          bossUid: f5Fume.uid,
          phase: 1,
          maxPhases: 3,
          phaseThresholdsBp: [7000, 3500],
          charge: null,
          turnsSinceCharge: 0,
          summonCount: 0,
          elementShiftIndex: 0,
          interruptedCount: 0,
          ultimatesUnleashed: 0,
        } as unknown as NonNullable<RunState['battle']>['bossState'],
      });
      const stF5Fume: RunState = {
        ...stF5FumeBase,
        floor: 5,
        battle: { ...stF5FumeBase.battle!, isBoss: true },
      };
      const afterF5Fume = runPureTurnEndStep(stF5Fume, CONTENT_PACK);
      expect(afterF5Fume.battle?.bossState?.phase).toBe(2);
      expect(afterF5Fume.party.members[0]!.hp).toBe(10);
      const vmF5Fume = projectRunStateToViewModel(stF5Fume, { content: CONTENT_PACK });
      expect(vmF5Fume.party[0]?.eotWarning).toBeUndefined();

      // (C) Real 5F Boss f5_warden_brazier P1->P2 (fast path: no on_turn_end damage passive): cleanses pending_echo
      const f5Brazier = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'boss_f5_brazier_r2_p12',
        speciesId: 'ember_brazier',
        clan: 'ember',
        element: 'fire',
        hp: p2Thresh + 3,
        maxHp: bossMaxHp,
        shield: 0,
        atk: 18,
        skillIds: ['seal_bulwark'],
        statuses: [
          { id: 'corrode', stacks: 10, duration: 10 },
          { id: 'pending_echo', stacks: 15, duration: 1 },
        ],
      });
      const stF5BrazierBase = makeCustomBattleState(base, {
        partyOverrides: [
          { hp: 10, maxHp: 80, shield: 0, def: 8, element: 'earth', row: 'front', atk: 1 },
          { hp: 60, maxHp: 80, shield: 0, def: 8, element: 'earth', row: 'back' },
        ],
        enemies: [f5Brazier],
        bossState: {
          archetypeId: 'f5_warden_brazier',
          bossUid: f5Brazier.uid,
          phase: 1,
          maxPhases: 3,
          phaseThresholdsBp: [7000, 3500],
          charge: null,
          turnsSinceCharge: 0,
          summonCount: 0,
          elementShiftIndex: 0,
          interruptedCount: 0,
          ultimatesUnleashed: 0,
        } as unknown as NonNullable<RunState['battle']>['bossState'],
      });
      const stF5Brazier: RunState = {
        ...stF5BrazierBase,
        floor: 5,
        battle: { ...stF5BrazierBase.battle!, isBoss: true },
      };
      const afterF5Brazier = runPureTurnEndStep(stF5Brazier, CONTENT_PACK);
      expect(afterF5Brazier.battle?.bossState?.phase).toBe(2);
      expect(afterF5Brazier.party.members[0]!.hp).toBe(10);
      const vmF5Brazier = projectRunStateToViewModel(stF5Brazier, { content: CONTENT_PACK });
      expect(vmF5Brazier.party[0]?.eotWarning).toBeUndefined();
    });

    it('[6581c9e6 R2-P2-1] avoids double-counting enemy pending_echo across fainted active & promoted bench when passiveMask === 0 (Cases E & F)', () => {
      const base = enterFirstBattle(1506587);

      // Case E: 2 enemies with pending_echo: 10 each; active hp: 5 dies to foe0, promoted bench takes foe1 (10)
      const foe0 = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_r150_r2_p21_e0',
        skillIds: ['seal_bulwark'],
        statuses: [{ id: 'pending_echo', stacks: 10, duration: 1 }],
      });
      const foe1 = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_r150_r2_p21_e1',
        row: 'back',
        skillIds: ['seal_bulwark'],
        statuses: [{ id: 'pending_echo', stacks: 10, duration: 1 }],
      });
      const stE = makeCustomBattleState(base, {
        partyOverrides: [
          { hp: 5, maxHp: 80, shield: 0, def: 8, element: 'earth', row: 'front' },
          { hp: 60, maxHp: 80, shield: 0, def: 8, element: 'earth', row: 'back' },
        ],
        enemies: [foe0, foe1],
      });
      const afterE = runPureTurnEndStep(stE, CONTENT_PACK);
      expect(afterE.party.members[0]!.hp).toBe(0);
      expect(afterE.party.members[1]!.hp).toBe(50);

      const vmE = projectRunStateToViewModel(stE, { content: CONTENT_PACK });
      expect(vmE.party[0]?.eotWarning?.echoDamage).toBe(10);
      expect(vmE.party[0]?.eotWarning?.totalDamage).toBe(10);
      expect(vmE.party[0]?.eotWarning?.lethalRisk).toBe(true);
      expect(vmE.party[1]?.eotWarning?.echoDamage).toBe(10);
      expect(vmE.party[1]?.eotWarning?.totalDamage).toBe(10);

      // Case F: active hp: 3 + 2 corrode (5 DoT -> dies to corrode); 1 enemy pending_echo: 10 hits promoted bench ONLY
      const foeF = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_r150_r2_p21_f0',
        skillIds: ['seal_bulwark'],
        statuses: [{ id: 'pending_echo', stacks: 10, duration: 1 }],
      });
      const stF = makeCustomBattleState(base, {
        partyOverrides: [
          {
            hp: 3,
            maxHp: 80,
            shield: 0,
            def: 8,
            element: 'earth',
            row: 'front',
            statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
          },
          { hp: 60, maxHp: 80, shield: 0, def: 8, element: 'earth', row: 'back' },
        ],
        enemies: [foeF],
      });
      const afterF = runPureTurnEndStep(stF, CONTENT_PACK);
      expect(afterF.party.members[0]!.hp).toBe(0);
      expect(afterF.party.members[1]!.hp).toBe(50);

      const vmF = projectRunStateToViewModel(stF, { content: CONTENT_PACK });
      expect(vmF.party[0]?.eotWarning?.corrodeDamage).toBe(5);
      expect(vmF.party[0]?.eotWarning?.echoDamage).toBe(0);
      expect(vmF.party[0]?.eotWarning?.totalDamage).toBe(5);
      expect(vmF.party[0]?.eotWarning?.lethalRisk).toBe(true);
      expect(vmF.party[1]?.eotWarning?.echoDamage).toBe(10);
      expect(vmF.party[1]?.eotWarning?.totalDamage).toBe(10);
    });

    it('[6581c9e6 R2-P2-2] cascades on_break (uni_root_crack +2 vulnerable) immediately inside multi-effect on_turn_end passive before subsequent damage effect', () => {
      const base = enterFirstBattle(1506588);
      const comboSkill: SkillDef = {
        id: 'r150_6581_r2_strip_then_dmg_eot',
        name: '碎盾重锤',
        description: 'test',
        element: 'earth',
        clan: 'seal',
        trigger: 'on_turn_end',
        target: 'enemy_active',
        effect: 'damage',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [
          { kind: 'strip_shield', power: 10 },
          { kind: 'damage', power: 10 },
        ],
      };
      const comboPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, comboSkill],
      };
      const foe = makeNonAttackingFoe(base.battle!.enemies[0]!, {
        uid: 'foe_r150_r2_p22',
        clan: 'seal',
        element: 'earth',
        atk: 16,
        skillIds: ['seal_bulwark', comboSkill.id, 'uni_root_crack'],
      });
      const st = makeCustomBattleState(base, {
        partyOverrides: [
          { hp: 60, maxHp: 80, shield: 5, def: 8, element: 'earth', row: 'front' },
          { hp: 60, maxHp: 80, shield: 0, def: 8, element: 'earth', row: 'back' },
        ],
        enemies: [foe],
      });
      const after = runPureTurnEndStep(st, comboPack);
      const actualLoss = 60 - after.party.members[0]!.hp;
      expect(actualLoss).toBeGreaterThan(33);

      const vm = projectRunStateToViewModel(st, { content: comboPack });
      expect(vm.party[0]?.eotWarning?.totalDamage).toBe(actualLoss);
      expect(vm.party[0]?.eotWarning?.netHpDamage).toBe(actualLoss);

      // Exact lethal threshold at hp === actualLoss
      const stLethal = makeCustomBattleState(base, {
        partyOverrides: [
          { hp: actualLoss, maxHp: 80, shield: 5, def: 8, element: 'earth', row: 'front' },
          { hp: 60, maxHp: 80, shield: 0, def: 8, element: 'earth', row: 'back' },
        ],
        enemies: [foe],
      });
      const vmLethal = projectRunStateToViewModel(stLethal, { content: comboPack });
      expect(vmLethal.party[0]?.eotWarning?.lethalRisk).toBe(true);
      expect(vmLethal.party[0]?.eotWarning?.badgeLabel).toBe('末·致死!');
    });
  });
});
