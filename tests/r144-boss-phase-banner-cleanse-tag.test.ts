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
    Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { BossStageDirector, getBossPresentationMeta } from '../src/render/bossStage';
import { BATTLE_STAGE_SLOTS } from '../src/render/coords';
import {
  ExploreScene,
  doesBossPhaseTransitionCleanseMinor,
} from '../src/scenes/ExploreScene';
import {
  BOSS_ARCHETYPE_REGISTRY,
  getBossArchetypeSpec,
  type BossArchetypeSpec,
} from '../src/sim/boss/registry';
import {
  createRun,
  step,
  type BossArchetypeId,
  type BossBattleState,
  type ContentPack,
  type CreatureInstance,
  type RunState,
  type SimEvent,
  type SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';

interface TextDraw {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly font: string;
  readonly maxWidth?: number;
}

interface MockCanvas {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: TextDraw[];
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  measureWidth(text: string): number;
}

function createMockCanvas(): MockCanvas {
  const texts: TextDraw[] = [];
  const stack: Array<{ tx: number; ty: number; sx: number; sy: number; font: string }> = [];
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  let font = '14px sans-serif';
  let fillStyle = '#0E1422';
  let strokeStyle = '#0E1422';

  const measureWidth = (text: string): number => {
    let w = 0;
    for (let i = 0; i < text.length; i += 1) {
      w += text.charCodeAt(i) > 0x2e7f ? 14 : 8.5;
    }
    return Math.ceil(w);
  };

  const rec: MockCanvas = {
    ctx: null as unknown as CanvasRenderingContext2D,
    texts,
    minX: Infinity,
    maxX: -Infinity,
    minY: Infinity,
    maxY: -Infinity,
    measureWidth,
  };

  const pt = (x: number, y: number): void => {
    const gx = tx + x * sx;
    const gy = ty + y * sy;
    if (gx < rec.minX) rec.minX = gx;
    if (gx > rec.maxX) rec.maxX = gx;
    if (gy < rec.minY) rec.minY = gy;
    if (gy > rec.maxY) rec.maxY = gy;
  };
  const rect = (x: number, y: number, w: number, h: number): void => {
    pt(x, y);
    pt(x + w, y + h);
  };
  const noop = (): void => {};
  const grad = { addColorStop: noop };

  const raw = {
    get font() {
      return font;
    },
    set font(v: string) {
      font = v;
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
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = v;
    },
    save: () => {
      stack.push({ tx, ty, sx, sy, font });
    },
    restore: () => {
      const prev = stack.pop();
      if (prev) {
        tx = prev.tx;
        ty = prev.ty;
        sx = prev.sx;
        sy = prev.sy;
        font = prev.font;
      }
    },
    translate: (dx: number, dy: number) => {
      tx += dx * sx;
      ty += dy * sy;
    },
    scale: (nsx: number, nsy: number) => {
      sx *= nsx;
      sy *= nsy;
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
    moveTo: pt,
    lineTo: pt,
    bezierCurveTo: (_1: number, _2: number, _3: number, _4: number, x: number, y: number) =>
      pt(x, y),
    quadraticCurveTo: (_1: number, _2: number, x: number, y: number) => pt(x, y),
    arc: (cx: number, cy: number, r: number) => {
      pt(cx - r, cy - r);
      pt(cx + r, cy + r);
    },
    ellipse: (cx: number, cy: number, rx: number, ry: number) => {
      pt(cx - rx, cy - ry);
      pt(cx + rx, cy + ry);
    },
    rect,
    fillRect: rect,
    strokeRect: rect,
    measureText: (text: string) => ({ width: measureWidth(text) }),
    fillText: (text: string, x: number, y: number, maxWidth?: number) => {
      texts.push({
        text,
        x: tx + x * sx,
        y: ty + y * sy,
        font,
        ...(maxWidth !== undefined ? { maxWidth } : {}),
      });
    },
  };
  (rec as { ctx: CanvasRenderingContext2D }).ctx = raw as unknown as CanvasRenderingContext2D;
  return rec;
}

interface SceneTestAccess {
  bossStageDirector: BossStageDirector;
  currentVm: UiViewModel;
  pendingBossCeremonies: Array<{ readonly remainingSec: number }>;
  triggerFeedbackForStep(
    state: RunState,
    vm: UiViewModel,
    prevBattle: BattleView | null,
    flush?: boolean,
  ): void;
  update(time: number, dtMs: number): void;
  dispose(): void;
}

const SLANG_RE = new RegExp(
  '(?:' +
    ['普攻', '掉' + '血', '集火', '面板', '构筑', '破防', '大招', '真伤', '吃满', '遗物池'].join(
      '|',
    ) +
    ')',
);
const ENG_STAT_RE = new RegExp(
  '\\b(?:' +
    ['H' + 'P', 'A' + 'TK', 'D' + 'EF', 'S' + 'PD', 'R' + 'NG', 'D' + 'PS', 'E' + 'OT'].join('|') +
    ')\\b',
);

function assertCleanCopy(text: string): void {
  expect(text).not.toContain('NaN');
  expect(text).not.toContain('Infinity');
  expect(text).not.toContain('\u2605');
  expect(text).not.toMatch(SLANG_RE);
  expect(text).not.toMatch(ENG_STAT_RE);
  expect(findForbiddenTerm(text)).toBeNull();
}

function makeUnit(
  overrides: Partial<CreatureInstance> & Pick<CreatureInstance, 'uid' | 'speciesId'>,
): CreatureInstance {
  const species = CONTENT_PACK.species.find((s) => s.id === overrides.speciesId);
  return {
    uid: overrides.uid,
    speciesId: overrides.speciesId,
    element: overrides.element ?? species?.element ?? 'water',
    clan: overrides.clan ?? species?.clan ?? 'corrode',
    row: overrides.row ?? 'front',
    level: overrides.level ?? 1,
    hp: overrides.hp ?? 200,
    maxHp: overrides.maxHp ?? 200,
    shield: overrides.shield ?? 0,
    atk: overrides.atk ?? 20,
    def: overrides.def ?? 10,
    spd: overrides.spd ?? 28,
    charge: overrides.charge ?? 4,
    maxCharge: overrides.maxCharge ?? 4,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 20,
    skillIds: overrides.skillIds ?? species?.skillIds ?? ['basic_strike'],
    affixes: overrides.affixes ?? [],
    statuses: overrides.statuses ?? [],
  };
}

function makeBossState(overrides: Partial<BossBattleState> = {}): BossBattleState {
  return {
    archetypeId: overrides.archetypeId ?? 'f3_abyss',
    bossUid: overrides.bossUid ?? 'boss_r144',
    phase: overrides.phase ?? 2,
    maxPhases: overrides.maxPhases ?? 2,
    phaseThresholdsBp: overrides.phaseThresholdsBp ?? [5000],
    turnsSinceCharge: overrides.turnsSinceCharge ?? 0,
    summonCount: overrides.summonCount ?? 0,
    charge: overrides.charge ?? null,
  };
}

function makeBossRunState(opts: {
  readonly attacker?: CreatureInstance;
  readonly boss?: CreatureInstance;
  readonly bossState: BossBattleState;
  readonly floor?: number;
  readonly encounterId?: string;
  readonly lastEvents?: readonly SimEvent[];
}): RunState {
  const base = createRun(20261214, {
    starterParty: [{ speciesId: 'echo_eave' }],
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  const attacker = opts.attacker ?? makeUnit({ uid: 'ally_r144', speciesId: 'echo_eave' });
  const boss =
    opts.boss ?? makeUnit({ uid: opts.bossState.bossUid, speciesId: 'corrode_abyss', hp: 100 });
  return {
    ...base,
    floor: opts.floor ?? 3,
    phase: 'battle',
    relics: [],
    lastEvents: opts.lastEvents ?? [],
    party: {
      ...base.party,
      activeIndex: 0,
      members: [attacker],
    },
    battle: {
      encounterId: opts.encounterId ?? 'enc_f3_boss_abyss',
      isBoss: true,
      turn: 1,
      enemies: [boss],
      enemyIntents: [],
      enemyEnrageStacks: 0,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      skillCooldowns: {},
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactTargetUid: boss.uid,
      pactFactors: {
        weakness: 0,
        sameClanCount: 0,
        hostility: 20,
        chanceBp: 0,
        breakdown: {
          baseBp: 0,
          weaknessBp: 0,
          sameClanBp: 0,
          hostilityPenaltyBp: 0,
        },
        bondCondition: null,
        conditionMet: false,
      },
      awaitingAction: 'player',
      bossState: opts.bossState,
    },
  };
}

const PLAIN_WATER_STRIKE: SkillDef = {
  id: 'r144_plain_water_strike',
  name: '净潮直击',
  description: '测试用纯伤害水行招式',
  element: 'water',
  clan: 'corrode',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'damage',
  power: 45,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 45 }],
};

const TEST_PACK: ContentPack = {
  ...CONTENT_PACK,
  skills: [...CONTENT_PACK.skills, PLAIN_WATER_STRIKE],
};

describe('Wave R144: Boss phase-change on-canvas ceremony banner 净异留虚弱 clarity', () => {
  it('1. matches BOSS_ARCHETYPE_REGISTRY ground truth across all 5 archetypes & all 7 real phase transitions (and omits 净异留虚弱 when no cleanse transition exists)', () => {
    const allSpecs = Object.values(BOSS_ARCHETYPE_REGISTRY).filter(
      (s): s is BossArchetypeSpec => s !== undefined,
    );
    expect(allSpecs).toHaveLength(5);

    let totalRealTransitions = 0;
    const scene = new ExploreScene() as unknown as SceneTestAccess;
    try {
      const phaseSpy = vi.spyOn(scene.bossStageDirector, 'triggerPhaseChange');

      for (const spec of allSpecs) {
        for (const candidatePhase of [2, 3] as const) {
          const transition = spec.phaseTransitions.find((t) => t.phase === candidatePhase);
          const expectedCleanse = transition?.cleanseDebuffs === true;
          if (transition !== undefined) {
            totalRealTransitions += 1;
          }

          // Pure helper matches registry ground truth exactly
          expect(
            doesBossPhaseTransitionCleanseMinor(spec.archetypeId, candidatePhase),
            `${spec.archetypeId} P${candidatePhase} helper parity`,
          ).toBe(expectedCleanse);

          // Live ExploreScene -> BossStageDirector ceremony banner payload
          scene.bossStageDirector.reset();
          phaseSpy.mockClear();

          const shieldGained = transition?.shieldGain ?? 30;
          const spdDelta = transition?.spdDelta ?? 2;
          const bossUid = `boss_${spec.archetypeId}_p${candidatePhase}`;
          const bossState = makeBossState({
            archetypeId: spec.archetypeId,
            bossUid,
            phase: candidatePhase,
            maxPhases: spec.maxPhases,
            phaseThresholdsBp: spec.phaseThresholdsBp,
          });
          const run = makeBossRunState({
            bossState,
            floor: spec.floor,
            encounterId: spec.encounterIds[0] ?? 'enc_f3_boss_abyss',
            lastEvents: [
              {
                type: 'boss_phase_changed',
                bossUid,
                archetypeId: spec.archetypeId,
                fromPhase: candidatePhase === 3 ? 2 : 1,
                toPhase: candidatePhase,
                shieldGained,
                spdDelta,
              },
            ],
          });
          const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });

          scene.triggerFeedbackForStep(run, vm, vm.battle, true);
          expect(phaseSpy).toHaveBeenCalledTimes(1);
          const payload = phaseSpy.mock.calls[0]![0];
          assertCleanCopy(payload.phaseTitle);
          assertCleanCopy(payload.detailTag);

          if (expectedCleanse) {
            expect(
              payload.detailTag,
              `${spec.archetypeId} P${candidatePhase} should surface 净异留虚弱`,
            ).toBe(`护盾 +${shieldGained} · 速度 +${spdDelta} · 净异留虚弱`);

            // Verify on-canvas drawOverlay renders detailTag cleanly at 1280x720 and 1024x640 without truncation/overflow
            scene.bossStageDirector.update(200);
            for (const [w, h] of [
              [1280, 720],
              [1024, 640],
            ] as const) {
              const canvas = createMockCanvas();
              scene.bossStageDirector.drawOverlay(canvas.ctx, w, h);
              const detailDraw = canvas.texts.find((t) => t.text === payload.detailTag);
              expect(
                detailDraw,
                `${spec.archetypeId} P${candidatePhase} detailTag drawn at ${w}x${h}`,
              ).toBeDefined();
              expect(canvas.minX).toBeGreaterThanOrEqual(0);
              expect(canvas.maxX).toBeLessThanOrEqual(w);
              expect(canvas.minY).toBeGreaterThanOrEqual(0);
              expect(canvas.maxY).toBeLessThanOrEqual(h);
              if (detailDraw?.maxWidth !== undefined) {
                expect(
                  canvas.measureWidth(detailDraw.text),
                  `${spec.archetypeId} P${candidatePhase} detailTag fits maxWidth at ${w}x${h}`,
                ).toBeLessThanOrEqual(detailDraw.maxWidth);
              }
            }
          } else {
            expect(
              payload.detailTag,
              `${spec.archetypeId} P${candidatePhase} must NOT emit false 净异留虚弱`,
            ).toBe(`护盾 +${shieldGained} · 速度 +${spdDelta}`);
            expect(payload.detailTag).not.toContain('净异留虚弱');
          }
        }
      }

      // Also verify zero-shield / zero-spd cleanse transitions format cleanly without dangling separators
      for (const variant of [
        { shieldGained: 0, spdDelta: 0, expected: '净异留虚弱' },
        { shieldGained: 22, spdDelta: 0, expected: '护盾 +22 · 净异留虚弱' },
        { shieldGained: 0, spdDelta: 9, expected: '速度 +9 · 净异留虚弱' },
      ] as const) {
        scene.bossStageDirector.reset();
        phaseSpy.mockClear();
        const bossState = makeBossState({
          archetypeId: 'f3_kiln',
          bossUid: 'boss_kiln_variant',
          phase: 2,
        });
        const run = makeBossRunState({
          bossState,
          lastEvents: [
            {
              type: 'boss_phase_changed',
              bossUid: 'boss_kiln_variant',
              archetypeId: 'f3_kiln',
              fromPhase: 1,
              toPhase: 2,
              shieldGained: variant.shieldGained,
              spdDelta: variant.spdDelta,
            },
          ],
        });
        const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
        scene.triggerFeedbackForStep(run, vm, vm.battle, true);
        expect(phaseSpy).toHaveBeenCalledTimes(1);
        expect(phaseSpy.mock.calls[0]![0].detailTag).toBe(variant.expected);
        assertCleanCopy(phaseSpy.mock.calls[0]![0].detailTag);
      }

      expect(totalRealTransitions).toBe(7);
    } finally {
      scene.dispose();
    }
  });

  it('2. coalesced P1->P2->P3 transitions (f5_warden_brazier & f5_abyss_fume) deduplicate 净异留虚弱 cleanly and sum shield/spd without clipping', () => {
    const cases: ReadonlyArray<{
      readonly archetypeId: 'f5_warden_brazier' | 'f5_abyss_fume';
      readonly expectedMergedDetail: string;
    }> = [
      {
        archetypeId: 'f5_warden_brazier',
        expectedMergedDetail: '护盾 +76 · 速度 +9 · 净异留虚弱',
      },
      {
        archetypeId: 'f5_abyss_fume',
        expectedMergedDetail: '护盾 +64 · 速度 +4 · 净异留虚弱',
      },
    ];

    const scene = new ExploreScene() as unknown as SceneTestAccess;
    try {
      for (const c of cases) {
        const spec = getBossArchetypeSpec(c.archetypeId)!;
        const t2 = spec.phaseTransitions.find((t) => t.phase === 2)!;
        const t3 = spec.phaseTransitions.find((t) => t.phase === 3)!;
        expect(t2.cleanseDebuffs).toBe(true);
        expect(t3.cleanseDebuffs).toBe(true);

        // 2a. End-to-end ExploreScene same-step P1->P2 + P2->P3 coalescing
        scene.bossStageDirector.reset();
        const bossUid = `boss_coalesce_${c.archetypeId}`;
        const bossState = makeBossState({
          archetypeId: c.archetypeId,
          bossUid,
          phase: 3,
          maxPhases: 3,
          phaseThresholdsBp: spec.phaseThresholdsBp,
        });
        const run = makeBossRunState({
          bossState,
          floor: 5,
          encounterId: spec.encounterIds[0]!,
          lastEvents: [
            {
              type: 'boss_phase_changed',
              bossUid,
              archetypeId: c.archetypeId,
              fromPhase: 1,
              toPhase: 2,
              shieldGained: t2.shieldGain,
              spdDelta: t2.spdDelta,
            },
            {
              type: 'boss_phase_changed',
              bossUid,
              archetypeId: c.archetypeId,
              fromPhase: 2,
              toPhase: 3,
              shieldGained: t3.shieldGain,
              spdDelta: t3.spdDelta,
            },
          ],
        });
        const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
        scene.triggerFeedbackForStep(run, vm, vm.battle, true);
        scene.bossStageDirector.update(200);

        for (const [w, h] of [
          [1280, 720],
          [1024, 640],
        ] as const) {
          const canvas = createMockCanvas();
          scene.bossStageDirector.drawOverlay(canvas.ctx, w, h);
          const detailDraw = canvas.texts.find((t) => t.text.includes('护盾'));
          expect(detailDraw, `${c.archetypeId} coalesced detail drawn at ${w}x${h}`).toBeDefined();
          expect(detailDraw!.text).toBe(c.expectedMergedDetail);
          expect(detailDraw!.text.split('净异留虚弱').length - 1).toBe(1);
          expect(detailDraw!.text).not.toContain('净异留虚弱 · 净异留虚弱');
          assertCleanCopy(detailDraw!.text);
          expect(canvas.minX).toBeGreaterThanOrEqual(0);
          expect(canvas.maxX).toBeLessThanOrEqual(w);
          expect(canvas.minY).toBeGreaterThanOrEqual(0);
          expect(canvas.maxY).toBeLessThanOrEqual(h);
          if (detailDraw!.maxWidth !== undefined) {
            expect(canvas.measureWidth(detailDraw!.text)).toBeLessThanOrEqual(detailDraw!.maxWidth);
          }
        }

        // 2b. Direct BossStageDirector.triggerPhaseChange coalescing check
        const dir = new BossStageDirector({ reducedMotion: true });
        dir.beginStep();
        dir.triggerPhaseChange({
          fromPhase: 1,
          toPhase: 2,
          phaseTitle: getBossPresentationMeta(c.archetypeId, 2).phaseTitle,
          detailTag: `护盾 +${t2.shieldGain} · 速度 +${t2.spdDelta} · 净异留虚弱`,
          bossPos: BATTLE_STAGE_SLOTS.foeFront,
          viewportWidth: 1024,
          viewportHeight: 640,
          seed: 144,
        });
        dir.triggerPhaseChange({
          fromPhase: 2,
          toPhase: 3,
          phaseTitle: getBossPresentationMeta(c.archetypeId, 3).phaseTitle,
          detailTag: `护盾 +${t3.shieldGain} · 速度 +${t3.spdDelta} · 净异留虚弱`,
          bossPos: BATTLE_STAGE_SLOTS.foeFront,
          viewportWidth: 1024,
          viewportHeight: 640,
          seed: 145,
        });
        dir.update(200);
        const directCanvas = createMockCanvas();
        dir.drawOverlay(directCanvas.ctx, 1024, 640);
        const directDetail = directCanvas.texts.find((t) => t.text.includes('护盾'));
        expect(directDetail).toBeDefined();
        expect(directDetail!.text).toBe(c.expectedMergedDetail);
        expect(directDetail!.text.split('净异留虚弱').length - 1).toBe(1);
      }
    } finally {
      scene.dispose();
    }
  });

  it('3. real step() parity: f3_kiln P1->P2 cleanses corrode while keeping weakness and surfaces 净异留虚弱 on the ceremony banner', () => {
    const kiln = makeUnit({
      uid: 'boss_kiln_r144',
      speciesId: 'ember_kiln',
      element: 'earth',
      hp: 110,
      maxHp: 200,
      def: 10,
      shield: 0,
      spd: 6,
      weakness: 2,
      statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
    });
    const attacker = makeUnit({
      uid: 'ally_kiln_r144',
      speciesId: 'corrode_abyss',
      element: 'water',
      hp: 300,
      maxHp: 300,
      atk: 26,
      spd: 30,
      skillIds: [PLAIN_WATER_STRIKE.id],
    });
    const runBefore = makeBossRunState({
      attacker,
      boss: kiln,
      floor: 3,
      encounterId: 'enc_f3_boss_kiln',
      bossState: makeBossState({
        archetypeId: 'f3_kiln',
        bossUid: kiln.uid,
        phase: 1,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
      }),
    });

    const runAfter = step(runBefore, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, TEST_PACK);
    expect(runAfter.battle!.bossState!.phase).toBe(2);
    const kilnAfter = runAfter.battle!.enemies.find((e) => e.uid === kiln.uid)!;
    expect(kilnAfter.weakness).toBe(2);
    expect(kilnAfter.statuses.find((s) => s.id === 'corrode')?.stacks ?? 0).toBe(0);

    const prevVm = projectRunStateToViewModel(runBefore, { content: TEST_PACK });
    const nextVm = projectRunStateToViewModel(runAfter, { content: TEST_PACK });
    const logEv = nextVm.battle!.combatLogEvents!.find((e) => e.label.includes('进入二阶'));
    expect(logEv?.label).toContain('净异留虚弱');

    const scene = new ExploreScene() as unknown as SceneTestAccess;
    try {
      const phaseSpy = vi.spyOn(scene.bossStageDirector, 'triggerPhaseChange');
      scene.triggerFeedbackForStep(runAfter, nextVm, prevVm.battle, true);
      // Flush any beat-delayed phase ceremony cleanly
      for (let i = 1; i <= 20 && phaseSpy.mock.calls.length === 0; i += 1) {
        scene.update(1000 + i * 50, 50);
      }
      expect(phaseSpy).toHaveBeenCalledTimes(1);
      const payload = phaseSpy.mock.calls[0]![0];
      expect(payload.fromPhase).toBe(1);
      expect(payload.toPhase).toBe(2);
      expect(payload.detailTag).toBe('护盾 +22 · 速度 +9 · 净异留虚弱');
      assertCleanCopy(payload.detailTag);
    } finally {
      scene.dispose();
    }
  });

  it('4. hardens against hostile/malformed archetypeId & phase values and TOCTOU flipping/throwing getters without throwing or emitting false 净异留虚弱', () => {
    const nullProtoObj = Object.create(null) as unknown;
    const hostileArchetypes: readonly unknown[] = [
      '__proto__',
      'constructor',
      'toString',
      'valueOf',
      'hasOwnProperty',
      'unknown_boss',
      '',
      null,
      undefined,
      12345,
      true,
      nullProtoObj,
      {},
    ];

    for (const badArch of hostileArchetypes) {
      expect(() => doesBossPhaseTransitionCleanseMinor(badArch, 2)).not.toThrow();
      expect(doesBossPhaseTransitionCleanseMinor(badArch, 2)).toBe(false);
      expect(() => doesBossPhaseTransitionCleanseMinor(badArch, 3)).not.toThrow();
      expect(doesBossPhaseTransitionCleanseMinor(badArch, 3)).toBe(false);
    }

    const hostilePhases: readonly unknown[] = [
      1,
      0,
      -2,
      4,
      2.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      '2',
      '3',
      null,
      undefined,
      nullProtoObj,
    ];
    for (const badPhase of hostilePhases) {
      expect(() => doesBossPhaseTransitionCleanseMinor('f3_kiln', badPhase)).not.toThrow();
      expect(doesBossPhaseTransitionCleanseMinor('f3_kiln', badPhase)).toBe(false);
      expect(() => doesBossPhaseTransitionCleanseMinor('f5_abyss_fume', badPhase)).not.toThrow();
      expect(doesBossPhaseTransitionCleanseMinor('f5_abyss_fume', badPhase)).toBe(false);
    }

    const scene = new ExploreScene() as unknown as SceneTestAccess;
    try {
      const phaseSpy = vi.spyOn(scene.bossStageDirector, 'triggerPhaseChange');
      const baseBossState = makeBossState({ archetypeId: 'f3_abyss', bossUid: 'boss_hostile' });
      const baseRun = makeBossRunState({ bossState: baseBossState });
      const baseVm = projectRunStateToViewModel(baseRun, { content: CONTENT_PACK });

      // 4a. Hostile archetypeId values through ExploreScene.triggerFeedbackForStep
      for (const badArch of ['__proto__', 'toString', 'constructor', null, nullProtoObj]) {
        scene.bossStageDirector.reset();
        phaseSpy.mockClear();
        const hostileEv = {
          type: 'boss_phase_changed',
          bossUid: 'boss_hostile',
          archetypeId: badArch,
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 40,
          spdDelta: 2,
        } as unknown as SimEvent;
        expect(() =>
          scene.triggerFeedbackForStep(
            { ...baseRun, lastEvents: [hostileEv] },
            baseVm,
            baseVm.battle,
            true,
          ),
        ).not.toThrow();
        expect(phaseSpy).toHaveBeenCalledTimes(1);
        const detail = phaseSpy.mock.calls[0]![0].detailTag;
        expect(detail).toBe('护盾 +40 · 速度 +2');
        expect(detail).not.toContain('净异留虚弱');
        assertCleanCopy(detail);
      }

      // 4b. Hostile numeric fields (NaN, Infinity, -5, string) & hostile toPhase (NaN) -> zero throw, zero NaN, zero false 净异留虚弱
      scene.bossStageDirector.reset();
      phaseSpy.mockClear();
      const malformedEv = {
        type: 'boss_phase_changed',
        bossUid: 'boss_hostile',
        archetypeId: 'f3_kiln',
        fromPhase: 1,
        toPhase: Number.NaN,
        shieldGained: Number.NaN,
        spdDelta: Number.POSITIVE_INFINITY,
      } as unknown as SimEvent;
      expect(() =>
        scene.triggerFeedbackForStep(
          { ...baseRun, lastEvents: [malformedEv] },
          baseVm,
          baseVm.battle,
          true,
        ),
      ).not.toThrow();
      expect(phaseSpy).toHaveBeenCalledTimes(1);
      expect(phaseSpy.mock.calls[0]![0].detailTag).toBe('');
      assertCleanCopy(phaseSpy.mock.calls[0]![0].detailTag);

      // 4c. TOCTOU flipping getters: each property is snapshotted strictly once
      scene.bossStageDirector.reset();
      phaseSpy.mockClear();
      let archReads = 0;
      let fromPhaseReads = 0;
      let toPhaseReads = 0;
      let shieldReads = 0;
      let spdReads = 0;
      let uidReads = 0;
      const toctouEv = {
        type: 'boss_phase_changed',
        get bossUid() {
          uidReads += 1;
          if (uidReads === 1) return 'boss_hostile';
          throw new Error('TOCTOU bossUid read #2');
        },
        get archetypeId() {
          archReads += 1;
          if (archReads === 1) return 'f3_kiln';
          throw new Error('TOCTOU archetypeId read #2');
        },
        get fromPhase() {
          fromPhaseReads += 1;
          if (fromPhaseReads === 1) return 1;
          throw new Error('TOCTOU fromPhase read #2');
        },
        get toPhase() {
          toPhaseReads += 1;
          if (toPhaseReads === 1) return 2;
          throw new Error('TOCTOU toPhase read #2');
        },
        get shieldGained() {
          shieldReads += 1;
          if (shieldReads === 1) return 22;
          return Number.NaN;
        },
        get spdDelta() {
          spdReads += 1;
          if (spdReads === 1) return 9;
          throw new Error('TOCTOU spdDelta read #2');
        },
      } as unknown as SimEvent;

      expect(() =>
        scene.triggerFeedbackForStep(
          { ...baseRun, lastEvents: [toctouEv] },
          baseVm,
          baseVm.battle,
          true,
        ),
      ).not.toThrow();
      expect(archReads).toBe(1);
      expect(fromPhaseReads).toBe(1);
      expect(toPhaseReads).toBe(1);
      expect(shieldReads).toBe(1);
      expect(spdReads).toBe(1);
      expect(uidReads).toBe(1);
      expect(phaseSpy).toHaveBeenCalledTimes(1);
      expect(phaseSpy.mock.calls[0]![0].phaseTitle).toBe(
        getBossPresentationMeta('f3_kiln', 2).phaseTitle,
      );
      expect(phaseSpy.mock.calls[0]![0].detailTag).toBe('护盾 +22 · 速度 +9 · 净异留虚弱');
      assertCleanCopy(phaseSpy.mock.calls[0]![0].detailTag);

      // 4d. Always-throwing getters on read #1 never crash and never emit false 净异留虚弱
      scene.bossStageDirector.reset();
      phaseSpy.mockClear();
      const throwingEv = {
        type: 'boss_phase_changed',
        get bossUid() {
          throw new Error('boom uid');
        },
        get archetypeId() {
          throw new Error('boom arch');
        },
        get fromPhase() {
          throw new Error('boom from');
        },
        get toPhase() {
          throw new Error('boom to');
        },
        get shieldGained() {
          throw new Error('boom shield');
        },
        get spdDelta() {
          throw new Error('boom spd');
        },
      } as unknown as SimEvent;
      expect(() =>
        scene.triggerFeedbackForStep(
          { ...baseRun, lastEvents: [throwingEv] },
          baseVm,
          baseVm.battle,
          true,
        ),
      ).not.toThrow();
      expect(phaseSpy).toHaveBeenCalledTimes(1);
      expect(phaseSpy.mock.calls[0]![0].detailTag).toBe('');
      expect(phaseSpy.mock.calls[0]![0].detailTag).not.toContain('净异留虚弱');
      assertCleanCopy(phaseSpy.mock.calls[0]![0].detailTag);

      // 4e. Audit R2 [F1]: companion boss_element_shifted, ally shield gain, boss_charge_interrupted,
      // and boss_ultimate_unleashed all share getBossPhaseChangedSnapshot (strictly 1 read per getter, 0 throws)
      const makeToctouPhaseEv = () => {
        const counts = {
          archReads: 0,
          fromPhaseReads: 0,
          toPhaseReads: 0,
          shieldReads: 0,
          spdReads: 0,
          uidReads: 0,
        };
        const ev = {
          type: 'boss_phase_changed',
          get bossUid() {
            counts.uidReads += 1;
            if (counts.uidReads === 1) return 'boss_hostile';
            throw new Error('TOCTOU bossUid read #2');
          },
          get archetypeId() {
            counts.archReads += 1;
            if (counts.archReads === 1) return 'f3_kiln';
            throw new Error('TOCTOU archetypeId read #2');
          },
          get fromPhase() {
            counts.fromPhaseReads += 1;
            if (counts.fromPhaseReads === 1) return 1;
            throw new Error('TOCTOU fromPhase read #2');
          },
          get toPhase() {
            counts.toPhaseReads += 1;
            if (counts.toPhaseReads === 1) return 2;
            throw new Error('TOCTOU toPhase read #2');
          },
          get shieldGained() {
            counts.shieldReads += 1;
            if (counts.shieldReads === 1) return 22;
            throw new Error('TOCTOU shieldGained read #2');
          },
          get spdDelta() {
            counts.spdReads += 1;
            if (counts.spdReads === 1) return 9;
            throw new Error('TOCTOU spdDelta read #2');
          },
        } as unknown as SimEvent;
        return { ev, counts };
      };

      const companionShiftEv: SimEvent = {
        type: 'boss_element_shifted',
        bossUid: 'boss_hostile',
        fromElement: 'earth',
        toElement: 'fire',
        phase: 2,
      };
      const companionInterruptEv = {
        type: 'boss_charge_interrupted',
        bossUid: 'boss_hostile',
        ultimateId: 'kiln_inferno',
        reason: 'shield_broken',
        selfDamage: 24,
        vulnerableApplied: 2,
      } as unknown as SimEvent;
      const companionUltEv = {
        type: 'boss_ultimate_unleashed',
        bossUid: 'boss_hostile',
        ultimateId: 'kiln_inferno',
        element: 'fire',
        totalDamage: 30,
        targetsHit: 1,
      } as unknown as SimEvent;

      // 4e-1: [toctouEv, boss_element_shifted] & [throwingEv, boss_element_shifted]
      {
        scene.bossStageDirector.reset();
        phaseSpy.mockClear();
        const { ev, counts } = makeToctouPhaseEv();
        expect(() =>
          scene.triggerFeedbackForStep(
            { ...baseRun, lastEvents: [ev, companionShiftEv] },
            baseVm,
            baseVm.battle,
            true,
          ),
        ).not.toThrow();
        expect(counts).toEqual({
          archReads: 1,
          fromPhaseReads: 1,
          toPhaseReads: 1,
          shieldReads: 1,
          spdReads: 1,
          uidReads: 1,
        });
        expect(() =>
          scene.triggerFeedbackForStep(
            { ...baseRun, lastEvents: [throwingEv, companionShiftEv] },
            baseVm,
            baseVm.battle,
            true,
          ),
        ).not.toThrow();
      }

      // 4e-2: Same-turn ally shield gain + boss shield gain with [toctouEv] and [throwingEv]
      {
        scene.bossStageDirector.reset();
        const prevBattleWithZeroShield = {
          ...baseVm.battle!,
          allies: baseVm.battle!.allies.map((u, idx) => (idx === 0 ? { ...u, shield: 0 } : u)),
          foes: baseVm.battle!.foes.map((u, idx) =>
            idx === 0 ? { ...u, instanceId: 'boss_hostile', shield: 0 } : u,
          ),
        };
        const nextBattleWithShieldGain = {
          ...baseVm.battle!,
          allies: baseVm.battle!.allies.map((u, idx) => (idx === 0 ? { ...u, shield: 10 } : u)),
          foes: baseVm.battle!.foes.map((u, idx) =>
            idx === 0 ? { ...u, instanceId: 'boss_hostile', shield: 22 } : u,
          ),
        };
        const nextVmWithShield = { ...baseVm, battle: nextBattleWithShieldGain };
        const { ev, counts } = makeToctouPhaseEv();
        expect(() =>
          scene.triggerFeedbackForStep(
            { ...baseRun, lastEvents: [ev] },
            nextVmWithShield,
            prevBattleWithZeroShield,
            true,
          ),
        ).not.toThrow();
        expect(counts.uidReads).toBe(1);
        expect(counts.shieldReads).toBe(1);
        expect(() =>
          scene.triggerFeedbackForStep(
            { ...baseRun, lastEvents: [throwingEv] },
            nextVmWithShield,
            prevBattleWithZeroShield,
            true,
          ),
        ).not.toThrow();
      }

      // 4e-3: [toctouEv, boss_charge_interrupted] (phase omitted, state.battle: null)
      {
        scene.bossStageDirector.reset();
        const { ev, counts } = makeToctouPhaseEv();
        expect(() =>
          scene.triggerFeedbackForStep(
            { ...baseRun, battle: null, lastEvents: [ev, companionInterruptEv] },
            baseVm,
            baseVm.battle,
            true,
          ),
        ).not.toThrow();
        expect(counts).toEqual({
          archReads: 1,
          fromPhaseReads: 1,
          toPhaseReads: 1,
          shieldReads: 1,
          spdReads: 1,
          uidReads: 1,
        });
        expect(() =>
          scene.triggerFeedbackForStep(
            { ...baseRun, battle: null, lastEvents: [throwingEv, companionInterruptEv] },
            baseVm,
            baseVm.battle,
            true,
          ),
        ).not.toThrow();
      }

      // 4e-4: [toctouEv, boss_ultimate_unleashed] (phase & targetRow omitted, state.battle: null)
      {
        scene.bossStageDirector.reset();
        const { ev, counts } = makeToctouPhaseEv();
        expect(() =>
          scene.triggerFeedbackForStep(
            { ...baseRun, battle: null, lastEvents: [ev, companionUltEv] },
            baseVm,
            baseVm.battle,
            true,
          ),
        ).not.toThrow();
        expect(counts).toEqual({
          archReads: 1,
          fromPhaseReads: 1,
          toPhaseReads: 1,
          shieldReads: 1,
          spdReads: 1,
          uidReads: 1,
        });
        expect(() =>
          scene.triggerFeedbackForStep(
            { ...baseRun, battle: null, lastEvents: [throwingEv, companionUltEv] },
            baseVm,
            baseVm.battle,
            true,
          ),
        ).not.toThrow();
      }

      // 4e-5: detonate & advantage-vulnerable highlight scans on [toctouEv, attack_resolved] and [throwingEv, attack_resolved]
      {
        scene.bossStageDirector.reset();
        const foeUid = baseVm.battle!.foes[0]!.instanceId;
        const allyUid = baseVm.battle!.allies[0]!.instanceId;
        const detAttackEv: SimEvent = {
          type: 'attack_resolved',
          actorUid: allyUid,
          targetUid: foeUid,
          skillId: 'corrode_quell',
          damage: 25,
          relation: 'advantage',
          isCrit: false,
          blockedByShield: 0,
        };
        const vmWithHit = {
          ...baseVm,
          battle: {
            ...baseVm.battle!,
            recentEvents: [
              {
                id: `sim_${baseRun.tick}_1`,
                kind: 'hit' as const,
                sourceId: allyUid,
                targetId: foeUid,
                value: 25,
                effectiveness: 'advantage' as const,
                label: '25',
              },
            ],
          },
        };
        const { ev, counts } = makeToctouPhaseEv();
        expect(() =>
          scene.triggerFeedbackForStep(
            { ...baseRun, lastEvents: [ev, detAttackEv] },
            vmWithHit,
            baseVm.battle,
            true,
          ),
        ).not.toThrow();
        expect(counts).toEqual({
          archReads: 1,
          fromPhaseReads: 1,
          toPhaseReads: 1,
          shieldReads: 1,
          spdReads: 1,
          uidReads: 1,
        });
        expect(() =>
          scene.triggerFeedbackForStep(
            { ...baseRun, lastEvents: [throwingEv, detAttackEv] },
            vmWithHit,
            baseVm.battle,
            true,
          ),
        ).not.toThrow();
      }
    } finally {
      scene.dispose();
    }
  });

  it('5. copy hygiene & static redlines in ExploreScene.ts (zero deep sim imports, zero any/@ts-ignore/Math.random, preserved structural invariants)', () => {
    assertCleanCopy('净异留虚弱');
    assertCleanCopy('护盾 +84 · 速度 +1 · 净异留虚弱');
    assertCleanCopy('护盾 +76 · 速度 +9 · 净异留虚弱');

    const explorePath = path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts');
    const exploreSrc = fs.readFileSync(explorePath, 'utf8');

    // No deep ../sim/* imports
    expect(exploreSrc).not.toMatch(/from\s+['"]\.\.\/sim\/(?!index['"])[^'"]+['"]/);
    // No @ts-ignore, no Math.random, no Western star glyph, no banned slang
    expect(exploreSrc).not.toContain('@ts-ignore');
    expect(exploreSrc).not.toContain('Math.random');
    expect(exploreSrc).not.toContain('\u2605');
    expect(exploreSrc).not.toContain('掉' + '血');
    expect(exploreSrc).not.toMatch(/\bpoke/i);
    expect(exploreSrc).not.toMatch(/:\s*any\b|\bas\s+any\b/);
    expect(findForbiddenTerm(exploreSrc)).toBeNull();

    // Structural guardrails: boundOutroUnitIds.clear() within +500 chars of private dispatch(
    const dispatchIdx = exploreSrc.indexOf('private dispatch(');
    expect(dispatchIdx).toBeGreaterThan(-1);
    const afterDispatch = exploreSrc.slice(dispatchIdx, dispatchIdx + 500);
    expect(afterDispatch).toContain('this.boundOutroUnitIds.clear();');

    // Structural guardrail: settlementOverlay?.isOpen() inside onUseSkill untouched
    const onUseSkillIdx = exploreSrc.indexOf('onUseSkill: (skillIndex: number) => {');
    expect(onUseSkillIdx).toBeGreaterThan(-1);
    const onUseSkillBody = exploreSrc.slice(onUseSkillIdx, onUseSkillIdx + 400);
    expect(onUseSkillBody).toContain('this.settlementOverlay?.isOpen()');
  });
});
