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
import type { BossStageDirector } from '../src/render/bossStage';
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
    moveTo: pt,
    lineTo: pt,
    arc: (x: number, y: number, r: number) => rect(x - r, y - r, r * 2, r * 2),
    ellipse: (x: number, y: number, rx: number, ry: number) =>
      rect(x - rx, y - ry, rx * 2, ry * 2),
    rect,
    fillRect: rect,
    strokeRect: rect,
    clearRect: noop,
    drawImage: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    measureText: (text: string) => ({ width: measureWidth(text) }),
    fillText: (text: string, x: number, y: number, maxWidth?: number) => {
      texts.push({ text, x, y, font, maxWidth });
      const w = Math.min(measureWidth(text), maxWidth ?? Infinity);
      const left = raw.textAlign === 'center' ? x - w * 0.5 : raw.textAlign === 'right' ? x - w : x;
      rect(left, y - 8, w, 16);
    },
    strokeText: noop,
  };
  (rec as { ctx: CanvasRenderingContext2D }).ctx = raw as unknown as CanvasRenderingContext2D;
  return rec;
}

const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD|RNG|DPS|EOT)\b/;

function measureCjkEm(text: string): number {
  let em = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x7f || ch === '·') {
      em += 0.55;
    } else {
      em += 1.0;
    }
  }
  return Math.round(em * 100) / 100;
}

function assertCleanCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label} forbidden term in "${text}"`).toBeNull();
  expect(text, `${label} English stat token in "${text}"`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label} western star in "${text}"`).not.toContain('\u2605');
  expect(text, `${label} banned slang in "${text}"`).not.toContain('掉' + '血');
  expect(text, `${label} NaN/undefined leak in "${text}"`).not.toMatch(/\b(?:NaN|undefined|Infinity)\b/);
}

interface SceneTestAccess {
  bossStageDirector: BossStageDirector;
  triggerFeedbackForStep(
    state: RunState,
    vm: UiViewModel,
    prevBattle: BattleView | null,
    flush?: boolean,
  ): void;
  update(t: number, dt: number): void;
  dispose(): void;
}

const PLAIN_WATER_STRIKE: SkillDef = {
  id: 'r149_plain_water_strike',
  name: '水击测试',
  description: '纯粹水行打击测试。',
  element: 'water',
  clan: 'corrode',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'damage',
  power: 45,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 45 }],
};

const PLAIN_METAL_STRIKE: SkillDef = {
  id: 'r149_plain_metal_strike',
  name: '金击测试',
  description: '纯粹金行打击测试。',
  element: 'metal',
  clan: 'seal',
  trigger: 'active',
  target: 'enemy_active',
  effect: 'damage',
  power: 45,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 45 }],
};

const TEST_PACK: ContentPack = {
  ...CONTENT_PACK,
  skills: [...CONTENT_PACK.skills, PLAIN_WATER_STRIKE, PLAIN_METAL_STRIKE],
};

function makeUnit(overrides: Partial<CreatureInstance> & { readonly uid: string }): CreatureInstance {
  const speciesId = overrides.speciesId ?? 'corrode_fume';
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId) ?? CONTENT_PACK.species[0]!;
  return {
    uid: overrides.uid,
    speciesId: sp.id,
    element: overrides.element ?? sp.element,
    clan: overrides.clan ?? sp.clan,
    row: overrides.row ?? 'front',
    level: overrides.level ?? 1,
    hp: overrides.hp ?? 140,
    maxHp: overrides.maxHp ?? 140,
    shield: overrides.shield ?? 0,
    atk: overrides.atk ?? 20,
    def: overrides.def ?? 10,
    spd: overrides.spd ?? 10,
    charge: overrides.charge ?? 4,
    maxCharge: overrides.maxCharge ?? 4,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 50,
    skillIds: overrides.skillIds ?? [...sp.skillIds],
    affixes: overrides.affixes ?? [],
    statuses: overrides.statuses ?? [],
  };
}

function makeBossState(
  overrides: Partial<BossBattleState> & { readonly bossUid: string },
): BossBattleState {
  return {
    archetypeId: overrides.archetypeId ?? 'f3_fume',
    bossUid: overrides.bossUid,
    phase: overrides.phase ?? 1,
    maxPhases: overrides.maxPhases ?? 2,
    phaseThresholdsBp: overrides.phaseThresholdsBp ?? [5000],
    turnsSinceCharge: overrides.turnsSinceCharge ?? 0,
    summonCount: overrides.summonCount ?? 0,
    charge: overrides.charge ?? null,
    ...(overrides.bossPacted !== undefined ? { bossPacted: overrides.bossPacted } : {}),
  };
}

function makeBossRunState(opts: {
  readonly attacker?: CreatureInstance;
  readonly boss?: CreatureInstance;
  readonly bossState: BossBattleState;
  readonly lastEvents?: readonly SimEvent[];
  readonly floor?: number;
  readonly tick?: number;
  readonly encounterId?: string;
}): RunState {
  const base = createRun(14901, {
    starterParty: [{ speciesId: 'corrode_abyss' }],
    content: TEST_PACK,
    maxFloors: 5,
  });
  const attacker =
    opts.attacker ??
    makeUnit({
      uid: base.party.members[0]!.uid,
      speciesId: 'corrode_abyss',
      element: 'water',
      hp: 300,
      maxHp: 300,
      atk: 26,
      spd: 30,
      skillIds: [PLAIN_WATER_STRIKE.id],
    });
  const boss =
    opts.boss ??
    makeUnit({
      uid: opts.bossState.bossUid,
      speciesId: 'corrode_fume',
      element: 'fire',
      hp: 108,
      maxHp: 200,
      def: 10,
      spd: 6,
    });
  return {
    ...base,
    phase: 'battle',
    floor: opts.floor ?? 3,
    tick: opts.tick ?? 197,
    party: {
      ...base.party,
      activeIndex: 0,
      members: [attacker],
    },
    battle: {
      encounterId: opts.encounterId ?? 'enc_f3_boss_fume',
      isBoss: true,
      turn: 3,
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
    lastEvents: opts.lastEvents ?? [],
  };
}

function flushBossPhaseBanner(
  scene: SceneTestAccess,
  phaseSpy: ReturnType<typeof vi.spyOn>,
): void {
  for (let i = 1; i <= 25 && phaseSpy.mock.calls.length === 0; i += 1) {
    scene.update(1000 + i * 50, 50);
  }
}

describe('Wave R149 [R149-Play-2][P2]: Boss phase-transition 净异留虚弱 three-channel parity', () => {
  it('1. real step() parity on f3_fume (P1->P2): all 3 channels unify on 净异留虚弱 (exact #197 ticket scenario)', () => {
    const fume = makeUnit({
      uid: 'boss_fume_r149',
      speciesId: 'corrode_fume',
      element: 'fire',
      hp: 108,
      maxHp: 200,
      def: 10,
      shield: 0,
      spd: 6,
      weakness: 2,
      statuses: [
        { id: 'corrode', stacks: 2, duration: 3 },
        { id: 'vulnerable', stacks: 2, duration: 3 },
      ],
    });
    const attacker = makeUnit({
      uid: 'ally_fume_r149',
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
      boss: fume,
      floor: 3,
      tick: 196,
      encounterId: 'enc_f3_boss_fume',
      bossState: makeBossState({
        archetypeId: 'f3_fume',
        bossUid: fume.uid,
        phase: 1,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
      }),
    });

    const runAfter = step(runBefore, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, TEST_PACK);
    expect(runAfter.battle!.bossState!.phase).toBe(2);
    const fumeAfter = runAfter.battle!.enemies.find((e) => e.uid === fume.uid)!;
    // Ground-truth sim behavior: cleanses corrode & vulnerable while preserving weakness
    expect(fumeAfter.weakness).toBe(2);
    expect(fumeAfter.statuses.find((s) => s.id === 'corrode')?.stacks ?? 0).toBe(0);
    expect(fumeAfter.statuses.find((s) => s.id === 'vulnerable')?.stacks ?? 0).toBe(0);
    expect(runAfter.lastEvents.some((e) => e.type === 'boss_phase_changed' && e.toPhase === 2)).toBe(true);
    expect(runAfter.lastEvents.some((e) => e.type === 'boss_summoned')).toBe(true);

    const prevVm = projectRunStateToViewModel(runBefore, { content: TEST_PACK });
    const nextVm = projectRunStateToViewModel(runAfter, { content: TEST_PACK });

    // Channel 3: Top whisper (exact #197 ticket format, now including 净异留虚弱!)
    const whisper = nextVm.latestEventLine ?? '';
    expect(whisper).toContain('赤瘴荆坛转入二阶段「焦瘴合围」（护盾 +58 · 速度 +1 · 净异留虚弱）并召唤「苔蚀兽」入阵！');
    expect(whisper).not.toContain('净异留弱');
    expect(measureCjkEm(whisper)).toBeLessThanOrEqual(55);
    assertCleanCopy(whisper, 'f3_fume P1->P2 whisper');

    // Channel 2: [H] Battle log
    const logEv = nextVm.battle!.combatLogEvents!.find((e) => e.label.includes('进入二阶'));
    expect(logEv).toBeDefined();
    expect(logEv!.label).toBe('进入二阶（转阶 · 护盾 +58 · 速度 +1 · 净异留虚弱）');
    expect(logEv!.label).not.toContain('净异留弱');
    assertCleanCopy(logEv!.label, 'f3_fume P1->P2 battle log');

    // Channel 1: On-canvas ceremony banner
    const scene = new ExploreScene() as unknown as SceneTestAccess;
    try {
      const phaseSpy = vi.spyOn(scene.bossStageDirector, 'triggerPhaseChange');
      scene.triggerFeedbackForStep(runAfter, nextVm, prevVm.battle, true);
      flushBossPhaseBanner(scene, phaseSpy);
      expect(phaseSpy).toHaveBeenCalledTimes(1);
      const payload = phaseSpy.mock.calls[0]![0];
      expect(payload.detailTag).toBe('护盾 +58 · 速度 +1 · 净异留虚弱');
      expect(payload.detailTag).not.toContain('净异留弱');
      assertCleanCopy(payload.detailTag, 'f3_fume P1->P2 ceremony banner');

      // Verify clean on-canvas render at 1280x720 and 1024x640 with zero overflow
      scene.bossStageDirector.update(200);
      for (const [w, h] of [
        [1280, 720],
        [1024, 640],
      ] as const) {
        const canvas = createMockCanvas();
        scene.bossStageDirector.drawOverlay(canvas.ctx, w, h);
        const detailDraw = canvas.texts.find((t) => t.text === payload.detailTag);
        expect(detailDraw, `banner detail drawn at ${w}x${h}`).toBeDefined();
        expect(canvas.minX).toBeGreaterThanOrEqual(0);
        expect(canvas.maxX).toBeLessThanOrEqual(w);
        expect(canvas.minY).toBeGreaterThanOrEqual(0);
        expect(canvas.maxY).toBeLessThanOrEqual(h);
        if (detailDraw?.maxWidth !== undefined) {
          expect(canvas.measureWidth(detailDraw.text)).toBeLessThanOrEqual(detailDraw.maxWidth);
        }
      }
    } finally {
      scene.dispose();
    }
  });

  it('2. real step() parity on f5_abyss_fume (P1->P2 and P2->P3): all 3 channels unify on 净异留虚弱', () => {
    const spec = getBossArchetypeSpec('f5_abyss_fume')!;

    // 2A. P1 -> P2 (crosses 70% threshold, shifts fire->water, summons corrode_moss)
    const bossP1 = makeUnit({
      uid: 'boss_f5_af_p12',
      speciesId: 'corrode_fume',
      element: 'fire',
      hp: 146,
      maxHp: 200,
      def: 10,
      shield: 0,
      spd: 6,
      weakness: 2,
      statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
    });
    const runP1Before = makeBossRunState({
      boss: bossP1,
      floor: 5,
      tick: 240,
      encounterId: 'enc_f5_boss_abyss_fume',
      bossState: makeBossState({
        archetypeId: 'f5_abyss_fume',
        bossUid: bossP1.uid,
        phase: 1,
        maxPhases: 3,
        phaseThresholdsBp: spec.phaseThresholdsBp,
      }),
    });
    const runP1After = step(
      runP1Before,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      TEST_PACK,
    );
    expect(runP1After.battle!.bossState!.phase).toBe(2);
    const bossAfterP2 = runP1After.battle!.enemies.find((e) => e.uid === bossP1.uid)!;
    expect(bossAfterP2.weakness).toBe(2);
    expect(bossAfterP2.statuses.find((s) => s.id === 'corrode')?.stacks ?? 0).toBe(0);

    const prevP1Vm = projectRunStateToViewModel(runP1Before, { content: TEST_PACK });
    const nextP2Vm = projectRunStateToViewModel(runP1After, { content: TEST_PACK });
    expect(nextP2Vm.latestEventLine ?? '').toContain('净异留虚弱');
    expect(nextP2Vm.latestEventLine ?? '').not.toContain('净异留弱');
    assertCleanCopy(nextP2Vm.latestEventLine ?? '', 'f5_abyss_fume P1->P2 whisper');
    const p2Log = nextP2Vm.battle!.combatLogEvents!.find((e) => e.label.includes('进入二阶'));
    expect(p2Log?.label).toContain('净异留虚弱');
    expect(p2Log?.label).not.toContain('净异留弱');

    // 2B. P2 -> P3 (crosses 45% threshold, shifts water->wood, triggers chargeOnEnter)
    const bossP2 = makeUnit({
      uid: 'boss_f5_af_p23',
      speciesId: 'corrode_fume',
      element: 'water',
      hp: 95,
      maxHp: 200,
      def: 10,
      shield: 0,
      spd: 6,
      weakness: 2,
      statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
    });
    const attackerP2 = makeUnit({
      uid: 'ally_f5_p23',
      speciesId: 'seal_stele',
      element: 'metal',
      hp: 300,
      maxHp: 300,
      atk: 26,
      spd: 30,
      skillIds: [PLAIN_METAL_STRIKE.id],
    });
    const runP2Before = makeBossRunState({
      attacker: attackerP2,
      boss: bossP2,
      floor: 5,
      tick: 245,
      encounterId: 'enc_f5_boss_abyss_fume',
      bossState: makeBossState({
        archetypeId: 'f5_abyss_fume',
        bossUid: bossP2.uid,
        phase: 2,
        maxPhases: 3,
        phaseThresholdsBp: spec.phaseThresholdsBp,
        summonCount: 1,
      }),
    });
    const runP2After = step(
      runP2Before,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      TEST_PACK,
    );
    expect(runP2After.battle!.bossState!.phase).toBe(3);
    const bossAfterP3 = runP2After.battle!.enemies.find((e) => e.uid === bossP2.uid)!;
    expect(bossAfterP3.weakness).toBe(2);
    expect(bossAfterP3.statuses.find((s) => s.id === 'corrode')?.stacks ?? 0).toBe(0);
    expect(runP2After.lastEvents.some((e) => e.type === 'boss_charge_started')).toBe(true);

    const prevP2Vm = projectRunStateToViewModel(runP2Before, { content: TEST_PACK });
    const nextP3Vm = projectRunStateToViewModel(runP2After, { content: TEST_PACK });
    expect(nextP3Vm.latestEventLine ?? '').toContain('净异留虚弱');
    expect(nextP3Vm.latestEventLine ?? '').not.toContain('净异留弱');
    assertCleanCopy(nextP3Vm.latestEventLine ?? '', 'f5_abyss_fume P2->P3 whisper');
    const p3Log = nextP3Vm.battle!.combatLogEvents!.find((e) => e.label.includes('进入三阶'));
    expect(p3Log?.label).toContain('净异留虚弱');
    expect(p3Log?.label).not.toContain('净异留弱');

    const scene = new ExploreScene() as unknown as SceneTestAccess;
    try {
      const phaseSpy = vi.spyOn(scene.bossStageDirector, 'triggerPhaseChange');
      scene.triggerFeedbackForStep(runP1After, nextP2Vm, prevP1Vm.battle, true);
      flushBossPhaseBanner(scene, phaseSpy);
      expect(phaseSpy).toHaveBeenCalledTimes(1);
      expect(phaseSpy.mock.calls[0]![0].detailTag).toBe('护盾 +40 · 速度 +2 · 净异留虚弱');

      scene.bossStageDirector.reset();
      phaseSpy.mockClear();
      scene.triggerFeedbackForStep(runP2After, nextP3Vm, prevP2Vm.battle, true);
      flushBossPhaseBanner(scene, phaseSpy);
      expect(phaseSpy).toHaveBeenCalledTimes(1);
      expect(phaseSpy.mock.calls[0]![0].detailTag).toBe('护盾 +24 · 速度 +2 · 净异留虚弱');
    } finally {
      scene.dispose();
    }
  });

  it('3. complete BOSS_ARCHETYPE_REGISTRY 3-channel matrix: standalone & compound whispers, non-cleansing transitions, double-phase deduplication, and <= 55 CJK-em dense budgets', () => {
    const allSpecs = Object.values(BOSS_ARCHETYPE_REGISTRY).filter(
      (s): s is BossArchetypeSpec => s !== undefined,
    );
    expect(allSpecs).toHaveLength(5);

    const scene = new ExploreScene() as unknown as SceneTestAccess;
    try {
      const phaseSpy = vi.spyOn(scene.bossStageDirector, 'triggerPhaseChange');

      for (const spec of allSpecs) {
        for (const candidatePhase of [2, 3] as const) {
          const transition = spec.phaseTransitions.find((t) => t.phase === candidatePhase);
          const expectedCleanse = transition?.cleanseDebuffs === true;
          expect(doesBossPhaseTransitionCleanseMinor(spec.archetypeId, candidatePhase)).toBe(
            expectedCleanse,
          );

          const shieldGained = transition?.shieldGain ?? 30;
          const spdDelta = transition?.spdDelta ?? 2;
          const bossUid = `boss_matrix_${spec.archetypeId}_p${candidatePhase}`;
          const phaseEv: SimEvent = {
            type: 'boss_phase_changed',
            bossUid,
            archetypeId: spec.archetypeId,
            fromPhase: candidatePhase === 3 ? 2 : 1,
            toPhase: candidatePhase,
            shieldGained,
            spdDelta,
          };

          const scenarios: ReadonlyArray<{
            readonly name: string;
            readonly events: readonly SimEvent[];
          }> = [
            { name: 'standalone', events: [phaseEv] },
            {
              name: 'compound-summon',
              events: [
                phaseEv,
                {
                  type: 'boss_summoned',
                  bossUid,
                  summonedUid: `add_${bossUid}`,
                  speciesId: 'corrode_moss',
                  row: 'back',
                  scaleBp: 7200,
                },
              ],
            },
            {
              name: 'compound-shift',
              events: [
                phaseEv,
                {
                  type: 'boss_element_shifted',
                  bossUid,
                  fromElement: 'earth',
                  toElement: 'fire',
                  phase: candidatePhase,
                },
              ],
            },
            {
              name: 'compound-charge',
              events: [
                phaseEv,
                {
                  type: 'boss_charge_started',
                  bossUid,
                  ultimateId: spec.phaseCharges[1]?.ultimateId ?? 'fume_blight',
                  element: 'fire',
                  remainingTurns: 2,
                  shieldGained: 32,
                  interruptKinds: ['counter_element'],
                },
              ],
            },
          ];

          for (const sc of scenarios) {
            scene.bossStageDirector.reset();
            phaseSpy.mockClear();
            const run = makeBossRunState({
              floor: spec.floor,
              encounterId: spec.encounterIds[0] ?? 'enc_f3_boss_fume',
              bossState: makeBossState({
                archetypeId: spec.archetypeId,
                bossUid,
                phase: candidatePhase,
                maxPhases: spec.maxPhases,
                phaseThresholdsBp: spec.phaseThresholdsBp,
              }),
              lastEvents: sc.events,
            });
            const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
            scene.triggerFeedbackForStep(run, vm, vm.battle, true);
            expect(phaseSpy).toHaveBeenCalledTimes(1);

            const bannerDetail = phaseSpy.mock.calls[0]![0].detailTag;
            const logLabel =
              vm.battle!.combatLogEvents!.find((e) => e.label.includes('转阶'))?.label ?? '';
            const whisperLine = vm.latestEventLine ?? '';

            const ctxTag = `${spec.archetypeId} P${candidatePhase} [${sc.name}]`;
            assertCleanCopy(bannerDetail, `${ctxTag} banner`);
            assertCleanCopy(logLabel, `${ctxTag} log`);
            assertCleanCopy(whisperLine, `${ctxTag} whisper`);

            // Never emit the stale truncated 净异留弱 on any channel
            expect(bannerDetail, `${ctxTag} stale banner`).not.toContain('净异留弱');
            expect(logLabel, `${ctxTag} stale log`).not.toContain('净异留弱');
            expect(whisperLine, `${ctxTag} stale whisper`).not.toContain('净异留弱');

            if (expectedCleanse) {
              expect(bannerDetail, `${ctxTag} banner`).toContain('净异留虚弱');
              expect(logLabel, `${ctxTag} log`).toContain('净异留虚弱');
              expect(whisperLine, `${ctxTag} whisper`).toContain('净异留虚弱');
            } else {
              // Non-cleansing / non-existent transitions (e.g. f3_* P3) omit cleanse tag everywhere
              expect(bannerDetail, `${ctxTag} banner no false cleanse`).not.toContain('净异留虚弱');
              expect(logLabel, `${ctxTag} log no false cleanse`).not.toContain('净异留虚弱');
              expect(whisperLine, `${ctxTag} whisper no false cleanse`).not.toContain('净异留虚弱');
            }
          }
        }
      }

      // Double-phase coalescing deduplicates 净异留虚弱 in BOTH banner AND compound whisper
      for (const archId of ['f5_warden_brazier', 'f5_abyss_fume'] as const) {
        const spec = getBossArchetypeSpec(archId)!;
        const t2 = spec.phaseTransitions.find((t) => t.phase === 2)!;
        const t3 = spec.phaseTransitions.find((t) => t.phase === 3)!;
        const bossUid = `boss_double_${archId}`;
        const run = makeBossRunState({
          floor: 5,
          encounterId: spec.encounterIds[0]!,
          bossState: makeBossState({
            archetypeId: archId,
            bossUid,
            phase: 3,
            maxPhases: 3,
            phaseThresholdsBp: spec.phaseThresholdsBp,
          }),
          lastEvents: [
            {
              type: 'boss_phase_changed',
              bossUid,
              archetypeId: archId,
              fromPhase: 1,
              toPhase: 2,
              shieldGained: t2.shieldGain,
              spdDelta: t2.spdDelta,
            },
            {
              type: 'boss_phase_changed',
              bossUid,
              archetypeId: archId,
              fromPhase: 2,
              toPhase: 3,
              shieldGained: t3.shieldGain,
              spdDelta: t3.spdDelta,
            },
          ],
        });
        const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
        const whisper = vm.latestEventLine ?? '';
        expect(whisper.split('净异留虚弱').length - 1, `${archId} whisper dedup`).toBe(1);
        expect(whisper).not.toContain('净异留弱');

        scene.bossStageDirector.reset();
        scene.triggerFeedbackForStep(run, vm, vm.battle, true);
        scene.bossStageDirector.update(200);
        const canvas = createMockCanvas();
        scene.bossStageDirector.drawOverlay(canvas.ctx, 1280, 720);
        const detailDraw = canvas.texts.find((t) => t.text.includes('护盾'));
        expect(detailDraw).toBeDefined();
        expect(detailDraw!.text).toBe(
          `护盾 +${t2.shieldGain + t3.shieldGain} · 速度 +${t2.spdDelta + t3.spdDelta} · 净异留虚弱`,
        );
        expect(detailDraw!.text.split('净异留虚弱').length - 1).toBe(1);
      }

      // Dense width budget: f3_fume P1->P2 + summon + ult at #999 includes 净异留虚弱 AND stays <= 55 CJK-em
      const fumeSummonUltRun = makeBossRunState({
        tick: 999,
        bossState: makeBossState({ archetypeId: 'f3_fume', bossUid: 'b_fume_ult', phase: 2 }),
        lastEvents: [
          {
            type: 'boss_phase_changed',
            bossUid: 'b_fume_ult',
            archetypeId: 'f3_fume',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 58,
            spdDelta: 1,
          },
          {
            type: 'boss_summoned',
            bossUid: 'b_fume_ult',
            summonedUid: 's_moss_ult',
            speciesId: 'corrode_moss',
            row: 'back',
            scaleBp: 7200,
          },
          {
            type: 'boss_ultimate_unleashed',
            bossUid: 'b_fume_ult',
            ultimateId: 'fume_blight',
            element: 'fire',
            totalDamage: 38,
            targetsHit: 2,
            phase: 2,
            targetRow: 'all',
          },
        ],
      });
      const fumeSummonUltLine =
        projectRunStateToViewModel(fumeSummonUltRun, { content: CONTENT_PACK }).latestEventLine ??
        '';
      expect(fumeSummonUltLine).toContain('净异留虚弱');
      expect(measureCjkEm(fumeSummonUltLine)).toBeLessThanOrEqual(55);
      assertCleanCopy(fumeSummonUltLine, 'f3_fume P1->P2+summon+ult dense whisper');
    } finally {
      scene.dispose();
    }
  });

  it('4. hostile/malformed/TOCTOU boss_phase_changed events produce 0 throws, 0 false positives, and strictly single-read snapshots across all 3 channels', () => {
    const nullProtoObj = Object.create(null) as unknown;
    const hostileArchetypes: readonly unknown[] = [
      '__proto__',
      'constructor',
      'toString',
      'valueOf',
      'unknown_boss',
      '',
      null,
      undefined,
      12345,
      nullProtoObj,
    ];
    const hostilePhases: readonly unknown[] = [
      NaN,
      Infinity,
      -Infinity,
      0,
      1,
      4,
      -2,
      '2',
      null,
      undefined,
    ];

    const scene = new ExploreScene() as unknown as SceneTestAccess;
    try {
      const phaseSpy = vi.spyOn(scene.bossStageDirector, 'triggerPhaseChange');

      // 4A. Hostile archetypeIds (standalone & compound)
      for (const badArch of hostileArchetypes) {
        const ev = {
          type: 'boss_phase_changed',
          bossUid: 'boss_hostile_arch',
          archetypeId: badArch,
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 40,
          spdDelta: 2,
        } as unknown as SimEvent;

        for (const events of [
          [ev],
          [
            ev,
            {
              type: 'boss_summoned',
              bossUid: 'boss_hostile_arch',
              summonedUid: 'add_h1',
              speciesId: 'corrode_moss',
              row: 'back',
              scaleBp: 7200,
            } satisfies SimEvent,
          ],
        ]) {
          scene.bossStageDirector.reset();
          phaseSpy.mockClear();
          const run = makeBossRunState({
            bossState: makeBossState({ bossUid: 'boss_hostile_arch', phase: 2 }),
            lastEvents: events,
          });
          let vm!: UiViewModel;
          expect(() => {
            vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
          }).not.toThrow();
          expect(() => {
            scene.triggerFeedbackForStep(run, vm, vm.battle, true);
          }).not.toThrow();
          expect(phaseSpy).toHaveBeenCalledTimes(1);
          const banner = phaseSpy.mock.calls[0]![0].detailTag;
          const log = vm.battle!.combatLogEvents!.find((e) => e.label.includes('转阶'))?.label ?? '';
          const whisper = vm.latestEventLine ?? '';
          for (const txt of [banner, log, whisper]) {
            expect(txt).not.toContain('净异留虚弱');
            expect(txt).not.toContain('净异留弱');
            assertCleanCopy(txt, `hostile arch ${String(badArch === nullProtoObj ? 'nullProto' : badArch)}`);
          }
        }
      }

      // 4B. Hostile toPhase / shieldGained / spdDelta values (standalone & compound)
      for (const badPhase of hostilePhases) {
        const ev = {
          type: 'boss_phase_changed',
          bossUid: 'boss_hostile_phase',
          archetypeId: 'f3_fume',
          fromPhase: NaN,
          toPhase: badPhase,
          shieldGained: NaN,
          spdDelta: Infinity,
        } as unknown as SimEvent;

        for (const events of [
          [ev],
          [
            ev,
            {
              type: 'boss_element_shifted',
              bossUid: 'boss_hostile_phase',
              fromElement: 'earth',
              toElement: 'fire',
              phase: 2,
            } satisfies SimEvent,
          ],
        ]) {
          scene.bossStageDirector.reset();
          phaseSpy.mockClear();
          const run = makeBossRunState({
            bossState: makeBossState({ bossUid: 'boss_hostile_phase', phase: 2 }),
            lastEvents: events,
          });
          let vm!: UiViewModel;
          expect(() => {
            vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
          }).not.toThrow();
          expect(() => {
            scene.triggerFeedbackForStep(run, vm, vm.battle, true);
          }).not.toThrow();
          const banner = phaseSpy.mock.calls[0]![0].detailTag;
          const log = vm.battle!.combatLogEvents!.find((e) => e.label.includes('转阶'))?.label ?? '';
          const whisper = vm.latestEventLine ?? '';
          for (const txt of [banner, log, whisper]) {
            expect(txt).not.toContain('净异留虚弱');
            expect(txt).not.toContain('净异留弱');
            assertCleanCopy(txt, `hostile phase ${String(badPhase)}`);
          }
        }
      }

      // 4C. Always-throwing getters on every property (standalone & compound)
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

      for (const events of [
        [throwingEv],
        [
          throwingEv,
          {
            type: 'boss_summoned',
            bossUid: 'boss_throw',
            summonedUid: 'add_throw',
            speciesId: 'corrode_moss',
            row: 'back',
            scaleBp: 7200,
          } satisfies SimEvent,
        ],
      ]) {
        scene.bossStageDirector.reset();
        phaseSpy.mockClear();
        const run = makeBossRunState({
          bossState: makeBossState({ bossUid: 'boss_throw', phase: 2 }),
          lastEvents: events,
        });
        let vm!: UiViewModel;
        expect(() => {
          vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
        }).not.toThrow();
        expect(() => {
          scene.triggerFeedbackForStep(run, vm, vm.battle, true);
        }).not.toThrow();
        const banner = phaseSpy.mock.calls[0]![0].detailTag;
        const log =
          (vm.battle!.combatLogEvents ?? []).find((e) => e.label.includes('转阶'))?.label ?? '';
        const whisper = vm.latestEventLine ?? '';
        for (const txt of [banner, log, whisper]) {
          expect(txt).not.toContain('净异留虚弱');
          expect(txt).not.toContain('净异留弱');
          assertCleanCopy(txt, 'throwing getters');
        }
      }

      // 4D. TOCTOU single-read snapshot across both liveAdapter channels (standalone & compound) AND ExploreScene
      for (const mode of ['standalone', 'compound'] as const) {
        const counts = { uid: 0, arch: 0, from: 0, to: 0, shield: 0, spd: 0 };
        const toctouEv = {
          type: 'boss_phase_changed',
          get bossUid() {
            counts.uid += 1;
            if (counts.uid === 1) return 'boss_toctou_r149';
            throw new Error('TOCTOU uid read #2');
          },
          get archetypeId() {
            counts.arch += 1;
            if (counts.arch === 1) return 'f3_fume';
            throw new Error('TOCTOU arch read #2');
          },
          get fromPhase() {
            counts.from += 1;
            if (counts.from === 1) return 1;
            throw new Error('TOCTOU from read #2');
          },
          get toPhase() {
            counts.to += 1;
            if (counts.to === 1) return 2;
            throw new Error('TOCTOU to read #2');
          },
          get shieldGained() {
            counts.shield += 1;
            if (counts.shield === 1) return 58;
            throw new Error('TOCTOU shield read #2');
          },
          get spdDelta() {
            counts.spd += 1;
            if (counts.spd === 1) return 1;
            throw new Error('TOCTOU spd read #2');
          },
        } as unknown as SimEvent;

        const events: SimEvent[] =
          mode === 'standalone'
            ? [toctouEv]
            : [
                toctouEv,
                {
                  type: 'boss_summoned',
                  bossUid: 'boss_toctou_r149',
                  summonedUid: 'add_toctou_r149',
                  speciesId: 'corrode_moss',
                  row: 'back',
                  scaleBp: 7200,
                },
              ];
        const run = makeBossRunState({
          bossState: makeBossState({ bossUid: 'boss_toctou_r149', phase: 2 }),
          lastEvents: events,
        });
        let vm!: UiViewModel;
        expect(() => {
          vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
        }).not.toThrow();
        expect(counts, `liveAdapter ${mode} TOCTOU single-read`).toEqual({
          uid: 1,
          arch: 1,
          from: 1,
          to: 1,
          shield: 1,
          spd: 1,
        });
        const log = vm.battle!.combatLogEvents!.find((e) => e.label.includes('转阶'))?.label ?? '';
        const whisper = vm.latestEventLine ?? '';
        expect(log, `liveAdapter ${mode} log`).toContain('净异留虚弱');
        expect(whisper, `liveAdapter ${mode} whisper`).toContain('净异留虚弱');
        assertCleanCopy(log, `TOCTOU ${mode} log`);
        assertCleanCopy(whisper, `TOCTOU ${mode} whisper`);
      }

      // ExploreScene single-read TOCTOU check -> 护盾 +58 · 速度 +1 · 净异留虚弱
      const sceneCounts = { uid: 0, arch: 0, from: 0, to: 0, shield: 0, spd: 0 };
      const sceneToctouEv = {
        type: 'boss_phase_changed',
        get bossUid() {
          sceneCounts.uid += 1;
          if (sceneCounts.uid === 1) return 'boss_scene_toctou';
          throw new Error('scene TOCTOU uid');
        },
        get archetypeId() {
          sceneCounts.arch += 1;
          if (sceneCounts.arch === 1) return 'f3_fume';
          throw new Error('scene TOCTOU arch');
        },
        get fromPhase() {
          sceneCounts.from += 1;
          if (sceneCounts.from === 1) return 1;
          throw new Error('scene TOCTOU from');
        },
        get toPhase() {
          sceneCounts.to += 1;
          if (sceneCounts.to === 1) return 2;
          throw new Error('scene TOCTOU to');
        },
        get shieldGained() {
          sceneCounts.shield += 1;
          if (sceneCounts.shield === 1) return 58;
          throw new Error('scene TOCTOU shield');
        },
        get spdDelta() {
          sceneCounts.spd += 1;
          if (sceneCounts.spd === 1) return 1;
          throw new Error('scene TOCTOU spd');
        },
      } as unknown as SimEvent;
      const baseRun = makeBossRunState({
        bossState: makeBossState({ bossUid: 'boss_scene_toctou', phase: 2 }),
        lastEvents: [],
      });
      const baseVm = projectRunStateToViewModel(baseRun, { content: CONTENT_PACK });
      scene.bossStageDirector.reset();
      phaseSpy.mockClear();
      expect(() => {
        scene.triggerFeedbackForStep(
          { ...baseRun, lastEvents: [sceneToctouEv] },
          baseVm,
          baseVm.battle,
          true,
        );
      }).not.toThrow();
      expect(sceneCounts).toEqual({ uid: 1, arch: 1, from: 1, to: 1, shield: 1, spd: 1 });
      expect(phaseSpy).toHaveBeenCalledTimes(1);
      expect(phaseSpy.mock.calls[0]![0].detailTag).toBe('护盾 +58 · 速度 +1 · 净异留虚弱');
    } finally {
      scene.dispose();
    }
  });

  it('5. copy hygiene & static redlines in liveAdapter.ts and ExploreScene.ts', () => {
    assertCleanCopy('净异留虚弱', 'unified term');
    assertCleanCopy('护盾 +58 · 速度 +1 · 净异留虚弱', 'banner detail');
    assertCleanCopy(
      '#197 赤瘴荆坛转入二阶段「焦瘴合围」（护盾 +58 · 速度 +1 · 净异留虚弱）并召唤「苔蚀兽」入阵！',
      'whisper #197',
    );

    const liveAdapterSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/ui/liveAdapter.ts'),
      'utf8',
    );
    expect(liveAdapterSrc).not.toMatch(ENG_STAT_RE);
    expect(liveAdapterSrc).not.toContain('Math.random');
    expect(liveAdapterSrc).not.toContain('\u2605');
    expect(liveAdapterSrc).not.toContain('掉' + '血');
    expect(liveAdapterSrc).not.toMatch(/\bpoke/i);
    expect(liveAdapterSrc).not.toMatch(/:\s*any\b|\bas\s+any\b/);
    expect(findForbiddenTerm(liveAdapterSrc)).toBeNull();

    const exploreSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    expect(exploreSrc).not.toContain('净异留弱');
    expect(exploreSrc).not.toContain('Math.random');
    expect(exploreSrc).not.toContain('\u2605');
    expect(exploreSrc).not.toContain('掉' + '血');
    expect(exploreSrc).not.toMatch(/\bpoke/i);
    expect(exploreSrc).not.toMatch(/:\s*any\b|\bas\s+any\b/);
    expect(findForbiddenTerm(exploreSrc)).toBeNull();

    const dispatchIdx = exploreSrc.indexOf('private dispatch(');
    expect(dispatchIdx).toBeGreaterThan(-1);
    expect(exploreSrc.slice(dispatchIdx, dispatchIdx + 500)).toContain(
      'this.boundOutroUnitIds.clear();',
    );
    // [F6] Dead helper readComboPhase must be removed
    expect(liveAdapterSrc).not.toContain('const readComboPhase =');
  });

  it('6. Round-2 Audit [F2] & [F6]: corrupted boss_phase_changed fails closed in whisper/log, gameover TOCTOU single-read, and dense separator', () => {
    // [F2] Corrupted boss_phase_changed with throwing core getters MUST NOT hijack boss_ultimate_unleashed / attack_resolved or emit bogus combat log
    const makeCorruptPhaseEv = (): SimEvent =>
      ({
        type: 'boss_phase_changed',
        bossUid: 'boss_corrupt_f2',
        get archetypeId() {
          throw new Error('corrupt-archetypeId');
        },
        get fromPhase() {
          throw new Error('corrupt-fromPhase');
        },
        get toPhase() {
          throw new Error('corrupt-toPhase');
        },
        get shieldGained() {
          throw new Error('corrupt-shieldGained');
        },
        get spdDelta() {
          throw new Error('corrupt-spdDelta');
        },
      }) as unknown as SimEvent;

    const validUltEv: SimEvent = {
      type: 'boss_ultimate_unleashed',
      bossUid: 'boss_corrupt_f2',
      ultimateId: 'f3_kiln_ult',
      totalDamage: 42,
      targetsHit: 1,
      element: 'fire',
      phase: 2,
    };
    const runUltAndCorrupt = makeBossRunState({
      tick: 301,
      bossState: makeBossState({
        archetypeId: 'f3_kiln',
        bossUid: 'boss_corrupt_f2',
        phase: 2,
      }),
      lastEvents: [validUltEv, makeCorruptPhaseEv()],
    });
    const vmUltAndCorrupt = projectRunStateToViewModel(runUltAndCorrupt, {
      content: CONTENT_PACK,
    });
    expect(vmUltAndCorrupt.latestEventLine ?? '').not.toContain('镇守转入第 2 阶');
    expect(vmUltAndCorrupt.latestEventLine ?? '').toContain('42');
    const bogusLog = vmUltAndCorrupt.battle?.combatLogEvents?.find((e) =>
      e.label.includes('进入二阶（转阶）'),
    );
    expect(bogusLog).toBeUndefined();

    // [F2b] Corrupted boss_phase_changed at index 0 alongside valid attack_resolved MUST NOT hijack attack_resolved
    const validAttackEv: SimEvent = {
      type: 'attack_resolved',
      actorUid: 'ally_lead',
      targetUid: 'boss_corrupt_f2',
      skillId: 'basic_strike',
      damage: 18,
      relation: 'neutral',
      isCrit: false,
      blockedByShield: 0,
    };
    const runAtkAndCorrupt = makeBossRunState({
      tick: 302,
      bossState: makeBossState({
        archetypeId: 'f3_kiln',
        bossUid: 'boss_corrupt_f2',
        phase: 2,
      }),
      lastEvents: [makeCorruptPhaseEv(), validAttackEv],
    });
    const vmAtkAndCorrupt = projectRunStateToViewModel(runAtkAndCorrupt, {
      content: CONTENT_PACK,
    });
    expect(vmAtkAndCorrupt.latestEventLine ?? '').not.toContain('镇守转入第 2 阶');
    expect(vmAtkAndCorrupt.latestEventLine ?? '').toContain('18');

    // [F6a] gameover phase TOCTOU: boss_phase_changed MUST be read at most ONCE across hijack check and headline scan
    let toctouArchReads = 0;
    let toctouToReads = 0;
    const gameoverPhaseEv = {
      type: 'boss_phase_changed',
      bossUid: 'boss_go_toctou',
      fromPhase: 1,
      shieldGained: 40,
      spdDelta: 2,
      get archetypeId() {
        toctouArchReads += 1;
        if (toctouArchReads >= 2) {
          throw new Error('gameover-TOCTOU-arch-read-2');
        }
        return 'f5_abyss_fume';
      },
      get toPhase() {
        toctouToReads += 1;
        if (toctouToReads >= 2) {
          throw new Error('gameover-TOCTOU-toPhase-read-2');
        }
        return 2;
      },
    } as unknown as SimEvent;
    const baseGoRun = makeBossRunState({
      tick: 303,
      bossState: makeBossState({
        archetypeId: 'f5_abyss_fume',
        bossUid: 'boss_go_toctou',
        phase: 2,
      }),
      lastEvents: [gameoverPhaseEv],
    });
    const gameoverRun: RunState = {
      ...baseGoRun,
      phase: 'gameover',
      battle: null,
    };
    const vmGo = projectRunStateToViewModel(gameoverRun, { content: CONTENT_PACK });
    expect(toctouArchReads).toBe(1);
    expect(toctouToReads).toBe(1);
    expect(vmGo.latestEventLine ?? '').toContain('净异留虚弱');

    // [F6b] isMaxDense && interruptBetweenPhases: cleanse label MUST be separated by '·' from speed digit
    const denseRun = makeBossRunState({
      tick: 10,
      floor: 5,
      bossState: makeBossState({
        archetypeId: 'f5_warden_brazier',
        bossUid: 'boss_dense_f6',
        phase: 3,
        maxPhases: 3,
      }),
      lastEvents: [
        {
          type: 'boss_phase_changed',
          bossUid: 'boss_dense_f6',
          archetypeId: 'f5_warden_brazier',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 36,
          spdDelta: 4,
        },
        {
          type: 'boss_charge_interrupted',
          bossUid: 'boss_dense_f6',
          ultimateId: 'f5_warden_p2_ult',
          reason: 'min_weakness',
          selfDamage: 24,
          weaknessApplied: 1,
          vulnerableApplied: 1,
        },
        {
          type: 'boss_phase_changed',
          bossUid: 'boss_dense_f6',
          archetypeId: 'f5_warden_brazier',
          fromPhase: 2,
          toPhase: 3,
          shieldGained: 40,
          spdDelta: 5,
        },
        {
          type: 'boss_charge_started',
          bossUid: 'boss_dense_f6',
          ultimateId: 'f5_warden_p3_ult',
          element: 'fire',
          remainingTurns: 2,
          shieldGained: 0,
          interruptKinds: ['min_weakness'],
        },
      ],
    });
    const vmDense = projectRunStateToViewModel(denseRun, { content: CONTENT_PACK });
    const denseLine = vmDense.latestEventLine ?? '';
    expect(denseLine).toContain('·净异留虚弱');
    expect(denseLine).not.toMatch(/速\d+净异留虚弱/);
    assertCleanCopy(denseLine, 'F6b dense interruptBetweenPhases');
  });
});
