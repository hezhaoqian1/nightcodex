import { describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = { exists: () => false, remove: () => {}, createCanvas: () => null };
      public readonly add = { image: () => null };
      public readonly input = { on: () => {}, off: () => {}, keyboard: { on: () => {}, off: () => {} } };
      public readonly events = { off: () => {}, once: () => {} };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { BossStageDirector } from '../src/render/bossStage';
import { BATTLE_STAGE_SLOTS } from '../src/render/coords';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type BossSimEvent, type RunState, type SimEvent } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';

interface TextDraw {
  readonly text: string;
  readonly x: number;
  readonly y: number;
}

interface MockCanvas {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: TextDraw[];
}

function createMockCanvas(): MockCanvas {
  const texts: TextDraw[] = [];
  const stack: Array<{ tx: number; ty: number }> = [];
  let tx = 0;
  let ty = 0;
  const noop = (): void => {};
  const grad = { addColorStop: noop };
  const raw = {
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'middle',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    miterLimit: 10,
    globalAlpha: 1,
    fillStyle: '#0E1422',
    strokeStyle: '#0E1422',
    save: () => {
      stack.push({ tx, ty });
    },
    restore: () => {
      const top = stack.pop();
      if (top !== undefined) {
        tx = top.tx;
        ty = top.ty;
      }
    },
    translate: (dx: number, dy: number) => {
      tx += dx;
      ty += dy;
    },
    scale: noop,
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
    arc: noop,
    ellipse: noop,
    rect: noop,
    fillRect: noop,
    strokeRect: noop,
    measureText: (text: string) => {
      let width = 0;
      for (let i = 0; i < text.length; i += 1) {
        width += text.charCodeAt(i) > 0x2e7f ? 12 : 7.2;
      }
      return { width };
    },
    fillText: (text: string, x: number, y: number) => {
      texts.push({ text, x: x + tx, y: y + ty });
    },
  };
  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    texts,
  };
}

interface SceneBossTestAccess {
  bossStageDirector: BossStageDirector;
  currentVm: UiViewModel | null;
  triggerFeedbackForStep(
    state: RunState,
    vm: UiViewModel,
    prevBattle: BattleView | null,
    flush?: boolean,
  ): void;
  renderBattleStage(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    width: number,
    height: number,
    hidePrimaryFoePlate: boolean,
  ): void;
  dispose(): void;
}

function makeBossBattleState(opts: {
  readonly turn: number;
  readonly tick: number;
  readonly phase?: 1 | 2;
  readonly charging: boolean;
  readonly remainingTurns?: number;
  readonly lastEvents: readonly SimEvent[];
}): RunState {
  const base = createRun(99, {
    starterParty: [{ speciesId: 'seal_vermilion' }, { speciesId: 'echo_eave' }],
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  const baseUnit = base.party.members[0]!;
  const bossPhase = opts.phase ?? 1;
  const boss = {
    ...baseUnit,
    uid: 'foe_boss_abyss',
    speciesId: 'corrode_abyss',
    clan: 'corrode' as const,
    element: 'water' as const,
    skillIds: ['corrode_spore', 'corrode_miasma', 'corrode_seep'],
    row: 'front' as const,
    hp: bossPhase === 2 ? 42 : 96,
    maxHp: 140,
    shield: opts.charging ? 46 : 0,
    weakness: 1,
    statuses: [],
  };
  const escort = {
    ...baseUnit,
    uid: 'foe_add_rust',
    speciesId: 'corrode_rust',
    clan: 'corrode' as const,
    element: 'earth' as const,
    row: 'back' as const,
    hp: 40,
    maxHp: 56,
    shield: 6,
    weakness: 0,
    statuses: [],
  };
  return {
    ...base,
    floor: 3,
    tick: opts.tick,
    phase: 'battle',
    battle: {
      encounterId: 'enc_f3_boss_abyss',
      isBoss: true,
      turn: opts.turn,
      enemies: [boss, escort],
      enemyIntents: [],
      pactTargetUid: boss.uid,
      pactAttempts: 0,
      maxPactAttempts: 3,
      enemyEnrageStacks: 0,
      skillCooldowns: {},
      awaitingAction: 'player',
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      pactFactors: {
        weakness: 1,
        sameClanCount: 0,
        hostility: 10,
        chanceBp: 2200,
        breakdown: {
          baseBp: 1500,
          weaknessBp: 700,
          sameClanBp: 0,
          hostilityPenaltyBp: 0,
        },
        bondCondition: null,
        conditionMet: false,
      },
      bossState: {
        archetypeId: 'f3_abyss',
        bossUid: boss.uid,
        phase: bossPhase,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: opts.charging ? 0 : 1,
        summonCount: bossPhase === 2 ? 1 : 0,
        charge: opts.charging
          ? {
              ultimateId: 'abyss_deluge',
              element: 'water',
              targetRow: 'all',
              basePower: bossPhase === 2 ? 210 : 150,
              pierceShield: false,
              remainingTurns: opts.remainingTurns ?? 2,
              totalTurns: 2,
              interruptKinds:
                bossPhase === 2
                  ? ['shield_break', 'counter_element', 'charge_lock']
                  : ['shield_break'],
              backlashDamageBp: bossPhase === 2 ? 2000 : 1200,
              backlashWeakness: 2,
              backlashVulnerable: 2,
              applyCorrode: 2,
              applyWeakness: 1,
            }
          : null,
      },
    },
    lastEvents: opts.lastEvents,
  };
}

describe('R17 / R99-Play-3 [P2]: stale prior-turn interrupt banner clearance on new boss charge & subsequent turns', () => {
  it('1. T3 boss_charge_interrupted -> T4/T5 standalone boss_charge_started (no phase change) clears stale 打断成功·蓄力已破 banner', () => {
    const scene = new ExploreScene() as unknown as SceneBossTestAccess;
    try {
      // T3: boss charge interrupted
      const t3State = makeBossBattleState({
        turn: 3,
        tick: 30,
        charging: false,
        lastEvents: [
          {
            type: 'boss_charge_interrupted',
            bossUid: 'foe_boss_abyss',
            ultimateId: 'abyss_deluge',
            reason: 'shield_break',
            selfDamage: 16,
            weaknessApplied: 2,
            vulnerableApplied: 2,
            phase: 1,
          } satisfies BossSimEvent,
        ],
      });
      const t3Vm = projectRunStateToViewModel(t3State, { content: CONTENT_PACK });
      scene.currentVm = t3Vm;
      scene.triggerFeedbackForStep(t3State, t3Vm, null);
      scene.bossStageDirector.update(120);

      const recT3 = createMockCanvas();
      scene.bossStageDirector.drawOverlay(recT3.ctx, 1280, 720);
      const t3Joined = recT3.texts.map((t) => t.text).join(' | ');
      expect(t3Joined).toContain('打断成功');
      expect(t3Joined).toContain('蓄力已破');

      // T4/T5: boss starts a fresh charge (boss_charge_started ONLY — no phase change, ult, interrupt, or defeat)
      const t4State = makeBossBattleState({
        turn: 4,
        tick: 31,
        charging: true,
        remainingTurns: 2,
        lastEvents: [
          {
            type: 'boss_charge_started',
            bossUid: 'foe_boss_abyss',
            ultimateId: 'abyss_deluge',
            element: 'water',
            remainingTurns: 2,
            shieldGained: 46,
            interruptKinds: ['shield_break'],
          } satisfies BossSimEvent,
        ],
      });
      const t4Vm = projectRunStateToViewModel(t4State, { content: CONTENT_PACK });
      expect(t4Vm.battle?.bossStage?.charge).not.toBeNull();
      scene.currentVm = t4Vm;
      scene.triggerFeedbackForStep(t4State, t4Vm, t3Vm.battle);
      scene.bossStageDirector.update(60);

      const recT4 = createMockCanvas();
      scene.bossStageDirector.drawOverlay(recT4.ctx, 1280, 720);
      const t4Joined = recT4.texts.map((t) => t.text).join(' | ');
      expect(t4Joined).not.toContain('打断成功');
      expect(t4Joined).not.toContain('蓄力已破');
    } finally {
      scene.dispose();
    }
  });

  it('2. Subsequent turn advancing a normal attack step while bossStage.charge != null clears stale interrupt banner without wiping non-conflicting ceremonies', () => {
    const scene = new ExploreScene() as unknown as SceneBossTestAccess;
    try {
      // T3: boss_charge_interrupted + boss_phase_changed (same turn)
      const t3State = makeBossBattleState({
        turn: 3,
        tick: 40,
        phase: 2,
        charging: false,
        lastEvents: [
          {
            type: 'boss_charge_interrupted',
            bossUid: 'foe_boss_abyss',
            ultimateId: 'abyss_deluge',
            reason: 'shield_break',
            selfDamage: 16,
            weaknessApplied: 2,
            vulnerableApplied: 2,
            phase: 1,
          } satisfies BossSimEvent,
          {
            type: 'boss_phase_changed',
            bossUid: 'foe_boss_abyss',
            archetypeId: 'f3_abyss',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 84,
            spdDelta: 1,
          } satisfies BossSimEvent,
        ],
      });
      const t3Vm = projectRunStateToViewModel(t3State, { content: CONTENT_PACK });
      scene.currentVm = t3Vm;
      scene.triggerFeedbackForStep(t3State, t3Vm, null);
      scene.bossStageDirector.update(100);

      const recBefore = createMockCanvas();
      scene.bossStageDirector.drawOverlay(recBefore.ctx, 1280, 720);
      const beforeJoined = recBefore.texts.map((t) => t.text).join(' | ');
      expect(beforeJoined).toContain('打断成功');
      expect(beforeJoined).toContain('蓄力已破');

      // T4: normal attack step (NO boss events in lastEvents), while bossStage.charge is active (e.g. post-load or fast consecutive step)
      const allyUid = t3State.party.members[0]!.uid;
      const t4AttackState = makeBossBattleState({
        turn: 4,
        tick: 41,
        phase: 2,
        charging: true,
        remainingTurns: 1,
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: allyUid,
            targetUid: 'foe_boss_abyss',
            skillId: 'seal_bolt',
            damage: 14,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 14,
          },
        ],
      });
      const t4AttackVm = projectRunStateToViewModel(t4AttackState, { content: CONTENT_PACK });
      expect(t4AttackVm.battle?.bossStage?.charge).not.toBeNull();
      scene.currentVm = t4AttackVm;
      scene.triggerFeedbackForStep(t4AttackState, t4AttackVm, t3Vm.battle);
      scene.bossStageDirector.update(40);

      const recAfter = createMockCanvas();
      scene.bossStageDirector.drawOverlay(recAfter.ctx, 1280, 720);
      const afterJoined = recAfter.texts.map((t) => t.text).join(' | ');
      expect(afterJoined).not.toContain('打断成功');
      expect(afterJoined).not.toContain('蓄力已破');
      // Non-conflicting phase ceremony from T3 was NOT wiped by clearStaleInterruptBanner()
      expect(afterJoined).toContain('浊渊唤潮');

      // Also verify a subsequent step with only boss_summoned (no boss_charge_started/phase/interrupt) while bossStage.charge != null
      // clears stale prior-turn interrupt without disturbing the newly triggered summon arrival badge.
      const t5InterruptState = makeBossBattleState({
        turn: 5,
        tick: 42,
        phase: 2,
        charging: false,
        lastEvents: [
          {
            type: 'boss_charge_interrupted',
            bossUid: 'foe_boss_abyss',
            ultimateId: 'abyss_deluge',
            reason: 'shield_break',
            selfDamage: 16,
            weaknessApplied: 2,
            vulnerableApplied: 2,
            phase: 2,
          } satisfies BossSimEvent,
        ],
      });
      const t5Vm = projectRunStateToViewModel(t5InterruptState, { content: CONTENT_PACK });
      scene.currentVm = t5Vm;
      scene.triggerFeedbackForStep(t5InterruptState, t5Vm, t4AttackVm.battle);
      scene.bossStageDirector.update(80);

      const t6SummonState = makeBossBattleState({
        turn: 6,
        tick: 43,
        phase: 2,
        charging: true,
        remainingTurns: 1,
        lastEvents: [
          {
            type: 'boss_summoned',
            bossUid: 'foe_boss_abyss',
            summonedUid: 'foe_summon_silt',
            speciesId: 'corrode_silt',
            row: 'back',
            scaleBp: 7200,
          } satisfies BossSimEvent,
        ],
      });
      const t6SummonVm = projectRunStateToViewModel(t6SummonState, { content: CONTENT_PACK });
      scene.currentVm = t6SummonVm;
      scene.triggerFeedbackForStep(t6SummonState, t6SummonVm, t5Vm.battle);
      scene.bossStageDirector.update(60);

      const recT6 = createMockCanvas();
      scene.bossStageDirector.drawOverlay(recT6.ctx, 1280, 720);
      const t6Joined = recT6.texts.map((t) => t.text).join(' | ');
      expect(t6Joined).not.toContain('打断成功');
      expect(t6Joined).not.toContain('蓄力已破');
      expect(t6Joined).toContain('增援入阵');
    } finally {
      scene.dispose();
    }
  });

  it('3. Same-turn boss_charge_interrupted + boss_phase_changed + boss_charge_started (positive control) preserves this turn interrupt banner across drawOverlay and renderBattleStage', () => {
    const scene = new ExploreScene() as unknown as SceneBossTestAccess;
    try {
      const sameTurnState = makeBossBattleState({
        turn: 4,
        tick: 50,
        phase: 2,
        charging: true,
        remainingTurns: 2,
        lastEvents: [
          {
            type: 'boss_charge_interrupted',
            bossUid: 'foe_boss_abyss',
            ultimateId: 'abyss_deluge',
            reason: 'shield_break',
            selfDamage: 20,
            weaknessApplied: 2,
            vulnerableApplied: 2,
            phase: 1,
          } satisfies BossSimEvent,
          {
            type: 'boss_phase_changed',
            bossUid: 'foe_boss_abyss',
            archetypeId: 'f3_abyss',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 84,
            spdDelta: 1,
          } satisfies BossSimEvent,
          {
            type: 'boss_charge_started',
            bossUid: 'foe_boss_abyss',
            ultimateId: 'abyss_deluge',
            element: 'water',
            remainingTurns: 2,
            shieldGained: 30,
            interruptKinds: ['shield_break', 'counter_element', 'charge_lock'],
          } satisfies BossSimEvent,
        ],
      });
      const sameTurnVm = projectRunStateToViewModel(sameTurnState, { content: CONTENT_PACK });
      expect(sameTurnVm.battle?.bossStage?.charge).not.toBeNull();
      scene.currentVm = sameTurnVm;
      scene.triggerFeedbackForStep(sameTurnState, sameTurnVm, null);
      scene.bossStageDirector.update(140);

      // Non-advancing steps (ignored action, failed boss flee, or empty lastEvents) MUST NOT clear same-turn interrupt banner
      const ignoredState: RunState = {
        ...sameTurnState,
        lastEvents: [
          { type: 'action_ignored', inputType: 'use_skill', reason: 'insufficient_charge' },
        ],
      };
      scene.triggerFeedbackForStep(ignoredState, sameTurnVm, sameTurnVm.battle);

      const failedFleeState: RunState = {
        ...sameTurnState,
        lastEvents: [
          { type: 'fled', succeeded: false, hostilityDelta: 0 },
        ],
      };
      scene.triggerFeedbackForStep(failedFleeState, sameTurnVm, sameTurnVm.battle);

      const emptyEventsState: RunState = {
        ...sameTurnState,
        lastEvents: [],
      };
      scene.triggerFeedbackForStep(emptyEventsState, sameTurnVm, sameTurnVm.battle);

      const recOverlay = createMockCanvas();
      scene.bossStageDirector.drawOverlay(recOverlay.ctx, 1280, 720);
      const overlayJoined = recOverlay.texts.map((t) => t.text).join(' | ');
      expect(overlayJoined).toContain('打断成功');
      expect(overlayJoined).toContain('蓄力已破');
      expect(overlayJoined).toContain('浊渊唤潮');

      // renderBattleStage pre-drawOverlay check also preserves same-turn interrupt banner
      const recStage = createMockCanvas();
      scene.renderBattleStage(recStage.ctx, sameTurnVm.battle!, 1280, 720, false);
      const stageJoined = recStage.texts.map((t) => t.text).join(' | ');
      expect(stageJoined).toContain('打断成功');
      expect(stageJoined).toContain('蓄力已破');
    } finally {
      scene.dispose();
    }
  });

  it('3b. Advancing zero-recentEvents step (e.g. pure self-shield while boss charging) cancels stale queued delayed interrupt before beginStep() so it cannot resurrect with new stepGen', () => {
    const scene = new ExploreScene() as unknown as SceneBossTestAccess & {
      update(timeMs: number, dtMs: number): void;
    };
    try {
      const allyUid = 'ally_shield_unit';
      // T3: delayed boss_charge_interrupted queued behind a multi-beat hit
      const t3StateBase = makeBossBattleState({
        turn: 3,
        tick: 60,
        phase: 2,
        charging: false,
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: 'foe_boss_abyss',
            targetUid: allyUid,
            skillId: 'corrode_spore',
            damage: 5,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          {
            type: 'attack_resolved',
            actorUid: allyUid,
            targetUid: 'foe_boss_abyss',
            skillId: 'echo_ripple',
            damage: 12,
            relation: 'advantage',
            isCrit: false,
            blockedByShield: 0,
          },
          {
            type: 'boss_charge_interrupted',
            bossUid: 'foe_boss_abyss',
            ultimateId: 'abyss_deluge',
            reason: 'shield_break',
            selfDamage: 16,
            weaknessApplied: 2,
            vulnerableApplied: 2,
            phase: 1,
          } satisfies BossSimEvent,
        ],
      });
      const t3VmBase = projectRunStateToViewModel(t3StateBase, { content: CONTENT_PACK });
      const t3VmWithBeats: UiViewModel = {
        ...t3VmBase,
        battle: {
          ...t3VmBase.battle!,
          recentEvents: [
            {
              id: 'sim_60_0',
              kind: 'hit',
              sourceId: 'foe_boss_abyss',
              targetId: allyUid,
              value: 5,
              effectiveness: 'neutral',
              label: '5',
            },
            {
              id: 'sim_60_1',
              kind: 'hit',
              sourceId: allyUid,
              targetId: 'foe_boss_abyss',
              value: 12,
              effectiveness: 'advantage',
              label: '12',
            },
          ],
        },
      };
      scene.currentVm = t3VmWithBeats;
      scene.triggerFeedbackForStep(t3StateBase, t3VmWithBeats, null);
      // Delayed interrupt has NOT fired yet (still sitting in pendingBossCeremonies)

      // T4: pure self-shield advancing turn (no recentEvents, bossStage.charge != null)
      const t4ShieldState = makeBossBattleState({
        turn: 4,
        tick: 61,
        phase: 2,
        charging: true,
        remainingTurns: 2,
        lastEvents: [
          {
            type: 'status_applied',
            targetUid: allyUid,
            statusId: 'ember',
            stacks: 1,
          },
        ],
      });
      const t4VmBase = projectRunStateToViewModel(t4ShieldState, { content: CONTENT_PACK });
      const t4VmZeroRecent: UiViewModel = {
        ...t4VmBase,
        battle: {
          ...t4VmBase.battle!,
          recentEvents: [],
        },
      };
      scene.currentVm = t4VmZeroRecent;
      scene.triggerFeedbackForStep(t4ShieldState, t4VmZeroRecent, t3VmWithBeats.battle);

      // Advance 600ms past old T3 delayed interrupt window -> MUST NOT resurrect!
      for (let i = 1; i <= 12; i += 1) {
        scene.update(1000 + i * 50, 50);
      }
      const recAfter = createMockCanvas();
      scene.bossStageDirector.drawOverlay(recAfter.ctx, 1280, 720);
      const afterJoined = recAfter.texts.map((t) => t.text).join(' | ');
      expect(afterJoined).not.toContain('打断成功');
      expect(afterJoined).not.toContain('蓄力已破');
    } finally {
      scene.dispose();
    }
  });

  it('4. BossStageDirector.clearStaleInterruptBanner() unit behavior: preserves same-step interrupt, clears stale prior-step interrupt only, leaves other banners untouched', () => {
    const dir = new BossStageDirector();

    // No-op when inactive
    dir.clearStaleInterruptBanner();
    expect(dir.isActive()).toBe(false);

    // Step 1: trigger interrupt + phase + summon
    dir.beginStep();
    dir.triggerChargeInterrupt({
      ultimateName: '渊潮覆坛',
      selfDamage: 16,
      vulnerableApplied: 2,
      bossPos: BATTLE_STAGE_SLOTS.foeFront,
      seed: 1,
    });
    dir.triggerPhaseChange({
      fromPhase: 1,
      toPhase: 2,
      phaseTitle: '浊潮返噬',
      detailTag: '护盾 +84 · 速度 +1',
      bossPos: BATTLE_STAGE_SLOTS.foeFront,
      viewportWidth: 1280,
      viewportHeight: 720,
      seed: 1,
    });
    dir.triggerSummonArrival({
      speciesName: '淤蚀兽',
      slotPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
    });
    dir.update(100);

    // Same step (gen === stepGen): clearStaleInterruptBanner MUST preserve interrupt
    dir.clearStaleInterruptBanner();
    const recSameStep = createMockCanvas();
    dir.drawOverlay(recSameStep.ctx, 1280, 720);
    const sameStepJoined = recSameStep.texts.map((t) => t.text).join(' | ');
    expect(sameStepJoined).toContain('打断成功');
    expect(sameStepJoined).toContain('蓄力已破');
    expect(sameStepJoined).toContain('浊潮返噬');
    expect(sameStepJoined).toContain('增援入阵');

    // Step 2 (gen < stepGen): clearStaleInterruptBanner clears ONLY interrupt, preserving phase & summon
    dir.beginStep();
    dir.clearStaleInterruptBanner();
    const recNextStep = createMockCanvas();
    dir.drawOverlay(recNextStep.ctx, 1280, 720);
    const nextStepJoined = recNextStep.texts.map((t) => t.text).join(' | ');
    expect(nextStepJoined).not.toContain('打断成功');
    expect(nextStepJoined).not.toContain('蓄力已破');
    expect(nextStepJoined).toContain('浊潮返噬');
    expect(nextStepJoined).toContain('增援入阵');

    // Legacy stepGen === 0 fallback: ageMs === 0 preserved, ageMs > 0 cleared
    const dirZero = new BossStageDirector();
    dirZero.triggerChargeInterrupt({
      ultimateName: '渊潮覆坛',
      selfDamage: 12,
      vulnerableApplied: 2,
      bossPos: BATTLE_STAGE_SLOTS.foeFront,
      seed: 2,
    });
    dirZero.clearStaleInterruptBanner();
    expect(dirZero.isActive()).toBe(true);
    dirZero.update(50);
    dirZero.clearStaleInterruptBanner();
    const recZero = createMockCanvas();
    dirZero.drawOverlay(recZero.ctx, 1280, 720);
    const zeroJoined = recZero.texts.map((t) => t.text).join(' | ');
    expect(zeroJoined).not.toContain('打断成功');
    expect(zeroJoined).not.toContain('蓄力已破');
  });
});
