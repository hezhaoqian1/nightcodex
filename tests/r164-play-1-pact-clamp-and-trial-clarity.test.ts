import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  stateHash,
  step,
  type CreatureInstance,
  type Direction,
  type RelicInstance,
  type RunState,
} from '../src/sim/index';
import {
  computeClampedPactBoostDeltaBp,
  projectRunStateToViewModel,
} from '../src/ui/liveAdapter';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE = new RegExp(
  '(?:' +
    [
      '普' + '攻',
      '掉' + '血',
      '集' + '火',
      '面' + '板',
      '构' + '筑',
      '破' + '防',
      '大' + '招',
      '真' + '伤',
      '吃' + '满',
      '遗物' + '池',
      '血' + '线',
      '气血' + '压线',
      '爆发' + '输出',
      '速攻' + '收割',
    ].join('|') +
    ')',
);
const ENG_STAT_RE = new RegExp(
  '\\b(?:' +
    ['H' + 'P', 'A' + 'TK', 'D' + 'EF', 'S' + 'PD', 'R' + 'NG', 'D' + 'PS', 'E' + 'OT'].join('|') +
    ')\\b',
);

const DIRS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'right', dx: 1, dy: 0 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'up', dx: 0, dy: -1 },
];

function countChar(text: string, ch: string): number {
  return text.split(ch).length - 1;
}

function assertCleanPlayerCopy(text: string | null | undefined, label: string): void {
  expect(text, `${label}: expected non-empty copy`).toBeTruthy();
  const s = text!;
  expect(findForbiddenTerm(s), `${label}: forbidden term in "${s}"`).toBeNull();
  expect(s, `${label}: modern slang in "${s}"`).not.toMatch(SLANG_RE);
  expect(s, `${label}: English stat abbrev in "${s}"`).not.toMatch(ENG_STAT_RE);
  expect(s, `${label}: leaked undefined in "${s}"`).not.toContain('undefined');
  expect(s, `${label}: leaked NaN in "${s}"`).not.toContain('NaN');
  expect(s, `${label}: leaked Infinity in "${s}"`).not.toContain('Infinity');
  expect(s, `${label}: leaked __proto__ in "${s}"`).not.toContain('__proto__');
  expect(s, `${label}: literal U+2605 star in "${s}"`).not.toContain('\u2605');
  expect(s, `${label}: control chars in "${s}"`).not.toMatch(/[\u0000-\u001f\u007f]/);
  expect(countChar(s, '「'), `${label}: balanced 「」 in "${s}"`).toBe(countChar(s, '」'));
  expect(countChar(s, '（'), `${label}: balanced （） in "${s}"`).toBe(countChar(s, '）'));
}

function makeRelic(id: string): RelicInstance {
  return { id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 };
}

function enterFirstBattle(
  seed: number,
  starterSpecies: readonly string[] = ['corrode_salt', 'corrode_moss', 'ember_candle'],
): RunState {
  const base = createRun(seed, {
    starterParty: starterSpecies.map((speciesId) => ({ speciesId })),
    maxFloors: 5,
    content: CONTENT_PACK,
    shrineChoiceMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    trapMode: true,
    floorThemeMode: true,
    dedupeFloorEncounters: true,
    battleRewardMode: true,
    relicSynergyMode: true,
    eliteTrialMode: true,
    altarMode: true,
    secretRoomMode: true,
  });
  const { width, height, tiles } = base.dungeon;
  for (const enc of base.dungeon.encounters) {
    if (enc.resolved) continue;
    const spot = DIRS.find((d) => {
      const px = enc.pos.x - d.dx;
      const py = enc.pos.y - d.dy;
      return (
        px >= 0 &&
        py >= 0 &&
        px < width &&
        py < height &&
        tiles[py * width + px] !== 'wall' &&
        !(base.dungeon.eliteTrials ?? []).some((t) => !t.resolved && t.pos.x === px && t.pos.y === py)
      );
    });
    if (!spot) continue;
    const staged: RunState = {
      ...base,
      dungeon: {
        ...base.dungeon,
        playerPos: { x: enc.pos.x - spot.dx, y: enc.pos.y - spot.dy },
        encounters: base.dungeon.encounters.map((e) =>
          e.id === enc.id ? e : { ...e, resolved: true },
        ),
      },
    };
    const next = step(staged, { type: 'move', dir: spot.dir }, CONTENT_PACK);
    if (next.phase === 'battle' && next.battle !== null) {
      return next;
    }
  }
  throw new Error(`Failed to enter battle for seed=${seed}`);
}

function makeCreature(
  speciesId: string,
  uid: string,
  row: 'front' | 'back',
  overrides?: Partial<CreatureInstance>,
): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId);
  if (!sp) throw new Error(`Unknown species: ${speciesId}`);
  return {
    uid,
    speciesId: sp.id,
    element: sp.element,
    clan: sp.clan,
    row,
    level: 2,
    hp: sp.baseStats.maxHp,
    maxHp: sp.baseStats.maxHp,
    shield: sp.startingShield ?? 0,
    atk: sp.baseStats.atk,
    def: sp.baseStats.def,
    spd: sp.baseStats.spd,
    charge: 2,
    maxCharge: 4,
    weakness: 0,
    hostility: sp.baseHostility,
    skillIds: [...sp.skillIds],
    affixes: [],
    statuses: [],
    powerScaleBp: 10000,
    ...overrides,
  };
}

describe('[R164-Play-1] Clamped pact boost math honesty & Elite Trial +15% clarity', () => {
  const baseBattle = enterFirstBattle(20270221, ['corrode_salt', 'corrode_moss', 'ember_candle']);

  describe('Part A: True post-clamp pact boost delta (floor 500bp & ceiling 9500bp)', () => {
    it('1. computeClampedPactBoostDeltaBp enforces exact [500..9500] post-clamp net gain and fails closed on NaN/Infinity', () => {
      // Floor clamp partial gain: raw -1% (-100bp) clamped to 5% (500bp), +10% (+1000bp) -> 9% (900bp) = +4% (+400bp), NOT +10%
      expect(computeClampedPactBoostDeltaBp(-100, 1000)).toBe(400);
      // Floor clamp total absorption: raw -10% (-1000bp) + +15% (+1500bp) = 500bp -> 0bp net gain, NOT +15%
      expect(computeClampedPactBoostDeltaBp(-1000, 1500)).toBe(0);
      // Ceiling clamp partial gain: raw 90% (9000bp) + +10% (+1000bp) = 9500bp -> +5% (+500bp), NOT +10%
      expect(computeClampedPactBoostDeltaBp(9000, 1000)).toBe(500);
      // Ceiling clamp already at cap: 95% + +10% -> 0bp net gain
      expect(computeClampedPactBoostDeltaBp(9500, 1000)).toBe(0);
      // Normal unclamped: 45% + +10% -> 55% (+1000bp)
      expect(computeClampedPactBoostDeltaBp(4500, 1000)).toBe(1000);
      // Fail-closed non-finite inputs
      expect(computeClampedPactBoostDeltaBp(Number.NaN, 1000)).toBe(0);
      expect(computeClampedPactBoostDeltaBp(4500, Number.NaN)).toBe(0);
      expect(computeClampedPactBoostDeltaBp(Number.POSITIVE_INFINITY, 1000)).toBe(0);
      expect(computeClampedPactBoostDeltaBp(Number.NEGATIVE_INFINITY, 1000)).toBe(0);
      expect(computeClampedPactBoostDeltaBp(4500, Number.POSITIVE_INFINITY)).toBe(0);
    });

    it('2. Floor-clamped -1% + 10% = 9% (+4% real net gain, NOT fake +10%) & -10% + 15% = 5% (0% net gain -> null), verified bit-for-bit against step()', () => {
      // echo_xiao_note (寒箫幽韵): +1 weakness (+800bp) + calm_hostility -4 (+200bp) = +1000bp (+10% raw boost)
      const xiaoCaster = makeCreature('echo_eave', baseBattle.party.members[0]!.uid, 'front', {
        hp: 100,
        maxHp: 100,
        shield: 40,
        atk: 6,
        spd: 30,
        charge: 2,
        skillIds: ['echo_xiao_note'],
        affixes: [],
      });
      // Target seal_stele: basePactBp = 4400, no bondCondition.
      // Case 2a: base 4400 - hostility 4500 (hostility 90) = -100bp (-1%), clamped to 500bp (5%).
      // Casting [J]寒箫幽韵 (+1000bp raw) -> -100 + 1000 = 900bp (9%) => true net gain +4%, NOT fake +10%!
      const foeNeg1 = makeCreature('seal_stele', 'foe_r164_neg1', 'front', {
        hp: 200,
        maxHp: 200,
        shield: 0,
        weakness: 0,
        hostility: 90,
        atk: 1,
        spd: 1,
      });
      const stateNeg1: RunState = {
        ...baseBattle,
        relics: [],
        floorHostility: 0,
        codex: { ...baseBattle.codex, entries: {} },
        party: { ...baseBattle.party, activeIndex: 0, members: [xiaoCaster] },
        battle: {
          ...baseBattle.battle!,
          enemies: [foeNeg1],
          pactTargetUid: foeNeg1.uid,
          maxPactAttempts: 3,
          pactAttempts: 0,
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 90,
            chanceBp: 500,
            breakdown: {
              baseBp: 4400,
              weaknessBp: 0,
              sameClanBp: 0,
              hostilityPenaltyBp: 4500,
            },
            bondCondition: null,
            conditionMet: true,
          },
        },
      };

      const hashBefore = stateHash(stateNeg1);
      const vmNeg1 = projectRunStateToViewModel(stateNeg1, { content: CONTENT_PACK });
      expect(stateHash(stateNeg1)).toBe(hashBefore);
      expect(vmNeg1.battle?.binding?.chancePct).toBe(5);
      expect(vmNeg1.battle?.binding?.pactSetupHint).toBe('提契：[J]寒箫幽韵 (+4%)');
      assertCleanPlayerCopy(vmNeg1.battle?.binding?.pactSetupHint, 'floor clamp -1% + 10% -> +4%');

      const afterNeg1 = step(stateNeg1, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      expect(afterNeg1.phase).toBe('battle');
      expect(afterNeg1.battle!.pactFactors.chanceBp).toBe(900);
      expect(
        projectRunStateToViewModel(afterNeg1, { content: CONTENT_PACK }).battle?.binding?.chancePct,
      ).toBe(9);

      // Case 2b: Explicit breakdown.bonusBp = -3100 with unclamped -1% (-100bp) even when relics array omits/differs:
      // BEFORE-RED: liveAdapter previously ignored breakdown.bonusBp and fell back to 500bp, falsely predicting (+10%)!
      const foeExplicitBonus = makeCreature('seal_stele', 'foe_r164_explicit_bonus', 'front', {
        hp: 200,
        maxHp: 200,
        shield: 0,
        weakness: 0,
        hostility: 28, // -1400bp; 4400 - 1400 - 3100 = -100bp (-1%)
        atk: 1,
        spd: 1,
      });
      const stateExplicitBonus: RunState = {
        ...stateNeg1,
        relics: [],
        battle: {
          ...stateNeg1.battle!,
          enemies: [foeExplicitBonus],
          pactTargetUid: foeExplicitBonus.uid,
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 28,
            chanceBp: 500,
            breakdown: {
              baseBp: 4400,
              weaknessBp: 0,
              sameClanBp: 0,
              hostilityPenaltyBp: 1400,
              bonusBp: -3100,
            },
            bondCondition: null,
            conditionMet: true,
          },
        },
      };
      const vmExplicit = projectRunStateToViewModel(stateExplicitBonus, { content: CONTENT_PACK });
      expect(vmExplicit.battle?.binding?.chancePct).toBe(5);
      expect(vmExplicit.battle?.binding?.pactSetupHint).toBe('提契：[J]寒箫幽韵 (+4%)');

      // Case 2c: Deep floor clamp (-10% = -1000bp) + +15% (+1500bp) skill -> still clamped at 5% (0% net gain -> null!)
      // Use seal_rime_ward (+1 weakness = +800bp, calm -12 = +600bp -> +1400bp) or echo_xiao_note (+1000bp) on base 2500 - hostility 3500 = -1000bp!
      // Pick species with basePactBp 2500 and no bondCondition, or seal_stele (4400) with hostility 108 (-5400bp => -1000bp).
      const rimeCaster = makeCreature('seal_stele', baseBattle.party.members[0]!.uid, 'front', {
        hp: 100,
        maxHp: 100,
        shield: 40,
        atk: 6,
        spd: 30,
        charge: 2,
        skillIds: ['seal_rime_ward'], // +1 weakness (+800bp) + calm -12 (+600bp) = +1400bp; +1500bp with -1000bp = 500bp!
        affixes: [],
      });
      // For exact -10% (-1000bp) + +15% (+1500bp) = 500bp:
      // baseBp 4400 + sameClanBp 800 - hostilityPenaltyBp 6200 (hostility 124) = -1000bp!
      // Wait: use echo_lullaby (calm -14 = +700) + +1 weak = +1500bp, or corrode_moss uni_moss_dew with hostility 10 -> +2100bp on -1600bp!
      // Even cleaner: echo_wall (weakness +1 = +800bp, calm -8 = +400bp => +1200bp) & seal_rime_ward (+1400bp) on -1000bp -> 400bp clamped to 500bp!
      // And check exact -1000bp + +1500bp = 500bp via echo_eave with custom-or-real skill:
      // Let's use seal_rime_ward (+1400bp) on raw -1000bp (4400 + 800 sameClan - 6200 = -1000bp) -> -1000 + 1400 = +400bp -> clamped to 500bp (0% net)!
      const foeNeg10 = makeCreature('seal_stele', 'foe_r164_neg10', 'front', {
        hp: 200,
        maxHp: 200,
        shield: 0,
        weakness: 0,
        hostility: 124, // 4400 + 800 (sameClan seal) - 6200 = -1000bp (-10%)!
        atk: 1,
        spd: 1,
      });
      const stateNeg10: RunState = {
        ...stateNeg1,
        party: { ...baseBattle.party, activeIndex: 0, members: [rimeCaster] },
        battle: {
          ...stateNeg1.battle!,
          enemies: [foeNeg10],
          pactTargetUid: foeNeg10.uid,
          pactFactors: {
            weakness: 0,
            sameClanCount: 1,
            hostility: 124,
            chanceBp: 500,
            breakdown: {
              baseBp: 4400,
              weaknessBp: 0,
              sameClanBp: 800,
              hostilityPenaltyBp: 6200,
            },
            bondCondition: null,
            conditionMet: true,
          },
        },
      };
      const vmNeg10 = projectRunStateToViewModel(stateNeg10, { content: CONTENT_PACK });
      expect(vmNeg10.battle?.binding?.chancePct).toBe(5);
      expect(vmNeg10.battle?.binding?.pactSetupHint).toBeNull();
      const afterNeg10 = step(stateNeg10, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      expect(afterNeg10.phase).toBe('battle');
      expect(afterNeg10.battle!.pactFactors.chanceBp).toBe(500);
    });

    it('3. Ceiling clamp: 54% + 45% -> capped at 95% (+41% net gain, NOT +45%) AND 90% + 10% -> capped at 95% (+5% net gain, NOT +10%), verified against step()', () => {
      // 3a. Live pactSetupHint ceiling clamp (54% + 45% = 99% -> capped at 95% -> +41% net gain!)
      const mossCaster = makeCreature('corrode_moss', baseBattle.party.members[0]!.uid, 'front', {
        hp: 100,
        maxHp: 100,
        shield: 40,
        spd: 30,
        charge: 3,
        affixes: [],
      });
      const foe54 = makeCreature('seal_stele', 'foe_r164_ceil54', 'front', {
        hp: 200,
        maxHp: 200,
        shield: 0,
        weakness: 0,
        hostility: 10, // -500bp
        atk: 1,
        spd: 1,
      });
      // base 4400 - hostility 500 + high_bond_sigil 1500 = 5400bp (54%, below 55% suppression gate!)
      // relic_abyss_cord gives corrode +4 weakness -> uni_moss_dew applies 5 stacks (+4000bp) + calm -10 (+500bp) = +4500bp (+45% raw)
      // 5400 + 4500 = 9900bp -> clamped to 9500bp (95%) -> true net gain +41%, NOT +45%!
      const stateCeil54: RunState = {
        ...baseBattle,
        relics: [makeRelic('relic_abyss_cord')],
        floorHostility: 0,
        codex: { ...baseBattle.codex, entries: {} },
        party: { ...baseBattle.party, activeIndex: 0, members: [mossCaster] },
        battle: {
          ...baseBattle.battle!,
          eliteTrialId: 'et_r164_ceil',
          eliteTrialKind: 'echo_duel',
          eliteTrialRewardKind: 'high_bond_sigil',
          enemies: [foe54],
          pactTargetUid: foe54.uid,
          maxPactAttempts: 3,
          pactAttempts: 0,
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 10,
            chanceBp: 5400,
            breakdown: {
              baseBp: 4400,
              weaknessBp: 0,
              sameClanBp: 0,
              hostilityPenaltyBp: 500,
              bonusBp: 1500,
            },
            bondCondition: null,
            conditionMet: true,
          },
        },
      };
      const vmCeil54 = projectRunStateToViewModel(stateCeil54, { content: CONTENT_PACK });
      expect(vmCeil54.battle?.binding?.chancePct).toBe(54);
      expect(vmCeil54.battle?.binding?.pactSetupHint).toBe('提契：[L]冷苔润契 (+41%)');
      const afterCeil54 = step(stateCeil54, { type: 'use_skill', skillIndex: 2 }, CONTENT_PACK);
      expect(afterCeil54.phase).toBe('battle');
      expect(afterCeil54.battle!.pactFactors.chanceBp).toBe(9500);

      // 3b. 90% + 10% -> capped at 95% (+5% real net gain in sim & helper; pactSetupHint stays null at >= 55%)
      const xiaoCaster = makeCreature('echo_eave', baseBattle.party.members[0]!.uid, 'front', {
        hp: 100,
        maxHp: 100,
        shield: 40,
        atk: 6,
        spd: 30,
        charge: 2,
        skillIds: ['echo_xiao_note'], // +1 weakness (+800bp) + calm -4 (+200bp) = +1000bp (+10%)
        affixes: [],
      });
      // base 4400 + weakness 3200 (4 stacks) + bonusBp 1800 (relic_vermilion_cord) - hostility 400 (hostility 8) = 9000bp (90%)
      const foe90 = makeCreature('seal_stele', 'foe_r164_ceil90', 'front', {
        hp: 200,
        maxHp: 200,
        shield: 0,
        weakness: 4,
        hostility: 8,
        atk: 1,
        spd: 1,
      });
      const stateCeil90: RunState = {
        ...baseBattle,
        relics: [makeRelic('relic_vermilion_cord')],
        floorHostility: 0,
        codex: { ...baseBattle.codex, entries: {} },
        party: { ...baseBattle.party, activeIndex: 0, members: [xiaoCaster] },
        battle: {
          ...baseBattle.battle!,
          enemies: [foe90],
          pactTargetUid: foe90.uid,
          maxPactAttempts: 3,
          pactAttempts: 0,
          pactFactors: {
            weakness: 4,
            sameClanCount: 0,
            hostility: 8,
            chanceBp: 9000,
            breakdown: {
              baseBp: 4400,
              weaknessBp: 3200,
              sameClanBp: 0,
              hostilityPenaltyBp: 400,
              bonusBp: 1800,
            },
            bondCondition: null,
            conditionMet: true,
          },
        },
      };
      const vmCeil90 = projectRunStateToViewModel(stateCeil90, { content: CONTENT_PACK });
      expect(vmCeil90.battle?.binding?.chancePct).toBe(90);
      expect(vmCeil90.battle?.binding?.pactSetupHint).toBeNull();
      const afterCeil90 = step(stateCeil90, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      expect(afterCeil90.phase).toBe('battle');
      expect(afterCeil90.battle!.pactFactors.chanceBp).toBe(9500);
      expect(
        afterCeil90.battle!.pactFactors.chanceBp - stateCeil90.battle!.pactFactors.chanceBp,
      ).toBe(computeClampedPactBoostDeltaBp(9000, 1000));
    });

    it('4. Normal unclamped case (45% + 10% -> 55%, +10%) is preserved 100%', () => {
      const xiaoCaster = makeCreature('echo_eave', baseBattle.party.members[0]!.uid, 'front', {
        hp: 100,
        maxHp: 100,
        shield: 40,
        atk: 6,
        spd: 30,
        charge: 2,
        skillIds: ['echo_xiao_note'], // +800 weak + +200 calm = +1000bp (+10%)
        affixes: [],
      });
      // base 4400 + weakness 800 (1 stack) - hostility 700 (hostility 14) = 4500bp (45%)
      const foe45 = makeCreature('seal_stele', 'foe_r164_normal45', 'front', {
        hp: 200,
        maxHp: 200,
        shield: 0,
        weakness: 1,
        hostility: 14,
        atk: 1,
        spd: 1,
      });
      const state45: RunState = {
        ...baseBattle,
        relics: [],
        floorHostility: 0,
        codex: { ...baseBattle.codex, entries: {} },
        party: { ...baseBattle.party, activeIndex: 0, members: [xiaoCaster] },
        battle: {
          ...baseBattle.battle!,
          enemies: [foe45],
          pactTargetUid: foe45.uid,
          maxPactAttempts: 3,
          pactAttempts: 0,
          pactFactors: {
            weakness: 1,
            sameClanCount: 0,
            hostility: 14,
            chanceBp: 4500,
            breakdown: {
              baseBp: 4400,
              weaknessBp: 800,
              sameClanBp: 0,
              hostilityPenaltyBp: 700,
            },
            bondCondition: null,
            conditionMet: true,
          },
        },
      };
      const vm45 = projectRunStateToViewModel(state45, { content: CONTENT_PACK });
      expect(vm45.battle?.binding?.chancePct).toBe(45);
      expect(vm45.battle?.binding?.pactSetupHint).toBe('提契：[J]寒箫幽韵 (+10%)');
      const after45 = step(state45, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      expect(after45.phase).toBe('battle');
      expect(after45.battle!.pactFactors.chanceBp).toBe(5500);
    });
  });

  describe('Part B: Elite Trial +15% visibility when combined with negative pact relics (-46% -> net -31%)', () => {
    it('5. Surfaces 试炼法则·高契符印 +15% FIRST in relicAffixBonusDetails & notes （含试炼 +15%） when net relicAffixBonusPct < 0, matching step() on both targets', () => {
      const saltLead = makeCreature('corrode_salt', baseBattle.party.members[0]!.uid, 'front', {
        hp: 100,
        maxHp: 100,
        shield: 50,
        spd: 30,
        charge: 2,
        affixes: [],
      });
      // Negative pact relics: relic_gate_shield (-45%) + relic_echo_bell (-1%) = -46%
      // + Elite Trial high_bond_sigil (+15%) => net -31% (-3100bp)
      // Target 0 (seal_stele, base 4400, hostility 28 -> -1400bp): 4400 - 1400 - 3100 = -100bp (-1%), clamped to 500bp (5%).
      // Casting [K]析盐敛盾 (+1 weakness = +800bp) -> -100 + 800 = 700bp (7%) => +2% real net gain!
      const foe0 = makeCreature('seal_stele', 'foe_r164_trial0', 'front', {
        hp: 200,
        maxHp: 200,
        shield: 0,
        weakness: 0,
        hostility: 28,
        atk: 1,
        spd: 1,
      });
      // Target 1 (seal_ink, base 4800, hostility 32 -> -1600bp): 4800 - 1600 - 3100 = +100bp (+1%), clamped to 500bp (5%).
      // Casting [K]析盐敛盾 (+1 weakness = +800bp) -> +100 + 800 = 900bp (9%) => +4% real net gain!
      const foe1 = makeCreature('seal_ink', 'foe_r164_trial1', 'back', {
        hp: 200,
        maxHp: 200,
        shield: 0,
        weakness: 0,
        hostility: 32,
        atk: 1,
        spd: 1,
      });

      const trialNegState: RunState = {
        ...baseBattle,
        relics: [makeRelic('relic_gate_shield'), makeRelic('relic_echo_bell')],
        floorHostility: 0,
        codex: { ...baseBattle.codex, entries: {} },
        party: { ...baseBattle.party, activeIndex: 0, members: [saltLead] },
        battle: {
          ...baseBattle.battle!,
          eliteTrialId: 'elite_trial_f3_0',
          eliteTrialKind: 'ember_crucible',
          eliteTrialRewardKind: 'high_bond_sigil',
          enemies: [foe0, foe1],
          pactTargetUid: foe0.uid,
          maxPactAttempts: 3,
          pactAttempts: 0,
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 28,
            chanceBp: 500,
            breakdown: {
              baseBp: 4400,
              weaknessBp: 0,
              sameClanBp: 0,
              hostilityPenaltyBp: 1400,
              bonusBp: -3100,
            },
            bondCondition: null,
            conditionMet: true,
          },
        },
      };

      // Default target (index 0)
      const hashBefore = stateHash(trialNegState);
      const vm0 = projectRunStateToViewModel(trialNegState, { content: CONTENT_PACK });
      expect(stateHash(trialNegState)).toBe(hashBefore);

      const b0 = vm0.battle!.binding!;
      expect(b0.chancePct).toBe(5);
      // Exact integer arithmetic preserved: -45 - 1 + 15 = -31
      expect(b0.breakdown.relicAffixBonusPct).toBe(-31);
      // Elite trial +15% MUST appear FIRST (index 0), never buried behind negative relics!
      expect(b0.breakdown.relicAffixBonusDetails?.[0]).toBe('试炼法则·高契符印 +15%');
      expect(b0.breakdown.relicAffixBonusDetails).toEqual([
        '试炼法则·高契符印 +15%',
        '遗物「古关铁盾」-45%',
        '遗物「裂檐铜铎」-1%',
      ]);
      for (const d of b0.breakdown.relicAffixBonusDetails!) {
        assertCleanPlayerCopy(d, 'trial bonus detail');
      }
      // Hint shows BOTH true post-clamp net gain (+2%) AND explicit （含试炼 +15%） clarity!
      expect(b0.pactSetupHint).toBe('提契：[K]析盐敛盾 (+2%)（含试炼 +15%）');
      assertCleanPlayerCopy(b0.pactSetupHint, 'trial negative net with active setup hint');

      // Verify bit-for-bit against actual step() on target 0
      const afterCast0 = step(trialNegState, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, CONTENT_PACK);
      expect(afterCast0.phase).toBe('battle');
      expect(afterCast0.battle!.pactFactors.chanceBp).toBe(700);
      expect(afterCast0.battle!.pactFactors.breakdown.bonusBp).toBe(-3100);

      // [Tab] Alternate target (index 1): raw +1% (100bp) clamped to 5% + 800bp = 900bp (9%, +4% real net gain!)
      const vm1 = projectRunStateToViewModel(trialNegState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      });
      const b1 = vm1.battle!.binding!;
      expect(b1.chancePct).toBe(5);
      expect(b1.breakdown.relicAffixBonusPct).toBe(-31);
      expect(b1.breakdown.relicAffixBonusDetails?.[0]).toBe('试炼法则·高契符印 +15%');
      expect(b1.pactSetupHint).toBe('提契：[K]析盐敛盾 (+4%)（含试炼 +15%）');
      assertCleanPlayerCopy(b1.pactSetupHint, 'trial negative net alt target hint');

      const afterCast1 = step(trialNegState, { type: 'use_skill', skillIndex: 1, targetIndex: 1 }, CONTENT_PACK);
      expect(afterCast1.phase).toBe('battle');
      expect(afterCast1.battle!.enemies[1]!.weakness).toBe(1);
      const vmAfter1 = projectRunStateToViewModel(afterCast1, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      });
      expect(vmAfter1.battle!.binding!.chancePct).toBe(9);

      // When no tactical skill boost is available (e.g. conditionMet=false or no charge),
      // pactSetupHint STILL surfaces 契修 -31%（含试炼 +15%） so players never think +15% failed to apply!
      const noSkillHintState: RunState = {
        ...trialNegState,
        party: {
          ...trialNegState.party,
          members: [{ ...saltLead, charge: 0 }],
        },
      };
      const vmNoSkill = projectRunStateToViewModel(noSkillHintState, { content: CONTENT_PACK });
      expect(vmNoSkill.battle?.binding?.breakdown.relicAffixBonusPct).toBe(-31);
      expect(vmNoSkill.battle?.binding?.breakdown.relicAffixBonusDetails?.[0]).toBe(
        '试炼法则·高契符印 +15%',
      );
      expect(vmNoSkill.battle?.binding?.pactSetupHint).toBe('契修 -31%（含试炼 +15%）');
      assertCleanPlayerCopy(vmNoSkill.battle?.binding?.pactSetupHint, 'trial negative net fallback note');

      // Negative controls:
      // (a) rare_relic trial -> NO 试炼法则·高契符印 and NO 含试炼 note
      const rareTrialVm = projectRunStateToViewModel(
        {
          ...noSkillHintState,
          battle: { ...noSkillHintState.battle!, eliteTrialRewardKind: 'rare_relic' },
        },
        { content: CONTENT_PACK },
      );
      expect(
        (rareTrialVm.battle?.binding?.breakdown.relicAffixBonusDetails ?? []).some((d) =>
          d.includes('高契符印'),
        ),
      ).toBe(false);
      expect(rareTrialVm.battle?.binding?.pactSetupHint).toBeNull();

      // (b) empty eliteTrialId -> NO trial bonus
      const emptyTrialIdVm = projectRunStateToViewModel(
        {
          ...noSkillHintState,
          battle: { ...noSkillHintState.battle!, eliteTrialId: '' },
        },
        { content: CONTENT_PACK },
      );
      expect(
        (emptyTrialIdVm.battle?.binding?.breakdown.relicAffixBonusDetails ?? []).some((d) =>
          d.includes('高契符印'),
        ),
      ).toBe(false);
      expect(emptyTrialIdVm.battle?.binding?.pactSetupHint).toBeNull();

      // (c) Positive net high_bond_sigil (+15%, no negative relics) -> details[0] is still trial, no redundant negative-net suffix on pactSetupHint
      const posTrialState: RunState = {
        ...trialNegState,
        relics: [],
        battle: {
          ...trialNegState.battle!,
          enemies: [makeCreature('seal_stele', 'foe_pos_trial', 'front', { hp: 200, maxHp: 200, hostility: 40, atk: 1, spd: 1 })],
          pactTargetUid: 'foe_pos_trial',
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 40,
            chanceBp: 3900,
            breakdown: {
              baseBp: 4400,
              weaknessBp: 0,
              sameClanBp: 0,
              hostilityPenaltyBp: 2000,
              bonusBp: 1500,
            },
            bondCondition: null,
            conditionMet: true,
          },
        },
      };
      const posTrialVm = projectRunStateToViewModel(posTrialState, { content: CONTENT_PACK });
      expect(posTrialVm.battle?.binding?.breakdown.relicAffixBonusPct).toBe(15);
      expect(posTrialVm.battle?.binding?.breakdown.relicAffixBonusDetails?.[0]).toBe(
        '试炼法则·高契符印 +15%',
      );
      expect(posTrialVm.battle?.binding?.pactSetupHint).toBe('提契：[K]析盐敛盾 (+8%)');
    });
  });

  describe('Part C: Fail-closed safety (revoked Proxy, throwing getters, NaN/Infinity/huge hostility) & static redlines', () => {
    it('6. Fails closed without crashing or leaking fake hints on revoked Proxy, throwing breakdown getters, Infinity hostilityPenaltyBp, and NaN bonusBp', () => {
      const saltLead = makeCreature('corrode_salt', baseBattle.party.members[0]!.uid, 'front', {
        hp: 100,
        maxHp: 100,
        shield: 50,
        spd: 30,
        charge: 2,
      });
      const foe = makeCreature('seal_stele', 'foe_r164_safe', 'front', {
        hp: 200,
        maxHp: 200,
        hostility: 1e308,
        atk: 1,
        spd: 1,
      });

      // 6a. Infinity hostilityPenaltyBp MUST saturate to huge penalty (NOT clamp to 0 and emit fake +8%!)
      const infHostState: RunState = {
        ...baseBattle,
        relics: [],
        floorHostility: 1e308,
        codex: { ...baseBattle.codex, entries: {} },
        party: { ...baseBattle.party, activeIndex: 0, members: [saltLead] },
        battle: {
          ...baseBattle.battle!,
          enemies: [foe],
          pactTargetUid: foe.uid,
          maxPactAttempts: 3,
          pactAttempts: 0,
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 1e308,
            chanceBp: 500,
            breakdown: {
              baseBp: 4400,
              weaknessBp: 0,
              sameClanBp: 0,
              hostilityPenaltyBp: Number.POSITIVE_INFINITY,
            },
            bondCondition: null,
            conditionMet: true,
          },
        },
      };
      const vmInfHost = projectRunStateToViewModel(infHostState, { content: CONTENT_PACK });
      expect(vmInfHost.battle?.binding?.chancePct).toBe(5);
      // Huge hostility means +800bp weakness CANNOT lift chance above 5% floor -> MUST NOT emit fake (+8%)!
      expect(vmInfHost.battle?.binding?.pactSetupHint).toBeNull();

      // 6b. Revoked Proxy breakdown & throwing bonusBp getter -> zero throw, finite clean output
      const revokedBreakdown = Proxy.revocable<RunState['battle'] extends infer B
        ? B extends { readonly pactFactors: { readonly breakdown: infer BD } }
          ? BD
          : never
        : never>(
        {
          baseBp: 4400,
          weaknessBp: 0,
          sameClanBp: 0,
          hostilityPenaltyBp: 1400,
          bonusBp: -3100,
        },
        {},
      );
      revokedBreakdown.revoke();

      const revokedBreakdownState: RunState = {
        ...infHostState,
        floorHostility: 0,
        battle: {
          ...infHostState.battle!,
          enemies: [{ ...foe, hostility: 28 }],
          pactFactors: {
            ...infHostState.battle!.pactFactors,
            breakdown: revokedBreakdown.proxy,
          },
        },
      };
      expect(() =>
        projectRunStateToViewModel(revokedBreakdownState, { content: CONTENT_PACK }),
      ).not.toThrow();
      const vmRevBreakdown = projectRunStateToViewModel(revokedBreakdownState, {
        content: CONTENT_PACK,
      });
      expect(Number.isFinite(vmRevBreakdown.battle?.binding?.chancePct)).toBe(true);

      // Throwing getter on breakdown.bonusBp & NaN bonusBp
      const throwingBreakdown = {
        baseBp: 4400,
        weaknessBp: 0,
        sameClanBp: 0,
        hostilityPenaltyBp: 1400,
        get bonusBp(): number {
          throw new Error('hostile bonusBp getter');
        },
      };
      const throwingBreakdownState: RunState = {
        ...revokedBreakdownState,
        battle: {
          ...revokedBreakdownState.battle!,
          pactFactors: {
            ...revokedBreakdownState.battle!.pactFactors,
            breakdown: throwingBreakdown as unknown as NonNullable<RunState['battle']>['pactFactors']['breakdown'],
          },
        },
      };
      expect(() =>
        projectRunStateToViewModel(throwingBreakdownState, { content: CONTENT_PACK }),
      ).not.toThrow();

      // Throwing getter on battle.eliteTrialId / eliteTrialRewardKind
      const hostileBattle: Record<string, unknown> = {
        ...revokedBreakdownState.battle!,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 28,
          chanceBp: 500,
          breakdown: {
            baseBp: 4400,
            weaknessBp: 0,
            sameClanBp: 0,
            hostilityPenaltyBp: 1400,
            bonusBp: Number.NaN,
          },
          bondCondition: null,
          conditionMet: true,
        },
      };
      Object.defineProperty(hostileBattle, 'eliteTrialId', {
        enumerable: true,
        get() {
          throw new Error('hostile eliteTrialId getter');
        },
      });
      const hostileBattleState: RunState = {
        ...revokedBreakdownState,
        battle: hostileBattle as unknown as RunState['battle'],
      };
      expect(() =>
        projectRunStateToViewModel(hostileBattleState, { content: CONTENT_PACK }),
      ).not.toThrow();
      const vmHostile = projectRunStateToViewModel(hostileBattleState, { content: CONTENT_PACK });
      expect(Number.isFinite(vmHostile.battle?.binding?.chancePct)).toBe(true);
      expect(vmHostile.battle?.binding?.breakdown.relicAffixBonusPct).toBeUndefined();
    });

    it('6c. [771094e3 R1 P1-1/P1-2/P2-1/P2-2] hardens activeMember.affixes, corrupt breakdown, negative suppression gates, and whitespace eliteTrialId', () => {
      const saltLead = makeCreature('corrode_salt', baseBattle.party.members[0]!.uid, 'front', {
        hp: 100,
        maxHp: 100,
        shield: 50,
        spd: 30,
        charge: 2,
      });
      const foe = makeCreature('seal_stele', 'foe_r164_771094e3', 'front', {
        hp: 200,
        maxHp: 200,
        hostility: 20,
        atk: 1,
        spd: 1,
      });

      // [P1-1] Revoked Proxy activeMember.affixes must NOT wipe battle ViewModel to explore fallback
      const revAffixes = Proxy.revocable<string[]>([], {});
      revAffixes.revoke();
      const revAffixState: RunState = {
        ...baseBattle,
        codex: { ...baseBattle.codex, entries: {} },
        party: {
          ...baseBattle.party,
          activeIndex: 0,
          members: [{ ...saltLead, affixes: revAffixes.proxy }],
        },
        battle: {
          ...baseBattle.battle!,
          enemies: [foe],
          pactTargetUid: foe.uid,
          maxPactAttempts: 3,
          pactAttempts: 0,
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 20,
            chanceBp: 3400,
            breakdown: {
              baseBp: 4400,
              weaknessBp: 0,
              sameClanBp: 0,
              hostilityPenaltyBp: 1000,
              bonusBp: 0,
            },
            bondCondition: null,
            conditionMet: true,
          },
        },
      };
      const vmRevAffix = projectRunStateToViewModel(revAffixState, { content: CONTENT_PACK });
      expect(vmRevAffix.phase).toBe('battle');
      expect(vmRevAffix.battle).not.toBeNull();
      expect(vmRevAffix.party.length).toBeGreaterThan(0);

      // [P1-1] 20M sparse activeMember.affixes must stay bounded (< 25ms)
      const sparseAffixes = new Array<string>(20_000_000);
      const sparseAffixState: RunState = {
        ...revAffixState,
        party: {
          ...revAffixState.party,
          members: [{ ...saltLead, affixes: sparseAffixes }],
        },
      };
      const tSparse0 = performance.now();
      const vmSparseAffix = projectRunStateToViewModel(sparseAffixState, { content: CONTENT_PACK });
      expect(performance.now() - tSparse0).toBeLessThan(25);
      expect(vmSparseAffix.phase).toBe('battle');

      // [P1-2a] hostility=1e308 + hostilityPenaltyBp=Infinity + bonusBp=NaN -> MUST fail closed (null), NOT (+8%)
      const vmNanInf = projectRunStateToViewModel(
        {
          ...revAffixState,
          floorHostility: 1e308,
          party: { ...baseBattle.party, activeIndex: 0, members: [saltLead] },
          battle: {
            ...revAffixState.battle!,
            enemies: [{ ...foe, hostility: 1e308 }],
            pactFactors: {
              weakness: 0,
              sameClanCount: 0,
              hostility: 1e308,
              chanceBp: 500,
              breakdown: {
                baseBp: 4400,
                weaknessBp: 0,
                sameClanBp: 0,
                hostilityPenaltyBp: Number.POSITIVE_INFINITY,
                bonusBp: Number.NaN,
              },
              bondCondition: null,
              conditionMet: true,
            },
          },
        },
        { content: CONTENT_PACK },
      );
      expect(vmNanInf.battle?.binding?.pactSetupHint).toBeNull();

      // [P1-2b] Non-number hostilityPenaltyBp ("4500") & empty breakdown {} at chanceBp=500 -> fail closed (null)
      const vmStrPenalty = projectRunStateToViewModel(
        {
          ...revAffixState,
          party: { ...baseBattle.party, activeIndex: 0, members: [saltLead] },
          battle: {
            ...revAffixState.battle!,
            enemies: [{ ...foe, hostility: 90 }],
            pactFactors: {
              weakness: 0,
              sameClanCount: 0,
              hostility: 90,
              chanceBp: 500,
              breakdown: {
                baseBp: 4400,
                weaknessBp: 0,
                sameClanBp: 0,
                hostilityPenaltyBp: '4500' as unknown as number,
              },
              bondCondition: null,
              conditionMet: true,
            },
          },
        },
        { content: CONTENT_PACK },
      );
      expect(vmStrPenalty.battle?.binding?.pactSetupHint).toBeNull();

      const vmEmptyBd = projectRunStateToViewModel(
        {
          ...revAffixState,
          party: { ...baseBattle.party, activeIndex: 0, members: [saltLead] },
          battle: {
            ...revAffixState.battle!,
            enemies: [{ ...foe, hostility: 78 }],
            pactFactors: {
              weakness: 0,
              sameClanCount: 0,
              hostility: 78,
              chanceBp: 500,
              breakdown: {} as unknown as NonNullable<RunState['battle']>['pactFactors']['breakdown'],
              bondCondition: null,
              conditionMet: true,
            },
          },
        },
        { content: CONTENT_PACK },
      );
      expect(vmEmptyBd.battle?.binding?.pactSetupHint).toBeNull();

      // [P2-1] Trial negative-net hint must NOT leak past any of the 4 negative suppression gates
      const trialGateBase: RunState = {
        ...revAffixState,
        relics: [
          {
            id: 'relic_iron_gate_shield',
            active: true,
            charges: 0,
            maxCharges: null,
            triggeredCount: 0,
          },
        ],
        party: { ...baseBattle.party, activeIndex: 0, members: [saltLead] },
        battle: {
          ...revAffixState.battle!,
          eliteTrialId: 'elite_trial_f3_0',
          eliteTrialKind: 'ember_crucible',
          eliteTrialRewardKind: 'high_bond_sigil',
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 0,
            chanceBp: 500,
            breakdown: {
              baseBp: 4400,
              weaknessBp: 0,
              sameClanBp: 0,
              hostilityPenaltyBp: 0,
              bonusBp: -3000,
            },
            bondCondition: null,
            conditionMet: true,
          },
        },
      };
      // Gate 1: already pacted
      const vmPacted = projectRunStateToViewModel(
        {
          ...trialGateBase,
          codex: {
            ...trialGateBase.codex,
            entries: {
              [foe.speciesId]: {
                speciesId: foe.speciesId,
                seenCount: 1,
                pactedCount: 1,
                discoveredAffixes: [],
              },
            },
          },
        },
        { content: CONTENT_PACK },
      );
      expect(vmPacted.battle?.binding?.pactSetupHint).toBeNull();
      // Gate 2: 0 attempts remaining
      const vmZeroAttempts = projectRunStateToViewModel(
        {
          ...trialGateBase,
          battle: { ...trialGateBase.battle!, pactAttempts: 3, maxPactAttempts: 3 },
        },
        { content: CONTENT_PACK },
      );
      expect(vmZeroAttempts.battle?.binding?.pactSetupHint).toBeNull();
      // Gate 3: conditionMet === false
      const vmCondFalse = projectRunStateToViewModel(
        {
          ...trialGateBase,
          battle: {
            ...trialGateBase.battle!,
            pactFactors: { ...trialGateBase.battle!.pactFactors, conditionMet: false },
          },
        },
        { content: CONTENT_PACK },
      );
      expect(vmCondFalse.battle?.binding?.pactSetupHint).toBeNull();
      // Gate 4: chancePct >= 55%
      const vmHighChance = projectRunStateToViewModel(
        {
          ...trialGateBase,
          battle: {
            ...trialGateBase.battle!,
            pactFactors: { ...trialGateBase.battle!.pactFactors, chanceBp: 6900 },
          },
        },
        { content: CONTENT_PACK },
      );
      expect(vmHighChance.battle?.binding?.pactSetupHint).toBeNull();

      // [R2-P1-2] Bilateral parity with sim combat.ts:6581 (getEliteTrialPactBonusBp) & audit-r11 Case 15(I):
      // empty/non-string/throwing eliteTrialId must NOT award trial +15%, while non-empty string matches sim.
      const vmEmptyTrial = projectRunStateToViewModel(
        {
          ...trialGateBase,
          battle: { ...trialGateBase.battle!, eliteTrialId: '' },
        },
        { content: CONTENT_PACK },
      );
      expect(vmEmptyTrial.battle?.isEliteTrial).toBeUndefined();
      expect(vmEmptyTrial.battle?.binding?.breakdown.relicAffixBonusDetails ?? []).not.toContain(
        '试炼法则·高契符印 +15%',
      );
      expect(vmEmptyTrial.battle?.binding?.pactSetupHint ?? '').not.toContain('含试炼');

      // [R2-P1-1] Non-string / throwing activeMember.speciesId preserves canonical (出战兽) bearer tag
      const pactAffix = CONTENT_PACK.affixes.find(
        (a) => typeof a.statMod?.pactBonusBp === 'number' && a.statMod.pactBonusBp > 0,
      );
      expect(pactAffix).toBeDefined();
      const throwingSpeciesLead: Record<string, unknown> = {
        ...saltLead,
        affixes: [pactAffix!.id],
      };
      Object.defineProperty(throwingSpeciesLead, 'speciesId', {
        enumerable: true,
        get() {
          throw new Error('hostile speciesId');
        },
      });
      const vmThrowingSpecies = projectRunStateToViewModel(
        {
          ...revAffixState,
          party: {
            ...revAffixState.party,
            members: [throwingSpeciesLead as unknown as typeof saltLead],
          },
        },
        { content: CONTENT_PACK },
      );
      expect(vmThrowingSpecies.phase).toBe('battle');
      expect(
        vmThrowingSpecies.battle?.binding?.breakdown.relicAffixBonusDetails?.some((d) =>
          d.includes('(出战兽)'),
        ),
      ).toBe(true);

      // [R2-P2-1] breakdown=undefined + missing basePactBp (defaults to 2500) + hostility=2000 -> null;
      // throwing SpeciesDef.basePactBp must NOT wipe battle ViewModel to explore!
      const noBaseSpeciesPack: typeof CONTENT_PACK = {
        ...CONTENT_PACK,
        species: CONTENT_PACK.species.map((sp) =>
          sp.id === foe.speciesId ? ({ ...sp, basePactBp: undefined } as unknown as typeof sp) : sp,
        ),
      };
      const noBreakdownState: RunState = {
        ...revAffixState,
        party: { ...baseBattle.party, activeIndex: 0, members: [saltLead] },
        battle: {
          ...revAffixState.battle!,
          enemies: [{ ...foe, hostility: 2000 }],
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 2000,
            chanceBp: 500,
            breakdown: undefined as unknown as NonNullable<RunState['battle']>['pactFactors']['breakdown'],
            bondCondition: null,
            conditionMet: true,
          },
        },
      };
      const vmNoBase = projectRunStateToViewModel(noBreakdownState, { content: noBaseSpeciesPack });
      expect(vmNoBase.phase).toBe('battle');
      expect(vmNoBase.battle?.binding?.pactSetupHint).toBeNull();

      const throwingBaseSp: Record<string, unknown> = {
        ...CONTENT_PACK.species.find((sp) => sp.id === foe.speciesId)!,
      };
      Object.defineProperty(throwingBaseSp, 'basePactBp', {
        enumerable: true,
        get() {
          throw new Error('boom-basePactBp');
        },
      });
      const throwingBasePack: typeof CONTENT_PACK = {
        ...CONTENT_PACK,
        species: CONTENT_PACK.species.map((sp) =>
          sp.id === foe.speciesId ? (throwingBaseSp as unknown as typeof sp) : sp,
        ),
      };
      const vmThrowBase = projectRunStateToViewModel(noBreakdownState, {
        content: throwingBasePack,
      });
      expect(vmThrowBase.phase).toBe('battle');
      expect(vmThrowBase.battle).not.toBeNull();
      expect(vmThrowBase.battle?.binding?.pactSetupHint).toBeNull();
    });

    it('7. Enforces hard static redlines and ../sim/index boundary on src/ui/liveAdapter.ts', () => {
      const adapterSrc = fs.readFileSync(path.join(WORKTREE_ROOT, 'src/ui/liveAdapter.ts'), 'utf8');
      expect(adapterSrc).not.toMatch(ENG_STAT_RE);
      expect(adapterSrc).not.toMatch(/:\s*any\b|\bas\s+any\b|@ts-ignore|@ts-expect-error|eslint-disable/);
      expect(adapterSrc).not.toMatch(/\bMath\.random\b|\binnerHTML\b|\b100vh\b|backdrop-filter/);
      expect(adapterSrc).not.toMatch(/#(?:FFFFFF|000000)\b/i);
      expect(adapterSrc).not.toContain('\u2605');
      expect(adapterSrc).not.toContain('掉' + '血');
      expect(adapterSrc).not.toMatch(/\bpoke/i);
      expect(adapterSrc).not.toMatch(/from\s+['"]\.\.\/sim\/(?!index['"])/);
      expect(findForbiddenTerm(adapterSrc)).toBeNull();
    });
  });
});
