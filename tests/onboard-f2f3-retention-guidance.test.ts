/**
 * W2: F3+ Retention-Cliff & Low-Relic Defeat Postmortem Clarity
 *
 * Strict RED -> GREEN verification suite covering:
 * 1. Floor 3 / 4 / 5 non-boss defeats with 1–2 relics (named, status+enemy, max 16-char name, and unnamed/status/unsafe causes)
 * 2. Floor number clamping (1e25, 999, 100 -> 99; fractional floors/relics truncated; zero scientific notation)
 * 3. Priority preservation across Cases 1–5 (wasBossDefeat, pactsAttempted=0, pactsSucceeded=0, relicsCollected=0, floorReached=2)
 *    and clean fallback to Case 6 on Floor 1 or well-equipped Floor 3+ (relicsCollected >= 3)
 * 4. Real sim + projectRunStateToViewModel / createLiveViewModelSource settlement integration on Floor 3 defeat with 1/2/3 relics
 * 5. Copy compliance (<= 65 chars, findForbiddenTerm, extra forbidden terms, modern slang, English stat abbrevs, Option B redline, determinism)
 */

import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { createRun, stateHash, step, type RunState } from '../src/sim/index';
import {
  buildDefeatPostmortemTip,
  createLiveViewModelSource,
  projectRunStateToViewModel,
  type DefeatPostmortemInput,
} from '../src/ui/liveAdapter';

const FORBIDDEN_EXTRA_RE = /(?:捕捉|收服|抓取|抓捕|克星|Boss)/i;
const SLANG_RE =
  /(?:拉满|起飞|白给|硬刚|秒杀|爆杀|翻车|普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;
const FALSE_OPTION_B_HP_RE = /(?:压低敌兽血量|血量压低|压低血量)/;

function assertCleanPostmortemCopy(tip: string | null | undefined, label: string): string {
  expect(typeof tip, `${label}: expected string tip`).toBe('string');
  const text = tip as string;
  expect(text.length, `${label}: exceeded 65 chars (${text.length}: ${text})`).toBeLessThanOrEqual(
    65,
  );
  expect(findForbiddenTerm(text), `${label}: findForbiddenTerm`).toBeNull();
  expect(text, `${label}: extra forbidden term`).not.toMatch(FORBIDDEN_EXTRA_RE);
  expect(text, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label}: false Option B HP claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
  expect(text, `${label}: Western star`).not.toContain('★');
  expect(text, `${label}: leaked undefined`).not.toContain('undefined');
  expect(text, `${label}: leaked NaN`).not.toContain('NaN');
  expect(text, `${label}: leaked function`).not.toContain('function ');
  expect(text, `${label}: leaked scientific notation`).not.toMatch(/\de[+-]?\d/i);
  return text;
}

const BASE_DEEP_DEFEAT: DefeatPostmortemInput = {
  outcome: 'defeat',
  floorReached: 3,
  battlesWon: 5,
  pactsAttempted: 2,
  pactsSucceeded: 1,
  relicsCollected: 1,
  deathCauseName: '锈甲兽',
  wasBossDefeat: false,
  codexBoundCount: 4,
};

function descendToFloor(seed: number, targetFloor: number): RunState {
  let state = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  while (state.floor < targetFloor) {
    const onStairs: RunState = {
      ...state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...state.dungeon,
        playerPos: state.dungeon.stairsPos,
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((enc) =>
          enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
        ),
      },
    };
    state = step(onStairs, { type: 'interact' }, CONTENT_PACK);
  }
  return state;
}

describe('W2: F3+ Retention-Cliff & Low-Relic Defeat Postmortem Clarity', () => {
  describe('1. Deep-floor (Floor 3 / 4 / 5) low-relic (1–2 relics) guidance', () => {
    it('emits deep-floor low-relic Altar/Shrine/Sanctuary guidance with enemy name on Floors 3, 4, and 5', () => {
      for (const floor of [3, 4, 5] as const) {
        for (const relics of [1, 2] as const) {
          const tip = assertCleanPostmortemCopy(
            buildDefeatPostmortemTip({
              ...BASE_DEEP_DEFEAT,
              floorReached: floor,
              relicsCollected: relics,
              deathCauseName: '锈甲兽',
            }),
            `F${floor} relics=${relics} named`,
          );

          expect(tip).toBe(
            `复盘：第 ${floor} 层仅 ${relics} 件遗物，先探祭坛神龛与火盆；面对「锈甲兽」借五行克制按 [1/2/3] 换阵。`,
          );
          expect(tip).toContain(`第 ${floor} 层`);
          expect(tip).toContain(`仅 ${relics} 件遗物`);
          expect(tip).toContain('祭坛');
          expect(tip).toContain('神龛');
          expect(tip).toContain('火盆');
          expect(tip).toContain('面对「锈甲兽」');
          expect(tip).toContain('五行克制');
          expect(tip).toContain('[1/2/3]');
        }
      }
    });

    it('strips status prefixes and keeps max 16-char enemy names strictly <= 65 chars', () => {
      const statusPrefixed = assertCleanPostmortemCopy(
        buildDefeatPostmortemTip({
          ...BASE_DEEP_DEFEAT,
          floorReached: 3,
          relicsCollected: 1,
          deathCauseName: '侵蚀余毒 · 窑烬兽',
        }),
        'F3 status+enemy',
      );
      expect(statusPrefixed).toBe(
        '复盘：第 3 层仅 1 件遗物，先探祭坛神龛与火盆；面对「窑烬兽」借五行克制按 [1/2/3] 换阵。',
      );
      expect(statusPrefixed).not.toContain('侵蚀余毒');

      const maxLenEnemy = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉';
      const maxLenTip = assertCleanPostmortemCopy(
        buildDefeatPostmortemTip({
          ...BASE_DEEP_DEFEAT,
          floorReached: 5,
          relicsCollected: 2,
          deathCauseName: maxLenEnemy,
        }),
        'F5 16-char enemy name',
      );
      expect(maxLenTip).toContain('面对「甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳」');
      expect(maxLenTip.length).toBeLessThanOrEqual(65);
    });

    it('emits deep-floor low-relic Sanctuary healing guidance when enemyName is absent or pure status/unsafe', () => {
      for (const floor of [3, 4, 5] as const) {
        for (const relics of [1, 2] as const) {
          for (const cause of [null, '', '全队力竭', '侵蚀余毒', '__proto__', 'constructor'] as const) {
            const tip = assertCleanPostmortemCopy(
              buildDefeatPostmortemTip({
                ...BASE_DEEP_DEFEAT,
                floorReached: floor,
                relicsCollected: relics,
                deathCauseName: cause,
              }),
              `F${floor} relics=${relics} cause=${String(cause)}`,
            );

            expect(tip).toBe(
              `复盘：第 ${floor} 层仅 ${relics} 件遗物，先探祭坛神龛与火盆休整；遇强敌可借五行克制按 [1/2/3] 换阵。`,
            );
            expect(tip).toContain(`第 ${floor} 层`);
            expect(tip).toContain(`仅 ${relics} 件遗物`);
            expect(tip).toContain('火盆休整');
            expect(tip).toContain('遇强敌可借五行克制');
            expect(tip).toContain('[1/2/3]');
            expect(tip).not.toContain('__proto__');
            expect(tip).not.toContain('constructor');
            expect(tip).not.toContain('侵蚀余毒');
          }
        }
      }
    });
  });

  describe('2. Floor clamping & numeric boundary resilience', () => {
    it('clamps oversized floorReached (1e25, 999, 100) to 99 without scientific notation and stays <= 65 chars even with 16-char enemyName', () => {
      const maxName16 = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未';
      for (const hugeFloor of [1e25, 999, 100] as const) {
        const namedTip = assertCleanPostmortemCopy(
          buildDefeatPostmortemTip({
            ...BASE_DEEP_DEFEAT,
            floorReached: hugeFloor,
            relicsCollected: 2,
            deathCauseName: maxName16,
          }),
          `hugeFloor=${String(hugeFloor)} named 16-char`,
        );
        expect(namedTip).toBe(
          '复盘：第 99 层仅 2 件遗物，先探祭坛神龛与火盆；面对「甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳」借五行克制按 [1/2/3] 换阵。',
        );
        expect(namedTip.length).toBeLessThanOrEqual(65);

        const unnamedTip = assertCleanPostmortemCopy(
          buildDefeatPostmortemTip({
            ...BASE_DEEP_DEFEAT,
            floorReached: hugeFloor,
            relicsCollected: 1,
            deathCauseName: null,
          }),
          `hugeFloor=${String(hugeFloor)} unnamed`,
        );
        expect(unnamedTip).toBe(
          '复盘：第 99 层仅 1 件遗物，先探祭坛神龛与火盆休整；遇强敌可借五行克制按 [1/2/3] 换阵。',
        );
      }
    });

    it('truncates fractional floorReached / relicsCollected cleanly and keeps malformed non-finite floors safe', () => {
      const fractionalTip = assertCleanPostmortemCopy(
        buildDefeatPostmortemTip({
          ...BASE_DEEP_DEFEAT,
          floorReached: 3.9,
          relicsCollected: 1.8,
          deathCauseName: '锈甲兽',
        }),
        'fractional F3.9 relics=1.8',
      );
      expect(fractionalTip).toBe(
        '复盘：第 3 层仅 1 件遗物，先探祭坛神龛与火盆；面对「锈甲兽」借五行克制按 [1/2/3] 换阵。',
      );

      for (const badFloor of [Number.NaN, Number.POSITIVE_INFINITY, -3, 0] as const) {
        const tip = assertCleanPostmortemCopy(
          buildDefeatPostmortemTip({
            ...BASE_DEEP_DEFEAT,
            floorReached: badFloor,
            relicsCollected: 1,
            deathCauseName: null,
          }),
          `badFloor=${String(badFloor)}`,
        );
        expect(tip).toBe(
          '复盘：遇强敌可借五行克制抢占先手，残血或身中减益时及时按 [1/2/3] 换阵并借神龛整备续航。',
        );
      }
    });
  });

  describe('3. Priority preservation (Cases 1–5) & Case 6 fallback boundaries', () => {
    it('preserves strict Case 1–5 priority ahead of Case 5b on Floor 3+ low-relic defeats', () => {
      // Case 1: Boss defeat wins even on F3 with 1 relic
      const case1 = assertCleanPostmortemCopy(
        buildDefeatPostmortemTip({
          ...BASE_DEEP_DEFEAT,
          floorReached: 3,
          relicsCollected: 1,
          wasBossDefeat: true,
          deathCauseName: '瘴蚀兽',
        }),
        'priority Case 1',
      );
      expect(case1).toContain('遇镇守「瘴蚀兽」时');

      // Case 2: Zero pacts attempted wins on F3 with 1 relic
      const case2 = assertCleanPostmortemCopy(
        buildDefeatPostmortemTip({
          ...BASE_DEEP_DEFEAT,
          floorReached: 3,
          relicsCollected: 1,
          pactsAttempted: 0,
          pactsSucceeded: 0,
        }),
        'priority Case 2',
      );
      expect(case2).toContain('本局尚未尝试结契');

      // Case 3: Attempted pacts but 0 succeeded wins on F3 with 1 relic
      const case3 = assertCleanPostmortemCopy(
        buildDefeatPostmortemTip({
          ...BASE_DEEP_DEFEAT,
          floorReached: 3,
          relicsCollected: 1,
          pactsAttempted: 2,
          pactsSucceeded: 0,
        }),
        'priority Case 3',
      );
      expect(case3).toContain('结契暂未成功');

      // Case 4: 0 relics wins on F3
      const case4 = assertCleanPostmortemCopy(
        buildDefeatPostmortemTip({
          ...BASE_DEEP_DEFEAT,
          floorReached: 3,
          relicsCollected: 0,
        }),
        'priority Case 4',
      );
      expect(case4).toContain('本局未拾取遗物');

      // Case 5: Floor 2 escalation stays intact with 1 or 2 relics
      for (const relics of [1, 2] as const) {
        const case5 = assertCleanPostmortemCopy(
          buildDefeatPostmortemTip({
            ...BASE_DEEP_DEFEAT,
            floorReached: 2,
            relicsCollected: relics,
          }),
          `priority Case 5 relics=${relics}`,
        );
        expect(case5).toContain('第 2 层敌兽攻势陡增');
        expect(case5).not.toContain('件遗物');
      }
    });

    it('falls back to Case 6 for well-equipped Floor 3+ (relicsCollected >= 3) and for Floor 1 (1–2 relics)', () => {
      for (const floor of [3, 4, 5] as const) {
        for (const relics of [3, 4] as const) {
          const namedFallback = assertCleanPostmortemCopy(
            buildDefeatPostmortemTip({
              ...BASE_DEEP_DEFEAT,
              floorReached: floor,
              relicsCollected: relics,
              deathCauseName: '锈甲兽',
            }),
            `F${floor} relics=${relics} named Case 6`,
          );
          expect(namedFallback).toBe(
            '复盘：面对「锈甲兽」可借五行克制抢占先手，残血或身中减益时及时按 [1/2/3] 换人并借神龛整备续航。',
          );

          const unnamedFallback = assertCleanPostmortemCopy(
            buildDefeatPostmortemTip({
              ...BASE_DEEP_DEFEAT,
              floorReached: floor,
              relicsCollected: relics,
              deathCauseName: null,
            }),
            `F${floor} relics=${relics} unnamed Case 6`,
          );
          expect(unnamedFallback).toBe(
            '复盘：遇强敌可借五行克制抢占先手，残血或身中减益时及时按 [1/2/3] 换阵并借神龛整备续航。',
          );
        }
      }

      // Floor 1 with 1–2 relics stays on Case 6 (not a deep-floor defeat)
      for (const relics of [1, 2] as const) {
        const f1Tip = assertCleanPostmortemCopy(
          buildDefeatPostmortemTip({
            ...BASE_DEEP_DEFEAT,
            floorReached: 1,
            relicsCollected: relics,
            deathCauseName: '锈甲兽',
          }),
          `F1 relics=${relics} Case 6`,
        );
        expect(f1Tip).toBe(
          '复盘：面对「锈甲兽」可借五行克制抢占先手，残血或身中减益时及时按 [1/2/3] 换人并借神龛整备续航。',
        );
      }
    });
  });

  describe('4. Real projectRunStateToViewModel & live source Floor 3 settlement integration', () => {
    it('projects Case 5b on a real Floor 3 non-boss defeat with 1 relic (and transitions to Case 6 at 3 relics) without mutating RunState', () => {
      const f3Run = descendToFloor(20261210, 3);
      expect(f3Run.floor).toBe(3);
      expect(f3Run.stats.maxFloorReached).toBe(3);

      const nonBossSpeciesId = 'corrode_thorn';
      const nonBossName =
        CONTENT_PACK.species.find((s) => s.id === nonBossSpeciesId)?.name ?? '棘蚀兽';
      const makeRelic = (idx: number): RunState['relics'][number] => ({
        id: CONTENT_PACK.relics[idx]!.id,
        charges: 0,
        maxCharges: null,
        active: true,
        triggeredCount: 0,
      });

      const makeF3DefeatState = (relicCount: number): RunState => ({
        ...f3Run,
        phase: 'gameover',
        battle: null,
        relics: Array.from({ length: relicCount }, (_, idx) => makeRelic(idx)),
        dungeon: {
          ...f3Run.dungeon,
          playerPos: { x: 1, y: 1 },
          encounters: [
            {
              id: 'enc_f3_normal_thorn',
              speciesId: nonBossSpeciesId,
              tier: 'common',
              pos: { x: 2, y: 1 },
              aggroRadius: 3,
              resolved: false,
              aiState: 'idle',
            },
          ],
        },
        stats: {
          ...f3Run.stats,
          maxFloorReached: 3,
          deathFloor: 3,
          battlesWon: 5,
          pactsAttempted: 2,
          pactsSucceeded: 1,
          deathCause: nonBossSpeciesId,
        },
        lastEvents: [{ type: 'phase_changed', from: 'battle', to: 'gameover' }],
      });

      // 1 relic on Floor 3 -> Case 5b deep-floor under-equipped guidance
      const f3OneRelic = makeF3DefeatState(1);
      const hashBefore = stateHash(f3OneRelic);
      const vm1 = projectRunStateToViewModel(f3OneRelic, {
        content: CONTENT_PACK,
        lastBattleWasBoss: false,
      });
      expect(stateHash(f3OneRelic)).toBe(hashBefore);
      expect(vm1.settlement?.outcome).toBe('defeat');
      expect(vm1.settlement?.floorReached).toBe(3);
      expect(vm1.settlement?.relicsCollected).toBe(1);
      const tip1 = assertCleanPostmortemCopy(vm1.settlement?.defeatPostmortem, 'live F3 1 relic');
      expect(tip1).toBe(
        `复盘：第 3 层仅 1 件遗物，先探祭坛神龛与火盆；面对「${nonBossName}」借五行克制按 [1/2/3] 换阵。`,
      );

      // Deterministic live source parity on Floor 3 defeat with 1 relic -> 3 relics
      let currentState: RunState = f3OneRelic;
      const source = createLiveViewModelSource(() => currentState, { content: CONTENT_PACK });
      const liveTip1 = assertCleanPostmortemCopy(
        source.getSnapshot().settlement?.defeatPostmortem,
        'liveSource F3 1 relic',
      );
      expect(liveTip1).toBe(tip1);

      // 3 relics on Floor 3 -> well-equipped Case 6 fallback
      currentState = makeF3DefeatState(3);
      const liveVm3 = source.getSnapshot();
      expect(liveVm3.settlement?.relicsCollected).toBe(3);
      const liveTip3 = assertCleanPostmortemCopy(
        liveVm3.settlement?.defeatPostmortem,
        'liveSource F3 3 relics',
      );
      expect(liveTip3).toBe(
        `复盘：面对「${nonBossName}」可借五行克制抢占先手，残血或身中减益时及时按 [1/2/3] 换人并借神龛整备续航。`,
      );
    });

    it('drives a real Floor 3 non-boss battle defeat through step() and projects Case 5b postmortem via projectRunStateToViewModel', () => {
      const f3Base = descendToFloor(20261210, 3);
      const nonBossEnc = f3Base.dungeon.encounters.find((e) => !e.resolved && e.tier !== 'boss');
      expect(nonBossEnc, 'Expected a real non-boss encounter on Floor 3').toBeDefined();

      // Locate a walkable tile directly adjacent to the Floor 3 non-boss encounter
      const { width, height, tiles } = f3Base.dungeon;
      const adjacentDirs = [
        { dx: -1, dy: 0, dir: 'right' as const },
        { dx: 1, dy: 0, dir: 'left' as const },
        { dx: 0, dy: -1, dir: 'down' as const },
        { dx: 0, dy: 1, dir: 'up' as const },
      ];
      let enteredBattle: RunState | null = null;
      for (const candidate of adjacentDirs) {
        const px = nonBossEnc!.pos.x + candidate.dx;
        const py = nonBossEnc!.pos.y + candidate.dy;
        if (px >= 0 && py >= 0 && px < width && py < height && tiles[py * width + px] !== 'wall') {
          const positioned: RunState = {
            ...f3Base,
            relics: [
              {
                id: CONTENT_PACK.relics[0]!.id,
                charges: 0,
                maxCharges: null,
                active: true,
                triggeredCount: 0,
              },
            ],
            party: {
              ...f3Base.party,
              members: f3Base.party.members.map((m) => ({ ...m, hp: 1 })),
            },
            stats: {
              ...f3Base.stats,
              pactsAttempted: 2,
              pactsSucceeded: 1,
            },
            dungeon: {
              ...f3Base.dungeon,
              playerPos: { x: px, y: py },
            },
          };
          const moved = step(positioned, { type: 'move', dir: candidate.dir }, CONTENT_PACK);
          if (moved.phase === 'battle' && moved.battle !== null) {
            enteredBattle = moved;
            break;
          }
        }
      }
      expect(enteredBattle, 'Expected real step(move) to engage Floor 3 non-boss battle').not.toBeNull();
      expect(enteredBattle!.battle!.isBoss).toBe(false);

      // Advance real battle turns via step() until the party is defeated (phase === 'gameover')
      let current: RunState = enteredBattle!;
      for (let turn = 0; turn < 30 && current.phase === 'battle'; turn += 1) {
        const enemyIndex = current.battle!.enemies.findIndex((e) => e.hp > 0);
        current = step(
          current,
          {
            type: 'use_skill',
            skillIndex: 0,
            targetIndex: enemyIndex >= 0 ? enemyIndex : 0,
          },
          CONTENT_PACK,
        );
      }

      expect(current.phase).toBe('gameover');
      expect(current.floor).toBe(3);
      expect(current.relics).toHaveLength(1);
      expect(typeof current.stats.deathCause).toBe('string');

      const killerSpecies = CONTENT_PACK.species.find((s) => s.id === current.stats.deathCause);
      expect(killerSpecies, 'Expected sim deathCause to resolve to a real Floor 3 enemy species').toBeDefined();

      const vm = projectRunStateToViewModel(current, {
        content: CONTENT_PACK,
        lastBattleWasBoss: false,
      });
      expect(vm.settlement?.outcome).toBe('defeat');
      expect(vm.settlement?.floorReached).toBe(3);
      expect(vm.settlement?.relicsCollected).toBe(1);
      const tip = assertCleanPostmortemCopy(vm.settlement?.defeatPostmortem, 'real step() F3 defeat');
      expect(tip).toBe(
        `复盘：第 3 层仅 1 件遗物，先探祭坛神龛与火盆；面对「${killerSpecies!.name}」借五行克制按 [1/2/3] 换阵。`,
      );
    });
  });
});
