/**
 * Task M4-2A: 2F/3F Floor-Descent & Floor-Theme Arrival Survival Clarity
 *
 * Strict RED -> GREEN verification suite covering:
 * 1. All 4 non-standard floor themes (`stele_mist`, `patrol_lantern`, `corrode_tide`, `bell_echo`)
 *    when `floorThemeMode: true`
 * 2. `floorThemeMode: false` / omitted ignoring `state.floorTheme` (zero theme leak)
 * 3. Floor 2 standard escalation cue, Floor 3+ standard escalation cue, Boss floor cue
 *    (both standard and combined with non-standard floor themes)
 * 4. Real sim `step()` F1 -> F5 floor descent integration (`state.floorTheme` parity)
 * 5. Boundary resilience: corrupted/null `state.floorTheme`, unknown/prototype `ruleId`,
 *    non-finite / negative / zero / `NaN` / fractional `ev.floor`, non-boolean `ev.isBossFloor`
 * 6. Static copy, length (`<= 76` chars without prefix), and determinism guardrails
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  step,
  type FloorThemeRuntimeState,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import { computeFloorTelemetry } from '../src/ui/floorTelemetry';
import { createLiveViewModelSource, projectRunStateToViewModel } from '../src/ui/liveAdapter';

const WORKTREE_ROOT = path.resolve(__dirname, '..');

const FORBIDDEN_EXTRA_RE = /(?:捕捉|收服|抓取|抓捕|克星|Boss)/i;
const SLANG_RE =
  /(?:拉满|起飞|白给|硬刚|秒杀|爆杀|翻车|普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;
const FALSE_OPTION_B_HP_RE = /(?:压低敌兽血量|血量压低|压低血量)/;

function stripTickPrefix(line: string): string {
  return line.replace(/^#\d+\s+/, '');
}

function assertCleanArrivalCopy(line: string | null | undefined, label: string): string {
  expect(typeof line, `${label}: expected string arrival line`).toBe('string');
  const text = line as string;
  const body = stripTickPrefix(text);
  expect(body.length, `${label}: line body exceeds 76 chars (${body})`).toBeLessThanOrEqual(76);
  expect(findForbiddenTerm(text), `${label}: findForbiddenTerm`).toBeNull();
  expect(text, `${label}: extra forbidden term`).not.toMatch(FORBIDDEN_EXTRA_RE);
  expect(text, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label}: false Option B HP claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
  expect(text, `${label}: Western star`).not.toContain('★');
  expect(text, `${label}: leaked undefined`).not.toContain('undefined');
  expect(text, `${label}: leaked NaN`).not.toContain('NaN');
  expect(text, `${label}: leaked function`).not.toContain('function ');
  return text;
}

function createBaseExploreState(floorThemeMode = false): RunState {
  return createRun(20260420, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
    content: CONTENT_PACK,
    maxFloors: 5,
    floorThemeMode,
  });
}

function makeDescendedState(overrides: {
  readonly floor?: number;
  readonly eventFloor?: unknown;
  readonly isBossFloor?: unknown;
  readonly tick?: number;
  readonly floorThemeMode?: boolean;
  readonly floorTheme?: unknown;
}): RunState {
  const base = createBaseExploreState(overrides.floorThemeMode === true);
  const ev = {
    type: 'floor_descended',
    floor: 'eventFloor' in overrides ? overrides.eventFloor : (overrides.floor ?? 2),
    isBossFloor: 'isBossFloor' in overrides ? overrides.isBossFloor : false,
  } as unknown as SimEvent;

  return {
    ...base,
    tick: overrides.tick ?? 0,
    floor: overrides.floor ?? 2,
    floorThemeMode: overrides.floorThemeMode,
    floorTheme: overrides.floorTheme as FloorThemeRuntimeState | undefined,
    lastEvents: [ev],
  };
}

function projectArrivalLine(state: RunState): string | null | undefined {
  return projectRunStateToViewModel(state, { content: CONTENT_PACK }).latestEventLine;
}

function descendOneFloorViaRealSim(state: RunState): RunState {
  const onStairs: RunState = {
    ...state,
    dungeon: {
      ...state.dungeon,
      playerPos: state.dungeon.stairsPos,
      stairsUnlocked: true,
    },
  };
  return step(onStairs, { type: 'interact' }, CONTENT_PACK);
}

describe('M4-2A: 2F/3F Floor-Descent & Floor-Theme Arrival Survival Clarity', () => {
  describe('1. Non-standard floor theme arrival cues (floorThemeMode: true)', () => {
    const themeCases: ReadonlyArray<{
      readonly ruleId: 'stele_mist' | 'patrol_lantern' | 'corrode_tide' | 'bell_echo';
      readonly floor: number;
      readonly expectedCue: string;
    }> = [
      {
        ruleId: 'stele_mist',
        floor: 2,
        expectedCue: '碑廊薄雾：视野缩至 5 格，停步慎行',
      },
      {
        ruleId: 'patrol_lantern',
        floor: 3,
        expectedCue: '镇印巡灯：借灯影窥探敌踪',
      },
      {
        ruleId: 'corrode_tide',
        floor: 4,
        expectedCue: '蚀潮漫阶：留意涨潮预警，干道可绕行',
      },
      {
        ruleId: 'bell_echo',
        floor: 5,
        expectedCue: '钟廊回响：声波放大行迹，敌警 +1',
      },
    ];

    for (const tc of themeCases) {
      it(`appends exact ${tc.ruleId} theme cue on non-boss Floor ${tc.floor} and preserves tick prefix`, () => {
        const stateNoPrefix = makeDescendedState({
          floor: tc.floor,
          isBossFloor: false,
          tick: 0,
          floorThemeMode: true,
          floorTheme: { ruleId: tc.ruleId, turn: 0 },
        });
        const lineNoPrefix = assertCleanArrivalCopy(
          projectArrivalLine(stateNoPrefix),
          `${tc.ruleId} no prefix`,
        );
        expect(lineNoPrefix).toBe(`沿石阶下探至第 ${tc.floor} 层 · ${tc.expectedCue}`);

        const stateWithPrefix = makeDescendedState({
          floor: tc.floor,
          isBossFloor: false,
          tick: 19,
          floorThemeMode: true,
          floorTheme: { ruleId: tc.ruleId, turn: 0 },
        });
        const lineWithPrefix = assertCleanArrivalCopy(
          projectArrivalLine(stateWithPrefix),
          `${tc.ruleId} with prefix`,
        );
        expect(lineWithPrefix).toBe(`#19 沿石阶下探至第 ${tc.floor} 层 · ${tc.expectedCue}`);
      });
    }
  });

  describe('2. floorThemeMode gating (no theme leak when disabled or standard_lantern)', () => {
    it('ignores populated state.floorTheme when floorThemeMode is false or undefined', () => {
      const nonStandardRules = [
        'stele_mist',
        'patrol_lantern',
        'corrode_tide',
        'bell_echo',
      ] as const;

      for (const ruleId of nonStandardRules) {
        for (const mode of [false, undefined] as const) {
          const f2State = makeDescendedState({
            floor: 2,
            isBossFloor: false,
            floorThemeMode: mode,
            floorTheme: { ruleId, turn: 0 },
          });
          const f2Line = assertCleanArrivalCopy(
            projectArrivalLine(f2State),
            `mode=${String(mode)} rule=${ruleId} F2`,
          );
          expect(f2Line).toBe(
            '沿石阶下探至第 2 层 · 全员升级回血，敌势陡增善用五行克制与 [1/2/3] 换阵',
          );
          expect(f2Line).not.toContain('碑廊薄雾');
          expect(f2Line).not.toContain('镇印巡灯');
          expect(f2Line).not.toContain('蚀潮漫阶');
          expect(f2Line).not.toContain('钟廊回响');
        }
      }
    });

    it('falls through to standard escalation/boss cues when floorThemeMode is true with standard_lantern', () => {
      const f2Standard = makeDescendedState({
        floor: 2,
        isBossFloor: false,
        floorThemeMode: true,
        floorTheme: { ruleId: 'standard_lantern', turn: 0 },
      });
      expect(assertCleanArrivalCopy(projectArrivalLine(f2Standard), 'standard_lantern F2')).toBe(
        '沿石阶下探至第 2 层 · 全员升级回血，敌势陡增善用五行克制与 [1/2/3] 换阵',
      );

      const f3BossStandard = makeDescendedState({
        floor: 3,
        isBossFloor: true,
        floorThemeMode: true,
        floorTheme: { ruleId: 'standard_lantern', turn: 0 },
      });
      expect(
        assertCleanArrivalCopy(projectArrivalLine(f3BossStandard), 'standard_lantern F3 boss'),
      ).toBe('沿石阶下探至第 3 层（镇庭首领层） · 备齐遗物再战镇守，留心破盾与换阵');
    });
  });

  describe('3. Standard escalation cues (Floor 2, Floor 3+, Boss) and Boss + Theme combined', () => {
    it('formats Floor 2 standard escalation cue', () => {
      const state = makeDescendedState({
        floor: 2,
        isBossFloor: false,
        tick: 12,
        floorThemeMode: false,
      });
      expect(assertCleanArrivalCopy(projectArrivalLine(state), 'standard F2')).toBe(
        '#12 沿石阶下探至第 2 层 · 全员升级回血，敌势陡增善用五行克制与 [1/2/3] 换阵',
      );
    });

    it('formats Floor 3+ standard escalation cue on non-boss Floor 3, 4, and 5', () => {
      for (const floor of [3, 4, 5]) {
        const state = makeDescendedState({
          floor,
          isBossFloor: false,
          floorThemeMode: false,
        });
        expect(assertCleanArrivalCopy(projectArrivalLine(state), `standard F${floor}`)).toBe(
          `沿石阶下探至第 ${floor} 层 · 深层强敌环伺，善用神龛整备与 [1/2/3] 换阵续航`,
        );
      }
    });

    it('formats standard Boss floor readiness cue when no non-standard theme applies', () => {
      for (const floor of [3, 5]) {
        const state = makeDescendedState({
          floor,
          isBossFloor: true,
          tick: 27,
          floorThemeMode: false,
        });
        expect(assertCleanArrivalCopy(projectArrivalLine(state), `standard Boss F${floor}`)).toBe(
          `#27 沿石阶下探至第 ${floor} 层（镇庭首领层） · 备齐遗物再战镇守，留心破盾与换阵`,
        );
      }
    });

    it('combines non-standard theme cue with compact Boss readiness tag when both apply', () => {
      const bossThemeCases: ReadonlyArray<{
        readonly ruleId: 'stele_mist' | 'patrol_lantern' | 'corrode_tide' | 'bell_echo';
        readonly floor: number;
        readonly expectedCue: string;
      }> = [
        {
          ruleId: 'stele_mist',
          floor: 2,
          expectedCue: '碑廊薄雾：视野缩至 5 格，停步慎行',
        },
        {
          ruleId: 'patrol_lantern',
          floor: 3,
          expectedCue: '镇印巡灯：借灯影窥探敌踪',
        },
        {
          ruleId: 'corrode_tide',
          floor: 4,
          expectedCue: '蚀潮漫阶：留意涨潮预警，干道可绕行',
        },
        {
          ruleId: 'bell_echo',
          floor: 5,
          expectedCue: '钟廊回响：声波放大行迹，敌警 +1',
        },
      ];

      for (const tc of bossThemeCases) {
        const state = makeDescendedState({
          floor: tc.floor,
          isBossFloor: true,
          floorThemeMode: true,
          floorTheme: { ruleId: tc.ruleId, turn: 0 },
        });
        const line = assertCleanArrivalCopy(
          projectArrivalLine(state),
          `boss+${tc.ruleId} F${tc.floor}`,
        );
        expect(line).toBe(
          `沿石阶下探至第 ${tc.floor} 层（镇庭首领层） · ${tc.expectedCue} · 先整备遗物再战镇守`,
        );
      }
    });
  });

  describe('4. Real sim step() F1 -> F5 floor descent integration & live source parity', () => {
    it('reflects newly initialized state.floorTheme accurately on every floor descent (floorThemeMode: true)', () => {
      let current = createBaseExploreState(true);
      const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });

      const f2 = descendOneFloorViaRealSim(current);
      current = f2;
      expect(f2.floor).toBe(2);
      expect(f2.floorTheme?.ruleId).toBe('stele_mist');
      expect(f2.dungeon.isBossFloor).toBe(false);
      const f2Line = assertCleanArrivalCopy(source.getSnapshot().latestEventLine, 'real sim F2');
      expect(stripTickPrefix(f2Line)).toBe(
        '沿石阶下探至第 2 层 · 碑廊薄雾：视野缩至 5 格，停步慎行',
      );

      const f3 = descendOneFloorViaRealSim(f2);
      current = f3;
      expect(f3.floor).toBe(3);
      expect(f3.floorTheme?.ruleId).toBe('patrol_lantern');
      expect(f3.dungeon.isBossFloor).toBe(true);
      const f3Line = assertCleanArrivalCopy(source.getSnapshot().latestEventLine, 'real sim F3');
      expect(stripTickPrefix(f3Line)).toBe(
        '沿石阶下探至第 3 层（镇庭首领层） · 镇印巡灯：借灯影窥探敌踪 · 先整备遗物再战镇守',
      );

      const f4 = descendOneFloorViaRealSim(f3);
      current = f4;
      expect(f4.floor).toBe(4);
      expect(f4.floorTheme?.ruleId).toBe('corrode_tide');
      expect(f4.dungeon.isBossFloor).toBe(false);
      const f4Line = assertCleanArrivalCopy(source.getSnapshot().latestEventLine, 'real sim F4');
      expect(stripTickPrefix(f4Line)).toBe(
        '沿石阶下探至第 4 层 · 蚀潮漫阶：留意涨潮预警，干道可绕行',
      );

      const f5 = descendOneFloorViaRealSim(f4);
      current = f5;
      expect(f5.floor).toBe(5);
      expect(f5.floorTheme?.ruleId).toBe('bell_echo');
      expect(f5.dungeon.isBossFloor).toBe(true);
      const f5Line = assertCleanArrivalCopy(source.getSnapshot().latestEventLine, 'real sim F5');
      expect(stripTickPrefix(f5Line)).toBe(
        '沿石阶下探至第 5 层（镇庭首领层） · 钟廊回响：声波放大行迹，敌警 +1 · 先整备遗物再战镇守',
      );
    });

    it('emits standard Floor 2 / Boss / Floor 4 / Boss arrival cues across real sim F1 -> F5 when floorThemeMode is false', () => {
      const f1 = createBaseExploreState(false);
      const f2 = descendOneFloorViaRealSim(f1);
      expect(stripTickPrefix(assertCleanArrivalCopy(projectArrivalLine(f2), 'std sim F2'))).toBe(
        '沿石阶下探至第 2 层 · 全员升级回血，敌势陡增善用五行克制与 [1/2/3] 换阵',
      );

      const f3 = descendOneFloorViaRealSim(f2);
      expect(stripTickPrefix(assertCleanArrivalCopy(projectArrivalLine(f3), 'std sim F3'))).toBe(
        '沿石阶下探至第 3 层（镇庭首领层） · 备齐遗物再战镇守，留心破盾与换阵',
      );

      const f4 = descendOneFloorViaRealSim(f3);
      expect(stripTickPrefix(assertCleanArrivalCopy(projectArrivalLine(f4), 'std sim F4'))).toBe(
        '沿石阶下探至第 4 层 · 深层强敌环伺，善用神龛整备与 [1/2/3] 换阵续航',
      );

      const f5 = descendOneFloorViaRealSim(f4);
      expect(stripTickPrefix(assertCleanArrivalCopy(projectArrivalLine(f5), 'std sim F5'))).toBe(
        '沿石阶下探至第 5 层（镇庭首领层） · 备齐遗物再战镇守，留心破盾与换阵',
      );
    });
  });

  describe('5. Boundary resilience (corrupted state.floorTheme, unknown ruleId, malformed ev.floor)', () => {
    it('survives null, undefined, array, primitive, unknown, and prototype-key state.floorTheme without throwing', () => {
      const badThemes: readonly unknown[] = [
        null,
        undefined,
        [],
        'stele_mist',
        42,
        {},
        { ruleId: '' },
        { ruleId: 'unknown_theme_xyz' },
        { ruleId: 123 },
        { ruleId: '__proto__' },
        { ruleId: 'constructor' },
        { ruleId: 'toString' },
      ];

      for (const badTheme of badThemes) {
        const f2State = makeDescendedState({
          floor: 2,
          isBossFloor: false,
          floorThemeMode: true,
          floorTheme: badTheme,
        });
        const f2Line = assertCleanArrivalCopy(
          projectArrivalLine(f2State),
          `badTheme=${String(badTheme)} F2`,
        );
        expect(f2Line).toBe(
          '沿石阶下探至第 2 层 · 全员升级回血，敌势陡增善用五行克制与 [1/2/3] 换阵',
        );

        const f3BossState = makeDescendedState({
          floor: 3,
          isBossFloor: true,
          floorThemeMode: true,
          floorTheme: badTheme,
        });
        const f3BossLine = assertCleanArrivalCopy(
          projectArrivalLine(f3BossState),
          `badTheme=${String(badTheme)} F3 Boss`,
        );
        expect(f3BossLine).toBe(
          '沿石阶下探至第 3 层（镇庭首领层） · 备齐遗物再战镇守，留心破盾与换阵',
        );
      }
    });

    it('sanitizes non-finite, negative, zero, undefined, and non-numeric ev.floor to >= 1', () => {
      const malformedFloors: readonly unknown[] = [
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        -5,
        -1,
        0,
        0.4,
        undefined,
        null,
        '2',
        {},
      ];

      for (const badFloor of malformedFloors) {
        const state = makeDescendedState({
          floor: 1,
          eventFloor: badFloor,
          isBossFloor: false,
          floorThemeMode: false,
        });
        const line = assertCleanArrivalCopy(
          projectArrivalLine(state),
          `malformedFloor=${String(badFloor)}`,
        );
        expect(line).toBe('沿石阶下探至第 1 层');
        expect(line).not.toContain('第 0 层');
        expect(line).not.toContain('第 -');
      }

      // Fractional positive floor >= 2 truncates cleanly to integer floor
      const fracFloor2 = makeDescendedState({
        floor: 2,
        eventFloor: 2.9,
        isBossFloor: false,
        floorThemeMode: false,
      });
      expect(assertCleanArrivalCopy(projectArrivalLine(fracFloor2), 'fractional 2.9')).toBe(
        '沿石阶下探至第 2 层 · 全员升级回血，敌势陡增善用五行克制与 [1/2/3] 换阵',
      );
    });

    it('requires strict boolean true for ev.isBossFloor (rejects truthy non-booleans)', () => {
      for (const nonBool of ['true', 1, {}, []]) {
        const state = makeDescendedState({
          floor: 3,
          isBossFloor: nonBool,
          floorThemeMode: false,
        });
        const line = assertCleanArrivalCopy(
          projectArrivalLine(state),
          `nonBool isBossFloor=${String(nonBool)}`,
        );
        expect(line).toBe('沿石阶下探至第 3 层 · 深层强敌环伺，善用神龛整备与 [1/2/3] 换阵续航');
        expect(line).not.toContain('镇庭首领层');
      }
    });

    it('[9bb137f8 P2-1] caps oversized ev.floor at 99 and never misattributes 2F-5F themes onto Floor 1 or malformed ev.floor under floorThemeMode: true', () => {
      for (const ruleId of ['stele_mist', 'bell_echo'] as const) {
        for (const floor1OrMalformed of [0, 1, Number.NaN] as const) {
          const state = makeDescendedState({
            floor: 1,
            eventFloor: floor1OrMalformed,
            isBossFloor: false,
            floorThemeMode: true,
            floorTheme: { ruleId, turn: 0 },
          });
          const line = assertCleanArrivalCopy(
            projectArrivalLine(state),
            `P2-1 floor=${String(floor1OrMalformed)} rule=${ruleId}`,
          );
          expect(line).toBe('沿石阶下探至第 1 层');
          expect(line).not.toContain('碑廊薄雾');
          expect(line).not.toContain('钟廊回响');
        }
      }

      // Floor 1 boss fallback under floorThemeMode: true still suppresses 2F-5F theme cue
      const floor1BossState = makeDescendedState({
        floor: 1,
        eventFloor: 1,
        isBossFloor: true,
        floorThemeMode: true,
        floorTheme: { ruleId: 'stele_mist', turn: 0 },
      });
      const floor1BossLine = assertCleanArrivalCopy(
        projectArrivalLine(floor1BossState),
        'P2-1 floor=1 boss stele_mist',
      );
      expect(floor1BossLine).toBe(
        '沿石阶下探至第 1 层（镇庭首领层） · 备齐遗物再战镇守，留心破盾与换阵',
      );
      expect(floor1BossLine).not.toContain('碑廊薄雾');

      // Oversized scientific-notation floor (1e25) caps cleanly to 99 across themed and standard modes
      const hugeMistState = makeDescendedState({
        floor: 5,
        eventFloor: 1e25,
        isBossFloor: false,
        floorThemeMode: true,
        floorTheme: { ruleId: 'stele_mist', turn: 0 },
      });
      const hugeMistLine = assertCleanArrivalCopy(
        projectArrivalLine(hugeMistState),
        'P2-1 floor=1e25 stele_mist',
      );
      expect(hugeMistLine).toBe('沿石阶下探至第 99 层 · 碑廊薄雾：视野缩至 5 格，停步慎行');
      expect(hugeMistLine).not.toMatch(/e\+/i);

      const hugeBellBossState = makeDescendedState({
        floor: 5,
        eventFloor: 1e25,
        isBossFloor: true,
        floorThemeMode: true,
        floorTheme: { ruleId: 'bell_echo', turn: 0 },
      });
      const hugeBellBossLine = assertCleanArrivalCopy(
        projectArrivalLine(hugeBellBossState),
        'P2-1 floor=1e25 bell_echo boss',
      );
      expect(hugeBellBossLine).toBe(
        '沿石阶下探至第 99 层（镇庭首领层） · 钟廊回响：声波放大行迹，敌警 +1 · 先整备遗物再战镇守',
      );
      expect(hugeBellBossLine).not.toMatch(/e\+/i);

      const hugeStandardState = makeDescendedState({
        floor: 5,
        eventFloor: 1e25,
        isBossFloor: false,
        floorThemeMode: false,
      });
      const hugeStandardLine = assertCleanArrivalCopy(
        projectArrivalLine(hugeStandardState),
        'P2-1 floor=1e25 standard',
      );
      expect(hugeStandardLine).toBe(
        '沿石阶下探至第 99 层 · 深层强敌环伺，善用神龛整备与 [1/2/3] 换阵续航',
      );
      expect(hugeStandardLine).not.toMatch(/e\+/i);
    });
  });

  describe('6. Static copy, determinism, and architectural guardrails', () => {
    it('produces deterministic identical lines across repeated projections and contains zero Math.random in liveAdapter.ts', () => {
      const states: readonly RunState[] = [
        makeDescendedState({
          floor: 2,
          isBossFloor: false,
          floorThemeMode: true,
          floorTheme: { ruleId: 'stele_mist', turn: 0 },
        }),
        makeDescendedState({
          floor: 3,
          isBossFloor: true,
          floorThemeMode: true,
          floorTheme: { ruleId: 'patrol_lantern', turn: 0 },
        }),
        makeDescendedState({
          floor: 4,
          isBossFloor: false,
          floorThemeMode: true,
          floorTheme: { ruleId: 'corrode_tide', turn: 0 },
        }),
        makeDescendedState({
          floor: 5,
          isBossFloor: true,
          floorThemeMode: true,
          floorTheme: { ruleId: 'bell_echo', turn: 0 },
        }),
        makeDescendedState({ floor: 2, isBossFloor: false, floorThemeMode: false }),
        makeDescendedState({ floor: 3, isBossFloor: false, floorThemeMode: false }),
        makeDescendedState({ floor: 3, isBossFloor: true, floorThemeMode: false }),
      ];

      for (let i = 0; i < states.length; i += 1) {
        const first = assertCleanArrivalCopy(projectArrivalLine(states[i]!), `variant#${i} first`);
        const second = assertCleanArrivalCopy(
          projectArrivalLine(states[i]!),
          `variant#${i} second`,
        );
        expect(second).toBe(first);
      }

      const adapterSrc = fs.readFileSync(
        path.resolve(WORKTREE_ROOT, 'src/ui/liveAdapter.ts'),
        'utf8',
      );
      expect(adapterSrc).not.toMatch(/\bMath\.random\b/);
    });
  });

  describe('[74019aa4 P0-1 & P0-2] computeFloorTelemetry null/primitive, bounded scan, sparse 1e7 & Array.prototype[0] hardening', () => {
    it('handles null/primitive/array dungeon and null/primitive modes without throwing', () => {
      const miniDungeon = {
        width: 1,
        height: 1,
        tiles: ['floor'],
        explored: [true],
        visible: [true],
        encounters: [],
        shrines: [],
      };
      expect(() =>
        computeFloorTelemetry(miniDungeon as unknown as Parameters<typeof computeFloorTelemetry>[0], null as unknown as Parameters<typeof computeFloorTelemetry>[1]),
      ).not.toThrow();
      const resNullModes = computeFloorTelemetry(
        miniDungeon as unknown as Parameters<typeof computeFloorTelemetry>[0],
        null as unknown as Parameters<typeof computeFloorTelemetry>[1],
      );
      expect(resNullModes.exploredPct).toBe(100);

      for (const badDungeon of [null, undefined, 123, 'bad', Symbol('d'), []]) {
        const res = computeFloorTelemetry(
          badDungeon as unknown as Parameters<typeof computeFloorTelemetry>[0],
        );
        expect(res.exploredPct).toBe(0);
        expect(res.remainingRoamers).toBe(0);
        expect(res.stairsStatus).toBe('undiscovered');
      }
    });

    it('caps huge width/height & sparse 1e7 arrays, blocks Array.prototype[0] injection, and rejects primitive encounters/shrines', () => {
      const arrayProto = Array.prototype as unknown as Record<number, unknown>;
      const origProto0 = Object.getOwnPropertyDescriptor(arrayProto, 0);
      try {
        Object.defineProperty(arrayProto, 0, {
          value: {
            resolved: false,
            claimed: false,
            used: false,
            opened: false,
            triggered: false,
            disarmed: false,
            visible: true,
            pos: { x: 0, y: 0 },
          },
          configurable: true,
          writable: true,
          enumerable: false,
        });

        const sparse1e7 = new Array(1e7);
        const hugeSparseTiles = new Array(1e7);
        hugeSparseTiles[1] = 'floor';
        const hugeSparseExplored = new Array(1e7);
        hugeSparseExplored[1] = true;

        const t0 = performance.now();
        const res = computeFloorTelemetry({
          width: 1e7,
          height: 1,
          tiles: hugeSparseTiles,
          explored: hugeSparseExplored,
          visible: hugeSparseExplored,
          encounters: sparse1e7,
          shrines: sparse1e7,
          sanctuaries: sparse1e7,
          vaults: sparse1e7,
          traps: sparse1e7,
          altars: sparse1e7,
        } as unknown as Parameters<typeof computeFloorTelemetry>[0]);
        expect(performance.now() - t0).toBeLessThan(200);
        expect(res.remainingRoamers).toBe(0);
        expect(res.discoveredUnclaimedRelics).toBe(0);
        expect(res.discoveredUnclaimedSanctuaries).toBe(0);
        expect(res.discoveredUnopenedVaults).toBeUndefined();
        expect(res.discoveredActiveTraps).toBeUndefined();
        expect(res.altarUnspent).toBeUndefined();

        // Primitive elements in encounters/shrines MUST NOT increment counts
        const resPrimitives = computeFloorTelemetry({
          width: 2,
          height: 2,
          tiles: ['floor', 'floor', 'floor', 'floor'],
          explored: [true, true, true, true],
          visible: [true, true, true, true],
          encounters: [42, 'bad', Symbol('x'), null, undefined, []],
          shrines: [42, 'bad', Symbol('s'), null, undefined, []],
        } as unknown as Parameters<typeof computeFloorTelemetry>[0]);
        expect(resPrimitives.remainingRoamers).toBe(0);
        expect(resPrimitives.discoveredUnclaimedRelics).toBe(0);
      } finally {
        if (origProto0 === undefined) {
          delete arrayProto[0];
        } else {
          Object.defineProperty(arrayProto, 0, origProto0);
        }
      }
    });
  });
});
