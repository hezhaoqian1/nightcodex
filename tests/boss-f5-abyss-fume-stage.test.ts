import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => null,
      };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = { off: () => {}, once: () => {} };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  BOSS_PRESENTATION_CATALOG,
  BossStageDirector,
  drawBossEntranceWarning,
  drawBossHudBar,
  formatChargeTargetSummary,
  formatInterruptInstruction,
  getBossPresentationMeta,
  resolveBossUltimateDisplayName,
  type BossStageHudView,
} from '../src/render/bossStage';
import { BATTLE_STAGE_SLOTS } from '../src/render/coords';
import * as paletteModule from '../src/render/palette';
import { RUN_STORAGE_KEY, loadRunSave, type StorageLike } from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { resolveBossBattleTacticalHint } from '../src/scenes/sceneHelpers';
import {
  createRun,
  stateHash,
  step,
  type BossSimEvent,
  type CreatureInstance,
  type RunState,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';
import { prepareFloor3BossCheckpoint } from '../tools/playtest/boss-capture';

interface RecordedText {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly font: string;
  readonly maxWidth: number | undefined;
}

interface MockCanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: RecordedText[];
  readonly fonts: string[];
  readonly colors: string[];
  readonly scales: Array<{ readonly sx: number; readonly sy: number }>;
  readonly arcs: Array<{ readonly cx: number; readonly cy: number; readonly r: number }>;
  measureCalls: number;
  saveDepth: number;
  minSaveDepth: number;
  measureWidth(text: string): number;
}

function measureMockTextWidth(text: string): number {
  let width = 0;
  for (let i = 0; i < text.length; i += 1) {
    width += text.charCodeAt(i) > 0x2e7f ? 12 : 7.2;
  }
  return width;
}

function createMockCanvas(): MockCanvasRecorder {
  const texts: RecordedText[] = [];
  const fonts: string[] = [];
  const colors: string[] = [];
  const scales: Array<{ readonly sx: number; readonly sy: number }> = [];
  const arcs: Array<{ readonly cx: number; readonly cy: number; readonly r: number }> = [];
  const stack: Array<{ tx: number; ty: number; font: string }> = [];
  let tx = 0;
  let ty = 0;
  let fillStyle = '#0E1422';
  let strokeStyle = '#0E1422';
  let font = '12px sans-serif';
  const noop = (): void => {};
  const grad = { addColorStop: noop };

  const rec: MockCanvasRecorder = {
    ctx: null as unknown as CanvasRenderingContext2D,
    texts,
    fonts,
    colors,
    scales,
    arcs,
    measureCalls: 0,
    saveDepth: 0,
    minSaveDepth: 0,
    measureWidth: (text: string) => Math.ceil(measureMockTextWidth(text)),
  };

  const raw = {
    get font() {
      return font;
    },
    set font(v: string) {
      font = v;
      fonts.push(v);
    },
    textAlign: 'left',
    textBaseline: 'middle',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    miterLimit: 10,
    globalAlpha: 1,
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
      if (typeof v === 'string') colors.push(v);
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = v;
      if (typeof v === 'string') colors.push(v);
    },
    save: () => {
      rec.saveDepth += 1;
      stack.push({ tx, ty, font });
    },
    restore: () => {
      rec.saveDepth -= 1;
      if (rec.saveDepth < rec.minSaveDepth) rec.minSaveDepth = rec.saveDepth;
      const prev = stack.pop();
      if (prev) {
        tx = prev.tx;
        ty = prev.ty;
        font = prev.font;
      }
    },
    translate: (dx: number, dy: number) => {
      tx += dx;
      ty += dy;
    },
    scale: (sx: number, sy: number) => {
      scales.push({ sx, sy });
    },
    rotate: noop,
    beginPath: noop,
    closePath: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    setLineDash: noop,
    strokeText: noop,
    drawImage: noop,
    clearRect: noop,
    setTransform: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    moveTo: noop,
    lineTo: noop,
    bezierCurveTo: noop,
    quadraticCurveTo: noop,
    arc: (cx: number, cy: number, r: number) => {
      arcs.push({ cx: cx + tx, cy: cy + ty, r });
    },
    ellipse: noop,
    rect: noop,
    fillRect: noop,
    strokeRect: noop,
    measureText: (text: string) => {
      rec.measureCalls += 1;
      return { width: measureMockTextWidth(text) };
    },
    fillText: (text: string, x: number, y: number, maxWidth?: number) => {
      texts.push({ text, x: x + tx, y: y + ty, font, maxWidth });
    },
  };
  (rec as { ctx: CanvasRenderingContext2D }).ctx = raw as unknown as CanvasRenderingContext2D;
  return rec;
}

function assertArtCompliance(rec: MockCanvasRecorder): void {
  expect(rec.saveDepth).toBe(0);
  expect(rec.minSaveDepth).toBe(0);
  for (const f of rec.fonts) {
    const m = /(?:^|\s)(\d+(?:\.\d+)?)px/i.exec(f);
    expect(m, `Font missing px size: ${f}`).not.toBeNull();
    expect(Number(m![1])).toBeGreaterThanOrEqual(12);
  }
  for (const c of rec.colors) {
    const norm = c.trim().toLowerCase();
    expect(['#000000', '#ffffff', 'rgb(0, 0, 0)', 'rgb(255, 255, 255)']).not.toContain(norm);
  }
}

interface AbyssFumeFixtureOpts {
  readonly phase: 1 | 2 | 3;
  readonly bossHp?: number;
  readonly bossMaxHp?: number;
  readonly bossShield?: number;
  readonly bossDef?: number;
  readonly bossAtk?: number;
  readonly bossSpd?: number;
  readonly remainingTurns?: number;
  readonly charging?: boolean;
  readonly withEscort?: boolean;
  readonly escortHp?: number;
  readonly party?: readonly CreatureInstance[];
  readonly lastEvents?: RunState['lastEvents'];
  readonly runPhase?: RunState['phase'];
  readonly maxFloors?: number;
  readonly noBattle?: boolean;
  readonly customIntents?: NonNullable<RunState['battle']>['enemyIntents'];
}

function makeAbyssFumeRun(opts: AbyssFumeFixtureOpts): RunState {
  const base = createRun(105, {
    starterParty: [{ speciesId: 'echo_well' }, { speciesId: 'echo_chime' }, { speciesId: 'corrode_mercury' }],
    content: CONTENT_PACK,
    maxFloors: opts.maxFloors ?? 5,
  });
  const bossUid = 'foe_abyss_fume_f5';
  const escortUid = 'foe_abyss_escort_f5';
  const el = opts.phase === 1 ? ('fire' as const) : opts.phase === 2 ? ('water' as const) : ('wood' as const);
  const targetRow = opts.phase === 1 ? ('back' as const) : ('all' as const);
  const basePower = opts.phase === 1 ? 340 : opts.phase === 2 ? 480 : 440;
  const pierceShield = opts.phase === 3;
  const skillIds =
    opts.phase === 1
      ? ['corrode_haze', 'corrode_sulfur', 'corrode_seep']
      : opts.phase === 2
        ? ['corrode_spout', 'seal_frost_mark', 'corrode_miasma']
        : ['corrode_briar', 'corrode_gall', 'corrode_bloom'];
  const maxHp = opts.bossMaxHp ?? 200;
  const defaultHp = opts.phase === 1 ? 180 : opts.phase === 2 ? 110 : 50;
  const bossHp = opts.bossHp ?? defaultHp;
  const bossShield = opts.bossShield ?? (opts.phase === 1 ? 48 : opts.phase === 2 ? 42 : 88);
  const bossUnit: CreatureInstance = {
    uid: bossUid,
    speciesId: 'corrode_fume',
    element: el,
    clan: 'corrode',
    row: 'front',
    level: 5,
    hp: bossHp,
    maxHp,
    atk: opts.bossAtk ?? 19,
    def: opts.bossDef ?? (opts.phase === 1 ? 9 : opts.phase === 2 ? 27 : 61),
    spd: opts.bossSpd ?? (opts.phase === 1 ? 10 : opts.phase === 2 ? 12 : 14),
    shield: bossShield,
    weakness: 0,
    hostility: 44,
    charge: 1,
    maxCharge: 4,
    powerScaleBp: 6100,
    skillIds,
    statuses: [],
    affixes: [],
  };
  const escortUnit: CreatureInstance = {
    uid: escortUid,
    speciesId: 'corrode_abyss',
    element: 'water',
    clan: 'corrode',
    row: 'back',
    level: 5,
    hp: opts.escortHp ?? 60,
    maxHp: 60,
    atk: 14,
    def: 10,
    spd: 8,
    shield: 10,
    weakness: 0,
    hostility: 30,
    charge: 0,
    maxCharge: 4,
    powerScaleBp: 6100,
    skillIds: ['corrode_spout', 'corrode_miasma'],
    statuses: [],
    affixes: [],
  };
  const enemies = opts.withEscort === true ? [bossUnit, escortUnit] : [bossUnit];
  const charging = opts.charging !== false;
  const rem = opts.remainingTurns ?? 1;
  const defaultIntents = charging
    ? [
        {
          actorUid: bossUid,
          skillId: 'abyss_fume_cataclysm',
          targetSide: 'player' as const,
          targetRow,
          estimatedDamage: rem >= 2 ? 0 : opts.phase === 1 ? 42 : opts.phase === 2 ? 55 : 92,
        },
      ]
    : [
        {
          actorUid: bossUid,
          skillId: skillIds[0]!,
          targetSide: 'player' as const,
          targetRow: 'front' as const,
          estimatedDamage: 24,
        },
      ];

  return {
    ...base,
    floor: 5,
    maxFloors: opts.maxFloors ?? 5,
    phase: opts.runPhase ?? 'battle',
    party:
      opts.party !== undefined
        ? { ...base.party, activeIndex: 0, members: [...opts.party] }
        : base.party,
    battle: opts.noBattle
      ? null
      : {
          encounterId: 'enc_f5_boss_abyss_fume',
          isBoss: true,
          turn: 3,
          awaitingAction: 'player',
          enemies,
          enemyIntents: opts.customIntents ?? defaultIntents,
          enemyShieldBroken: bossShield === 0,
          brokenEnemyUids: bossShield === 0 ? [bossUid] : [],
          enemyAdvantageHits: 0,
          enemyEnrageStacks: 0,
          skillCooldowns: {},
          pactAttempts: 0,
          maxPactAttempts: 2,
          pactTargetUid: bossUid,
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 30,
            chanceBp: 1500,
            breakdown: { baseBp: 2200, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 700 },
            bondCondition: { kind: 'shield_broken' },
            conditionMet: opts.phase >= 3 && bossShield === 0,
          },
          bossState: {
            archetypeId: 'f5_abyss_fume',
            bossUid,
            phase: opts.phase,
            maxPhases: 3,
            phaseThresholdsBp: [7000, 4500],
            turnsSinceCharge: 0,
            summonCount: opts.phase >= 2 ? 1 : 0,
            charge: charging
              ? {
                  ultimateId: 'abyss_fume_cataclysm',
                  element: el,
                  targetRow,
                  basePower,
                  pierceShield,
                  remainingTurns: rem,
                  totalTurns: 2,
                  interruptKinds:
                    opts.phase === 1
                      ? ['clear_adds', 'counter_element']
                      : ['counter_element', 'shield_break'],
                  backlashDamageBp: opts.phase === 3 ? 600 : opts.phase === 2 ? 1400 : 800,
                  backlashWeakness: 2,
                  backlashVulnerable: 2,
                  applyCorrode: opts.phase === 3 ? 3 : 2,
                  ...(opts.phase === 2 ? { applyWeakness: 1 } : { applyVulnerable: 2 }),
                }
              : null,
          },
        },
    lastEvents: opts.lastEvents ?? [],
  };
}

describe('Boss #5 (f5_abyss_fume · 双瘴渊主 · 瘴蚀兽) Wave 2: Stage HUD, LiveAdapter, Coach, Scene & Capture', () => {
  it('registers f5_abyss_fume catalog metadata, <=32 char warningSummary, zero forbidden terms, and phased ultimate names', () => {
    const entry = BOSS_PRESENTATION_CATALOG.f5_abyss_fume;
    expect(entry.archetypeId).toBe('f5_abyss_fume');
    expect(entry.floor).toBe(5);
    expect(entry.bossName).toBe('瘴蚀兽');
    expect(entry.bossTitle).toBe('双瘴渊主 · 瘴蚀兽');
    expect(entry.entranceSubtitleTag).toBe('第 5 层 · 双瘴渊主');
    expect(entry.defeatTitle).toBe('终夜伏诛 · 破晓归亭');
    expect(entry.maxPhases).toBe(3);
    expect(entry.phaseThresholdsBp).toEqual([7000, 4500]);
    expect(entry.warningSummary.length).toBeLessThanOrEqual(32);

    const p1Meta = getBossPresentationMeta('f5_abyss_fume', 1, 'abyss_fume_cataclysm', 'fire');
    const p2Meta = getBossPresentationMeta('f5_abyss_fume', 2, 'abyss_fume_cataclysm', 'water');
    const p3Meta = getBossPresentationMeta('f5_abyss_fume', 3, 'abyss_fume_cataclysm', 'wood');
    expect(p1Meta).toMatchObject({ phase: 1, phaseTitle: '赤瘴狙渊', ultimateName: '双瘴狙渊', elementCounterLabel: '惧水' });
    expect(p2Meta).toMatchObject({ phase: 2, phaseTitle: '浊潮返噬', ultimateName: '冥渊覆潮', elementCounterLabel: '惧土' });
    expect(p3Meta).toMatchObject({ phase: 3, phaseTitle: '终夜归瘴', ultimateName: '破晓毒渊', elementCounterLabel: '惧金' });

    expect(resolveBossUltimateDisplayName('abyss_fume_cataclysm', 1)).toBe('双瘴狙渊');
    expect(resolveBossUltimateDisplayName('abyss_fume_cataclysm', 2)).toBe('冥渊覆潮');
    expect(resolveBossUltimateDisplayName('abyss_fume_cataclysm', 3)).toBe('破晓毒渊');

    for (const copy of [
      entry.bossName,
      entry.bossTitle,
      entry.warningSummary,
      entry.entranceSubtitleTag,
      entry.defeatTitle,
      p1Meta.phaseTitle,
      p2Meta.phaseTitle,
      p3Meta.phaseTitle,
      p1Meta.ultimateName,
      p2Meta.ultimateName,
      p3Meta.ultimateName,
    ]) {
      expect(findForbiddenTerm(copy), `Forbidden term in "${copy}"`).toBeNull();
    }

    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      for (const [w, h] of [[1280, 720], [1024, 640]] as const) {
        const rec = createMockCanvas();
        drawBossEntranceWarning(rec.ctx, 'f5_abyss_fume', 0.4, false, w, h, 1);
        expect(rec.texts.some((t) => t.text === '第 5 层 · 双瘴渊主')).toBe(true);
        expect(rec.texts.some((t) => t.text.includes(entry.warningSummary))).toBe(true);
        assertArtCompliance(rec);
      }
      expect(withAlphaSpy).not.toHaveBeenCalled();
    } finally {
      withAlphaSpy.mockRestore();
    }
  });

  it('renders exhaustive 1280x720 & 1024x640 HUD charge-strip matrix for P1/P2/P3 x rem {1,2} with 0 squash, 0 steady-state measureText, and 0 animated withAlpha', () => {
    const cases: ReadonlyArray<{
      readonly label: string;
      readonly phase: 1 | 2 | 3;
      readonly rem: 1 | 2;
      readonly hasLivingAdds: boolean;
      readonly element: 'fire' | 'water' | 'wood';
      readonly shield: number;
      readonly targetRow: 'back' | 'all';
      readonly pierceShield: boolean;
      readonly interruptKinds: readonly ('clear_adds' | 'counter_element' | 'shield_break' | 'min_weakness' | 'charge_lock')[];
      readonly expectedUlt: string;
      readonly expectedSeal: string;
      readonly expectedCounterTag: string;
    }> = [
      {
        label: 'P1 rem=1 adds=true',
        phase: 1, rem: 1, hasLivingAdds: true, element: 'fire', shield: 48,
        targetRow: 'back', pierceShield: false,
        interruptKinds: ['clear_adds', 'counter_element'],
        expectedUlt: '双瘴狙渊', expectedSeal: 'Ⅰ/Ⅲ', expectedCounterTag: '惧水',
      },
      {
        label: 'P1 rem=2 adds=true',
        phase: 1, rem: 2, hasLivingAdds: true, element: 'fire', shield: 48,
        targetRow: 'back', pierceShield: false,
        interruptKinds: ['clear_adds', 'counter_element'],
        expectedUlt: '双瘴狙渊', expectedSeal: 'Ⅰ/Ⅲ', expectedCounterTag: '惧水',
      },
      {
        label: 'P1 rem=1 adds=false',
        phase: 1, rem: 1, hasLivingAdds: false, element: 'fire', shield: 48,
        targetRow: 'back', pierceShield: false,
        interruptKinds: ['clear_adds', 'counter_element'],
        expectedUlt: '双瘴狙渊', expectedSeal: 'Ⅰ/Ⅲ', expectedCounterTag: '惧水',
      },
      {
        label: 'P2 rem=1',
        phase: 2, rem: 1, hasLivingAdds: true, element: 'water', shield: 92,
        targetRow: 'all', pierceShield: false,
        interruptKinds: ['counter_element', 'shield_break'],
        expectedUlt: '冥渊覆潮', expectedSeal: 'Ⅱ/Ⅲ', expectedCounterTag: '惧土',
      },
      {
        label: 'P2 rem=2',
        phase: 2, rem: 2, hasLivingAdds: true, element: 'water', shield: 92,
        targetRow: 'all', pierceShield: false,
        interruptKinds: ['counter_element', 'shield_break'],
        expectedUlt: '冥渊覆潮', expectedSeal: 'Ⅱ/Ⅲ', expectedCounterTag: '惧土',
      },
      {
        label: 'P3 rem=1',
        phase: 3, rem: 1, hasLivingAdds: false, element: 'wood', shield: 44,
        targetRow: 'all', pierceShield: true,
        interruptKinds: ['counter_element', 'shield_break'],
        expectedUlt: '破晓毒渊', expectedSeal: 'Ⅲ/Ⅲ', expectedCounterTag: '惧金',
      },
      {
        label: 'P3 rem=2',
        phase: 3, rem: 2, hasLivingAdds: false, element: 'wood', shield: 44,
        targetRow: 'all', pierceShield: true,
        interruptKinds: ['counter_element', 'shield_break'],
        expectedUlt: '破晓毒渊', expectedSeal: 'Ⅲ/Ⅲ', expectedCounterTag: '惧金',
      },
    ];

    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      for (const c of cases) {
        const meta = getBossPresentationMeta('f5_abyss_fume', c.phase, 'abyss_fume_cataclysm', c.element);
        const view: BossStageHudView = {
          archetypeId: 'f5_abyss_fume',
          bossName: meta.bossName,
          bossTitle: meta.bossTitle,
          clan: 'corrode',
          element: c.element,
          hp: c.phase === 1 ? 180 : c.phase === 2 ? 110 : 50,
          maxHp: 200,
          shield: c.shield,
          phase: c.phase,
          maxPhases: 3,
          phaseTitle: meta.phaseTitle,
          phaseThresholdsBp: [7000, 4500],
          weakness: 1,
          enrageStacks: 0,
          effectiveHostility: 44,
          isSelectedTarget: true,
          hasLivingAdds: c.hasLivingAdds,
          intentSummary: null,
          charge: {
            ultimateId: 'abyss_fume_cataclysm',
            ultimateName: meta.ultimateName,
            element: c.element,
            remainingTurns: c.rem,
            interruptLabel: formatInterruptInstruction(c.interruptKinds, c.element, 2, c.hasLivingAdds),
            targetSummary: formatChargeTargetSummary(c.targetRow),
            targetRow: c.targetRow,
            estimatedPower: c.phase === 1 ? 42 : c.phase === 2 ? 55 : 92,
            pierceShield: c.pierceShield,
          },
        };

        for (const vw of [1280, 1024] as const) {
          const rec = createMockCanvas();
          drawBossHudBar(rec.ctx, view, 0.35, false, vw);
          const warmCalls = rec.measureCalls;
          expect(warmCalls, `Expected cache-warming measureText on first frame (${c.label} @ ${vw})`).toBeGreaterThan(0);

          // Steady-state frame must incur ZERO measureText calls!
          rec.measureCalls = 0;
          drawBossHudBar(rec.ctx, view, 0.85, false, vw);
          expect(rec.measureCalls, `Steady-state measureText must be 0 (${c.label} @ ${vw})`).toBe(0);

          expect(rec.texts.some((t) => t.text === c.expectedSeal)).toBe(true);
          expect(rec.texts.some((t) => t.text === c.expectedCounterTag)).toBe(true);

          const head = rec.texts.find((t) => t.text.includes(c.expectedUlt));
          expect(head, `Missing charge headline (${c.label} @ ${vw})`).toBeDefined();
          expect(head!.maxWidth).toBeDefined();
          expect(
            rec.measureWidth(head!.text),
            `Charge headline squashed (${c.label} @ ${vw}): "${head!.text}"`,
          ).toBeLessThanOrEqual(head!.maxWidth!);
          if (c.rem === 1) {
            expect(head!.text).toContain('本回合释放');
          } else {
            expect(head!.text.includes('剩余 2 回合') || head!.text.includes('余2')).toBe(true);
          }

          const pill = rec.texts.find((t) =>
            c.phase === 1
              ? t.text.includes('水克') || t.text.includes('水行') || t.text.includes('清卫') || t.text.includes('清除护卫')
              : t.text.includes('破盾') || t.text.includes('土克') || t.text.includes('金克') || t.text.includes('土行') || t.text.includes('金行'),
          );
          expect(pill, `Missing interrupt pill (${c.label} @ ${vw})`).toBeDefined();
          expect(pill!.maxWidth).toBeDefined();
          expect(
            rec.measureWidth(pill!.text),
            `Interrupt pill squashed (${c.label} @ ${vw}): "${pill!.text}"`,
          ).toBeLessThanOrEqual(pill!.maxWidth!);
          if (!c.hasLivingAdds) {
            expect(pill!.text).not.toContain('清除护卫');
            expect(pill!.text).not.toContain('清卫');
          }

          if (c.phase === 1) {
            expect(rec.texts.some((t) => t.text === '后排狙击')).toBe(true);
            expect(rec.texts.some((t) => t.text === '后排')).toBe(false);
            expect(rec.texts.some((t) => t.text === '穿盾')).toBe(false);
          } else if (c.phase === 2) {
            expect(rec.texts.some((t) => t.text === '全阵')).toBe(true);
            expect(rec.texts.some((t) => t.text === '穿盾')).toBe(false);
            expect(rec.texts.some((t) => t.text === '后排狙击')).toBe(false);
          } else {
            expect(rec.texts.some((t) => t.text === '全阵')).toBe(true);
            expect(rec.texts.some((t) => t.text === '穿盾')).toBe(true);
            expect(rec.texts.some((t) => t.text === '后排狙击')).toBe(false);
          }

          assertArtCompliance(rec);
        }
      }
      expect(withAlphaSpy).not.toHaveBeenCalled();
    } finally {
      withAlphaSpy.mockRestore();
    }
  });

  it('plays fire->water & water->wood element-shift ceremonies, summon, back-snipe vs AoE unleash, and climax defeat across normal/reducedStimulus/reducedMotion', () => {
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      for (const mode of [
        { name: 'normal', reducedMotion: false, reducedStimulus: false },
        { name: 'reducedStimulus', reducedMotion: false, reducedStimulus: true },
        { name: 'reducedMotion', reducedMotion: true, reducedStimulus: false },
      ] as const) {
        // P1->P2: fire->water + 浊潮返噬 + 苔蚀兽 summon
        const dirP2 = new BossStageDirector({
          reducedMotion: mode.reducedMotion,
          reducedStimulus: mode.reducedStimulus,
        });
        dirP2.triggerPhaseChange({
          fromPhase: 1,
          toPhase: 2,
          phaseTitle: '浊潮返噬',
          detailTag: '护盾 +42 · 速度 +2',
          bossPos: BATTLE_STAGE_SLOTS.foeFront,
          seed: 101,
        });
        dirP2.triggerElementShift({
          fromElement: 'fire',
          toElement: 'water',
          bossPos: BATTLE_STAGE_SLOTS.foeFront,
          seed: 102,
        });
        dirP2.triggerSummonArrival({
          speciesName: '苔蚀兽',
          slotPos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        });
        dirP2.update(120);
        const recP2Early = createMockCanvas();
        dirP2.drawOverlay(recP2Early.ctx, 1280, 720);
        const shiftP2Early = recP2Early.texts.find((t) => t.text === '五行转相 · 火→水（改惧土）');
        expect(shiftP2Early, `Missing fire->water badge (${mode.name})`).toBeDefined();
        expect(recP2Early.texts.some((t) => t.text === 'Ⅱ · 浊潮返噬')).toBe(true);
        expect(recP2Early.texts.some((t) => t.text === '增援入阵 · 苔蚀兽')).toBe(true);
        if (mode.reducedMotion || mode.reducedStimulus) {
          expect(recP2Early.scales).toHaveLength(0);
        }
        assertArtCompliance(recP2Early);

        dirP2.update(240);
        const recP2Late = createMockCanvas();
        dirP2.drawOverlay(recP2Late.ctx, 1280, 720);
        const shiftP2Late = recP2Late.texts.find((t) => t.text === '五行转相 · 火→水（改惧土）');
        expect(shiftP2Late).toBeDefined();
        if (mode.reducedMotion || mode.reducedStimulus) {
          expect(shiftP2Early!.y).toBe(shiftP2Late!.y);
        }
        assertArtCompliance(recP2Late);

        // P2->P3: water->wood + 终夜归瘴
        const dirP3 = new BossStageDirector({
          reducedMotion: mode.reducedMotion,
          reducedStimulus: mode.reducedStimulus,
        });
        dirP3.triggerPhaseChange({
          fromPhase: 2,
          toPhase: 3,
          phaseTitle: '终夜归瘴',
          detailTag: '护盾 +44 · 速度 +2',
          bossPos: BATTLE_STAGE_SLOTS.foeFront,
          seed: 201,
        });
        dirP3.triggerElementShift({
          fromElement: 'water',
          toElement: 'wood',
          bossPos: BATTLE_STAGE_SLOTS.foeFront,
          seed: 202,
        });
        dirP3.update(140);
        const recP3 = createMockCanvas();
        dirP3.drawOverlay(recP3.ctx, 1024, 640);
        expect(recP3.texts.some((t) => t.text === '五行转相 · 水→木（改惧金）')).toBe(true);
        expect(recP3.texts.some((t) => t.text === 'Ⅲ · 终夜归瘴')).toBe(true);
        if (mode.reducedMotion) {
          expect(dirP3.getActiveShardCount()).toBe(0);
          expect(dirP3.getShakeOffset()).toEqual({ x: 0, y: 0 });
        } else if (mode.reducedStimulus) {
          const sk = dirP3.getShakeOffset();
          expect(Math.abs(sk.x)).toBeLessThanOrEqual(1);
          expect(Math.abs(sk.y)).toBeLessThanOrEqual(1);
        }
        assertArtCompliance(recP3);

        // Climax defeat banner (inferred from archetypeId === 'f5_abyss_fume')
        const dirDef = new BossStageDirector({
          reducedMotion: mode.reducedMotion,
          reducedStimulus: mode.reducedStimulus,
        });
        dirDef.triggerBossDefeated({
          archetypeId: 'f5_abyss_fume',
          outcome: 'slain',
          bossName: '双瘴渊主 · 瘴蚀兽',
          rewardSummary: '全队回血 +24',
        });
        dirDef.update(240);
        const recDef = createMockCanvas();
        dirDef.drawOverlay(recDef.ctx, 1280, 720);
        expect(recDef.texts.some((t) => t.text === '终夜伏诛 · 破晓归亭')).toBe(true);
        assertArtCompliance(recDef);
      }

      // P1 back-row snipe inferred targetRow when hits === 1 vs P3 all-row unleash
      const dirUlt = new BossStageDirector({ reducedMotion: false, reducedStimulus: true });
      dirUlt.triggerUltimateUnleashed({
        archetypeId: 'f5_abyss_fume',
        ultimateId: 'abyss_fume_cataclysm',
        ultimateName: '双瘴狙渊',
        element: 'fire',
        totalDamage: 38,
        targetsHit: 1,
      });
      dirUlt.update(100);
      const recBack = createMockCanvas();
      dirUlt.drawOverlay(recBack.ctx, 1280, 720);
      expect(recBack.arcs.some((a) => Math.abs(a.cx - BATTLE_STAGE_SLOTS.allyBackSlots[0].x) <= 2)).toBe(true);
      expect(recBack.texts.some((t) => t.text.includes('双瘴狙渊'))).toBe(true);
      assertArtCompliance(recBack);

      expect(withAlphaSpy).not.toHaveBeenCalled();
    } finally {
      withAlphaSpy.mockRestore();
    }
  });

  it('projects enemyIntents, bossStage, whispers, 3-phase pact lock, and ExploreScene ceremonies for f5_abyss_fume while keeping liveAdapter on ../sim/index boundary', () => {
    const adapterSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/liveAdapter.ts'), 'utf8');
    expect(adapterSrc).not.toMatch(/from\s+['"]\.\.\/sim\/(?:boss|battle)/);

    const docsSrc = fs.readFileSync(path.resolve(process.cwd(), 'docs/BOSSES.md'), 'utf8');
    expect(findForbiddenTerm(docsSrc)).toBeNull();
    expect(docsSrc).toContain('f5_abyss_fume');
    const sec6Idx = docsSrc.indexOf('## 6.');
    expect(sec6Idx).toBeGreaterThanOrEqual(0);
    const sec6Src = docsSrc.slice(sec6Idx);
    expect(sec6Src).toMatch(/seed=20001,\s*runs=20,\s*hash=[0-9a-f]{8}/);
    expect(sec6Src).toMatch(/--synergy hash=[0-9a-f]{8}/);

    // 1. Enemy intents across P1/P2/P3 charging (rem=2) & releasing (rem=1)
    const p1ChargingVm = projectRunStateToViewModel(makeAbyssFumeRun({ phase: 1, remainingTurns: 2, withEscort: true }), { content: CONTENT_PACK });
    expect(p1ChargingVm.battle?.enemyIntents?.[0]?.shortLabel).toBe('▲ 蓄力 · 双瘴狙渊');
    expect(p1ChargingVm.battle?.bossStage?.charge?.targetRow).toBe('back');
    expect(p1ChargingVm.battle?.bossStage?.charge?.pierceShield).toBe(false);

    const p1ReleaseVm = projectRunStateToViewModel(makeAbyssFumeRun({ phase: 1, remainingTurns: 1, withEscort: true }), { content: CONTENT_PACK });
    expect(p1ReleaseVm.battle?.enemyIntents?.[0]?.label).toContain('袭后排');
    expect(p1ReleaseVm.battle?.enemyIntents?.[0]?.label).not.toContain('穿盾');

    const p2ChargingVm = projectRunStateToViewModel(makeAbyssFumeRun({ phase: 2, remainingTurns: 2 }), { content: CONTENT_PACK });
    expect(p2ChargingVm.battle?.enemyIntents?.[0]?.shortLabel).toBe('▲ 蓄力 · 冥渊覆潮');

    const p2ReleaseVm = projectRunStateToViewModel(makeAbyssFumeRun({ phase: 2, remainingTurns: 1 }), { content: CONTENT_PACK });
    expect(p2ReleaseVm.battle?.enemyIntents?.[0]?.label).toContain('群攻');
    expect(p2ReleaseVm.battle?.enemyIntents?.[0]?.label).not.toContain('穿盾');

    const p3ChargingVm = projectRunStateToViewModel(makeAbyssFumeRun({ phase: 3, remainingTurns: 2 }), { content: CONTENT_PACK });
    expect(p3ChargingVm.battle?.enemyIntents?.[0]?.shortLabel).toBe('▲ 蓄力 · 破晓毒渊');
    expect(p3ChargingVm.battle?.bossStage?.charge?.pierceShield).toBe(true);

    const p3ReleaseVm = projectRunStateToViewModel(makeAbyssFumeRun({ phase: 3, remainingTurns: 1 }), { content: CONTENT_PACK });
    expect(p3ReleaseVm.battle?.enemyIntents?.[0]?.label).toContain('群攻穿盾');
    expect(p3ReleaseVm.battle?.enemyIntents?.[0]?.shortLabel).toContain('穿盾群攻');

    // 2. 3-phase pact lock HUD & coach (P1 1/3, P2 2/3 locked -> P3 unlocked)
    const p1LockedState = makeAbyssFumeRun({ phase: 1, bossShield: 0, charging: false });
    const p1LockedVm = projectRunStateToViewModel(p1LockedState, { content: CONTENT_PACK, selectedTargetIndex: 0 });
    expect(p1LockedVm.battle?.binding?.conditionMet).toBe(false);
    expect(p1LockedVm.battle?.binding?.bondConditionLabel).toContain('1/3 阶');

    const p2LockedState = makeAbyssFumeRun({ phase: 2, bossShield: 0, charging: false });
    const p2LockedVm = projectRunStateToViewModel(p2LockedState, { content: CONTENT_PACK, selectedTargetIndex: 0 });
    expect(p2LockedVm.battle?.binding?.conditionMet).toBe(false);
    expect(p2LockedVm.battle?.binding?.bondConditionLabel).toContain('2/3 阶');
    const p2LockHint = resolveBossBattleTacticalHint(p2LockedState, p2LockedVm, CONTENT_PACK);
    expect(p2LockHint?.text ?? '').toContain('2/3 阶');

    const p3UnlockedState = makeAbyssFumeRun({ phase: 3, bossShield: 0, charging: false });
    const p3UnlockedVm = projectRunStateToViewModel(p3UnlockedState, { content: CONTENT_PACK, selectedTargetIndex: 0 });
    expect(p3UnlockedVm.battle?.binding?.conditionMet).toBe(true);
    const p3UnlockHint = resolveBossBattleTacticalHint(p3UnlockedState, p3UnlockedVm, CONTENT_PACK);
    expect(p3UnlockHint?.stepTag).toBe('破盾契机');

    // 3. Whispers across all 3 phases + climax vs non-climax victory
    const bossUid = 'foe_abyss_fume_f5';
    const p1ToP2WhisperVm = projectRunStateToViewModel(
      makeAbyssFumeRun({
        phase: 2,
        lastEvents: [
          { type: 'boss_phase_changed', bossUid, archetypeId: 'f5_abyss_fume', fromPhase: 1, toPhase: 2, shieldGained: 32, spdDelta: 2 } satisfies BossSimEvent,
          { type: 'boss_element_shifted', bossUid, fromElement: 'fire', toElement: 'water', phase: 2 } satisfies BossSimEvent,
          { type: 'boss_summoned', bossUid, summonedUid: 'foe_moss_1', speciesId: 'corrode_moss', row: 'back', scaleBp: 5400 } satisfies BossSimEvent,
          { type: 'boss_charge_started', bossUid, ultimateId: 'abyss_fume_cataclysm', element: 'water', remainingTurns: 2, shieldGained: 72, interruptKinds: ['counter_element', 'shield_break', 'charge_lock'] } satisfies BossSimEvent,
        ],
      }),
      { content: CONTENT_PACK },
    );
    expect(p1ToP2WhisperVm.latestEventLine).toContain('双瘴渊主 · 瘴蚀兽转入二阶段「浊潮返噬」');
    expect(p1ToP2WhisperVm.latestEventLine).toContain('苔蚀兽');
    expect(p1ToP2WhisperVm.latestEventLine).toContain('五行转为水行（改惧土）');
    expect(p1ToP2WhisperVm.latestEventLine).toContain('冥渊覆潮');
    expect(findForbiddenTerm(p1ToP2WhisperVm.latestEventLine!)).toBeNull();

    const p2ToP3WhisperVm = projectRunStateToViewModel(
      makeAbyssFumeRun({
        phase: 3,
        lastEvents: [
          { type: 'boss_phase_changed', bossUid, archetypeId: 'f5_abyss_fume', fromPhase: 2, toPhase: 3, shieldGained: 34, spdDelta: 2 } satisfies BossSimEvent,
          { type: 'boss_element_shifted', bossUid, fromElement: 'water', toElement: 'wood', phase: 3 } satisfies BossSimEvent,
          { type: 'boss_charge_started', bossUid, ultimateId: 'abyss_fume_cataclysm', element: 'wood', remainingTurns: 2, shieldGained: 76, interruptKinds: ['counter_element', 'shield_break', 'charge_lock'] } satisfies BossSimEvent,
        ],
      }),
      { content: CONTENT_PACK },
    );
    expect(p2ToP3WhisperVm.latestEventLine).toContain('双瘴渊主 · 瘴蚀兽转入三阶段「终夜归瘴」');
    expect(p2ToP3WhisperVm.latestEventLine).toContain('五行转为木行（改惧金）');
    expect(p2ToP3WhisperVm.latestEventLine).toContain('破晓毒渊');

    const p1ChargeWhisperVm = projectRunStateToViewModel(
      makeAbyssFumeRun({
        phase: 1,
        withEscort: true,
        lastEvents: [
          { type: 'boss_charge_started', bossUid, ultimateId: 'abyss_fume_cataclysm', element: 'fire', remainingTurns: 2, shieldGained: 48, interruptKinds: ['clear_adds', 'counter_element', 'charge_lock'] } satisfies BossSimEvent,
        ],
      }),
      { content: CONTENT_PACK },
    );
    expect(p1ChargeWhisperVm.latestEventLine).toContain('双瘴狙渊');
    expect(p1ChargeWhisperVm.latestEventLine).toContain('后排狙击');
    expect(p1ChargeWhisperVm.latestEventLine).not.toContain('穿盾');

    const p3ChargeWhisperVm = projectRunStateToViewModel(
      makeAbyssFumeRun({
        phase: 3,
        lastEvents: [
          { type: 'boss_charge_started', bossUid, ultimateId: 'abyss_fume_cataclysm', element: 'wood', remainingTurns: 2, shieldGained: 76, interruptKinds: ['counter_element', 'shield_break', 'charge_lock'] } satisfies BossSimEvent,
        ],
      }),
      { content: CONTENT_PACK },
    );
    expect(p3ChargeWhisperVm.latestEventLine).toContain('破晓毒渊');
    expect(p3ChargeWhisperVm.latestEventLine).toContain('穿盾');
    expect(p3ChargeWhisperVm.latestEventLine).not.toContain('后排狙击');

    const p3WipeWhisperVm = projectRunStateToViewModel(
      makeAbyssFumeRun({
        phase: 3,
        runPhase: 'gameover',
        noBattle: true,
        lastEvents: [
          { type: 'boss_ultimate_unleashed', bossUid, ultimateId: 'abyss_fume_cataclysm', element: 'wood', totalDamage: 120, targetsHit: 3 } satisfies BossSimEvent,
        ],
      }),
      { content: CONTENT_PACK },
    );
    expect(p3WipeWhisperVm.latestEventLine).toContain('破晓毒渊');

    const f5DefeatWhisperVm = projectRunStateToViewModel(
      makeAbyssFumeRun({
        phase: 3,
        runPhase: 'victory',
        noBattle: true,
        lastEvents: [
          { type: 'boss_defeated', bossUid, archetypeId: 'f5_abyss_fume', floor: 5, finalPhase: 3, outcome: 'slain', partyHealAmount: 30, relicRewardGranted: false } satisfies BossSimEvent,
        ],
      }),
      { content: CONTENT_PACK },
    );
    expect(f5DefeatWhisperVm.latestEventLine).toContain('终夜伏诛 · 破晓归亭');
    expect(f5DefeatWhisperVm.latestEventLine).not.toContain('石阶解封');

    const f5NonClimaxDefeatVm = projectRunStateToViewModel(
      makeAbyssFumeRun({
        phase: 3,
        maxFloors: 6,
        runPhase: 'explore',
        noBattle: true,
        lastEvents: [
          { type: 'boss_defeated', bossUid, archetypeId: 'f5_abyss_fume', floor: 5, finalPhase: 3, outcome: 'slain', partyHealAmount: 30, relicRewardGranted: false } satisfies BossSimEvent,
        ],
      }),
      { content: CONTENT_PACK },
    );
    expect(f5NonClimaxDefeatVm.latestEventLine).toContain('石阶解封');
    expect(f5NonClimaxDefeatVm.latestEventLine).not.toContain('终夜伏诛 · 破晓归亭');

    // 4. ExploreScene.triggerFeedbackForStep wiring (P1 back-snipe, P3 wipe + pierce SFX, F5 defeat banner)
    interface SceneAccess {
      bossStageDirector: BossStageDirector;
      audio: { playElementalCombatSfx: (opts: Record<string, unknown>) => void };
      triggerFeedbackForStep(s: RunState, v: UiViewModel, p: BattleView | null, flush?: boolean): void;
      dispose(): void;
    }
    const scene = new ExploreScene() as unknown as SceneAccess;
    try {
      const ultSpy = vi.spyOn(scene.bossStageDirector, 'triggerUltimateUnleashed');
      const defeatSpy = vi.spyOn(scene.bossStageDirector, 'triggerBossDefeated');
      const sfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');

      const p1SnipeState = makeAbyssFumeRun({
        phase: 1,
        withEscort: true,
        lastEvents: [
          { type: 'boss_ultimate_unleashed', bossUid, ultimateId: 'abyss_fume_cataclysm', element: 'fire', totalDamage: 42, targetsHit: 1 } satisfies BossSimEvent,
        ],
      });
      scene.bossStageDirector.reset();
      scene.triggerFeedbackForStep(p1SnipeState, projectRunStateToViewModel(p1SnipeState, { content: CONTENT_PACK }), null, true);
      expect(ultSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          ultimateName: '双瘴狙渊',
          archetypeId: 'f5_abyss_fume',
          targetRow: 'back',
        }),
      );

      const p3WipeState = makeAbyssFumeRun({
        phase: 3,
        runPhase: 'gameover',
        noBattle: true,
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: bossUid,
            targetUid: p1SnipeState.party.members[0]!.uid,
            skillId: 'abyss_fume_cataclysm',
            damage: 120,
            blockedByShield: 0,
            relation: 'neutral',
            isCrit: false,
          },
          { type: 'boss_ultimate_unleashed', bossUid, ultimateId: 'abyss_fume_cataclysm', element: 'wood', totalDamage: 120, targetsHit: 3 } satisfies BossSimEvent,
        ],
      });
      scene.bossStageDirector.reset();
      scene.triggerFeedbackForStep(p3WipeState, p3WipeWhisperVm, p3ReleaseVm.battle, true);
      expect(ultSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          ultimateName: '破晓毒渊',
          archetypeId: 'f5_abyss_fume',
          targetRow: 'all',
        }),
      );
      expect(sfxSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          element: 'wood',
          tier: 'ultimate',
          isAoe: true,
        }),
      );

      const f5DefeatState = makeAbyssFumeRun({
        phase: 3,
        runPhase: 'victory',
        noBattle: true,
        lastEvents: [
          { type: 'boss_defeated', bossUid, archetypeId: 'f5_abyss_fume', floor: 5, finalPhase: 3, outcome: 'slain', partyHealAmount: 30, relicRewardGranted: false } satisfies BossSimEvent,
        ],
      });
      scene.bossStageDirector.reset();
      scene.triggerFeedbackForStep(f5DefeatState, f5DefeatWhisperVm, null, true);
      expect(defeatSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          isFinalBoss: true,
          bossName: '双瘴渊主 · 瘴蚀兽',
        }),
      );
      ultSpy.mockRestore();
      defeatSpy.mockRestore();
      sfxSpy.mockRestore();
    } finally {
      scene.dispose();
    }
  });

  it('guides P1 clear_adds/Water counter, P2 Earth counter, and P3 Metal counter + pierceShield warnings in tactical coach', () => {
    const base = makeAbyssFumeRun({ phase: 1 });
    const neutralActive: CreatureInstance = {
      ...base.party.members[0]!,
      uid: 'ally_neutral',
      speciesId: 'seal_stele',
      clan: 'seal',
      element: 'earth',
      row: 'front',
      hp: 110,
      maxHp: 110,
      shield: 20,
      skillIds: ['seal_etch', 'seal_bulwark'],
    };
    const waterBench: CreatureInstance = {
      ...base.party.members[0]!,
      uid: 'ally_water',
      speciesId: 'echo_well',
      clan: 'echo',
      element: 'water',
      row: 'back',
      hp: 96,
      maxHp: 106,
      charge: 1,
      skillIds: ['echo_ripple', 'echo_lullaby', 'uni_night_tide'],
    };
    const earthBench: CreatureInstance = {
      ...base.party.members[1]!,
      uid: 'ally_earth',
      speciesId: 'echo_chime',
      clan: 'echo',
      element: 'earth',
      row: 'back',
      hp: 96,
      maxHp: 96,
      charge: 1,
      skillIds: ['uni_stone_step', 'echo_toll', 'echo_shatter'],
    };
    const metalBench: CreatureInstance = {
      ...base.party.members[2]!,
      uid: 'ally_metal',
      speciesId: 'corrode_mercury',
      clan: 'corrode',
      element: 'metal',
      row: 'back',
      hp: 110,
      maxHp: 110,
      charge: 1,
      skillIds: ['corrode_amalgam', 'corrode_quell', 'corrode_miasma'],
    };

    // P1: living escort + non-Water active -> recommends clear_adds on 渊蚀兽!
    const p1ClearAddsState = makeAbyssFumeRun({
      phase: 1,
      remainingTurns: 2,
      withEscort: true,
      party: [neutralActive, earthBench, metalBench],
    });
    const p1ClearAddsHint = resolveBossBattleTacticalHint(
      p1ClearAddsState,
      projectRunStateToViewModel(p1ClearAddsState, { content: CONTENT_PACK, selectedTargetIndex: 0 }),
      CONTENT_PACK,
    );
    expect(p1ClearAddsHint?.stepTag).toBe('蓄力打断');
    expect(p1ClearAddsHint?.text).toContain('后排狙击绝技');
    expect(p1ClearAddsHint?.text).toContain('清除护卫「渊蚀兽」');
    expect(findForbiddenTerm(p1ClearAddsHint!.text)).toBeNull();

    // P1: zero adds + Water bench available (rem=2) -> recommends switching in Water ally!
    const p1WaterBenchState = makeAbyssFumeRun({
      phase: 1,
      remainingTurns: 2,
      withEscort: false,
      party: [{ ...neutralActive, skillIds: ['seal_bulwark'] }, waterBench, metalBench],
    });
    const p1WaterBenchHint = resolveBossBattleTacticalHint(
      p1WaterBenchState,
      projectRunStateToViewModel(p1WaterBenchState, { content: CONTENT_PACK }),
      CONTENT_PACK,
    );
    expect(p1WaterBenchHint?.stepTag).toBe('蓄力打断');
    expect(p1WaterBenchHint?.text).toContain('井鸣兽');
    expect(p1WaterBenchHint?.text).toContain('水行克制技');

    // P2 (Water): bench Earth counter (rem=2) -> recommends switching in 磬鸣兽 for 土行克制技!
    const p2EarthBenchState = makeAbyssFumeRun({
      phase: 2,
      remainingTurns: 2,
      party: [{ ...neutralActive, skillIds: ['seal_bulwark'] }, earthBench, metalBench],
    });
    const p2EarthBenchHint = resolveBossBattleTacticalHint(
      p2EarthBenchState,
      projectRunStateToViewModel(p2EarthBenchState, { content: CONTENT_PACK }),
      CONTENT_PACK,
    );
    expect(p2EarthBenchHint?.stepTag).toBe('蓄力打断');
    expect(p2EarthBenchHint?.text).toContain('磬鸣兽');
    expect(p2EarthBenchHint?.text).toContain('土行克制技');
    expect(p2EarthBenchHint?.text).not.toContain('穿盾');

    // P3 (Wood + pierceShield): bench Metal counter (rem=2) -> recommends switching in 汞蚀兽 with 穿盾 warning!
    const p3MetalBenchState = makeAbyssFumeRun({
      phase: 3,
      remainingTurns: 2,
      party: [{ ...neutralActive, skillIds: ['seal_bulwark'] }, waterBench, metalBench],
    });
    const p3MetalBenchHint = resolveBossBattleTacticalHint(
      p3MetalBenchState,
      projectRunStateToViewModel(p3MetalBenchState, { content: CONTENT_PACK }),
      CONTENT_PACK,
    );
    expect(p3MetalBenchHint?.stepTag).toBe('蓄力打断');
    expect(p3MetalBenchHint?.text).toContain('穿盾');
    expect(p3MetalBenchHint?.text).toContain('汞蚀兽');
    expect(p3MetalBenchHint?.text).toContain('金行克制技');

    // P3 fallback (rem=1, no counter/weakness/lock) -> warns 穿盾绝技 + 切忌叠盾硬扛 + 金行
    const p3FallbackState = makeAbyssFumeRun({
      phase: 3,
      remainingTurns: 1,
      party: [{ ...neutralActive, skillIds: ['seal_bulwark'] }],
    });
    const p3FallbackHint = resolveBossBattleTacticalHint(
      p3FallbackState,
      projectRunStateToViewModel(p3FallbackState, { content: CONTENT_PACK }),
      CONTENT_PACK,
    );
    expect(p3FallbackHint?.stepTag).toBe('蓄力打断');
    expect(p3FallbackHint?.text).toContain('穿盾绝技');
    expect(p3FallbackHint?.text).toContain('切忌叠盾硬扛');
    expect(p3FallbackHint?.text).toContain('金行');
    expect(findForbiddenTerm(p3FallbackHint!.text)).toBeNull();
  });

  it('maintains exact switchForecast parity against real step() for P1->P2 and P2->P3 carried-charge upgrades and phaseSkillIds swaps', () => {
    const base = makeAbyssFumeRun({ phase: 1 });
    const fastFront: CreatureInstance = {
      ...base.party.members[0]!,
      uid: 'ally_front_anchor',
      speciesId: 'seal_stele',
      clan: 'seal',
      element: 'earth',
      row: 'front',
      hp: 150,
      maxHp: 150,
      def: 15,
      spd: 20,
      shield: 0,
      skillIds: ['seal_etch', 'seal_bulwark'],
    };
    const onEnterBreaker: CreatureInstance = {
      ...base.party.members[1]!,
      uid: 'ally_on_enter_pivot',
      speciesId: 'echo_chime',
      clan: 'echo',
      element: 'metal',
      row: 'back',
      hp: 260,
      maxHp: 260,
      atk: 26,
      def: 12,
      spd: 14,
      shield: 90,
      skillIds: ['uni_stone_step', 'echo_toll', 'echo_shatter'],
    };

    // 1. P1->P2 carried charge upgrade: on_enter crosses 70% HP (140/200), shifting Fire back-row (480) -> Water all-row (480, non-pierce)!
    const p1CrossChargeState = makeAbyssFumeRun({
      phase: 1,
      bossHp: 142,
      bossMaxHp: 200,
      bossShield: 0,
      bossDef: 9,
      bossSpd: 10,
      remainingTurns: 1,
      charging: true,
      party: [fastFront, { ...onEnterBreaker, shield: 15 }],
    });
    const p1CrossVm = projectRunStateToViewModel(p1CrossChargeState, { content: CONTENT_PACK });
    const p1CrossForecast = p1CrossVm.party[1]?.switchForecast;
    expect(p1CrossForecast).toBeDefined();
    const p1CrossActual = step(p1CrossChargeState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(p1CrossActual.lastEvents.some((e) => e.type === 'boss_phase_changed' && e.toPhase === 2)).toBe(true);
    expect(p1CrossActual.lastEvents.some((e) => e.type === 'boss_element_shifted' && e.fromElement === 'fire' && e.toElement === 'water')).toBe(true);
    expect(p1CrossActual.lastEvents.some((e) => e.type === 'boss_ultimate_unleashed' && e.element === 'water' && e.targetRow === 'all')).toBe(true);
    const p1ActualLoss = 260 - p1CrossActual.party.members[1]!.hp;
    expect(p1CrossForecast!.estimatedNetDamage).toBe(p1ActualLoss);

    // 2. P2->P3 carried charge upgrade: on_enter crosses 35% HP (70/200), shifting Water non-pierce (480) -> Wood PIERCE (440) bypassing heavy shield!
    // Use fire-element on-enter unit (NOT Metal) so on_enter doesn't counter-interrupt P3 Wood charge!
    const p2ToP3FireOnEnter: CreatureInstance = {
      ...onEnterBreaker,
      speciesId: 'echo_torch',
      element: 'fire',
      shield: 120,
      hp: 250,
      maxHp: 250,
      skillIds: ['echo_spark_in', 'echo_shatter'],
    };
    const p2StayState = makeAbyssFumeRun({
      phase: 2,
      bossHp: 110,
      bossMaxHp: 200,
      bossShield: 0,
      bossDef: 10,
      bossSpd: 12,
      remainingTurns: 1,
      charging: true,
      party: [fastFront, p2ToP3FireOnEnter],
    });
    const p2CrossP3State = makeAbyssFumeRun({
      phase: 2,
      bossHp: 92,
      bossMaxHp: 200,
      bossShield: 0,
      bossDef: 10,
      bossSpd: 12,
      remainingTurns: 1,
      charging: true,
      party: [fastFront, p2ToP3FireOnEnter],
    });
    const p2StayVm = projectRunStateToViewModel(p2StayState, { content: CONTENT_PACK });
    const p2CrossVm = projectRunStateToViewModel(p2CrossP3State, { content: CONTENT_PACK });
    const p2CrossActual = step(p2CrossP3State, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(p2CrossActual.lastEvents.some((e) => e.type === 'boss_phase_changed' && e.toPhase === 3)).toBe(true);
    expect(p2CrossActual.lastEvents.some((e) => e.type === 'boss_element_shifted' && e.fromElement === 'water' && e.toElement === 'wood')).toBe(true);
    expect(p2CrossActual.lastEvents.some((e) => e.type === 'boss_ultimate_unleashed' && e.element === 'wood')).toBe(true);
    const p2CrossActualLoss = 250 - p2CrossActual.party.members[1]!.hp;
    // Shield (120) blocks P2 Water charge cleanly, while P3 Wood pierceShield bypasses shield!
    expect(p2StayVm.party[1]!.switchForecast!.estimatedNetDamage).toBeLessThan(p2CrossActualLoss);
    expect(p2CrossVm.party[1]!.switchForecast!.estimatedNetDamage).toBe(p2CrossActualLoss);

    // 3. Non-charging P1->P2 & P2->P3 phaseSkillIds swap parity against real step() with ZERO post-turn mutation!
    // P1->P2: advance 1 clean switch turn so combat.ts telegraphs an authentic P1 intent right above 70% HP (140/200),
    // then switch in echo_torch (on_enter: echo_spark_in) to cross into P2 and verify forecast === real step() damage!
    const p1PreSetup = makeAbyssFumeRun({
      phase: 1,
      bossHp: 142,
      bossMaxHp: 200,
      bossShield: 0,
      bossDef: 9,
      bossSpd: 10,
      charging: false,
      party: [
        { ...fastFront, uid: 'ally_p1_a', row: 'back', hp: 180, maxHp: 180, spd: 99, shield: 0, statuses: [] },
        { ...p2ToP3FireOnEnter, uid: 'ally_p1_b', row: 'back', hp: 180, maxHp: 180, atk: 26, def: 12, spd: 14, shield: 0, statuses: [] },
        { ...fastFront, uid: 'ally_p1_c', row: 'front', hp: 180, maxHp: 180, spd: 99, shield: 0, statuses: [] },
      ],
    });
    const p1SetupState: RunState = {
      ...p1PreSetup,
      party: { ...p1PreSetup.party, activeIndex: 2 },
      battle: {
        ...p1PreSetup.battle!,
        turn: 2,
        bossState: { ...p1PreSetup.battle!.bossState!, phase: 1, charge: null, turnsSinceCharge: 0 },
      },
    };
    const p1AuthenticTurn = step(p1SetupState, { type: 'switch_active', memberIndex: 0 }, CONTENT_PACK);
    expect(p1AuthenticTurn.battle!.bossState!.charge).toBeNull();
    expect(['corrode_haze', 'corrode_sulfur', 'corrode_seep']).toContain(
      p1AuthenticTurn.battle!.enemyIntents[0]!.skillId,
    );
    const p1BeforeHp = p1AuthenticTurn.party.members[1]!.hp;
    const p1Vm = projectRunStateToViewModel(p1AuthenticTurn, { content: CONTENT_PACK });
    const p1Actual = step(p1AuthenticTurn, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(p1Actual.battle!.bossState!.phase).toBe(2);
    expect(p1Actual.battle!.enemies[0]!.skillIds).toEqual([
      'corrode_spout',
      'seal_frost_mark',
      'corrode_miasma',
    ]);
    expect(p1Vm.party[1]!.switchForecast!.estimatedNetDamage).toBe(
      p1BeforeHp - p1Actual.party.members[1]!.hp,
    );

    // P2->P3: advance 1 clean switch turn so combat.ts telegraphs an authentic P2 skill right above 45% HP (90/200)
    // (with P2 chargeCadenceTurns=2, boss stays uncharged after 1 turn so it telegraphs a real P2 Water skill!),
    // then switch in echo_torch (on_enter: echo_spark_in) to cross into P3 and verify forecast === real step() damage!
    const p2PreSetup = makeAbyssFumeRun({
      phase: 2,
      bossHp: 92,
      bossMaxHp: 200,
      bossShield: 0,
      bossDef: 10,
      bossSpd: 12,
      charging: false,
      party: [
        { ...fastFront, uid: 'ally_p2_a', row: 'back', hp: 180, maxHp: 180, spd: 99, shield: 0, statuses: [] },
        { ...p2ToP3FireOnEnter, uid: 'ally_p2_b', row: 'back', hp: 250, maxHp: 250, atk: 26, def: 12, spd: 14, shield: 0, statuses: [] },
        { ...fastFront, uid: 'ally_p2_c', row: 'front', hp: 180, maxHp: 180, spd: 99, shield: 0, statuses: [] },
      ],
    });
    const p2SetupState: RunState = {
      ...p2PreSetup,
      party: { ...p2PreSetup.party, activeIndex: 2 },
      battle: {
        ...p2PreSetup.battle!,
        turn: 3,
        bossState: { ...p2PreSetup.battle!.bossState!, phase: 2, charge: null, turnsSinceCharge: 0 },
      },
    };
    const p2AuthenticTurn = step(p2SetupState, { type: 'switch_active', memberIndex: 0 }, CONTENT_PACK);
    // P2 chargeCadenceTurns = 2 leaves charge=null after 1 turn, telegraphing an authentic P2 Water phaseSkillId.
    expect(p2AuthenticTurn.battle!.bossState!.charge).toBeNull();
    expect(['corrode_spout', 'seal_frost_mark', 'corrode_miasma']).toContain(
      p2AuthenticTurn.battle!.enemyIntents[0]!.skillId,
    );
    const p2BeforeHp = p2AuthenticTurn.party.members[1]!.hp;
    const p2Vm = projectRunStateToViewModel(p2AuthenticTurn, { content: CONTENT_PACK });
    const p2Actual = step(p2AuthenticTurn, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(p2Actual.battle!.bossState!.phase).toBe(3);
    expect(p2Actual.battle!.enemies[0]!.skillIds).toEqual([
      'corrode_briar',
      'corrode_gall',
      'corrode_bloom',
    ]);
    // P3 chargeOnEnter=true opens the fresh Wood pierceShield charge at P3 entry EOT (remainingTurns=2).
    expect(p2Actual.battle!.bossState!.charge?.element).toBe('wood');
    expect(p2Actual.battle!.bossState!.charge?.remainingTurns).toBe(2);
    expect(p2Vm.party[1]!.switchForecast!.estimatedNetDamage).toBe(
      p2BeforeHp - p2Actual.party.members[1]!.hp,
    );
  });

  it('produces a deterministic Floor 5 f5_abyss_fume dry-run checkpoint with all 3-phase milestones and valid runSaveJson', () => {
    const cp = prepareFloor3BossCheckpoint(null, 'f5_abyss_fume');
    expect(cp.preBossState.floor).toBe(5);
    expect(cp.dryRunTurns).toBeGreaterThan(0);
    expect(cp.dryRunInterrupted).toBe(true);
    expect(cp.dryRunMilestones).toMatchObject({
      sawCharge: true,
      sawInterrupt: true,
      sawPhase2: true,
      sawPhase3: true,
      sawSummon: true,
      sawElementShift: true,
      sawDefeat: true,
    });

    const store = new Map<string, string>([[RUN_STORAGE_KEY, cp.runSaveJson]]);
    const mem: StorageLike = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => {
        store.set(k, v);
      },
      removeItem: (k) => {
        store.delete(k);
      },
    };
    const loaded = loadRunSave(mem);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(loaded.data.state.floor).toBe(5);
      expect(stateHash(loaded.data.state)).toBe(stateHash(cp.preBossState));
    }
  });
});
