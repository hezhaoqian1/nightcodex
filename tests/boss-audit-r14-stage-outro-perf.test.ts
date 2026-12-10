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
import * as bossStageModule from '../src/render/bossStage';
import {
  BossStageDirector,
  drawBossEntranceWarning,
  drawBossHudBar,
  type BossStageHudView,
} from '../src/render/bossStage';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { ExploreScene, resolveExploreLatestEventLine } from '../src/scenes/ExploreScene';
import { createRun, type RunState } from '../src/sim/index';
import type { BattleView } from '../src/ui/viewModel';
import { resolveBossCaptureSettleMs } from '../tools/playtest/boss-capture';

interface RecordingCtx {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: string[];
  readonly calls: Array<{ readonly text: string; readonly font: string; readonly maxWidth: number | undefined }>;
  readonly rotatedOrigins: Array<{ readonly x: number; readonly y: number }>;
}

function createRecordingCanvasCtx(): RecordingCtx {
  const texts: string[] = [];
  const calls: Array<{ readonly text: string; readonly font: string; readonly maxWidth: number | undefined }> = [];
  const rotatedOrigins: Array<{ readonly x: number; readonly y: number }> = [];
  const transformStack: Array<{ readonly tx: number; readonly ty: number }> = [];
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
      transformStack.push({ tx, ty });
    },
    restore: () => {
      const prev = transformStack.pop();
      if (prev !== undefined) {
        tx = prev.tx;
        ty = prev.ty;
      }
    },
    translate: (dx: number, dy: number) => {
      tx += dx;
      ty += dy;
    },
    scale: noop,
    rotate: () => {
      rotatedOrigins.push({ x: tx, y: ty });
    },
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
    measureText: (text: string) => ({ width: text.length * 10 }),
    fillText: (text: string, _x?: number, _y?: number, maxWidth?: number) => {
      texts.push(text);
      calls.push({ text, font: raw.font, maxWidth });
    },
  };
  return { ctx: raw as unknown as CanvasRenderingContext2D, texts, calls, rotatedOrigins };
}

function makeSampleBossHudView(): BossStageHudView {
  return {
    archetypeId: 'f5_abyss_fume',
    bossName: '瘴蚀兽',
    bossTitle: '双瘴渊主 · 瘴蚀兽',
    clan: 'corrode',
    element: 'wood',
    hp: 26,
    maxHp: 59,
    shield: 68,
    phase: 3,
    maxPhases: 3,
    phaseTitle: '终夜归瘴',
    phaseThresholdsBp: [7000, 4500],
    weakness: 2,
    enrageStacks: 0,
    effectiveHostility: 35,
    statuses: [{ id: 'vulnerable', label: '易伤', stacks: 1 }],
    isSelectedTarget: true,
    charge: {
      ultimateId: 'abyss_fume_cataclysm',
      ultimateName: '破晓毒渊',
      element: 'wood',
      remainingTurns: 2,
      interruptLabel: '任一打断：金行命中 或 击破护盾',
      targetSummary: '全阵',
      estimatedPower: 52,
      pierceShield: true,
      targetRow: 'all',
    },
    intentSummary: null,
  };
}

describe('R14 Track C: [R84-3] Minimal Stub Guard, Frame-0 Warmup Pass Split, Outro Switch-Kill Sync, Stale Whispers & Boss Capture', () => {
  it('1. [R84-3][P1]: drawBossHudBar, drawBossEntranceWarning, and BossStageDirector.drawOverlay never throw on minimal { save, restore } or partial Canvas2D stubs', () => {
    const minimalStub = { save() {}, restore() {} } as unknown as CanvasRenderingContext2D;
    const missingRectStub = {
      save() {},
      restore() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      closePath() {},
      fill() {},
      stroke() {},
    } as unknown as CanvasRenderingContext2D;
    // Passes hasCanvasDrawCtx but intentionally omits translate / scale / rotate / arc
    const noTransformOrArcStub = {
      save() {},
      restore() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      closePath() {},
      fill() {},
      stroke() {},
      fillRect() {},
      strokeRect() {},
    } as unknown as CanvasRenderingContext2D;
    const view = makeSampleBossHudView();

    for (const stub of [minimalStub, missingRectStub, noTransformOrArcStub]) {
      expect(() => drawBossHudBar(stub, view, 0.5, false, VIEWPORT.width)).not.toThrow();
      expect(() =>
        drawBossEntranceWarning(stub, 'f5_abyss_fume', 0.5, false, VIEWPORT.width, VIEWPORT.height, 1),
      ).not.toThrow();
      const dir = new BossStageDirector({ reducedMotion: false, reducedStimulus: true });
      dir.triggerPhaseChange({
        fromPhase: 1,
        toPhase: 2,
        phaseTitle: '浊潮返噬',
        detailTag: '护盾 +40 · 速度 +2',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        viewportWidth: VIEWPORT.width,
        viewportHeight: VIEWPORT.height,
        seed: 1,
      });
      dir.triggerElementShift({
        fromElement: 'fire',
        toElement: 'water',
        bossPos: BATTLE_STAGE_SLOTS.foeFront,
        seed: 3,
      });
      dir.triggerUltimateUnleashed({
        archetypeId: 'f5_abyss_fume',
        ultimateId: 'abyss_fume_cataclysm',
        element: 'wood',
        totalDamage: 38,
        targetsHit: 3,
        targetRow: 'all',
      });
      dir.update(120);
      expect(() => dir.drawOverlay(stub, VIEWPORT.width, VIEWPORT.height)).not.toThrow();
      expect(() => bossStageModule.prewarmBossStageGraphics(stub, VIEWPORT.width, VIEWPORT.height)).not.toThrow();
    }

    // Positive control: complete context still draws HUD & phase plaque normally
    const full = createRecordingCanvasCtx();
    drawBossHudBar(full.ctx, view, 0.5, false, VIEWPORT.width);
    expect(full.texts.some((t) => t.includes('双瘴渊主'))).toBe(true);
    expect(full.texts.some((t) => t.includes('破晓毒渊'))).toBe(true);
  });

  it('2. [Audit 0b5d854b #5][P1 · p99 <= 17ms]: Frame-0 boss warmup draws phase plaque & 五行转相 BEFORE triggerBossDefeated clears them, and warms all 5 live bosses CJK ceremony glyphs', () => {
    const prewarmFn = (
      bossStageModule as {
        prewarmBossStageGraphics?: (
          ctx: CanvasRenderingContext2D,
          width?: number,
          height?: number,
        ) => void;
      }
    ).prewarmBossStageGraphics;
    expect(typeof prewarmFn, 'bossStage.ts must export prewarmBossStageGraphics').toBe('function');

    const rec = createRecordingCanvasCtx();
    prewarmFn!(rec.ctx, VIEWPORT.width, VIEWPORT.height);
    const joined = rec.texts.join('\n');
    // Non-tautological Pass 1 checks: exact formatted overlay strings (absent from deduplicated glyph chunks)
    // MUST be rendered strictly BEFORE Pass 2's F5 climax defeat banner.
    const idxCoalescedPhase = rec.texts.findIndex((t) => t === '连破二/三阶 · 终夜归瘴');
    const idxPhaseDetail = rec.texts.findIndex((t) => t === '护盾 +64 · 速度 +4');
    const idxElemShift = rec.texts.findIndex((t) => t === '五行转相 · 火→水→木（改惧金）');
    const idxSummon = rec.texts.findIndex((t) => t === '增援入阵 · 苔蚀兽');
    const idxClimaxDefeat = rec.texts.findIndex((t) => t === '终夜伏诛 · 破晓归亭');
    expect(idxCoalescedPhase, 'Pass 1 must render coalesced phase plaque headline').toBeGreaterThanOrEqual(0);
    expect(idxPhaseDetail, 'Pass 1 must render coalesced phase detail tag').toBeGreaterThanOrEqual(0);
    expect(idxElemShift, 'Pass 1 must render chained 五行转相 badge').toBeGreaterThanOrEqual(0);
    expect(idxSummon, 'Pass 1 must render summon arrival badge').toBeGreaterThanOrEqual(0);
    expect(idxClimaxDefeat, 'Pass 2 must render F5 climax defeat banner').toBeGreaterThan(idxCoalescedPhase);
    expect(idxClimaxDefeat).toBeGreaterThan(idxElemShift);
    expect(idxClimaxDefeat).toBeGreaterThan(idxSummon);

    // Verify native 1:1 unscaled chunked glyph warmup across all ceremony fonts including FONT_SANS_14_B
    const atlasCalls = rec.calls.filter((c) => c.maxWidth === undefined && c.text.includes('五行转相'));
    expect(
      atlasCalls.some((c) => c.font.includes('700 14px') && c.font.includes('Noto Sans SC')),
      'Frame-0 glyph atlas must prewarm FONT_SANS_14_B at native 1:1 scale (maxWidth === undefined)',
    ).toBe(true);
    expect(
      atlasCalls.every((c) => c.text.length <= 18),
      'Frame-0 glyph atlas must chunk <= 18 chars per call without maxWidth compression',
    ).toBe(true);

    // Verify F5 ceremony glyphs are pre-rasterized on Frame 0 (eliminating mid-fight 33ms spikes)
    for (const ch of ['双', '瘴', '渊', '破', '晓', '毒', '炉', '熔', '灾', '归', '亭', '转', '惧', '金']) {
      expect(joined, `Frame-0 warmup must rasterize glyph "${ch}"`).toContain(ch);
    }

    // Minimal stub safety on prewarmBossStageGraphics
    const minimalStub = { save() {}, restore() {} } as unknown as CanvasRenderingContext2D;
    expect(() => prewarmFn!(minimalStub, VIEWPORT.width, VIEWPORT.height)).not.toThrow();

    // Verify ExploreScene.ts uses prewarmBossStageGraphics and no longer calls triggerBossDefeated before drawOverlay
    const sceneSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    expect(sceneSrc).toContain('prewarmBossStageGraphics(');
    expect(sceneSrc).not.toMatch(/warmBossDir\.triggerBossDefeated\([\s\S]{0,400}warmBossDir\.drawOverlay\(/);
  });

  it('3. [Visual Defect B]: switch-kill battle outro syncs outroAllies isActive/row with post-switch party.activeIndex', () => {
    const base = createRun(42, {
      starterParty: [{ speciesId: 'echo_well' }, { speciesId: 'corrode_mercury' }, { speciesId: 'echo_chime' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const m0 = base.party.members[0]!;
    const m1 = base.party.members[1]!;
    const m2 = base.party.members[2]!;
    const prevBattleState: RunState = {
      ...base,
      phase: 'battle',
      battle: {
        encounterId: 'enc_f5_boss_abyss_fume',
        turn: 6,
        isBoss: true,
        enemies: [],
        enemyIntents: [],
        pactTargetUid: null,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 0,
          chanceBp: 0,
          breakdown: {
            baseBp: 2500,
            weaknessBp: 0,
            sameClanBp: 0,
            hostilityPenaltyBp: 0,
          },
          bondCondition: null,
          conditionMet: false,
        },
        enemyShieldBroken: true,
        enemyAdvantageHits: 2,
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyEnrageStacks: 0,
        awaitingAction: 'player',
        skillCooldowns: {},
      },
    };
    const nextExploreState: RunState = {
      ...base,
      phase: 'explore',
      tick: base.tick + 1,
      battle: null,
      party: {
        ...base.party,
        activeIndex: 1,
        members: [
          { ...m0, row: 'back' },
          { ...m1, row: 'front' },
          { ...m2, row: 'back' },
        ],
      },
      lastEvents: [
        { type: 'active_switched', fromIndex: 0, toIndex: 1 },
        {
          type: 'status_damage',
          targetUid: 'enemy_boss_1',
          statusId: 'corrode',
          damage: 4,
          blockedByShield: 0,
          remainingHp: 0,
          stacks: 1,
        },
        { type: 'unit_fainted', uid: 'enemy_boss_1', side: 'enemy' },
        {
          type: 'boss_defeated',
          bossUid: 'enemy_boss_1',
          archetypeId: 'f5_abyss_fume',
          floor: 5,
          finalPhase: 3,
          outcome: 'slain',
          partyHealAmount: 20,
          relicRewardGranted: false,
        },
        { type: 'phase_changed', from: 'battle', to: 'explore' },
      ],
    };
    const prevBattleView: BattleView = {
      turn: 6,
      isBoss: true,
      allies: [
        {
          instanceId: m0.uid,
          speciesId: m0.speciesId,
          name: '井鸣兽',
          clan: m0.clan,
          element: m0.element,
          side: 'ally',
          row: 'front',
          isActive: true,
          isBoss: false,
          hp: m0.hp,
          maxHp: m0.maxHp,
          shield: 0,
          spd: m0.spd,
          charge: 1,
          maxCharge: 4,
          weakness: 0,
          hostility: 0,
          affixes: [],
          statuses: [],
        },
        {
          instanceId: m1.uid,
          speciesId: m1.speciesId,
          name: '汞蚀兽',
          clan: m1.clan,
          element: m1.element,
          side: 'ally',
          row: 'back',
          isActive: false,
          isBoss: false,
          hp: m1.hp,
          maxHp: m1.maxHp,
          shield: 0,
          spd: m1.spd,
          charge: 1,
          maxCharge: 4,
          weakness: 0,
          hostility: 0,
          affixes: [],
          statuses: [],
        },
      ],
      foes: [
        {
          instanceId: 'enemy_boss_1',
          speciesId: 'corrode_fume',
          name: '瘴蚀兽',
          clan: 'corrode',
          element: 'wood',
          side: 'foe',
          row: 'front',
          isActive: true,
          isBoss: true,
          hp: 4,
          maxHp: 59,
          shield: 0,
          spd: 12,
          charge: 1,
          maxCharge: 4,
          weakness: 2,
          hostility: 30,
          affixes: [],
          statuses: [],
        },
      ],
      binding: null,
      canFlee: false,
      enemyIntents: [],
      recentEvents: [],
      bossStage: makeSampleBossHudView(),
    };

    const scene = new ExploreScene() as unknown as Record<string, unknown>;
    scene['currentVm'] = { phase: 'battle', battle: prevBattleView };
    scene['battleOutroView'] = null;
    scene['battleOutroRemainingSec'] = 0;
    scene['foeTrailHpByUid'] = new Map();
    scene['foeTrailToneByUid'] = new Map();
    scene['hasActiveFoeTrail'] = false;
    scene['battleEntrance'] = { reset: vi.fn(), start: vi.fn() };
    scene['bossStageDirector'] = { reset: vi.fn(), beginStep: vi.fn() };
    scene['vfx'] = { clear: vi.fn(), clearPendingExternalFlashes: vi.fn(), trigger: vi.fn(), triggerUnitDefeat: vi.fn(), triggerScreenFlash: vi.fn() };
    scene['audio'] = { playCue: vi.fn(), stopAllSfx: vi.fn() };
    scene['clearPendingBossCeremonies'] = vi.fn();
    scene['syncBattleOutcomeAudioAndVfx'] = vi.fn();
    scene['scheduleExploreAutosave'] = vi.fn();
    scene['refreshViewModel'] = vi.fn();
    scene['updatePresentationState'] = (ExploreScene.prototype as unknown as Record<string, unknown>)['updatePresentationState'];

    (
      scene['updatePresentationState'] as (
        input: { readonly type: 'switch_active'; readonly memberIndex: number },
        prev: RunState,
        next: RunState,
        prevBattle: BattleView | null,
      ) => void
    ).call(
      scene,
      { type: 'switch_active', memberIndex: 1 },
      prevBattleState,
      nextExploreState,
      prevBattleView,
    );

    const outro = scene['battleOutroView'] as BattleView | null;
    expect(outro, 'switch-kill boss victory must retain battleOutroView').not.toBeNull();
    const ally0 = outro!.allies.find((a) => a.instanceId === m0.uid)!;
    const ally1 = outro!.allies.find((a) => a.instanceId === m1.uid)!;
    expect(ally1.isActive, 'switched-in ally must be active in battleOutroView').toBe(true);
    expect(ally1.row, 'switched-in ally must occupy front row in battleOutroView').toBe('front');
    expect(ally0.isActive, 'switched-out ally must be inactive in battleOutroView').toBe(false);
    expect(ally0.row, 'switched-out ally must occupy back row in battleOutroView').toBe('back');

    // Edge case: if active_switched points to a newly pacted unit absent from prevBattleView.allies,
    // outroAllies must preserve the previous active ally instead of clearing isActive on every unit.
    const nextWithUnseenActive: RunState = {
      ...nextExploreState,
      party: {
        ...nextExploreState.party,
        activeIndex: 0,
        members: [{ ...m0, uid: 'brand_new_pacted_uid', row: 'front' }, m1, m2],
      },
    };
    scene['battleOutroView'] = null;
    (
      scene['updatePresentationState'] as (
        input: { readonly type: 'switch_active'; readonly memberIndex: number },
        prev: RunState,
        next: RunState,
        prevBattle: BattleView | null,
      ) => void
    ).call(
      scene,
      { type: 'switch_active', memberIndex: 0 },
      prevBattleState,
      nextWithUnseenActive,
      prevBattleView,
    );
    const outroUnseen = scene['battleOutroView'] as BattleView | null;
    expect(outroUnseen).not.toBeNull();
    expect(
      outroUnseen!.allies.some((a) => a.isActive),
      'must not clear isActive on all outroAllies when nextActiveUid is absent from prevBattleView.allies',
    ).toBe(true);
  });

  it('4. [Audit B P2]: resolveExploreLatestEventLine strips all stale boss compound whispers in explore mode', () => {
    const exploreState: RunState = {
      ...createRun(7, { starterParty: [{ speciesId: 'echo_eave' }], content: CONTENT_PACK, maxFloors: 5 }),
      phase: 'explore',
      battle: null,
      lastEvents: [{ type: 'moved', dir: 'right', from: { x: 1, y: 1 }, to: { x: 2, y: 1 }, floor: 1 }],
    };
    const staleWhispers = [
      '#635 双瘴渊主连破二/三阶段「终夜归瘴」（盾+64·速+4）召「苔蚀兽」，转火→水→木（改惧金）！',
      '#22 镇渊古炉转入三阶段，五行连转金→火→土（改惧木）！',
      '#23 古窑残主转入二阶段，五行转为火行（改惧水）！',
      '#24 渊蚀守坛召唤「淤蚀兽」入阵并开始蓄力「渊潮覆坛」！',
      '#25 打断「双瘴狙渊」并转入二阶段「浊潮返噬」！',
      '#26 第 5 层镇守现身：双瘴渊主 · 瘴蚀兽！',
    ];
    for (const msg of staleWhispers) {
      expect(
        resolveExploreLatestEventLine(exploreState, msg),
        `stale boss combat whisper should be stripped in explore: ${msg}`,
      ).toBeNull();
    }
  });

  it('5. [Boss Capture TDZ + Timing + QA 09:19 FYI]: boss-capture.ts initializes desyncErrors before captureRawShot, uses markGameplayReadyAndAnchor + resumeTimeoutCount===0, and waits properly for coalesced/EOT ceremonies', () => {
    const capSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'tools/playtest/boss-capture.ts'),
      'utf8',
    );
    const desyncDeclIdx = capSrc.indexOf('const desyncErrors: string[] =');
    const captureShotIdx = capSrc.indexOf('const captureRawShot =');
    expect(desyncDeclIdx).toBeGreaterThan(-1);
    expect(captureShotIdx).toBeGreaterThan(-1);
    expect(desyncDeclIdx, 'desyncErrors must be declared before captureRawShot (no TDZ)').toBeLessThan(
      captureShotIdx,
    );
    expect(capSrc).toContain('markGameplayReadyAndAnchor');
    expect(capSrc).toContain('resumeTimeoutCount');
    expect(capSrc).toContain('resumeTimeouts=${resumeTimeoutCount}');
    expect(capSrc).toContain('markGameplayReadyAndAnchor timed out');

    const singlePhase = resolveBossCaptureSettleMs({
      phase2Now: true,
      phase3Now: false,
      defeatedNow: false,
      hasEotKill: false,
    });
    expect(singlePhase).toEqual({ phaseWaitMs: 260, phase3WaitMs: 260, defeatWaitMs: 420 });

    const coalescedAndEot = resolveBossCaptureSettleMs({
      phase2Now: true,
      phase3Now: true,
      defeatedNow: true,
      hasEotKill: true,
    });
    expect(coalescedAndEot).toEqual({ phaseWaitMs: 420, phase3WaitMs: 100, defeatWaitMs: 580 });
  });

  it('6. [FX-AUD-F6][P2]: BossStageDirector.trimShards trims indices >= cap first so reducedStimulus bursts survive and render at new burst coordinates', () => {
    // Repro A: full-mode 16-shard burst (slots 0..15) -> setReducedStimulus(true) (cap 6) -> new reducedStimulus burst
    const dir = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
    dir.triggerBossDefeated({
      isFinalBoss: true,
      archetypeId: 'f5_abyss_fume',
      maxPhases: 3,
      outcome: 'slain',
      bossName: '双瘴渊主 · 瘴蚀兽',
      rewardSummary: '',
      viewportWidth: VIEWPORT.width,
      viewportHeight: VIEWPORT.height,
    });
    expect(dir.getActiveShardCount()).toBe(16);
    dir.update(40);
    expect(dir.getActiveShardCount()).toBe(16);

    dir.setReducedStimulus(true);
    expect(dir.getActiveShardCount()).toBe(6);

    // Spawn 6 brand-new shards far from the old defeat burst center (640, 316.8)
    const newBurstPos = { x: 180, y: 180 };
    dir.triggerChargeInterrupt({
      ultimateName: '破晓毒渊',
      selfDamage: 12,
      bossPos: newBurstPos,
      seed: 77,
    });
    expect(dir.getActiveShardCount()).toBe(6);

    const rec = createRecordingCanvasCtx();
    dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(rec.rotatedOrigins).toHaveLength(6);
    for (const pt of rec.rotatedOrigins) {
      const dist = Math.hypot(pt.x - newBurstPos.x, pt.y - newBurstPos.y);
      expect(
        dist,
        `brand-new reducedStimulus shard must render near (${newBurstPos.x}, ${newBurstPos.y}), got (${pt.x.toFixed(1)}, ${pt.y.toFixed(1)})`,
      ).toBeLessThan(12);
    }

    // Repro B: surviving high-index shards (>= 6) when toggling reducedStimulus while activeShards <= 6
    const dirHigh = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
    dirHigh.triggerPhaseChange({
      fromPhase: 1,
      toPhase: 2,
      phaseTitle: '浊潮返噬',
      detailTag: '护盾 +40',
      bossPos: { x: 960, y: 420 },
      viewportWidth: VIEWPORT.width,
      viewportHeight: VIEWPORT.height,
      seed: 19,
    });
    // Advance past max durMs of early slots 0..5 (520 * 1.18 = 613.6ms) while high-index slots >= 6 (durMs up to 731.6ms) remain active
    dirHigh.update(620);
    const highSurvivors = dirHigh.getActiveShardCount();
    expect(highSurvivors).toBeGreaterThan(0);
    expect(highSurvivors).toBeLessThanOrEqual(6);

    dirHigh.setReducedStimulus(true);
    expect(dirHigh.getActiveShardCount()).toBe(highSurvivors);

    dirHigh.triggerChargeInterrupt({
      ultimateName: '破晓毒渊',
      selfDamage: 12,
      bossPos: newBurstPos,
      seed: 88,
    });
    expect(dirHigh.getActiveShardCount()).toBe(6);

    const recHigh = createRecordingCanvasCtx();
    dirHigh.drawOverlay(recHigh.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(recHigh.rotatedOrigins).toHaveLength(6);
    for (const pt of recHigh.rotatedOrigins) {
      const dist = Math.hypot(pt.x - newBurstPos.x, pt.y - newBurstPos.y);
      expect(
        dist,
        `new reducedStimulus shards must displace high-index survivors instead of being killed by trimShards(6), got (${pt.x.toFixed(1)}, ${pt.y.toFixed(1)})`,
      ).toBeLessThan(12);
    }
  });

  it('7. [@mon-core R89-2a][P1]: measurePx catches throwing ctx.measureText and falls back to CJK estimate across all bossStage render entrypoints', () => {
    const rec = createRecordingCanvasCtx();
    const throwingRaw = rec.ctx as unknown as Record<string, unknown>;
    throwingRaw['measureText'] = () => {
      throw new Error('hostile measureText stub');
    };
    const view = makeSampleBossHudView();

    expect(() => drawBossHudBar(rec.ctx, view, 0.5, false, VIEWPORT.width)).not.toThrow();
    expect(() =>
      drawBossEntranceWarning(rec.ctx, 'f5_abyss_fume', 0.5, false, VIEWPORT.width, VIEWPORT.height, 1),
    ).not.toThrow();
    const dir = new BossStageDirector({ reducedMotion: false });
    dir.triggerPhaseChange({
      fromPhase: 1,
      toPhase: 2,
      phaseTitle: '浊潮返噬',
      detailTag: '护盾 +40 · 速度 +2',
      bossPos: BATTLE_STAGE_SLOTS.foeFront,
      viewportWidth: VIEWPORT.width,
      viewportHeight: VIEWPORT.height,
      seed: 1,
    });
    dir.update(120);
    expect(() => dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height)).not.toThrow();
    expect(() =>
      bossStageModule.prewarmBossStageGraphics(rec.ctx, VIEWPORT.width, VIEWPORT.height),
    ).not.toThrow();
    expect(rec.texts.some((t) => t.includes('双瘴渊主'))).toBe(true);
    expect(rec.texts.some((t) => t.includes('浊潮返噬'))).toBe(true);
  });

  it('8. [@mon-fx FX-R25-P1-1-bossStage][P1]: live setReducedMotion(true) / setReducedStimulus(true) clamps pending unleash.delayMs to 160ms / 280ms to match rescheduled audio', () => {
    const dirRm = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
    dirRm.triggerUltimateUnleashed({
      archetypeId: 'f5_abyss_fume',
      ultimateId: 'abyss_fume_cataclysm',
      element: 'wood',
      totalDamage: 64,
      targetsHit: 3,
      targetRow: 'all',
      delayMs: 700,
    });
    dirRm.update(50);
    dirRm.setReducedMotion(true);
    // Clamped to ageMs(50) + 160 = 210ms; advancing 165ms reaches 215ms -> unleash banner must now draw
    dirRm.update(165);
    const recRm = createRecordingCanvasCtx();
    dirRm.drawOverlay(recRm.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(
      recRm.texts.some((t) => t.includes('破晓毒渊')),
      'setReducedMotion(true) must clamp pending unleash.delayMs to <= ageMs + 160ms',
    ).toBe(true);

    const dirRs = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
    dirRs.triggerUltimateUnleashed({
      archetypeId: 'f5_abyss_fume',
      ultimateId: 'abyss_fume_cataclysm',
      element: 'wood',
      totalDamage: 64,
      targetsHit: 3,
      targetRow: 'all',
      delayMs: 700,
    });
    dirRs.update(50);
    dirRs.setReducedStimulus(true);
    // Clamped to ageMs(50) + 280 = 330ms; at +200ms (250ms) still pending, by +285ms (335ms) must render
    dirRs.update(200);
    const recRsEarly = createRecordingCanvasCtx();
    dirRs.drawOverlay(recRsEarly.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(recRsEarly.texts.some((t) => t.includes('破晓毒渊'))).toBe(false);
    dirRs.update(85);
    const recRsLate = createRecordingCanvasCtx();
    dirRs.drawOverlay(recRsLate.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(
      recRsLate.texts.some((t) => t.includes('破晓毒渊')),
      'setReducedStimulus(true) must clamp pending unleash.delayMs to <= ageMs + 280ms',
    ).toBe(true);
  });

  it('9. [Visual QA 9a12a6b2]: same-turn P1->P2->P3 coalesces visual banners immediately on first phase beat so superseded Phase II 改惧土 never contradicts Phase III 惧金 HUD', () => {
    const base = createRun(77, {
      starterParty: [{ speciesId: 'echo_well' }, { speciesId: 'echo_chime' }, { speciesId: 'corrode_mercury' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const m0 = base.party.members[0]!;
    const bossUid = 'boss_f5_double_phase_visual';
    const battleView: BattleView = {
      turn: 2,
      isBoss: true,
      allies: [
        {
          instanceId: m0.uid,
          speciesId: m0.speciesId,
          name: '井鸣兽',
          clan: m0.clan,
          element: m0.element,
          side: 'ally',
          row: 'front',
          isActive: true,
          isBoss: false,
          hp: m0.hp,
          maxHp: m0.maxHp,
          shield: 0,
          spd: m0.spd,
          charge: 1,
          maxCharge: 4,
          weakness: 0,
          hostility: 0,
          affixes: [],
          statuses: [],
        },
      ],
      foes: [
        {
          instanceId: bossUid,
          speciesId: 'corrode_fume',
          name: '瘴蚀兽',
          clan: 'corrode',
          element: 'wood',
          side: 'foe',
          row: 'front',
          isActive: true,
          isBoss: true,
          hp: 26,
          maxHp: 59,
          shield: 68,
          spd: 14,
          charge: 1,
          maxCharge: 4,
          weakness: 0,
          hostility: 35,
          affixes: [],
          statuses: [],
        },
      ],
      binding: null,
      canFlee: false,
      enemyIntents: [],
      recentEvents: [
        {
          id: 'sim_10_0',
          kind: 'hit',
          sourceId: m0.uid,
          targetId: bossUid,
          value: 18,
          effectiveness: 'advantage',
          label: '18',
        },
      ],
      bossStage: makeSampleBossHudView(),
    };
    const doublePhaseState: RunState = {
      ...base,
      tick: 10,
      floor: 5,
      phase: 'battle',
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: m0.uid,
          targetUid: bossUid,
          skillId: 'echo_ripple',
          damage: 18,
          relation: 'advantage',
          isCrit: false,
          blockedByShield: 6,
        },
        {
          type: 'boss_phase_changed',
          bossUid,
          archetypeId: 'f5_abyss_fume',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 40,
          spdDelta: 2,
        },
        {
          type: 'boss_element_shifted',
          bossUid,
          fromElement: 'fire',
          toElement: 'water',
          phase: 2,
        },
        {
          type: 'boss_phase_changed',
          bossUid,
          archetypeId: 'f5_abyss_fume',
          fromPhase: 2,
          toPhase: 3,
          shieldGained: 24,
          spdDelta: 2,
        },
        {
          type: 'boss_element_shifted',
          bossUid,
          fromElement: 'water',
          toElement: 'wood',
          phase: 3,
        },
      ],
    };

    const scene = new ExploreScene() as unknown as {
      currentVm: { phase: 'battle'; battle: BattleView };
      bossStageDirector: BossStageDirector;
      triggerFeedbackForStep(s: RunState, vm: unknown, prevBattle: BattleView | null, flush?: boolean): void;
      update(t: number, dt: number): void;
      dispose(): void;
    };
    try {
      scene.currentVm = { phase: 'battle', battle: battleView };
      scene.triggerFeedbackForStep(doublePhaseState, scene.currentVm, battleView, false);
      // Advance 250ms (past first phase beat ~200ms, BEFORE the 260ms audio stagger completes at ~460ms)
      for (let i = 1; i <= 5; i += 1) {
        scene.update(1000 + i * 50, 50);
      }
      const rec = createRecordingCanvasCtx();
      scene.bossStageDirector.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height);
      const joined = rec.texts.join('\n');
      expect(joined, 'Must immediately show coalesced Phase II/III headline on first phase beat').toContain('连破二/三阶');
      expect(joined, 'Must immediately show chained 火→水→木（改惧金） on first phase beat').toContain('五行转相 · 火→水→木（改惧金）');
      expect(joined, 'Must NOT flash superseded Phase II 浊潮返噬 beneath Phase III HUD').not.toContain('浊潮返噬');
      expect(joined, 'Must NOT flash superseded 改惧土 beneath Phase III 惧金 HUD').not.toContain('改惧土');
    } finally {
      scene.dispose();
    }
  });

  it('10. [Audit cbb999eb #4][P2]: drawBossHudBar compacts 再施弱触发(已N/M) to 再施弱 on narrow/multi-route charge strips', () => {
    const base = makeSampleBossHudView();
    const kilnView: BossStageHudView = {
      ...base,
      archetypeId: 'f3_kiln',
      bossName: '窑烬兽',
      bossTitle: '古窑残主 · 窑烬兽',
      element: 'fire',
      phase: 2,
      maxPhases: 2,
      weakness: 2,
      charge: {
        ultimateId: 'kiln_inferno',
        ultimateName: '窑烬焚坛',
        element: 'fire',
        remainingTurns: 2,
        interruptLabel: '任一打断：水行命中 或 再施弱触发(已2/2) 或 施加封能',
        targetSummary: '全阵',
        estimatedPower: 48,
        pierceShield: true,
        targetRow: 'all',
      },
    };
    // Desktop 1280px preserves 再施弱触发(已2/2) while it fits inside maxPillW (matching R68-B2 contract)
    const recDesktop = createRecordingCanvasCtx();
    drawBossHudBar(recDesktop.ctx, kilnView, 0.5, false, 1280);
    expect(recDesktop.texts.some((t) => t.includes('再施弱触发(已2/2)'))).toBe(true);

    // Narrow 800px viewport overflows Stage-1 compact width -> steps down cleanly to 再施弱 without squashing
    const recNarrow = createRecordingCanvasCtx();
    drawBossHudBar(recNarrow.ctx, kilnView, 0.5, false, 800);
    const pill = recNarrow.texts.find((t) => t.startsWith('任一断：'));
    expect(pill, `Expected ultra-compact multi-route pill in ${JSON.stringify(recNarrow.texts)}`).toBeDefined();
    expect(pill).toContain('再施弱');
    expect(pill).not.toContain('再施弱触发(已2/2)');
  });

  it('11. [Audit cbb999eb #5a][P2]: BossStageDirector.triggerUltimateUnleashed resolves Phase 2/3 ultimate names via phase/element instead of hardcoding Phase 1 and avoids back-snipe reticles on Phase 2/3 AoE', () => {
    const dir = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
    dir.triggerUltimateUnleashed({
      archetypeId: 'f5_abyss_fume',
      ultimateId: 'abyss_fume_cataclysm',
      element: 'wood',
      totalDamage: 52,
      targetsHit: 1,
    });
    dir.update(120);
    const rec = createRecordingCanvasCtx();
    dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height);
    const joined = rec.texts.join('\n');
    expect(joined, 'Wood-element f5_abyss_fume ultimate must resolve Phase 3 「破晓毒渊」, not Phase 1 「双瘴狙渊」').toContain('破晓毒渊');
    expect(joined).not.toContain('双瘴狙渊');
    // Verify f5_warden_brazier Earth element resolves Phase 3 「破晓熔灾」, not Phase 1 「熔铜镇压」
    const dirBrazier = new BossStageDirector({ reducedMotion: false, reducedStimulus: false });
    dirBrazier.triggerUltimateUnleashed({
      archetypeId: 'f5_warden_brazier',
      ultimateId: 'brazier_cataclysm',
      element: 'earth',
      totalDamage: 60,
      targetsHit: 2,
    });
    dirBrazier.update(120);
    const recBrazier = createRecordingCanvasCtx();
    dirBrazier.drawOverlay(recBrazier.ctx, VIEWPORT.width, VIEWPORT.height);
    const joinedBrazier = recBrazier.texts.join('\n');
    expect(joinedBrazier).toContain('破晓熔灾');
    expect(joinedBrazier).not.toContain('熔铜镇压');
  });
});
